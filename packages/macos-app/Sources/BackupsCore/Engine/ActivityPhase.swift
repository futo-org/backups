import Foundation

public enum ActivityPhase: Equatable, Sendable {
  case preparing
  case backingUp
  case finishing(FinishingStep)
  case pruning
  case restoring
  case changingRecoveryKey

  public var isCancellable: Bool {
    self != .changingRecoveryKey
  }
}

public enum ActivitySample: Equatable, Sendable {
  case backup(BackupSample)
  case restore(RestoreStep)

  public func startsNewRestorePart(after shown: RestoreStep?) -> Bool {
    guard case .restore(let step) = self else { return false }
    return step.part != shown?.part
  }
}

public struct BackupSample: Equatable, Sendable {
  public var progress: BackupProgress
  public var speed: UploadSpeed?
  public var destinations: [DestinationProgress]

  public init(progress: BackupProgress, speed: UploadSpeed?, destinations: [DestinationProgress] = []) {
    self.progress = progress
    self.speed = speed
    self.destinations = destinations
  }
}

extension EngineActivity {
  public var phase: ActivityPhase {
    switch self {
    case .preparing: return .preparing
    case .backingUp: return .backingUp
    case .finishing(let step): return .finishing(step)
    case .pruning: return .pruning
    case .restoring: return .restoring
    case .changingRecoveryKey: return .changingRecoveryKey
    }
  }

  public var sample: ActivitySample? {
    switch self {
    case .backingUp(let progress, let speed, let destinations):
      return .backup(BackupSample(progress: progress, speed: speed, destinations: destinations))
    case .restoring(let step): return .restore(step)
    default: return nil
    }
  }
}

extension BackupProgress {
  public var wholePercentFraction: Double {
    percentDone.wholePercentFraction
  }
}

extension Double {
  public var wholePercentFraction: Double {
    (self * 100).rounded() / 100
  }
}
