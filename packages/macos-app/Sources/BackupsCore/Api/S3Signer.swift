import CryptoKit
import Foundation

public struct S3Credentials: Equatable, Sendable {
  public var accessKeyId: String
  public var secretAccessKey: String

  public init(accessKeyId: String, secretAccessKey: String) {
    self.accessKeyId = accessKeyId
    self.secretAccessKey = secretAccessKey
  }
}

enum S3Signer {
  static let algorithm = "AWS4-HMAC-SHA256"
  static let contentHashHeader = "x-amz-content-sha256"
  static let dateHeader = "x-amz-date"

  private static let unreserved = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

  static func encode(_ text: String) -> String {
    text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? text
  }

  static func encodePath(_ key: String) -> String {
    key.split(separator: "/", omittingEmptySubsequences: false).map { encode(String($0)) }.joined(separator: "/")
  }

  static func sha256Hex(_ data: Data) -> String {
    hex(SHA256.hash(data: data))
  }

  static func signed(
    _ request: HTTPRequest, credentials: S3Credentials, region: String, date: Date, service: String = "s3"
  ) -> HTTPRequest {
    var signed = request
    let (day, timestamp) = stamps(date)
    var headers: [String: String] = [:]
    for (name, value) in request.headers {
      headers[name.lowercased()] = value
    }
    let payloadHash = headers[contentHashHeader] ?? sha256Hex(request.body ?? Data())
    headers[contentHashHeader] = payloadHash
    headers[dateHeader] = timestamp
    headers["host"] = hostHeader(request.url)
    let names = headers.keys.sorted()
    let canonicalHeaders = names.map { "\($0):\(normalizedValue(headers[$0] ?? ""))\n" }.joined()
    let signedHeaders = names.joined(separator: ";")
    let canonicalRequest = [
      request.method,
      canonicalPath(request.url),
      canonicalQuery(request.url),
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].joined(separator: "\n")
    let scope = "\(day)/\(region)/\(service)/aws4_request"
    let stringToSign = [algorithm, timestamp, scope, sha256Hex(Data(canonicalRequest.utf8))]
      .joined(separator: "\n")
    var key = SymmetricKey(data: Data("AWS4\(credentials.secretAccessKey)".utf8))
    for part in [day, region, service, "aws4_request"] {
      key = SymmetricKey(data: Data(HMAC<SHA256>.authenticationCode(for: Data(part.utf8), using: key)))
    }
    let signature = hex(HMAC<SHA256>.authenticationCode(for: Data(stringToSign.utf8), using: key))
    signed.headers[contentHashHeader] = payloadHash
    signed.headers[dateHeader] = timestamp
    signed.headers["Authorization"] =
      "\(algorithm) Credential=\(credentials.accessKeyId)/\(scope),SignedHeaders=\(signedHeaders),Signature=\(signature)"
    return signed
  }

  private static func hex(_ bytes: some Sequence<UInt8>) -> String {
    bytes.map { String(format: "%02x", $0) }.joined()
  }

  private static func stamps(_ date: Date) -> (day: String, timestamp: String) {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
    let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    let day = String(format: "%04d%02d%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    return (day, day + String(format: "T%02d%02d%02dZ", parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0))
  }

  private static func hostHeader(_ url: URL) -> String {
    let host = url.host() ?? ""
    return url.port.map { "\(host):\($0)" } ?? host
  }

  private static func normalizedValue(_ value: String) -> String {
    value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }

  private static func canonicalPath(_ url: URL) -> String {
    let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
    return path.isEmpty ? "/" : path
  }

  private static func canonicalQuery(_ url: URL) -> String {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQueryItems ?? []
    let pairs: [(name: String, value: String)] = items.map { item in
      let name = item.name.removingPercentEncoding ?? item.name
      let value = item.value.flatMap { $0.removingPercentEncoding } ?? ""
      return (encode(name), encode(value))
    }
    let sorted = pairs.sorted { $0.name == $1.name ? $0.value < $1.value : $0.name < $1.name }
    return sorted.map { "\($0.name)=\($0.value)" }.joined(separator: "&")
  }
}
