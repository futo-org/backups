import Foundation

public struct NetworkConditions: Equatable, Sendable {
  public var isConnected: Bool
  public var isExpensive: Bool
  public var isConstrained: Bool

  public init(isConnected: Bool = false, isExpensive: Bool = false, isConstrained: Bool = false) {
    self.isConnected = isConnected
    self.isExpensive = isExpensive
    self.isConstrained = isConstrained
  }

  public var isUnrestricted: Bool { isConnected && !isExpensive && !isConstrained }
}

public struct AutomaticSpeedTest: Codable, Equatable, Sendable {
  public static let existingInstallSpread: TimeInterval = 24 * 3600
  public static let newInstallAge: TimeInterval = 3600
  public static let retryDelay: TimeInterval = 3 * 3600

  public var notBefore: Date
  public var finishedAt: Date?

  public init(notBefore: Date, finishedAt: Date? = nil) {
    self.notBefore = notBefore
    self.finishedAt = finishedAt
  }

  public static func first(
    telemetryConsentedAt: Date, now: Date, randomDelay: (Range<TimeInterval>) -> TimeInterval
  ) -> AutomaticSpeedTest {
    let isNewInstall = now.timeIntervalSince(telemetryConsentedAt) < newInstallAge
    return AutomaticSpeedTest(notBefore: isNewInstall ? now : now + randomDelay(0..<existingInstallSpread))
  }

  public func isDue(at now: Date) -> Bool {
    let wait = notBefore.timeIntervalSince(now)
    return finishedAt == nil && (wait <= 0 || wait > Self.existingInstallSpread)
  }
}

extension AppConfig {
  public func allowsAutomaticSpeedTest(on network: NetworkConditions) -> Bool {
    telemetryConsentedAt != nil && throttle.bytesPerSec <= 0 && network.isUnrestricted
  }
}
