import BackupsCore
import Foundation
import Testing

actor StubTransport: HTTPTransport {
  private var responses: [HTTPResponse]
  private(set) var requests: [HTTPRequest] = []

  init(responses: [HTTPResponse] = []) {
    self.responses = responses
  }

  func send(_ request: HTTPRequest) throws -> HTTPResponse {
    requests.append(request)
    guard !responses.isEmpty else {
      throw StubTransportError.responsesExhausted
    }
    return responses.removeFirst()
  }
}

enum StubTransportError: Error {
  case responsesExhausted
}

func jsonResponse(status: Int = 200, _ json: String) -> HTTPResponse {
  HTTPResponse(status: status, body: Data(json.utf8))
}

private let apiRoot = URL(string: "https://server.example/api")!

private enum BodyValue: Decodable, Equatable {
  case bool(Bool)
  case int(Int)
  case string(String)

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Int.self) {
      self = .int(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "unsupported JSON body value")
    }
  }
}

private func singleRequest(_ transport: StubTransport) async throws -> HTTPRequest {
  let requests = await transport.requests
  #expect(requests.count == 1)
  return try #require(requests.first)
}

private func expectBody(_ request: HTTPRequest, _ expected: [String: BodyValue]) throws {
  let data = try #require(request.body)
  let decoded = try JSONDecoder().decode([String: BodyValue].self, from: data)
  #expect(decoded == expected)
}

private func makeClient(_ responses: [HTTPResponse], accessToken: String? = "tok-1") -> (YuccaClient, StubTransport) {
  let transport = StubTransport(responses: responses)
  return (YuccaClient(apiRoot: apiRoot, transport: transport, accessToken: accessToken), transport)
}

private func pollDeviceToken(_ json: String) async throws -> DevicePollResult {
  let (client, _) = makeClient([jsonResponse(json)])
  return try await client.pollDeviceToken(deviceCode: "dc", connectionType: "macos", connectionName: "Mac")
}

@Test func startDeviceAuthorizationRequestAndDecode() async throws {
  let authorizationResponse = """
    {
      "deviceCode": "dc-1",
      "userCode": "AB-CD",
      "verificationUri": "https://server.example/activate",
      "verificationUriComplete": "https://server.example/activate?uc=AB-CD",
      "expiresIn": 600,
      "interval": 5
    }
    """
  let (client, transport) = makeClient([jsonResponse(status: 201, authorizationResponse)])
  let authorization = try await client.startDeviceAuthorization()
  #expect(
    authorization
      == DeviceAuthorization(
        deviceCode: "dc-1",
        userCode: "AB-CD",
        verificationUri: "https://server.example/activate",
        verificationUriComplete: "https://server.example/activate?uc=AB-CD",
        expiresIn: 600,
        interval: 5
      ))
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/auth/oidc/device/authorize"))
  #expect(request.headers.isEmpty)
  #expect(request.body == nil)
}

@Test func startDeviceAuthorizationAcceptsMissingOptionalFields() async throws {
  let (client, _) = makeClient([
    jsonResponse(status: 201, #"{"deviceCode":"dc","userCode":"UC","verificationUri":"https://v","expiresIn":300}"#)
  ])
  let authorization = try await client.startDeviceAuthorization()
  #expect(
    authorization
      == DeviceAuthorization(
        deviceCode: "dc", userCode: "UC", verificationUri: "https://v", expiresIn: 300))
}

@Test func pollDeviceTokenRequest() async throws {
  let (client, transport) = makeClient([jsonResponse(#"{"status":"PENDING"}"#)])
  let result = try await client.pollDeviceToken(
    deviceCode: "dc-1", connectionType: "macos", connectionName: "Alice's Mac")
  #expect(result == .pending)
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/auth/oidc/device/token"))
  #expect(request.headers == ["Content-Type": "application/json"])
  try expectBody(
    request,
    [
      "deviceCode": .string("dc-1"),
      "connectionType": .string("macos"),
      "connectionName": .string("Alice's Mac"),
    ])
}

private let pollCases: [(json: String, expected: DevicePollResult)] = [
  (json: #"{"status":"PENDING"}"#, expected: .pending),
  (json: #"{"status":"SLOW_DOWN"}"#, expected: .slowDown),
  (json: #"{"status":"SUCCESS","accessToken":"tok-9","userId":"u1"}"#, expected: .success(accessToken: "tok-9")),
  (json: #"{"status":"FAILURE"}"#, expected: .failure(reason: "UNKNOWN")),
  (json: #"{"status":"FAILURE","reason":"ACCESS_DENIED"}"#, expected: .failure(reason: "ACCESS_DENIED")),
]

@Test(arguments: pollCases)
func pollDeviceTokenMapsStatus(json: String, expected: DevicePollResult) async throws {
  let result = try await pollDeviceToken(json)
  #expect(result == expected, "response: \(json)")
}

private let pollDecodingFailures: [String] = [
  #"{"status":"SUCCESS"}"#,
  #"{"status":"WHAT"}"#,
  "{}",
]

@Test(arguments: pollDecodingFailures)
func pollDeviceTokenDecodingFailures(json: String) async throws {
  await #expect(throws: YuccaError.self) {
    _ = try await pollDeviceToken(json)
  }
  do {
    _ = try await pollDeviceToken(json)
    Issue.record("expected a decoding error")
  } catch let error as YuccaError {
    switch error {
    case .decoding: break
    default: Issue.record("expected decoding error, got \(error)")
    }
  }
}

@Test(arguments: BackupStatus.allCases)
func submitBackupEndSendsStatusRawValue(status: BackupStatus) async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  try await client.submitBackupEnd(repositoryId: "repo-7", status: status, durationMs: 1234)
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/metrics/submit/repo-7/backup/end"))
  try expectBody(request, ["status": .string(status.rawValue), "durationMs": .int(1234)])
}

@Test func meRequestWithCookie() async throws {
  let (client, transport) = makeClient([
    jsonResponse(
      #"{"id":"user-1","name":"Alice","email":"alice@example.com","sessionId":"s1","connectionId":null,"features":{}}"#)
  ])
  let auth = try await client.me()
  #expect(auth == AuthInfo(id: "user-1", name: "Alice", email: "alice@example.com", features: [:]))
  let request = try await singleRequest(transport)
  #expect(request.method == "GET")
  #expect(request.url == URL(string: "https://server.example/api/auth"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1"])
}

@Test func meDecodesConnectionIdAndOmitsCookieWithoutToken() async throws {
  let (client, transport) = makeClient(
    [jsonResponse(#"{"id":"u","name":"N","email":"e","connectionId":"conn-1"}"#)], accessToken: nil)
  let auth = try await client.me()
  #expect(auth == AuthInfo(id: "u", name: "N", email: "e", connectionId: "conn-1"))
  let request = try await singleRequest(transport)
  #expect(request.headers.isEmpty)
}

@Test func logoutRequest() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  try await client.logout()
  let request = try await singleRequest(transport)
  #expect(request.method == "GET")
  #expect(request.url == URL(string: "https://server.example/api/auth/logout"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1"])
  #expect(request.body == nil)
}

@Test func listRepositoriesRequestAndDecode() async throws {
  let body = """
    {
      "repositories": [
        {"id": "r1", "name": "main", "worm": true, "connectionId": "c1",
         "metrics": {"sizeBytes": 1099511627776, "lastBackup": "2026-01-02T03:04:05Z"}},
        {"id": "r2", "name": "aux", "worm": false, "connectionId": null}
      ]
    }
    """
  let (client, transport) = makeClient([jsonResponse(body)])
  let repositories = try await client.listRepositories()
  #expect(
    repositories
      == [
        RemoteRepository(
          id: "r1", name: "main", worm: true, connectionId: "c1", sizeBytes: 1_099_511_627_776,
          lastBackup: "2026-01-02T03:04:05Z"),
        RemoteRepository(id: "r2", name: "aux", worm: false),
      ])
  let request = try await singleRequest(transport)
  #expect(request.method == "GET")
  #expect(request.url == URL(string: "https://server.example/api/repository"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1"])
}

@Test func createRepositoryRequestAndDecode() async throws {
  let (client, transport) = makeClient([
    jsonResponse(status: 201, #"{"repository":{"id":"r9","name":"new-repo","worm":false,"connectionId":"conn-3"}}"#)
  ])
  let repository = try await client.createRepository(name: "new-repo")
  #expect(repository == RemoteRepository(id: "r9", name: "new-repo", worm: false, connectionId: "conn-3"))
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/repository"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1", "Content-Type": "application/json"])
  try expectBody(request, ["name": .string("new-repo"), "worm": .bool(false)])
}

@Test func createTicketRequestAndDecode() async throws {
  let (client, transport) = makeClient([
    jsonResponse(status: 201, #"{"redirectTo":"https://idp.example/authorize?state=s1&prompt=login"}"#)
  ])
  let url = try await client.createTicket(action: .deleteRepository, repositoryId: "repo-7")
  #expect(url == URL(string: "https://idp.example/authorize?state=s1&prompt=login"))
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/auth/ticket"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1", "Content-Type": "application/json"])
  try expectBody(request, ["action": .string("repository.delete"), "repositoryId": .string("repo-7")])
}

private let invalidTicketRedirects: [String] = [
  #"{}"#,
  #"{"redirectTo":"not a url"}"#,
  #"{"redirectTo":"file:///etc/passwd"}"#,
]

@Test(arguments: invalidTicketRedirects)
func createTicketRejectsNonWebRedirects(json: String) async throws {
  let (client, _) = makeClient([jsonResponse(status: 201, json)])
  await #expect(throws: YuccaError.self) {
    _ = try await client.createTicket(action: .deleteRepository, repositoryId: "repo-7")
  }
}

@Test func deleteConnectionRequest() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  try await client.deleteConnection(id: "conn-3")
  let request = try await singleRequest(transport)
  #expect(request.method == "DELETE")
  #expect(request.url == URL(string: "https://server.example/api/connections/conn-3"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1"])
  #expect(request.body == nil)
}

@Test func deleteConnectionStillOwningRepositoriesMapsToHttpError() async throws {
  let body = #"{"message":"Connection still owns repositories; adopt or delete them first","statusCode":400}"#
  let (client, _) = makeClient([jsonResponse(status: 400, body)])
  await #expect(throws: YuccaError.http(status: 400, body: body)) {
    try await client.deleteConnection(id: "conn-3")
  }
}

private let announcementsBody = """
  {"items":[
    {"id":"a1","title":"Outage","body":"Uploads are paused.","severity":"danger","dismissable":false,
     "link":{"label":"Status","url":"https://status.example/"},"expiresAt":"2026-12-31T23:59:59.000Z"},
    {"id":"a2","title":"New","body":"","severity":"sparkly","dismissable":true,"link":null,
     "expiresAt":"2026-12-31T23:59:59.000Z"}
  ]}
  """

@Test func announcementsRequestAndDecodeWhenSignedIn() async throws {
  let (client, transport) = makeClient([jsonResponse(announcementsBody)])
  let announcements = try await client.announcements(for: .macos)
  let expiresAt = Date(timeIntervalSince1970: 1_798_761_599)
  #expect(
    announcements
      == [
        Announcement(
          id: "a1", title: "Outage", body: "Uploads are paused.", severity: .danger, dismissable: false,
          link: AnnouncementLink(label: "Status", url: "https://status.example/"), expiresAt: expiresAt),
        Announcement(id: "a2", title: "New", body: "", severity: .info, dismissable: true, expiresAt: expiresAt),
      ])
  let request = try await singleRequest(transport)
  #expect(request.method == "GET")
  #expect(request.url == URL(string: "https://server.example/api/announcements?app=macos"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1"])
  #expect(request.body == nil)
}

@Test func announcementsOmitCookieWhenSignedOut() async throws {
  let (client, transport) = makeClient([jsonResponse(#"{"items":[]}"#)], accessToken: nil)
  #expect(try await client.announcements(for: .macos).isEmpty)
  let request = try await singleRequest(transport)
  #expect(request.url == URL(string: "https://server.example/api/announcements?app=macos"))
  #expect(request.headers.isEmpty)
}

@Test func announcementsMapBadRequestToHttpError() async throws {
  let body = #"{"message":"Invalid app","statusCode":400}"#
  let (client, _) = makeClient([jsonResponse(status: 400, body)])
  await #expect(throws: YuccaError.http(status: 400, body: body)) {
    _ = try await client.announcements(for: .macos)
  }
}

@Test func submitBackupStartRequest() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  try await client.submitBackupStart(repositoryId: "repo-7")
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/metrics/submit/repo-7/backup/start"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1"])
  #expect(request.body == nil)
}

@Test func submitRepositorySizeRequest() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  try await client.submitRepositorySize(repositoryId: "repo-7", sizeBytes: 987_654_321_000)
  let request = try await singleRequest(transport)
  #expect(request.method == "PATCH")
  #expect(request.url == URL(string: "https://server.example/api/metrics/submit/repo-7/size"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1", "Content-Type": "application/json"])
  try expectBody(request, ["sizeBytes": .int(987_654_321_000)])
}

@Test func remoteRepositoryDecodingWithAndWithoutMetrics() throws {
  let withMetrics =
    #"{"id":"r1","name":"main","worm":true,"connectionId":"c1","metrics":{"sizeBytes":2048,"lastBackup":"2026-01-01T00:00:00Z"},"extra":1}"#
  let decoded = try JSONDecoder().decode(RemoteRepository.self, from: Data(withMetrics.utf8))
  #expect(
    decoded
      == RemoteRepository(
        id: "r1", name: "main", worm: true, connectionId: "c1", sizeBytes: 2048,
        lastBackup: "2026-01-01T00:00:00Z"))
  let withoutMetrics = #"{"id":"r2","name":"aux","worm":false,"connectionId":null}"#
  #expect(
    try JSONDecoder().decode(RemoteRepository.self, from: Data(withoutMetrics.utf8))
      == RemoteRepository(id: "r2", name: "aux", worm: false))
}

@Test func remoteRepositoryDecodesConnectionTypeWhenPresentAndNilWhenAbsent() throws {
  let withType = #"{"id":"r1","name":"main","worm":true,"connectionType":"macos"}"#
  #expect(
    try JSONDecoder().decode(RemoteRepository.self, from: Data(withType.utf8))
      == RemoteRepository(id: "r1", name: "main", worm: true, connectionType: "macos"))
  let withoutType = #"{"id":"r2","name":"aux","worm":false}"#
  #expect(
    try JSONDecoder().decode(RemoteRepository.self, from: Data(withoutType.utf8))
      == RemoteRepository(id: "r2", name: "aux", worm: false))
}

@Test func remoteRepositoryEncodesConnectionTypeOnlyWhenPresent() throws {
  var repository = RemoteRepository(id: "r1", name: "main", worm: false, connectionType: "macos")
  let withType = try #require(String(data: try JSONEncoder().encode(repository), encoding: .utf8))
  #expect(withType.contains(#""connectionType":"macos""#))
  repository.connectionType = nil
  let withoutType = try #require(String(data: try JSONEncoder().encode(repository), encoding: .utf8))
  #expect(!withoutType.contains("connectionType"))
}

@Test func submitStructuredLogRequest() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  let log = StructuredLog(
    summary: "Backup finished",
    data: ["repositoryId": .string("repo-1"), "lastBackupStatus": .string("complete"), "version": .string("caller")],
    version: "0.4.0")
  try await client.submitStructuredLog(log)
  let request = try await singleRequest(transport)
  #expect(request.method == "POST")
  #expect(request.url == URL(string: "https://server.example/api/metrics/submit/log"))
  #expect(request.headers == ["Cookie": "yucca-access-token=tok-1", "Content-Type": "application/json"])
  let body = try #require(request.body)
  let object = try #require(
    JSONSerialization.jsonObject(with: body, options: [.allowFragments]) as? [String: Any])
  #expect(Set(object.keys) == ["summary", "data"])
  #expect(object["summary"] as? String == "Backup finished")
  let data = try #require(object["data"] as? [String: Any])
  #expect(data["repositoryId"] as? String == "repo-1")
  #expect(data["lastBackupStatus"] as? String == "complete")
  #expect(data["version"] as? String == "0.4.0")
  #expect(data["client"] as? String == "macos")
}

@Test func submitStructuredLogOmitsCookieWithoutToken() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")], accessToken: nil)
  try await client.submitStructuredLog(StructuredLog(summary: "x", version: "1"))
  let request = try await singleRequest(transport)
  #expect(request.headers == ["Content-Type": "application/json"])
}

@Test func submitStructuredLogUnauthorized() async throws {
  let (client, _) = makeClient([jsonResponse(status: 401, #"{"error":"nope"}"#)])
  await #expect(throws: YuccaError.unauthorized) {
    try await client.submitStructuredLog(StructuredLog(summary: "x", version: "1"))
  }
}

@Test func unauthorizedMapsToUnauthorized() async throws {
  let (client, _) = makeClient([jsonResponse(status: 401, #"{"error":"nope"}"#)])
  await #expect(throws: YuccaError.unauthorized) {
    _ = try await client.me()
  }
}

@Test func non2xxMapsToHttpErrorWithBody() async throws {
  let (client, _) = makeClient([jsonResponse(status: 500, "boom")])
  await #expect(throws: YuccaError.http(status: 500, body: "boom")) {
    _ = try await client.listRepositories()
  }
}

@Test func httpErrorBodyIsTruncatedTo500Characters() async throws {
  let long = String(repeating: "x", count: 600)
  let (client, _) = makeClient([HTTPResponse(status: 418, body: Data(long.utf8))])
  do {
    _ = try await client.logout()
    Issue.record("expected http error")
  } catch let error as YuccaError {
    switch error {
    case .http(let status, let body):
      #expect(status == 418)
      #expect(body.count == 500)
    default: Issue.record("expected http error, got \(error)")
    }
  }
}

@Test func reportScheduleSendsTheReport() async throws {
  let (client, transport) = makeClient([jsonResponse(status: 204, "")])
  let report = ScheduleReport(
    schedules: [ScheduleReport.Entry(cron: "0 12 * * *", timezone: "Europe/Paris")], paused: false, graceSeconds: 3600)
  try await client.reportSchedule(repositoryId: "repo-7", report: report)
  let request = try await singleRequest(transport)
  #expect(request.method == "PUT")
  #expect(request.url == URL(string: "https://server.example/api/repository/repo-7/schedule"))
  #expect(request.headers["Content-Type"] == "application/json")
  #expect(try JSONDecoder().decode(ScheduleReport.self, from: #require(request.body)) == report)
}

@Test func speedTestResultsKeepTheServersOrder() async throws {
  let newer = sampleSpeedTestJSON.replacingOccurrences(of: "test-1", with: "test-2")
    .replacingOccurrences(of: "2026-12-22", with: "2026-12-23")
  let (client, transport) = makeClient([jsonResponse(#"{"results":[\#(sampleSpeedTestJSON),\#(newer)]}"#)])
  let results = try await client.speedTestResults()
  #expect(results.map(\.id) == ["test-1", "test-2"])
  let request = try await singleRequest(transport)
  #expect(request.method == "GET")
  #expect(request.url == URL(string: "https://server.example/api/speed-tests"))
  #expect(request.headers["Cookie"] == "yucca-access-token=tok-1")
}

@Test(arguments: [
  (#","features":{"speed-test":true,"other":false}"#, true), (#","features":{"speed-test":false}"#, false),
  (#","features":{}"#, false), ("", false),
])
func accountsSayWhetherTheyOfferSpeedTests(features: String, offered: Bool) async throws {
  let (client, _) = makeClient([jsonResponse(#"{"id":"u","name":"n","email":"e@example.com"\#(features)}"#)])
  #expect(try await client.me().offersSpeedTests == offered)
}
