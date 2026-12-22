import BackupsCore
import Foundation

let sampleSpeedTestJSON = """
  {
    "id": "test-1", "createdAt": "2026-12-22T10:15:30.123Z", "trigger": "manual", "siteCode": "htz-fsn1",
    "connectionId": "connection-1", "connections": 16, "hostApp": "macos", "hostVersion": "1.2.3",
    "sdkVersion": null, "os": "darwin",
    "upload": {
      "rttMs": 23.4, "jitterMs": 1.4, "loadedRttMs": 85.2, "maxBitsPerSecond": 10000000000,
      "stages": [
        {"connections": 4, "openedConnections": 4, "bitsPerSecond": 412000000, "capped": false, "samples": [410000000, 414000000]},
        {"connections": 16, "openedConnections": 16, "bitsPerSecond": 731000000, "capped": false, "samples": [731000000]}
      ]
    },
    "download": {
      "rttMs": null, "maxBitsPerSecond": 1000000000,
      "stages": [
        {"connections": 4, "openedConnections": 4, "bitsPerSecond": 961000000, "capped": true, "samples": [961000000]}
      ]
    }
  }
  """

func speedTestResult(
  id: String = "test-1", trigger: SpeedTestTrigger = .manual, connectionId: String? = "connection-1",
  upload: SpeedTestMeasurement = measurement([4: 412, 16: 731]),
  download: SpeedTestMeasurement? = measurement([4: 940])
) -> SpeedTestResult {
  SpeedTestResult(
    id: id, createdAt: "2026-12-22T10:15:30.123Z", trigger: trigger, connectionId: connectionId, connections: 16,
    upload: upload, download: download)
}

func measurement(_ megabitsByConnections: [Int: Int64], cappedAt limit: Int64? = nil) -> SpeedTestMeasurement {
  SpeedTestMeasurement(
    maxBitsPerSecond: limit ?? 10_000_000_000,
    stages: megabitsByConnections.sorted { $0.key < $1.key }.map { connections, megabits in
      let bitsPerSecond = megabits * 1_000_000
      return SpeedTestStage(
        connections: connections, openedConnections: connections, bitsPerSecond: bitsPerSecond,
        capped: limit.map { Double(bitsPerSecond) >= 0.95 * Double($0) } ?? false)
    })
}

final class FakeSpeedTestRunner: SpeedTestRunning, @unchecked Sendable {
  private struct Held {
    var continuation: CheckedContinuation<SpeedTestResult, any Error>
    var onEvent: @Sendable (SpeedTestEvent) -> Void
  }

  private let lock = NSLock()
  private var recorded: [SpeedTestRequest] = []
  private var held: Held?
  private var ended = 0
  private var ignoresCancellation = false
  private var imageOutcome: Result<Data, SpeedTestImageError> = .success(Data([1, 2, 3]))

  var requests: [SpeedTestRequest] { lock.withLock { recorded } }
  var isRunning: Bool { lock.withLock { held != nil } }
  var endedRuns: Int { lock.withLock { ended } }

  func ignoreCancellation() {
    lock.withLock { ignoresCancellation = true }
  }

  func send(_ event: SpeedTestEvent) {
    lock.withLock { held }?.onEvent(event)
  }

  func end(_ outcome: Result<SpeedTestResult, any Error>) {
    let ending = lock.withLock { () -> Held? in
      defer { held = nil }
      return held
    }
    ending?.continuation.resume(with: outcome)
  }

  func run(
    _ request: SpeedTestRequest, onEvent: @escaping @Sendable (SpeedTestEvent) -> Void
  ) async throws -> SpeedTestResult {
    defer { lock.withLock { ended += 1 } }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        lock.withLock {
          recorded.append(request)
          held = Held(continuation: continuation, onEvent: onEvent)
        }
        if Task.isCancelled { cancelHeldRun() }
      }
    } onCancel: {
      cancelHeldRun()
    }
  }

  func image(of result: SpeedTestResult, theme: SpeedTestImageTheme) async throws -> Data {
    try lock.withLock { imageOutcome }.get()
  }

  private func cancelHeldRun() {
    guard !lock.withLock({ ignoresCancellation }) else { return }
    end(.failure(CancellationError()))
  }
}

@MainActor
final class FakeSpeedTestHost: SpeedTestHost {
  var config: AppConfig
  var account: AuthInfo?
  var allowsSpeedTests = true
  var speedTestConflict: SpeedTestConflict?
  var networkConditions = NetworkConditions(isConnected: true)
  var saved: [SpeedTestResult] = []
  var accountAfterRefresh: AuthInfo?
  var requestFailure: (any Error)?
  private(set) var accountRefreshes = 0
  private(set) var backgroundRefreshes = 0
  private(set) var savedRequests = 0

  init(telemetryConsentedAt: Date? = nil, offersSpeedTests: Bool = true) {
    config = AppConfig.defaults(host: "mac", home: "/Users/test")
    config.telemetryConsentedAt = telemetryConsentedAt
    account = Self.account(offersSpeedTests: offersSpeedTests)
  }

  static func account(offersSpeedTests: Bool) -> AuthInfo {
    AuthInfo(
      id: "user", name: "User", email: "user@example.com", connectionId: "connection-1",
      features: ["speed-test": offersSpeedTests])
  }

  func updateConfig(_ change: (inout AppConfig) -> Void) {
    change(&config)
  }

  func speedTestRequest(_ trigger: SpeedTestTrigger) async throws -> SpeedTestRequest {
    if let requestFailure { throw requestFailure }
    return SpeedTestRequest(
      apiRoot: URL(string: "https://server.example/api")!, accessToken: "token", connections: 16, trigger: trigger)
  }

  func savedSpeedTests() async throws -> [SpeedTestResult] {
    savedRequests += 1
    return saved
  }

  func refreshAccountFeatures(inBackground: Bool) async {
    accountRefreshes += 1
    if inBackground { backgroundRefreshes += 1 }
    if let accountAfterRefresh { account = accountAfterRefresh }
  }
}
