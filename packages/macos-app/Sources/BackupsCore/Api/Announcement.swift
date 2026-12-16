import Foundation

public enum AnnouncementApp: String, Sendable {
  case macos
}

public enum AnnouncementSeverity: String, Decodable, Equatable, Sendable, CaseIterable {
  case info
  case success
  case warning
  case danger

  public init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AnnouncementSeverity(rawValue: raw) ?? .info
  }
}

public struct AnnouncementLink: Decodable, Equatable, Sendable {
  public var label: String
  public var url: String

  public init(label: String, url: String) {
    self.label = label
    self.url = url
  }

  public var webURL: URL? {
    guard let url = URL(string: url), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http"
    else { return nil }
    return url
  }
}

public struct Announcement: Decodable, Equatable, Sendable, Identifiable {
  public var id: String
  public var title: String
  public var body: String
  public var severity: AnnouncementSeverity
  public var dismissable: Bool
  public var link: AnnouncementLink?
  public var expiresAt: Date

  public init(
    id: String,
    title: String,
    body: String,
    severity: AnnouncementSeverity = .info,
    dismissable: Bool = true,
    link: AnnouncementLink? = nil,
    expiresAt: Date
  ) {
    self.id = id
    self.title = title
    self.body = body
    self.severity = severity
    self.dismissable = dismissable
    self.link = link
    self.expiresAt = expiresAt
  }

  private enum CodingKeys: String, CodingKey {
    case id, title, body, severity, dismissable, link, expiresAt
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    title = try container.decode(String.self, forKey: .title)
    body = try container.decode(String.self, forKey: .body)
    severity = try container.decodeIfPresent(AnnouncementSeverity.self, forKey: .severity) ?? .info
    dismissable = try container.decode(Bool.self, forKey: .dismissable)
    link = try container.decodeIfPresent(AnnouncementLink.self, forKey: .link)
    let expiresAtText = try container.decode(String.self, forKey: .expiresAt)
    guard let expiresAt = Self.parseTimestamp(expiresAtText) else {
      throw DecodingError.dataCorruptedError(
        forKey: .expiresAt, in: container, debugDescription: "invalid ISO-8601 timestamp: \(expiresAtText)")
    }
    self.expiresAt = expiresAt
  }

  private static func parseTimestamp(_ text: String) -> Date? {
    (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
      ?? (try? Date(text, strategy: .iso8601))
  }
}
