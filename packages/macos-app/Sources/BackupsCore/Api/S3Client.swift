import CryptoKit
import Foundation
import Synchronization

public enum S3Error: Error, Equatable, Sendable {
  case accessDenied
  case bucketNotFound
  case wrongRegion
  case http(status: Int, code: String?)
  case invalidResponse
  case notDeleted(key: String, code: String)
  case certificateNotVerified
}

extension S3Error: LocalizedError {
  public var errorDescription: String? {
    switch self {
    case .accessDenied: "The storage did not accept the access key. Check the access key ID and secret access key."
    case .bucketNotFound: "The bucket does not exist. Check the bucket name."
    case .wrongRegion: "The bucket is in a different region. Check the region."
    case .http(let status, _) where status >= 500 || [408, 429].contains(status):
      "The storage returned an error (HTTP \(status)). Try again later."
    case .http(let status, _): "The storage returned an error (HTTP \(status))."
    case .invalidResponse: "FUTO Backups could not read the response from the storage."
    case .notDeleted(let key, let code) where code.isEmpty: "The storage did not delete \(key)."
    case .notDeleted(let key, let code): "The storage did not delete \(key) (\(code))."
    case .certificateNotVerified:
      "The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate."
    }
  }
}

public struct S3ListPage: Equatable, Sendable {
  public var keys: [String]
  public var commonPrefixes: [String]
  public var isTruncated: Bool

  public init(keys: [String] = [], commonPrefixes: [String] = [], isTruncated: Bool = false) {
    self.keys = keys
    self.commonPrefixes = commonPrefixes
    self.isTruncated = isTruncated
  }

  func nextStartAfter(delimiter: String?) -> String? {
    guard isTruncated, let last = (keys + commonPrefixes).max(by: { $0.utf8.lexicographicallyPrecedes($1.utf8) })
    else { return nil }
    guard let delimiter, last.hasSuffix(delimiter), let scalar = delimiter.unicodeScalars.first,
      let successor = Unicode.Scalar(scalar.value + 1)
    else { return last }
    return String(last.dropLast(delimiter.count)) + String(successor)
  }

  func within(_ prefix: String) -> S3ListPage {
    S3ListPage(
      keys: keys.filter { $0.utf8.starts(with: prefix.utf8) },
      commonPrefixes: commonPrefixes.filter { $0.utf8.starts(with: prefix.utf8) && $0 != prefix },
      isTruncated: isTruncated)
  }
}

public struct S3Client: Sendable {
  static let deleteBatchSize = 1000

  public static func liveTransport(for storage: S3Storage) -> URLSessionTransport {
    URLSessionTransport(
      session: storage.insecureTls ? S3UnverifiedTrust.session(for: storage.endpoint) : .shared,
      cachePolicy: .reloadIgnoringLocalCacheData)
  }

  public let storage: S3Storage
  private let credentials: S3Credentials
  private let transport: any HTTPTransport
  private let now: @Sendable () -> Date
  private let pageSize: Int?

  public init(
    storage: S3Storage, secretAccessKey: String, transport: any HTTPTransport,
    now: @escaping @Sendable () -> Date = { Date() }, pageSize: Int? = nil
  ) {
    self.storage = storage
    self.credentials = S3Credentials(accessKeyId: storage.accessKeyId, secretAccessKey: secretAccessKey)
    self.transport = transport
    self.now = now
    self.pageSize = pageSize
  }

  public func checkAccess() async throws {
    _ = try await listPage(prefix: storage.listPrefix, delimiter: nil, maxKeys: 1, startAfter: nil)
  }

  public func commonPrefixes(under prefix: String) async throws -> [String] {
    var prefixes: [String] = []
    try await forEachPage(prefix: prefix, delimiter: "/") { prefixes += $0.commonPrefixes }
    return prefixes
  }

  public func object(_ key: String) async throws -> Data? {
    let response = try await send(method: "GET", path: objectPath(key))
    if response.status == 404, Self.errorCode(in: response.body) != "NoSuchBucket" {
      return nil
    }
    return try Self.checked(response).body
  }

  public func putObject(_ key: String, data: Data, contentType: String) async throws {
    _ = try Self.checked(
      try await send(method: "PUT", path: objectPath(key), headers: ["content-type": contentType], body: data))
  }

  public func deleteObjects(under prefix: String) async throws {
    var previous: [String] = []
    while true {
      let deleted = try await deletePass(under: prefix)
      guard let first = deleted.first else { return }
      guard deleted != previous else { throw S3Error.notDeleted(key: first, code: "") }
      previous = deleted
    }
  }

  private func deletePass(under prefix: String) async throws -> [String] {
    var deleted: [String] = []
    var startAfter: String?
    while true {
      try Task.checkCancellation()
      let page = try await listPage(prefix: prefix, delimiter: nil, maxKeys: pageSize, startAfter: startAfter)
      let keys = page.within(prefix).keys
      for start in stride(from: 0, to: keys.count, by: Self.deleteBatchSize) {
        try await deleteObjects(Array(keys[start..<min(start + Self.deleteBatchSize, keys.count)]))
      }
      deleted += keys
      guard let next = page.nextStartAfter(delimiter: nil), next != startAfter else { return deleted }
      startAfter = next
    }
  }

  func deleteObjects(_ keys: [String]) async throws {
    guard !keys.isEmpty else { return }
    let objects = keys.map { "<Object><Key>\(Self.escapeXML($0))</Key></Object>" }.joined()
    let body = Data(
      "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Delete><Quiet>true</Quiet>\(objects)</Delete>".utf8)
    let response = try Self.checked(
      try await send(
        method: "POST", path: bucketPath, query: [("delete", "")],
        headers: [
          "content-type": "application/xml",
          "content-md5": Data(Insecure.MD5.hash(data: body)).base64EncodedString(),
        ],
        body: body))
    let values = try S3XMLReader.values(in: response.body)
    let failedKeys = values.filter { $0.path == "DeleteResult/Error/Key" }.map(\.text)
    let failedCodes = values.filter { $0.path == "DeleteResult/Error/Code" }.map(\.text)
    if let key = failedKeys.first {
      throw S3Error.notDeleted(key: key, code: failedCodes.first ?? "")
    }
  }

  func listPage(prefix: String, delimiter: String?, maxKeys: Int?, startAfter: String?) async throws -> S3ListPage {
    var query = [("list-type", "2"), ("prefix", prefix)]
    if let delimiter {
      query.append(("delimiter", delimiter))
    }
    if let maxKeys {
      query.append(("max-keys", String(maxKeys)))
    }
    if let startAfter {
      query.append(("start-after", startAfter))
    }
    let response = try Self.checked(try await send(method: "GET", path: bucketPath, query: query))
    return try Self.parseListPage(response.body)
  }

  static func parseListPage(_ data: Data) throws -> S3ListPage {
    let values = try S3XMLReader.values(in: data)
    var page = S3ListPage()
    for value in values {
      switch value.path {
      case "ListBucketResult/Contents/Key": page.keys.append(value.text)
      case "ListBucketResult/CommonPrefixes/Prefix": page.commonPrefixes.append(value.text)
      case "ListBucketResult/IsTruncated":
        page.isTruncated = value.text.trimmingCharacters(in: .whitespaces) == "true"
      default: break
      }
    }
    guard values.first?.path.hasPrefix("ListBucketResult") == true else { throw S3Error.invalidResponse }
    return page
  }

  private func forEachPage(prefix: String, delimiter: String?, _ body: (S3ListPage) -> Void) async throws {
    var startAfter: String?
    while true {
      try Task.checkCancellation()
      let page = try await listPage(prefix: prefix, delimiter: delimiter, maxKeys: pageSize, startAfter: startAfter)
      body(page.within(prefix))
      guard let next = page.nextStartAfter(delimiter: delimiter), next != startAfter else { return }
      startAfter = next
    }
  }

  private var bucketPath: String { "/" + S3Signer.encode(storage.bucket) }

  private func objectPath(_ key: String) -> String { bucketPath + "/" + S3Signer.encodePath(key) }

  private func send(
    method: String, path: String, query: [(String, String)] = [], headers: [String: String] = [:],
    body: Data? = nil
  ) async throws -> HTTPResponse {
    let queryText = query.map { "\(S3Signer.encode($0.0))=\(S3Signer.encode($0.1))" }.joined(separator: "&")
    guard let url = URL(string: storage.endpoint.absoluteString + path + (queryText.isEmpty ? "" : "?" + queryText))
    else { throw S3Error.invalidResponse }
    let request = S3Signer.signed(
      HTTPRequest(method: method, url: url, headers: headers, body: body), credentials: credentials,
      region: storage.signingRegion, date: now())
    do {
      return try await transport.send(request)
    } catch  where !storage.insecureTls && Self.isCertificateFailure(error) {
      throw S3Error.certificateNotVerified
    }
  }

  private static let certificateFailures: Set<URLError.Code> = [
    .serverCertificateUntrusted, .serverCertificateHasUnknownRoot, .serverCertificateHasBadDate,
    .serverCertificateNotYetValid, .secureConnectionFailed,
  ]

  static func isCertificateFailure(_ error: any Error) -> Bool {
    urlErrorCode(in: error).map(certificateFailures.contains) == true
  }

  private static let regionErrorCodes: Set<String> = [
    "PermanentRedirect", "AuthorizationHeaderMalformed", "IllegalLocationConstraintException", "InvalidRegionName",
  ]

  static func checked(_ response: HTTPResponse) throws -> HTTPResponse {
    guard !(200..<300).contains(response.status) else { return response }
    let code = errorCode(in: response.body)
    if response.status == 301 || code.map(regionErrorCodes.contains) == true {
      throw S3Error.wrongRegion
    }
    switch response.status {
    case 401, 403: throw S3Error.accessDenied
    case 404 where code == nil || code == "NoSuchBucket": throw S3Error.bucketNotFound
    default: throw S3Error.http(status: response.status, code: code)
    }
  }

  static func errorCode(in body: Data) -> String? {
    guard !body.isEmpty, let values = try? S3XMLReader.values(in: body) else { return nil }
    return values.first { $0.path == "Error/Code" }?.text
  }

  static func escapeXML(_ text: String) -> String {
    var escaped = ""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "&": escaped += "&amp;"
      case "<": escaped += "&lt;"
      case ">": escaped += "&gt;"
      case "\"": escaped += "&quot;"
      case "'": escaped += "&apos;"
      case "\r", "\n", "\t": escaped += "&#\(scalar.value);"
      default: escaped.unicodeScalars.append(scalar)
      }
    }
    return escaped
  }
}

final class S3UnverifiedTrust: NSObject, URLSessionDelegate, Sendable {
  private static let sessions = Mutex<[String: URLSession]>([:])

  let host: String
  let port: Int

  init(endpoint: URL) {
    host = endpoint.host()?.lowercased() ?? ""
    port = endpoint.port ?? 443
  }

  static func session(for endpoint: URL) -> URLSession {
    let trust = S3UnverifiedTrust(endpoint: endpoint)
    return sessions.withLock { sessions in
      let key = "\(trust.host):\(trust.port)"
      if let session = sessions[key] {
        return session
      }
      let session = URLSession(configuration: .ephemeral, delegate: trust, delegateQueue: nil)
      sessions[key] = session
      return session
    }
  }

  func trusts(_ space: URLProtectionSpace) -> Bool {
    space.authenticationMethod == NSURLAuthenticationMethodServerTrust && space.host.lowercased() == host
      && space.port == port
  }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async
    -> (URLSession.AuthChallengeDisposition, URLCredential?)
  {
    guard trusts(challenge.protectionSpace), let trust = challenge.protectionSpace.serverTrust else {
      return (.performDefaultHandling, nil)
    }
    return (.useCredential, URLCredential(trust: trust))
  }
}

struct S3XMLValue: Equatable {
  var path: String
  var text: String
}

final class S3XMLReader: NSObject, XMLParserDelegate {
  private var path: [String] = []
  private var text = ""
  private var values: [S3XMLValue] = []

  static func values(in data: Data) throws -> [S3XMLValue] {
    let reader = S3XMLReader()
    let parser = XMLParser(data: data)
    parser.delegate = reader
    guard parser.parse() else { throw S3Error.invalidResponse }
    return reader.values
  }

  func parser(
    _ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName: String?,
    attributes: [String: String] = [:]
  ) {
    path.append(elementName)
    text = ""
  }

  func parser(_ parser: XMLParser, foundCharacters string: String) {
    text += string
  }

  func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName: String?) {
    values.append(S3XMLValue(path: path.joined(separator: "/"), text: text))
    path.removeLast()
    text = ""
  }
}
