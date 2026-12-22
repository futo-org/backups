import Foundation
import Synchronization

public struct SpeedTestRequest: Equatable, Sendable {
  public var apiRoot: URL
  public var accessToken: String
  public var connections: Int
  public var trigger: SpeedTestTrigger

  public init(apiRoot: URL, accessToken: String, connections: Int, trigger: SpeedTestTrigger) {
    self.apiRoot = apiRoot
    self.accessToken = accessToken
    self.connections = connections
    self.trigger = trigger
  }
}

public enum SpeedTestImageTheme: String, Sendable, CaseIterable {
  case dark
  case light
}

public enum SpeedTestImageError: Error, Equatable, Sendable {
  case notDrawn

  public var message: String {
    switch self {
    case .notDrawn: "FUTO Backups could not make the image. Try again."
    }
  }
}

public protocol SpeedTestRunning: Sendable {
  func run(
    _ request: SpeedTestRequest, onEvent: @escaping @Sendable (SpeedTestEvent) -> Void
  ) async throws -> SpeedTestResult
  func image(of result: SpeedTestResult, theme: SpeedTestImageTheme) async throws -> Data
}

public struct SpeedTestRunner: SpeedTestRunning {
  public static let startTimeout = Duration.seconds(10)
  public static let imageTimeout = Duration.seconds(10)

  private static let pngSignature = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

  private let resticProxy: any ResticExecuting
  private let clientHeaders: ClientHeaders
  private let after: @Sendable (Duration, () -> Void) async throws -> Void

  public init(
    resticProxy: any ResticExecuting, clientHeaders: ClientHeaders,
    after: @escaping @Sendable (Duration, () -> Void) async throws -> Void = { delay, action in
      try await Task.sleep(for: delay)
      action()
    }
  ) {
    self.resticProxy = resticProxy
    self.clientHeaders = clientHeaders
    self.after = after
  }

  public func run(
    _ request: SpeedTestRequest, onEvent: @escaping @Sendable (SpeedTestEvent) -> Void
  ) async throws -> SpeedTestResult {
    let transcript = SpeedTestTranscript()
    let exit = await launch(
      invocation(for: request), stoppingAfter: Self.startTimeout, unless: { !transcript.giveUpOnStarting() }
    ) { line in
      guard let event = SpeedTestEvent(line: line), transcript.record(event) else { return }
      onEvent(event)
    }
    if let outcome = transcript.outcome {
      return try outcome.get()
    }
    try Task.checkCancellation()
    if transcript.gaveUp {
      throw SpeedTestFailure(.updateNeeded)
    }
    switch exit {
    case .success: throw SpeedTestFailure(.stopped)
    case .failure: throw SpeedTestFailure(.couldNotStart)
    }
  }

  public func image(of result: SpeedTestResult, theme: SpeedTestImageTheme) async throws -> Data {
    var invocation = ResticInvocation(
      arguments: ["speed-test-image", "--theme", theme.rawValue],
      environment: ResticProxyEnvironment.standalone(clientHeaders: clientHeaders))
    invocation.input = .data(try encodeJSON(result))
    let exit = await launch(invocation, stoppingAfter: Self.imageTimeout, unless: { false }, onLine: { _ in })
    try Task.checkCancellation()
    guard let output = try? exit.get(), output.exitCode == 0, output.stdout.starts(with: Self.pngSignature) else {
      throw SpeedTestImageError.notDrawn
    }
    return output.stdout
  }

  private func invocation(for request: SpeedTestRequest) -> ResticInvocation {
    var arguments = ["speed-test", "--connections", "\(request.connections)", "--cancel-on-stdin-close"]
    if request.trigger == .automatic {
      arguments.append("--automatic")
    }
    var environment = ResticProxyEnvironment.connecting(to: request.apiRoot, clientHeaders: clientHeaders)
    environment["RESTIC_PROXY_DEFAULT_SESSION_TOKEN"] = request.accessToken
    var invocation = ResticInvocation(arguments: arguments, environment: environment)
    invocation.retainsStdout = false
    invocation.input = .openWhileRunning
    return invocation
  }

  private func launch(
    _ invocation: ResticInvocation, stoppingAfter timeout: Duration, unless isOnTrack: @escaping @Sendable () -> Bool,
    onLine: @escaping @Sendable (String) -> Void
  ) async -> Result<ResticResult, any Error> {
    let running = Task { try await resticProxy.run(invocation, onLine: onLine) }
    let watchdog = Task {
      try await after(timeout) {
        if !isOnTrack() {
          running.cancel()
        }
      }
    }
    defer { watchdog.cancel() }
    return await withTaskCancellationHandler {
      await running.result
    } onCancel: {
      running.cancel()
    }
  }
}

private final class SpeedTestTranscript: Sendable {
  private enum Start {
    case pending
    case started
    case gaveUp
  }

  private struct State {
    var start = Start.pending
    var outcome: Result<SpeedTestResult, SpeedTestFailure>?
  }

  private let state = Mutex(State())

  var gaveUp: Bool { state.withLock { $0.start == .gaveUp } }

  var outcome: Result<SpeedTestResult, SpeedTestFailure>? { state.withLock { $0.outcome } }

  func record(_ event: SpeedTestEvent) -> Bool {
    state.withLock { state in
      guard state.start != .gaveUp else { return false }
      state.start = .started
      switch event {
      case .finished(let result): state.outcome = .success(result)
      case .failed(let failure): state.outcome = .failure(failure)
      default: break
      }
      return true
    }
  }

  func giveUpOnStarting() -> Bool {
    state.withLock { state in
      guard state.start == .pending else { return false }
      state.start = .gaveUp
      return true
    }
  }
}
