import Foundation

public struct SpeedTestFailure: Error, Equatable, Sendable {
  public enum Reason: String, Sendable, CaseIterable {
    case alreadyQueued = "already_queued"
    case cooldown
    case queueFull = "queue_full"
    case notNeeded = "not_needed"
    case unavailable
    case notAllowed = "not_allowed"
    case expired
    case network
    case updateNeeded
    case couldNotStart
    case stopped
    case backupStarted
    case restoreStarted
    case slept
  }

  public var reason: Reason
  public var retryAfterSeconds: Int?

  public init(_ reason: Reason, retryAfterSeconds: Int? = nil) {
    self.reason = reason
    self.retryAfterSeconds = retryAfterSeconds
  }

  init(_ error: any Error) {
    if let failure = error as? SpeedTestFailure {
      self = failure
    } else {
      self.init(ConnectionFailure(error: error) == nil ? .stopped : .network)
    }
  }

  public var message: String {
    switch reason {
    case .alreadyQueued: "A speed test is already running for your account. Wait for it to finish, then try again."
    case .cooldown: cooldownMessage
    case .queueFull: "Too many people are waiting to test their speed. Try again later."
    case .notNeeded: "This Mac already has a speed test result."
    case .unavailable: "Speed tests are not available now. Try again later."
    case .notAllowed: "Your account cannot run speed tests."
    case .expired: "The test ended before it was complete. Try again."
    case .network:
      "The connection to FUTO Backups was lost. Make sure that this Mac is connected to the internet, then try again."
    case .updateNeeded:
      "This version of FUTO Backups cannot test your connection speed. Install the latest version, then try again."
    case .couldNotStart: "The backup helper could not start. Try again, or reinstall FUTO Backups."
    case .stopped: "The test stopped because of a problem. Try again, or contact FUTO support if it keeps happening."
    case .backupStarted: "The test stopped because a backup started. Try again when the backup finishes."
    case .restoreStarted: "The test stopped because a restore started. Try again when the restore finishes."
    case .slept: "The test stopped because this Mac went to sleep. Try again."
    }
  }

  private var cooldownMessage: String {
    guard let retryAfterSeconds else {
      return "You reached the limit for speed tests in one day. Try again tomorrow."
    }
    return "You tested your speed a moment ago. Try again in \(SpeedTestText.duration(seconds: retryAfterSeconds))."
  }
}

public enum SpeedTestConflict: Equatable, Sendable {
  case backup
  case restore

  public init?(_ activity: ActivityPhase?) {
    switch activity {
    case .preparing, .backingUp, .finishing, .pruning: self = .backup
    case .restoring: self = .restore
    case .changingRecoveryKey, nil: return nil
    }
  }

  public var explanation: String {
    switch self {
    case .backup: "A backup is running. You can test your connection speed when it finishes."
    case .restore: "A restore is running. You can test your connection speed when it finishes."
    }
  }

  var interruption: SpeedTestFailure.Reason {
    switch self {
    case .backup: .backupStarted
    case .restore: .restoreStarted
    }
  }
}
