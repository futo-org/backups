import BackupsCore
import Foundation
import Testing

private func decode(_ json: String) throws -> Announcement {
  try JSONDecoder().decode(Announcement.self, from: Data(json.utf8))
}

private func announcementJSON(severity: String = "info", expiresAt: String = "2026-12-31T23:59:59.500Z") -> String {
  """
  {"id":"a1","title":"Maintenance","body":"Line one\\nLine two","severity":"\(severity)","dismissable":true,
   "link":null,"expiresAt":"\(expiresAt)"}
  """
}

@Test func decodesEveryField() throws {
  let json = """
    {"id":"a1","title":"Maintenance","body":"Line one\\nLine two","severity":"warning","dismissable":false,
     "link":{"label":"Status page","url":"https://status.example/"},"expiresAt":"2026-12-31T23:59:59.500Z"}
    """
  #expect(
    try decode(json)
      == Announcement(
        id: "a1", title: "Maintenance", body: "Line one\nLine two", severity: .warning, dismissable: false,
        link: AnnouncementLink(label: "Status page", url: "https://status.example/"),
        expiresAt: Date(timeIntervalSince1970: 1_798_761_599.5)))
}

@Test(arguments: AnnouncementSeverity.allCases)
func decodesKnownSeverities(severity: AnnouncementSeverity) throws {
  #expect(try decode(announcementJSON(severity: severity.rawValue)).severity == severity)
}

@Test(arguments: ["critical", "", "INFO"])
func unknownSeverityFallsBackToInfo(severity: String) throws {
  #expect(try decode(announcementJSON(severity: severity)).severity == .info)
}

@Test func acceptsTimestampsWithoutFractionalSeconds() throws {
  #expect(
    try decode(announcementJSON(expiresAt: "2026-12-31T23:59:59Z")).expiresAt
      == Date(timeIntervalSince1970: 1_798_761_599))
}

@Test func rejectsAnInvalidTimestamp() {
  #expect(throws: DecodingError.self) {
    _ = try decode(announcementJSON(expiresAt: "tomorrow"))
  }
}

private let linkCases: [(url: String, opens: Bool)] = [
  (url: "https://futo.org/news", opens: true),
  (url: "http://futo.org", opens: true),
  (url: "file:///etc/passwd", opens: false),
  (url: "javascript:alert(1)", opens: false),
  (url: "not a url", opens: false),
]

@Test(arguments: linkCases)
func linkOpensOnlyWebURLs(url: String, opens: Bool) {
  #expect((AnnouncementLink(label: "More", url: url).webURL != nil) == opens, "url: \(url)")
}
