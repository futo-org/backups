import Foundation

public struct AnnouncementBoard: Equatable, Sendable {
  public private(set) var announcements: [Announcement]
  public private(set) var dismissedIds: Set<String>

  public init(announcements: [Announcement] = [], dismissedIds: Set<String> = []) {
    self.announcements = announcements
    self.dismissedIds = dismissedIds
  }

  public func visible(at now: Date) -> [Announcement] {
    announcements.filter { announcement in
      announcement.expiresAt > now && !(announcement.dismissable && dismissedIds.contains(announcement.id))
    }
  }

  public mutating func receive(_ announcements: [Announcement]) {
    self.announcements = announcements
    dismissedIds.formIntersection(announcements.map(\.id))
  }

  public mutating func forgetAnnouncements() {
    announcements = []
  }

  @discardableResult
  public mutating func dismiss(_ id: String) -> Bool {
    guard announcements.contains(where: { $0.id == id && $0.dismissable }) else { return false }
    return dismissedIds.insert(id).inserted
  }
}

public struct AnnouncementDismissalStore {
  public static let standardKey = "dismissedAnnouncementIds"

  private let defaults: UserDefaults
  private let key: String

  public init(defaults: UserDefaults = .standard, key: String = standardKey) {
    self.defaults = defaults
    self.key = key
  }

  public func load() -> Set<String> {
    Set(defaults.stringArray(forKey: key) ?? [])
  }

  public func save(_ ids: Set<String>) {
    if ids.isEmpty {
      defaults.removeObject(forKey: key)
    } else {
      defaults.set(ids.sorted(), forKey: key)
    }
  }
}
