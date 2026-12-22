import Foundation

public struct DeviceSchedule: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public var name: String
  public var hour: Int
  public var minute: Int
  public var lastAttempt: Date?
  public let repositoryID: String?

  public init(device: ConnectedDevice, hour: Int, minute: Int, lastAttempt: Date? = nil, repositoryID: String? = nil) {
    id = device.id
    name = device.name
    self.hour = hour
    self.minute = minute
    self.lastAttempt = lastAttempt
    self.repositoryID = repositoryID
  }

  public func due(
    at now: Date, calendar: Calendar, devices: [ConnectedDevice], copies: [DeviceCopy], activeRepository: String? = nil
  )
    -> ConnectedDevice?
  {
    guard repositoryID == nil || repositoryID == activeRepository, let device = devices.first(where: { $0.id == id }),
      let start = calendar.date(bySettingHour: hour, minute: minute, second: 0, of: now), start <= now,
      lastAttempt.map({ $0 < start }) ?? true,
      repositoryID != nil
        || !copies.contains(where: {
          $0.device.id.lowercased() == id.lowercased() && $0.created >= start
            && ($0.source == .usb || $0.source == .wifi)
        })
    else { return nil }
    return device
  }
}

public struct DeviceAccountRetry: Sendable {
  private var next = Date.distantPast
  private var delay: TimeInterval = 30
  public init() {}

  public mutating func shouldRefresh(at now: Date, signedIn: Bool, loaded: Bool, busy: Bool) -> Bool {
    guard signedIn, !loaded else {
      self = Self()
      return false
    }
    guard !busy, now >= next else { return false }
    next = now.addingTimeInterval(delay)
    delay = min(300, delay * 2)
    return true
  }
}
