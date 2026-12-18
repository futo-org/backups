import Foundation

@testable import BackupsCore

let testS3Storage = S3Storage(
  endpoint: URL(string: "https://s3.test")!, region: "eu-test-1", bucket: "bucket", prefix: "backups",
  accessKeyId: "AKIDTEST")
let testS3Secret = "s3-secret"

enum FakeS3Error: Error { case badRequest }

final class FakeS3Bucket: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  private let bucket: String
  private var objects: [String: Data]
  private var recorded: [HTTPRequest] = []
  private var scripted: HTTPResponse?
  private let pageSize: Int

  init(bucket: String = "bucket", objects: [String: Data] = [:], pageSize: Int = 1000) {
    self.bucket = bucket
    self.objects = objects
    self.pageSize = pageSize
  }

  var requests: [HTTPRequest] { lock.withLock { recorded } }

  var keys: [String] { lock.withLock { objects.keys.sorted() } }

  func object(_ key: String) -> Data? { lock.withLock { objects[key] } }

  func put(_ key: String, _ text: String) {
    lock.withLock { objects[key] = Data(text.utf8) }
  }

  func respondWith(_ response: HTTPResponse) {
    lock.withLock { scripted = response }
  }

  func send(_ request: HTTPRequest) async throws -> HTTPResponse {
    try lock.withLock {
      recorded.append(request)
      if let scripted {
        return scripted
      }
      guard let components = URLComponents(url: request.url, resolvingAgainstBaseURL: false) else {
        throw FakeS3Error.badRequest
      }
      let bucketPath = "/" + bucket
      let query = Dictionary(
        (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
      if components.percentEncodedPath == bucketPath {
        if request.method == "POST", query["delete"] != nil {
          return delete(request.body ?? Data())
        }
        return list(query)
      }
      let encodedKey = String(components.percentEncodedPath.dropFirst(bucketPath.count + 1))
      guard let key = encodedKey.removingPercentEncoding else {
        throw FakeS3Error.badRequest
      }
      switch request.method {
      case "GET":
        guard let data = objects[key] else {
          return HTTPResponse(status: 404, body: Data("<Error><Code>NoSuchKey</Code></Error>".utf8))
        }
        return HTTPResponse(status: 200, body: data)
      case "PUT":
        objects[key] = request.body ?? Data()
        return HTTPResponse(status: 200, body: Data())
      default:
        return HTTPResponse(status: 405, body: Data())
      }
    }
  }

  private func list(_ query: [String: String]) -> HTTPResponse {
    let prefix = query["prefix"] ?? ""
    let delimiter = query["delimiter"]
    let startAfter = query["start-after"] ?? ""
    var entries: [(name: String, isPrefix: Bool)] = []
    for key in objects.keys.sorted() where key.hasPrefix(prefix) && key > startAfter {
      let rest = key.dropFirst(prefix.count)
      if let delimiter, let range = rest.range(of: delimiter) {
        let common = prefix + rest[..<range.upperBound]
        if entries.last?.name != common {
          entries.append((common, true))
        }
      } else {
        entries.append((key, false))
      }
    }
    let limit = min(pageSize, Int(query["max-keys"] ?? "") ?? 1000)
    let page = entries.prefix(limit)
    var xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListBucketResult><Name>\(bucket)</Name>"
    xml += "<IsTruncated>\(page.count < entries.count)</IsTruncated>"
    for entry in page {
      let name = Self.escapeXML(entry.name)
      xml +=
        entry.isPrefix
        ? "<CommonPrefixes><Prefix>\(name)</Prefix></CommonPrefixes>"
        : "<Contents><Key>\(name)</Key></Contents>"
    }
    xml += "</ListBucketResult>"
    return HTTPResponse(status: 200, body: Data(xml.utf8))
  }

  private static func escapeXML(_ text: String) -> String {
    var escaped = ""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "&": escaped += "&amp;"
      case "<": escaped += "&lt;"
      case ">": escaped += "&gt;"
      case "\r", "\n": escaped += "&#\(scalar.value);"
      default: escaped.unicodeScalars.append(scalar)
      }
    }
    return escaped
  }

  private func delete(_ body: Data) -> HTTPResponse {
    let reader = DeletedKeysReader()
    let parser = XMLParser(data: body)
    parser.delegate = reader
    guard parser.parse() else {
      return HTTPResponse(status: 400, body: Data("<Error><Code>MalformedXML</Code></Error>".utf8))
    }
    for key in reader.keys {
      objects.removeValue(forKey: key)
    }
    return HTTPResponse(status: 200, body: Data("<DeleteResult></DeleteResult>".utf8))
  }
}

private final class DeletedKeysReader: NSObject, XMLParserDelegate {
  private(set) var keys: [String] = []
  private var path: [String] = []
  private var text = ""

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
    if path == ["Delete", "Object", "Key"] {
      keys.append(text)
    }
    path.removeLast()
  }
}
