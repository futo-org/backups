import Foundation
import Observation

public enum SpeedTestState: Equatable, Sendable {
  case idle
  case starting
  case waiting(SpeedTestDirection, position: Int?, estimatedWaitSeconds: Int?)
  case running(SpeedTestDirection, SpeedTestReading)
  case cancelling
  case failed(SpeedTestFailure)

  public var isActive: Bool {
    switch self {
    case .idle, .failed: false
    case .starting, .waiting, .running, .cancelling: true
    }
  }
}

@MainActor
public protocol SpeedTestHost: AnyObject {
  var config: AppConfig { get }
  var account: AuthInfo? { get }
  var allowsSpeedTests: Bool { get }
  var speedTestConflict: SpeedTestConflict? { get }
  var networkConditions: NetworkConditions { get }
  func updateConfig(_ change: (inout AppConfig) -> Void)
  func speedTestRequest(_ trigger: SpeedTestTrigger) async throws -> SpeedTestRequest
  func savedSpeedTests() async throws -> [SpeedTestResult]
  func refreshAccountFeatures(inBackground: Bool) async
}

@MainActor
@Observable
public final class SpeedTests {
  static let accountRetryInterval: TimeInterval = 5 * 60
  static let featureRefreshInterval: TimeInterval = 6 * 3600
  static let stoppedTestHoldsItsPlace: TimeInterval = 20
  private static let askAgainAfterSeconds = 5

  private struct Run {
    let id: UUID
    let trigger: SpeedTestTrigger
    let task: Task<Void, Never>
  }

  @ObservationIgnored public weak var host: (any SpeedTestHost)?
  public private(set) var state = SpeedTestState.idle
  public private(set) var measuredUpload: SpeedTestMeasurement?
  public private(set) var latest: SpeedTestResult?
  @ObservationIgnored private let runner: (any SpeedTestRunning)?
  @ObservationIgnored private let now: () -> Date
  @ObservationIgnored private let randomDelay: (Range<TimeInterval>) -> TimeInterval
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
  @ObservationIgnored private var run: Run?
  @ObservationIgnored private var stoppedAt: Date?
  @ObservationIgnored private var featuresRequestedAt: Date?

  public init(
    runner: (any SpeedTestRunning)?, now: @escaping () -> Date = Date.init,
    randomDelay: @escaping (Range<TimeInterval>) -> TimeInterval = { .random(in: $0) },
    sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) {
    self.runner = runner
    self.now = now
    self.randomDelay = randomDelay
    self.sleep = sleep
  }

  public var isOffered: Bool {
    guard runner != nil, let host, host.allowsSpeedTests else { return false }
    return host.account?.offersSpeedTests == true
  }

  public var canStart: Bool { isOffered && host?.speedTestConflict == nil && !state.isActive }

  public var conflictExplanation: String? {
    guard let conflict = host?.speedTestConflict, state != .failed(SpeedTestFailure(conflict.interruption)) else {
      return nil
    }
    return conflict.explanation
  }

  public func start() {
    guard canStart else { return }
    measuredUpload = nil
    state = .starting
    begin(.manual)
  }

  public func cancel() {
    guard state.isActive else { return }
    state = .cancelling
    run?.task.cancel()
  }

  public func interrupt(for conflict: SpeedTestConflict) {
    interrupt(because: conflict.interruption)
  }

  public func interruptForSleep() {
    interrupt(because: .slept)
  }

  @discardableResult
  public func stop() -> Task<Void, Never>? {
    let ending = run?.task
    ending?.cancel()
    run = nil
    state = .idle
    measuredUpload = nil
    return ending
  }

  @discardableResult
  public func forget() -> Task<Void, Never>? {
    latest = nil
    featuresRequestedAt = nil
    return stop()
  }

  public func refresh() async {
    await host?.refreshAccountFeatures(inBackground: false)
    await loadLatest()
  }

  public func image(of result: SpeedTestResult, theme: SpeedTestImageTheme) async throws -> Data {
    guard let runner else { throw SpeedTestImageError.notDrawn }
    return try await runner.image(of: result, theme: theme)
  }

  public func runAutomaticTestWhenDue() {
    guard let host, runner != nil, host.allowsSpeedTests, let consentedAt = host.config.telemetryConsentedAt,
      host.config.automaticSpeedTest?.finishedAt == nil
    else { return }
    let isAllowed = host.speedTestConflict == nil && host.config.allowsAutomaticSpeedTest(on: host.networkConditions)
    if let run {
      if run.trigger == .automatic, !isAllowed { run.task.cancel() }
      return
    }
    guard isOffered else { return refreshFeaturesWhenDue(host) }
    let plan =
      host.config.automaticSpeedTest
      ?? .first(telemetryConsentedAt: consentedAt, now: now(), randomDelay: randomDelay)
    if host.config.automaticSpeedTest == nil {
      host.updateConfig { $0.automaticSpeedTest = plan }
    }
    guard isAllowed, plan.isDue(at: now()) else { return }
    let retryAt = now() + AutomaticSpeedTest.retryDelay
    host.updateConfig { $0.automaticSpeedTest = AutomaticSpeedTest(notBefore: retryAt) }
    begin(.automatic)
  }

  private func interrupt(because reason: SpeedTestFailure.Reason) {
    if state.isActive, state != .cancelling {
      state = .failed(SpeedTestFailure(reason))
    }
    run?.task.cancel()
  }

  private func begin(_ trigger: SpeedTestTrigger) {
    let id = UUID()
    let previous = run?.task
    previous?.cancel()
    let events = AsyncStream<SpeedTestEvent>.makeStream()
    let task = Task {
      await previous?.value
      let showing = Task {
        for await event in events.stream { self.show(event, of: id) }
      }
      let outcome = await self.outcome(of: trigger) { events.continuation.yield($0) }
      if Task.isCancelled { self.stoppedAt = self.now() }
      events.continuation.finish()
      await showing.value
      self.finish(id, outcome)
    }
    run = Run(id: id, trigger: trigger, task: task)
  }

  private func outcome(
    of trigger: SpeedTestTrigger, onEvent: @escaping @Sendable (SpeedTestEvent) -> Void
  ) async -> Result<SpeedTestResult, any Error> {
    do {
      guard let host, let runner else { throw CancellationError() }
      try Task.checkCancellation()
      let request = try await host.speedTestRequest(trigger)
      try Task.checkCancellation()
      return .success(try await runWhenPlaceIsFree(request, on: runner, onEvent: onEvent))
    } catch {
      return .failure(error)
    }
  }

  private func runWhenPlaceIsFree(
    _ request: SpeedTestRequest, on runner: any SpeedTestRunning,
    onEvent: @escaping @Sendable (SpeedTestEvent) -> Void
  ) async throws -> SpeedTestResult {
    while true {
      do {
        return try await runner.run(request, onEvent: onEvent)
      } catch let failure as SpeedTestFailure where failure.reason == .alreadyQueued && stoppedTestMayHoldItsPlace {
        try await sleep(.seconds(failure.retryAfterSeconds ?? Self.askAgainAfterSeconds))
      }
    }
  }

  private var stoppedTestMayHoldItsPlace: Bool {
    stoppedAt.map { now().timeIntervalSince($0) < Self.stoppedTestHoldsItsPlace } ?? false
  }

  private func show(_ event: SpeedTestEvent, of id: UUID) {
    guard let run, run.id == id, run.trigger == .manual, state.isActive, state != .cancelling else { return }
    switch event {
    case .waiting(let direction, let position, let estimatedWaitSeconds):
      state = .waiting(direction, position: position, estimatedWaitSeconds: estimatedWaitSeconds)
    case .running(let direction, let reading):
      state = .running(direction, reading)
    case .measured(.upload, let stage, let maxBitsPerSecond):
      let stages = (measuredUpload?.stages ?? []) + [stage]
      measuredUpload = SpeedTestMeasurement(maxBitsPerSecond: maxBitsPerSecond, stages: stages)
    case .started, .measured(.download, _, _), .finished, .failed:
      break
    }
  }

  private func finish(_ id: UUID, _ outcome: Result<SpeedTestResult, any Error>) {
    guard let ended = run, ended.id == id else { return }
    run = nil
    switch (ended.trigger, outcome) {
    case (_, .success(let result)):
      latest = result
      measuredUpload = nil
      if ended.trigger == .manual { state = .idle }
      markAutomaticTestFinished()
    case (.manual, .failure(let error)):
      endManualTest(with: error)
    case (.automatic, .failure(let error)):
      if (error as? SpeedTestFailure)?.reason == .notNeeded { markAutomaticTestFinished() }
    }
  }

  private func endManualTest(with error: any Error) {
    let failure = SpeedTestFailure(error)
    let savedItsUpload = measuredUpload != nil
    measuredUpload = nil
    if state.isActive {
      state = ErrorMessage.isCancellation(error) ? .idle : .failed(failure)
    }
    Task {
      if failure.reason == .notAllowed { await host?.refreshAccountFeatures(inBackground: false) }
      if savedItsUpload { await loadLatest() }
    }
  }

  private func markAutomaticTestFinished() {
    let finishedAt = now()
    host?.updateConfig {
      guard $0.automaticSpeedTest?.finishedAt == nil else { return }
      $0.automaticSpeedTest = AutomaticSpeedTest(notBefore: finishedAt, finishedAt: finishedAt)
    }
  }

  private func loadLatest() async {
    guard isOffered, let host, let connectionId = host.account?.connectionId else { return }
    let shown = latest
    guard let results = try? await host.savedSpeedTests(), latest == shown,
      host.account?.connectionId == connectionId,
      let newest = results.first(where: { $0.connectionId == connectionId })
    else { return }
    latest = newest
  }

  private func refreshFeaturesWhenDue(_ host: any SpeedTestHost) {
    let interval = host.account == nil ? Self.accountRetryInterval : Self.featureRefreshInterval
    guard let requestedAt = featuresRequestedAt else {
      featuresRequestedAt = now()
      return
    }
    guard host.networkConditions.isConnected, now().timeIntervalSince(requestedAt) >= interval else { return }
    featuresRequestedAt = now()
    Task { await host.refreshAccountFeatures(inBackground: true) }
  }
}
