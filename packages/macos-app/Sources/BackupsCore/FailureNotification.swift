import Foundation

public enum BackupFailureReason: Equatable, Sendable {
  case unreachable
  case signedOut
  case missingRecoveryKey
  case other

  private static let unreachableURLErrorCodes: Set<Int> = [
    NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost,
    NSURLErrorDNSLookupFailed, NSURLErrorNotConnectedToInternet, NSURLErrorInternationalRoamingOff,
    NSURLErrorDataNotAllowed, NSURLErrorSecureConnectionFailed,
  ]

  private static let unreachableResticPhrases = [
    "dial tcp", "no such host", "connection refused", "network is unreachable", "i/o timeout",
    "tls handshake timeout", "connection reset by peer", "no route to host",
  ]

  private static let rejectedCredentialsPhrase = "unexpected HTTP response (401)"

  public init(error: any Error) {
    switch error {
    case EngineError.notLoggedIn, YuccaError.unauthorized:
      self = .signedOut
    case EngineError.missingMasterKey:
      self = .missingRecoveryKey
    case let urlError as URLError where Self.unreachableURLErrorCodes.contains(urlError.errorCode):
      self = .unreachable
    case EngineError.restic(_, let message):
      self.init(message: message)
    default:
      self.init(message: String(describing: error))
    }
  }

  public init(message: String?) {
    guard let message else {
      self = .other
      return
    }
    if message == ErrorMessage.sessionExpired || message == String(describing: YuccaError.unauthorized)
      || message.contains(Self.rejectedCredentialsPhrase)
    {
      self = .signedOut
      return
    }
    if ConnectionFailure(message: message) != nil {
      self = .unreachable
      return
    }
    if let code = Self.urlErrorCode(in: message), Self.unreachableURLErrorCodes.contains(code) {
      self = .unreachable
      return
    }
    let lowered = message.lowercased()
    self = Self.unreachableResticPhrases.contains(where: lowered.contains) ? .unreachable : .other
  }

  private static func urlErrorCode(in message: String) -> Int? {
    guard let marker = message.range(of: "NSURLErrorDomain Code=") else { return nil }
    return Int(message[marker.upperBound...].prefix { $0 == "-" || $0.isNumber })
  }
}

public enum BackupRunOutcome: Equatable, Sendable {
  case succeeded
  case failed(BackupFailureReason)
  case stopped

  public init(record: RunRecord) {
    switch record.status {
    case .complete, .warn: self = .succeeded
    case .failed: self = .failed(BackupFailureReason(message: record.message))
    case .incomplete, .cancelled, .skipped: self = .stopped
    }
  }

  public init(error: any Error) {
    switch error {
    case is CancellationError: self = .stopped
    case let urlError as URLError where urlError.code == .cancelled: self = .stopped
    default: self = .failed(BackupFailureReason(error: error))
    }
  }
}

public enum FailureNoticeStep: Equatable, Sendable {
  case nothing
  case post(BackupFailureReason)
  case endStreak

  public static func after(
    _ outcome: BackupRunOutcome, scheduled: Bool, notifies: Bool, streakNotified: Bool, noticePending: Bool
  ) -> Self {
    switch outcome {
    case .succeeded where streakNotified || noticePending:
      return .endStreak
    case .failed(let reason) where scheduled && notifies && !streakNotified && !noticePending:
      return .post(reason)
    case .succeeded, .failed, .stopped:
      return .nothing
    }
  }
}

public enum NotificationAuthorization: Equatable, Sendable {
  case notDetermined
  case denied
  case authorized
}

public struct FailureNotificationToggle: Equatable, Sendable {
  public var isOn: Bool
  public var showsDeniedNote: Bool

  public init(enabled: Bool, authorization: NotificationAuthorization?, isRequesting: Bool = false) {
    isOn = enabled && (authorization == .authorized || isRequesting)
    showsDeniedNote = authorization == .denied
  }
}

public struct FailureNotice: Equatable, Sendable {
  public var title: String
  public var body: String

  public init(title: String, body: String) {
    self.title = title
    self.body = body
  }

  public static let title = "Backup did not finish"

  public init(
    reason: BackupFailureReason, server: String, retryAt: Date?, now: Date, calendar: Calendar, locale: Locale
  ) {
    let retry = retryAt.flatMap { Self.retrySentence(at: $0, now: now, calendar: calendar, locale: locale) }
    let body: String
    switch reason {
    case .unreachable:
      body = ["FUTO Backups could not connect to \(server).", retry].compactMap { $0 }.joined(separator: " ")
    case .signedOut:
      body = "FUTO Backups signed you out. To keep backing up this Mac, sign in again."
    case .missingRecoveryKey:
      body = "This Mac's recovery key is missing. To keep backing up this Mac, enter the key again."
    case .other:
      body = ["The backup stopped because of an error.", retry].compactMap { $0 }.joined(separator: " ")
    }
    self.init(title: Self.title, body: body)
  }

  private static func retrySentence(at date: Date, now: Date, calendar: Calendar, locale: Locale) -> String? {
    guard date > now else { return "It will try again soon." }
    let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    let time = date.formatted(style.hour().minute())
    if calendar.isDate(date, inSameDayAs: now) {
      return "It will try again at \(time)."
    }
    guard let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) else { return nil }
    if calendar.isDate(date, inSameDayAs: tomorrow) {
      return "It will try again tomorrow at \(time)."
    }
    return "It will try again on \(date.formatted(style.weekday(.wide))) at \(time)."
  }
}

extension AppConfig {
  public var serverName: String { serverName(for: .futo) }

  public func serverName(for destination: Destination) -> String {
    switch destination {
    case .futo: serverURL == Self.productionServerURL ? "FUTO Cloud" : serverDisplayName
    case .s3: displayName(for: .s3)
    }
  }

  public var notifiesOnFailure: Bool { failureNotificationsEnabled == true }

  public var shouldRequestNotificationPermission: Bool {
    notifiesOnFailure && notificationPermissionRequestedAt == nil && schedule != .manual
  }

  public func showsFailureNotificationHint(_ toggle: FailureNotificationToggle) -> Bool {
    schedule != .manual && !toggle.isOn && notificationPermissionRequestedAt == nil
      && failureNotificationHintDismissedAt == nil
  }
}
