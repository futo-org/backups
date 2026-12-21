import Foundation

public enum StopTrigger: CaseIterable, Sendable {
  case cancel
  case quit
  case signOut
  case sessionEnd
  case discard

  public var grace: Duration {
    switch self {
    case .cancel: .seconds(60)
    case .quit, .signOut: .seconds(30)
    case .sessionEnd: .seconds(20)
    case .discard: .zero
    }
  }

  public var waitLimit: Duration { grace + .seconds(10) }
}

public final class OperationStop: @unchecked Sendable {
  private let lock = NSLock()
  private var deadline: ContinuousClock.Instant?

  public init() {}

  public func request(_ trigger: StopTrigger) {
    let requested = ContinuousClock.now.advanced(by: trigger.grace)
    lock.withLock {
      deadline = min(deadline ?? requested, requested)
    }
  }

  var killDeadline: ContinuousClock.Instant? {
    lock.withLock { deadline }
  }

  @discardableResult
  public static func wait(for work: Task<Void, Never>, upTo limit: Duration) async -> Bool {
    let (outcomes, continuation) = AsyncStream<Bool>.makeStream()
    let finished = Task {
      await work.value
      continuation.yield(true)
    }
    let timer = Task {
      try? await Task.sleep(for: limit)
      continuation.yield(false)
    }
    var outcome = false
    for await first in outcomes {
      outcome = first
      break
    }
    continuation.finish()
    timer.cancel()
    finished.cancel()
    return outcome
  }
}
