import Foundation
import Testing

@testable import BackupsCore

private let request = HTTPRequest(
  method: "GET", url: URL(string: "https://server.example/api/auth")!,
  headers: ["Authorization": "Bearer token", "x-host-app": "own"])

@Test func requestsCarryTheClientHeadersWithoutReplacingTheirOwn() {
  let transport = URLSessionTransport(timeout: 8, clientHeaders: ClientHeaders(appVersion: "1.2.3"))
  let urlRequest = transport.urlRequest(for: request)
  #expect(urlRequest.value(forHTTPHeaderField: "Authorization") == "Bearer token")
  #expect(urlRequest.value(forHTTPHeaderField: "x-host-app") == "own")
  #expect(urlRequest.value(forHTTPHeaderField: "x-host-version") == "1.2.3")
  #expect(urlRequest.timeoutInterval == 8)
}

@Test func transportsWithoutClientHeadersSendNone() {
  let urlRequest = URLSessionTransport().urlRequest(for: request)
  #expect(urlRequest.value(forHTTPHeaderField: "x-host-version") == nil)
}
