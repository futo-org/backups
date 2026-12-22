import Foundation

public struct HTTPRequest: Sendable, Equatable {
  public var method: String
  public var url: URL
  public var headers: [String: String]
  public var body: Data?

  public init(method: String, url: URL, headers: [String: String] = [:], body: Data? = nil) {
    self.method = method
    self.url = url
    self.headers = headers
    self.body = body
  }
}

public struct HTTPResponse: Sendable, Equatable {
  public var status: Int
  public var body: Data

  public init(status: Int, body: Data) {
    self.status = status
    self.body = body
  }
}

public protocol HTTPTransport: Sendable {
  func send(_ request: HTTPRequest) async throws -> HTTPResponse
}

public struct URLSessionTransport: HTTPTransport {
  private let session: URLSession
  private let timeout: TimeInterval
  private let clientHeaders: ClientHeaders?

  public init(session: URLSession = .shared, timeout: TimeInterval = 30, clientHeaders: ClientHeaders? = nil) {
    self.session = session
    self.timeout = timeout
    self.clientHeaders = clientHeaders
  }

  func urlRequest(for request: HTTPRequest) -> URLRequest {
    var urlRequest = URLRequest(url: request.url)
    urlRequest.httpMethod = request.method
    urlRequest.allHTTPHeaderFields = request.headers.merging(clientHeaders?.values ?? [:]) { own, _ in own }
    urlRequest.httpBody = request.body
    urlRequest.timeoutInterval = timeout
    return urlRequest
  }

  public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
    let (body, response) = try await session.data(for: urlRequest(for: request))
    guard let httpResponse = response as? HTTPURLResponse else {
      throw YuccaError.http(status: -1, body: "")
    }
    return HTTPResponse(status: httpResponse.statusCode, body: body)
  }
}

public enum YuccaError: Error, Equatable, Sendable {
  case invalidDiscovery(String)
  case insecureDiscovery(String)
  case unauthorized
  case http(status: Int, body: String)
  case decoding(String)
}

func checkedHTTPResponse(_ response: HTTPResponse) throws -> HTTPResponse {
  if response.status == 401 {
    throw YuccaError.unauthorized
  }
  guard (200..<300).contains(response.status) else {
    let text = String(decoding: response.body, as: UTF8.self)
    throw YuccaError.http(status: response.status, body: String(text.prefix(500)))
  }
  return response
}

extension Date {
  init?(apiTimestamp text: String) {
    guard
      let date = (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        ?? (try? Date(text, strategy: .iso8601))
    else { return nil }
    self = date
  }
}

func decodeJSON<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
  do {
    return try JSONDecoder().decode(type, from: data)
  } catch {
    throw YuccaError.decoding(String(describing: error))
  }
}

func encodeJSON<T: Encodable>(_ value: T) throws -> Data {
  do {
    return try JSONEncoder().encode(value)
  } catch {
    throw YuccaError.decoding(String(describing: error))
  }
}
