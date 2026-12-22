#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
containers=()
cleanup() {
  for id in "${containers[@]}"; do docker rm -fv "$id" >/dev/null || true; done
}
trap cleanup EXIT
if [[ -z ${DEVICE_TEST_IMAGE:-} ]]; then
  DEVICE_TEST_IMAGE=$(docker build -q -f packages/standalone-app/Dockerfile .)
fi
docker run --rm --user node --network none --entrypoint node \
  -v "$PWD/packages/device-server/tools/host-account.test.mjs:/app/host-account.test.mjs:ro" \
  "$DEVICE_TEST_IMAGE" --test /app/host-account.test.mjs
for mode in PRIVATE ORIGIN; do
  disable=false
  if [[ $mode == ORIGIN ]]; then disable=true; fi
  id=$(docker run --rm -d --cpus=1 --memory=1400m -e YUCCA_DISABLE_AUTH="$disable" -p 127.0.0.1::22676 "$DEVICE_TEST_IMAGE")
  containers+=("$id")
  url="http://$(docker port "$id" 22676/tcp)"
  export "DEVICE_TEST_$mode=$url"
  for attempt in {1..60}; do
    result=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$url/api/device-backups/" || true)
    if [[ $mode == PRIVATE && $result == 401 || $mode == ORIGIN && $result == 200 ]]; then break; fi
    if [[ $attempt == 60 ]]; then echo "Dashboard failed to start ($mode, $result)" >&2; exit 1; fi
    sleep 1
  done
done
pg=$(docker run --rm -d -p 127.0.0.1::22676 -e POSTGRES_PASSWORD=fixture postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5 -c listen_addresses=127.0.0.1)
containers+=("$pg")
for attempt in {1..30}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  if [[ $attempt == 30 ]]; then echo "PostgreSQL failed to start" >&2; exit 1; fi
  sleep 1
done
cluster=$(docker run --rm -d --cpus=1 --memory=1400m --network "container:$pg" -e YUCCA_DATABASE_URL=postgres://postgres:fixture@127.0.0.1/postgres -e YUCCA_DISABLE_AUTH=true "$DEVICE_TEST_IMAGE")
containers+=("$cluster")
export DEVICE_TEST_CLUSTER="http://$(docker port "$pg" 22676/tcp)"
for attempt in {1..60}; do
  if curl --silent --fail --max-time 3 "$DEVICE_TEST_CLUSTER/" >/dev/null; then break; fi
  if [[ $attempt == 60 ]]; then echo "Standalone failed to start with PostgreSQL" >&2; exit 1; fi
  sleep 1
done

for browser in chromium firefox; do
  if [[ $browser == firefox && -n ${DEVICE_FIREFOX_PATH:-} ]]; then export DEVICE_BROWSER_PATH="$DEVICE_FIREFOX_PATH"; fi
  DEVICE_BROWSER="$browser" node --test packages/device-server/tools/bundled.test.cjs
done
docker exec "$cluster" test ! -e /data/devices
