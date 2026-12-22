import Foundation
import Testing

@testable import BackupsCore

private let start = Date(timeIntervalSince1970: 1_800_000_000)

@MainActor
private final class World {
  let runner = FakeSpeedTestRunner()
  let host: FakeSpeedTestHost
  var now = start
  private(set) var pauses: [Duration] = []
  private(set) var tests: SpeedTests!

  init(consentedAt: Date? = nil, offersSpeedTests: Bool = true, spread: TimeInterval = 5000) {
    host = FakeSpeedTestHost(telemetryConsentedAt: consentedAt, offersSpeedTests: offersSpeedTests)
    tests = SpeedTests(
      runner: runner, now: { [unowned self] in now }, randomDelay: { _ in spread },
      sleep: { [unowned self] in await pause($0) })
    tests.host = host
  }

  private func pause(_ duration: Duration) {
    pauses.append(duration)
  }

  func wait(until condition: () -> Bool, _ location: SourceLocation = #_sourceLocation) async {
    let deadline = ContinuousClock.now.advanced(by: .seconds(30))
    while !condition(), ContinuousClock.now < deadline {
      await Task.yield()
    }
    #expect(condition(), sourceLocation: location)
  }

  func startManualTest() async {
    tests.start()
    await wait { runner.isRunning }
  }

  func settle() async {
    for _ in 0..<200 {
      await Task.yield()
    }
  }

  func endHeldRun() async {
    let ending = tests.forget()
    runner.end(.failure(CancellationError()))
    await ending?.value
  }
}

@MainActor @Test func aManualTestShowsItsProgressAndResult() async {
  let world = World()
  #expect(world.tests.canStart)
  world.tests.start()
  #expect(world.tests.state == .starting)
  #expect(!world.tests.canStart)
  await world.wait { world.runner.isRunning }
  #expect(world.runner.requests.map(\.trigger) == [.manual])
  #expect(world.runner.requests.map(\.connections) == [16])

  world.runner.send(.started)
  world.runner.send(.waiting(.upload, position: 3, estimatedWaitSeconds: 70))
  await world.wait { world.tests.state == .waiting(.upload, position: 3, estimatedWaitSeconds: 70) }
  let reading = SpeedTestReading(connections: 8, bitsPerSecond: 731_000_000, fractionCompleted: 0.5)
  world.runner.send(.running(.upload, reading))
  await world.wait { world.tests.state == .running(.upload, reading) }

  let upload = measurement([4: 412, 8: 731])
  for stage in upload.stages {
    world.runner.send(.measured(.upload, stage, maxBitsPerSecond: upload.maxBitsPerSecond))
  }
  await world.wait { world.tests.measuredUpload == upload }

  let result = speedTestResult()
  world.runner.end(.success(result))
  await world.wait { world.tests.state == .idle }
  #expect(world.tests.latest == result)
  #expect(world.tests.measuredUpload == nil)
  #expect(world.host.config.automaticSpeedTest?.finishedAt == start)
}

@MainActor @Test func testsAreHiddenWithoutTheFlagAProxyOrASession() {
  let offered = World()
  #expect(offered.tests.isOffered)
  let withoutFlag = World(offersSpeedTests: false)
  #expect(!withoutFlag.tests.isOffered)
  let signedOut = World()
  signedOut.host.allowsSpeedTests = false
  #expect(!signedOut.tests.isOffered)
  let unknownAccount = World()
  unknownAccount.host.account = nil
  #expect(!unknownAccount.tests.isOffered)
  let withoutProxy = SpeedTests(runner: nil)
  let host = FakeSpeedTestHost()
  withoutProxy.host = host
  #expect(!withoutProxy.isOffered)
}

@MainActor @Test(arguments: [SpeedTestConflict.backup, .restore])
func aTestCannotStartDuringABackupOrRestore(conflict: SpeedTestConflict) async {
  let world = World()
  world.host.speedTestConflict = conflict
  #expect(!world.tests.canStart)
  #expect(world.tests.conflictExplanation == conflict.explanation)
  world.tests.start()
  await world.settle()
  #expect(world.runner.requests.isEmpty)
  #expect(world.tests.state == .idle)
}

@MainActor @Test(arguments: [SpeedTestConflict.backup, .restore])
func aBackupOrRestoreCancelsTheTestAndSaysWhy(conflict: SpeedTestConflict) async {
  let world = World()
  await world.startManualTest()
  world.host.speedTestConflict = conflict
  world.tests.interrupt(for: conflict)
  let failed = SpeedTestState.failed(SpeedTestFailure(conflict.interruption))
  #expect(world.tests.state == failed)
  #expect(world.tests.conflictExplanation == nil)
  await world.wait { world.runner.endedRuns == 1 }
  await world.settle()
  #expect(world.tests.state == failed)
}

@MainActor @Test func aResultThatBeatsTheInterruptionIsKept() async {
  let world = World()
  world.runner.ignoreCancellation()
  await world.startManualTest()
  world.tests.interrupt(for: .backup)
  world.runner.end(.success(speedTestResult()))
  await world.wait { world.tests.latest == speedTestResult() }
  #expect(world.tests.state == .idle)
}

@MainActor @Test func interruptionsLeaveAnIdleScreenAlone() {
  let world = World()
  world.tests.interrupt(for: .backup)
  world.tests.interruptForSleep()
  #expect(world.tests.state == .idle)
}

@MainActor @Test func sleepStopsTheTestAndSaysWhy() async {
  let world = World()
  await world.startManualTest()
  world.tests.interruptForSleep()
  #expect(world.tests.state == .failed(SpeedTestFailure(.slept)))
  await world.wait { world.runner.endedRuns == 1 }
}

@MainActor @Test func cancelingWaitsForTheTestToEnd() async {
  let world = World()
  world.runner.ignoreCancellation()
  await world.startManualTest()
  world.tests.cancel()
  #expect(world.tests.state == .cancelling)
  world.runner.send(.waiting(.upload, position: 1, estimatedWaitSeconds: 5))
  await world.settle()
  #expect(world.tests.state == .cancelling)
  world.runner.end(.failure(CancellationError()))
  await world.wait { world.tests.state == .idle }
  #expect(world.tests.canStart)
}

@MainActor @Test(arguments: SpeedTestFailure.Reason.allCases)
func failuresAreShownAndAllowAnotherTry(reason: SpeedTestFailure.Reason) async {
  let world = World()
  await world.startManualTest()
  world.runner.end(.failure(SpeedTestFailure(reason, retryAfterSeconds: 60)))
  await world.wait { world.tests.state == .failed(SpeedTestFailure(reason, retryAfterSeconds: 60)) }
  #expect(world.tests.canStart)
}

@MainActor @Test func aServerThatCannotBeReachedIsANetworkFailure() async {
  let world = World()
  world.host.requestFailure = URLError(.notConnectedToInternet)
  world.tests.start()
  await world.wait { world.tests.state == .failed(SpeedTestFailure(.network)) }
}

@MainActor @Test func aRefusedAccountReloadsItsFeaturesAndHidesTheTest() async {
  let world = World()
  world.host.accountAfterRefresh = FakeSpeedTestHost.account(offersSpeedTests: false)
  await world.startManualTest()
  world.runner.end(.failure(SpeedTestFailure(.notAllowed)))
  await world.wait { !world.tests.isOffered }
  #expect(world.host.accountRefreshes == 1)
}

@MainActor @Test func aDownloadThatFailsStillShowsTheSavedUpload() async {
  let world = World()
  let saved = speedTestResult(download: nil)
  await world.startManualTest()
  world.runner.send(.measured(.upload, saved.upload.stages[0], maxBitsPerSecond: saved.upload.maxBitsPerSecond))
  await world.wait { world.tests.measuredUpload != nil }
  world.host.saved = [saved]
  world.runner.end(.failure(SpeedTestFailure(.network)))
  await world.wait { world.tests.latest == saved }
  #expect(world.tests.state == .failed(SpeedTestFailure(.network)))
}

@MainActor @Test func signingOutForgetsTheTestAndItsResult() async throws {
  let world = World()
  world.host.saved = [speedTestResult()]
  await world.tests.refresh()
  #expect(world.tests.latest != nil)
  await world.startManualTest()
  let ending = try #require(world.tests.forget())
  #expect(world.tests.state == .idle)
  #expect(world.tests.latest == nil)
  await ending.value
  #expect(world.runner.endedRuns == 1)
  #expect(world.tests.state == .idle)
  #expect(world.host.config.automaticSpeedTest == nil)
}

@MainActor @Test func theLastResultIsThisMacsNewest() async {
  let world = World()
  world.host.saved = [
    speedTestResult(id: "other-computer", connectionId: "connection-2"), speedTestResult(id: "newest"),
    speedTestResult(id: "older"),
  ]
  await world.tests.refresh()
  #expect(world.host.accountRefreshes == 1)
  #expect(world.host.backgroundRefreshes == 0)
  #expect(world.tests.latest?.id == "newest")
}

@MainActor @Test func savedResultsAreNotRequestedWithoutTheFlag() async {
  let world = World(offersSpeedTests: false)
  await world.tests.refresh()
  #expect(world.host.savedRequests == 0)
}

@MainActor @Test func aNewInstallTestsInTheBackgroundOnce() async {
  let world = World(consentedAt: start - 60)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  #expect(world.runner.requests.map(\.trigger) == [.automatic])
  world.runner.send(.waiting(.upload, position: 1, estimatedWaitSeconds: 5))
  await world.settle()
  #expect(world.tests.state == .idle)
  let result = speedTestResult(trigger: .automatic)
  world.runner.end(.success(result))
  await world.wait { world.tests.latest == result }
  #expect(world.host.config.automaticSpeedTest?.finishedAt == start)
  world.now = start + 30 * 86400
  world.tests.runAutomaticTestWhenDue()
  await world.settle()
  #expect(world.runner.requests.count == 1)
}

@MainActor @Test func anExistingInstallWaitsForItsRandomTime() async {
  let world = World(consentedAt: start - 90 * 86400)
  world.tests.runAutomaticTestWhenDue()
  #expect(world.host.config.automaticSpeedTest == AutomaticSpeedTest(notBefore: start + 5000))
  world.now = start + 4999
  world.tests.runAutomaticTestWhenDue()
  await world.settle()
  #expect(world.runner.requests.isEmpty)
  world.now = start + 5000
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  await world.endHeldRun()
}

@MainActor @Test func automaticTestsWaitUntilNothingIsInTheWay() async {
  let world = World(consentedAt: start - 60)
  let obstacles: [(FakeSpeedTestHost) -> Void] = [
    { $0.speedTestConflict = .backup },
    { $0.networkConditions = NetworkConditions() },
    { $0.networkConditions = NetworkConditions(isConnected: true, isExpensive: true) },
    { $0.networkConditions = NetworkConditions(isConnected: true, isConstrained: true) },
    { $0.config.throttle.bytesPerSec = 1000 },
    { $0.allowsSpeedTests = false },
    { $0.config.telemetryConsentedAt = nil },
  ]
  func clear() {
    world.host.speedTestConflict = nil
    world.host.networkConditions = NetworkConditions(isConnected: true)
    world.host.config.throttle.bytesPerSec = 0
    world.host.allowsSpeedTests = true
    world.host.config.telemetryConsentedAt = start - 60
  }
  for obstruct in obstacles {
    clear()
    obstruct(world.host)
    world.tests.runAutomaticTestWhenDue()
    await world.settle()
    #expect(world.runner.requests.isEmpty)
  }
  clear()
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  await world.endHeldRun()
}

@MainActor @Test func aFailedAutomaticTestTriesAgainHoursLaterWithoutTellingAnyone() async {
  let world = World(consentedAt: start - 60)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  #expect(world.host.config.automaticSpeedTest == AutomaticSpeedTest(notBefore: start + 3 * 3600))
  world.runner.end(.failure(SpeedTestFailure(.queueFull)))
  await world.wait { world.runner.endedRuns == 1 }
  await world.settle()
  #expect(world.tests.state == .idle)
  world.now = start + 3 * 3600 - 1
  world.tests.runAutomaticTestWhenDue()
  await world.settle()
  #expect(world.runner.requests.count == 1)
  world.now = start + 3 * 3600
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.requests.count == 2 }
  await world.endHeldRun()
}

@MainActor @Test func anAutomaticTestTheServerDoesNotNeedIsDone() async {
  let world = World(consentedAt: start - 60)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  world.runner.end(.failure(SpeedTestFailure(.notNeeded)))
  await world.wait { world.host.config.automaticSpeedTest?.finishedAt == start }
  #expect(world.tests.state == .idle)
}

@MainActor
@Test(arguments: [
  { @MainActor @Sendable (host: FakeSpeedTestHost) in host.networkConditions.isExpensive = true },
  { @MainActor @Sendable (host: FakeSpeedTestHost) in host.config.throttle.bytesPerSec = 1000 },
])
func anAutomaticTestStopsWhenConditionsChange(change: @MainActor @Sendable (FakeSpeedTestHost) -> Void) async {
  let world = World(consentedAt: start - 60)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  world.tests.runAutomaticTestWhenDue()
  #expect(world.runner.isRunning)
  change(world.host)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.endedRuns == 1 }
  await world.settle()
  #expect(world.tests.state == .idle)
  #expect(world.host.config.automaticSpeedTest?.finishedAt == nil)
}

@MainActor @Test func aBackupStopsAnAutomaticTestQuietly() async {
  let world = World(consentedAt: start - 60)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  world.tests.interrupt(for: .backup)
  #expect(world.tests.state == .idle)
  await world.wait { world.runner.endedRuns == 1 }
  await world.settle()
  #expect(world.tests.state == .idle)
}

@MainActor @Test func aManualTestReplacesARunningAutomaticOne() async {
  let world = World(consentedAt: start - 60)
  world.runner.ignoreCancellation()
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.runner.isRunning }
  world.tests.start()
  await world.settle()
  #expect(world.runner.requests.map(\.trigger) == [.automatic])
  world.runner.end(.failure(CancellationError()))
  await world.wait { world.runner.requests.count == 2 }
  #expect(world.runner.requests.map(\.trigger) == [.automatic, .manual])
  #expect(world.tests.state == .starting)
  await world.endHeldRun()
}

@MainActor @Test func aTestAfterAStoppedOneWaitsForItsPlace() async {
  let world = World()
  await world.startManualTest()
  world.tests.cancel()
  await world.wait { world.tests.state == .idle }
  await world.startManualTest()

  world.runner.end(.failure(SpeedTestFailure(.alreadyQueued, retryAfterSeconds: 7)))
  await world.wait { world.runner.requests.count == 3 }
  #expect(world.pauses == [.seconds(7)])
  #expect(world.tests.state == .starting)

  world.now = start + SpeedTests.stoppedTestHoldsItsPlace
  world.runner.end(.failure(SpeedTestFailure(.alreadyQueued)))
  await world.wait { world.tests.state == .failed(SpeedTestFailure(.alreadyQueued)) }
  #expect(world.runner.requests.count == 3)
}

@MainActor @Test func stoppingKeepsTheLastResult() async {
  let world = World()
  world.host.saved = [speedTestResult()]
  await world.tests.refresh()
  await world.startManualTest()
  await world.tests.stop()?.value
  #expect(world.tests.state == .idle)
  #expect(world.tests.latest == speedTestResult())
}

@MainActor @Test func theFlagIsCheckedAgainEveryFewHours() async {
  let world = World(consentedAt: start - 60, offersSpeedTests: false)
  world.tests.runAutomaticTestWhenDue()
  world.now = start + 6 * 3600 - 1
  world.tests.runAutomaticTestWhenDue()
  await world.settle()
  #expect(world.host.accountRefreshes == 0)
  world.now = start + 6 * 3600
  world.host.accountAfterRefresh = FakeSpeedTestHost.account(offersSpeedTests: true)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.host.backgroundRefreshes == 1 }
  #expect(world.host.config.automaticSpeedTest == nil)
  world.tests.runAutomaticTestWhenDue()
  #expect(world.host.config.automaticSpeedTest?.notBefore == world.now + 5000)
}

@MainActor @Test func anAccountThatNeverLoadedIsRetriedSooner() async {
  let world = World(consentedAt: start - 60)
  world.host.account = nil
  world.tests.runAutomaticTestWhenDue()
  world.now = start + 300
  world.host.networkConditions = NetworkConditions()
  world.tests.runAutomaticTestWhenDue()
  await world.settle()
  #expect(world.host.accountRefreshes == 0)
  world.host.networkConditions = NetworkConditions(isConnected: true)
  world.tests.runAutomaticTestWhenDue()
  await world.wait { world.host.accountRefreshes == 1 }
}

@MainActor @Test func imagesComeFromTheRunner() async throws {
  #expect(try await World().tests.image(of: speedTestResult(), theme: .dark) == Data([1, 2, 3]))
  await #expect(throws: SpeedTestImageError.notDrawn) {
    try await SpeedTests(runner: nil).image(of: speedTestResult(), theme: .dark)
  }
}
