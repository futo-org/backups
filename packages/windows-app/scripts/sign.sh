#!/usr/bin/env bash
set -euo pipefail

if [ $# -eq 0 ]; then
  echo "usage: sign.sh --check | <file>..." >&2
  exit 1
fi

jsign_version=7.6
jsign_sha256=6cf58aa080e7ff82656f320cff8d4a3bff30408df8766806dcba3740dd839fa5
package=$(cd "$(dirname "$0")/.." && pwd)
jsign="$package/build/jsign/jsign-$jsign_version.jar"

missing=
for name in AWS_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY KMS_KEY_ALIAS CERTIFICATE_CHAIN TIMESTAMP_URL; do
  name=WINDOWS_CODE_SIGNING__$name
  case "${!name:-}" in '' | REPLACE_ME) missing="$missing $name" ;; esac
done
if [ -n "$missing" ]; then
  echo "Cannot code sign the Windows app: set$missing" >&2
  exit 1
fi

jsign_checksum="$jsign_sha256 *$jsign"
if ! sha256sum -c --status - <<< "$jsign_checksum" 2> /dev/null; then
  mkdir -p "$(dirname "$jsign")"
  curl -fsSL --retry 3 "https://github.com/ebourg/jsign/releases/download/$jsign_version/jsign-$jsign_version.jar" -o "$jsign"
fi
sha256sum -c --quiet - <<< "$jsign_checksum"

session=$(AWS_ACCESS_KEY_ID="$WINDOWS_CODE_SIGNING__AWS_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$WINDOWS_CODE_SIGNING__AWS_SECRET_ACCESS_KEY" \
  aws sts get-session-token --duration-seconds 900 --region "$WINDOWS_CODE_SIGNING__AWS_REGION" \
  --query 'join(`|`, Credentials.[AccessKeyId, SecretAccessKey, SessionToken])' --output text)

if [ "$1" = --check ]; then
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf '%s\n' "$WINDOWS_CODE_SIGNING__CERTIFICATE_CHAIN" > "$work/fullchain.pem"

JSIGN_STOREPASS=${session%$'\r'} AWS_USE_FIPS_ENDPOINT=true java -jar "$jsign" \
  --storetype AWS \
  --keystore "$WINDOWS_CODE_SIGNING__AWS_REGION" \
  --storepass env:JSIGN_STOREPASS \
  --alias "$WINDOWS_CODE_SIGNING__KMS_KEY_ALIAS" \
  --tsaurl "$WINDOWS_CODE_SIGNING__TIMESTAMP_URL" \
  --tsmode RFC3161 \
  --certfile "$work/fullchain.pem" \
  "$@"

read_number() {
  od -An -t "u$3" -j "$2" -N "$3" "$1" | tr -d ' \r\n'
}

for file in "$@"; do
  optional_header=$(($(read_number "$file" 60 4) + 24))
  case "$(read_number "$file" "$optional_header" 2)" in
    267) directories=96 ;;
    523) directories=112 ;;
    *)
      echo "$file is not a Windows executable" >&2
      exit 1
      ;;
  esac
  certificate_table=$((optional_header + directories + 32))
  if [ "$(read_number "$file" "$certificate_table" 4)" -eq 0 ] || [ "$(read_number "$file" $((certificate_table + 4)) 4)" -eq 0 ]; then
    echo "$file has no embedded Authenticode signature" >&2
    exit 1
  fi
done
