import Foundation
import Testing

@testable import BackupsCore

private let startedLine = #"{"type":"started","version":1}"#
private let resultLine =
  #"{"type":"result","result":\#(sampleSpeedTestJSON.replacingOccurrences(of: "\n", with: ""))}"#
private let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00])
private let headers = ClientHeaders(appVersion: "1.2.3")

private struct StubProxy: ResticExecuting {
  var body: @Sendable (ResticInvocation, @escaping @Sendable (String) -> Void) async throws -> ResticResult

  func run(_ invocation: ResticInvocation, onLine: @escaping @Sendable (String) -> Void) async throws -> ResticResult {
    try await body(invocation, onLine)
  }
}

private final class EventLog: @unchecked Sendable {
  private let lock = NSLock()
  private var stored: [SpeedTestEvent] = []

  var events: [SpeedTestEvent] { lock.withLock { stored } }

  func append(_ event: SpeedTestEvent) {
    lock.withLock { stored.append(event) }
  }
}

private func request(_ trigger: SpeedTestTrigger = .manual) -> SpeedTestRequest {
  SpeedTestRequest(
    apiRoot: URL(string: "https://server.example/api/")!, accessToken: "secret-token", connections: 24,
    trigger: trigger)
}

private func scripted(
  _ lines: [String], exitCode: Int32 = 0, stdout: Data = Data(), stderr: String = ""
) -> StubProxy {
  StubProxy { _, onLine in
    lines.forEach(onLine)
    return ResticResult(exitCode: exitCode, stdout: stdout, stderr: stderr)
  }
}

private func neverTimesOut(_ delay: Duration, _ action: () -> Void) async throws {
  try await Task.sleep(for: .seconds(3600))
}

private func runner(_ proxy: any ResticExecuting) -> SpeedTestRunner {
  SpeedTestRunner(resticProxy: proxy, clientHeaders: headers, after: neverTimesOut)
}

private func run(_ proxy: any ResticExecuting) async throws -> SpeedTestResult {
  try await runner(proxy).run(request(), onEvent: { _ in })
}

private struct ScriptFolder {
  let url: URL

  init() throws {
    url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  }

  var marker: URL { url.appendingPathComponent("marker") }

  func proxy(_ body: String) throws -> ResticRunner {
    let script = url.appendingPathComponent("fake-restic-proxy")
    try ("#!/bin/sh\n" + body + "\n").write(to: script, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
    return ResticRunner(executable: script)
  }

  func markerText() -> String? {
    try? String(contentsOf: marker, encoding: .utf8)
  }

  func remove() {
    try? FileManager.default.removeItem(at: url)
  }
}

@Test func theTestRunsTheProxyWithTheTokenInItsEnvironmentOnly() async throws {
  let restic = FakeRestic()
  restic.set(ResticScript(lines: [startedLine, resultLine]), for: "speed-test")
  let result = try await runner(restic).run(request(), onEvent: { _ in })
  #expect(result.id == "test-1")
  let invocation = try #require(restic.invocations().first)
  #expect(invocation.arguments == ["speed-test", "--connections", "24", "--cancel-on-stdin-close"])
  #expect(invocation.environment["RESTIC_PROXY_DEFAULT_SESSION_TOKEN"] == "secret-token")
  #expect(invocation.environment["RESTIC_PROXY_API_URL"] == "https://server.example/api")
  #expect(invocation.environment["RESTIC_PROXY_PORT"] == "0")
  #expect(invocation.environment["RESTIC_PROXY_HEADERS"] == "x-host-app:macos,x-host-version:1.2.3")
  #expect(invocation.input == .openWhileRunning)
  #expect(!invocation.arguments.joined().contains("secret-token"))
}

@Test func automaticTestsSaySo() async throws {
  let restic = FakeRestic()
  restic.set(ResticScript(lines: [startedLine, resultLine]), for: "speed-test")
  _ = try await runner(restic).run(request(.automatic), onEvent: { _ in })
  #expect(restic.invocations().first?.arguments.last == "--automatic")
}

@Test func eventsArriveInOrderAndMalformedLinesAreSkipped() async throws {
  let log = EventLog()
  let lines = [
    startedLine, "garbage", #"{"type":"waiting","direction":"upload","position":1,"estimatedWaitSeconds":5}"#,
    #"{"type":"mystery"}"#, resultLine,
  ]
  let result = try await runner(scripted(lines)).run(request(), onEvent: log.append)
  #expect(log.events == [.started, .waiting(.upload, position: 1, estimatedWaitSeconds: 5), .finished(result)])
}

@Test(arguments: [
  ("already_queued", SpeedTestFailure.Reason.alreadyQueued), ("cooldown", .cooldown), ("queue_full", .queueFull),
  ("not_needed", .notNeeded), ("unavailable", .unavailable), ("not_allowed", .notAllowed), ("expired", .expired),
  ("network", .network),
])
func errorLinesFailTheTest(reason: String, expected: SpeedTestFailure.Reason) async {
  let error = #"{"type":"error","reason":"\#(reason)","message":"m","retryAfterSeconds":null}"#
  await #expect(throws: SpeedTestFailure(expected)) {
    try await run(scripted([startedLine, error], exitCode: 1))
  }
}

@Test func aProxyThatDiesWithoutAResultFailsTheTest() async {
  await #expect(throws: SpeedTestFailure(.stopped)) { try await run(scripted([startedLine], exitCode: 2)) }
  await #expect(throws: SpeedTestFailure(.stopped)) { try await run(scripted([], exitCode: 0)) }
}

@Test func aProxyThatCannotLaunchFailsTheTest() async {
  let missing = ResticRunner(executable: URL(fileURLWithPath: "/nonexistent/restic-proxy"))
  await #expect(throws: SpeedTestFailure(.couldNotStart)) { try await run(missing) }
}

@Test func aProxyThatNeverStartsTheTestIsStoppedAndNeedsAnUpdate() async throws {
  let folder = try ScriptFolder()
  defer { folder.remove() }
  let (listening, listeningContinuation) = AsyncStream<Void>.makeStream()
  let script = try folder.proxy(
    """
    trap 'echo stopped > "\(folder.marker.path)"; exit 0' TERM
    echo '{"level":"info","msg":"Listening on 127.0.0.1:5555"}'
    while :; do sleep 0.05; done
    """)
  let proxy = StubProxy { invocation, onLine in
    try await script.run(invocation) { line in
      onLine(line)
      listeningContinuation.finish()
    }
  }
  let runner = SpeedTestRunner(resticProxy: proxy, clientHeaders: headers) { delay, action in
    #expect(delay == .seconds(10))
    for await _ in listening {}
    action()
  }
  await #expect(throws: SpeedTestFailure(.updateNeeded)) {
    try await runner.run(request(), onEvent: { _ in })
  }
  #expect(folder.markerText() == "stopped\n")
}

@Test func aTestThatStartedOutlivesTheStartTimeout() async throws {
  let (started, startedContinuation) = AsyncStream<Void>.makeStream()
  let (timedOut, timedOutContinuation) = AsyncStream<Void>.makeStream()
  let proxy = StubProxy { _, onLine in
    onLine(startedLine)
    startedContinuation.finish()
    for await _ in timedOut {}
    try Task.checkCancellation()
    onLine(resultLine)
    return ResticResult(exitCode: 0, stdout: Data(), stderr: "")
  }
  let runner = SpeedTestRunner(resticProxy: proxy, clientHeaders: headers) { _, action in
    for await _ in started {}
    action()
    timedOutContinuation.finish()
  }
  #expect(try await runner.run(request(), onEvent: { _ in }).id == "test-1")
}

@Test func theProxysInputStaysOpenWhileItRuns() async throws {
  let folder = try ScriptFolder()
  defer { folder.remove() }
  let proxy = try folder.proxy(
    """
    echo '\(startedLine)'
    exec 3<&0
    cat <&3 > /dev/null &
    reader=$!
    sleep 0.3
    kill -0 $reader 2> /dev/null && echo open > "\(folder.marker.path)"
    kill $reader
    echo '\(resultLine)'
    """)
  _ = try await run(proxy)
  #expect(folder.markerText() == "open\n")
}

@Test func cancelingStopsTheProxyAndWaitsForIt() async throws {
  let folder = try ScriptFolder()
  defer { folder.remove() }
  let proxy = try folder.proxy(
    """
    trap 'sleep 0.2; echo canceled > "\(folder.marker.path)"; exit 130' TERM
    echo '\(startedLine)'
    while :; do sleep 0.05; done
    """)
  let (started, startedContinuation) = AsyncStream<Void>.makeStream()
  let test = Task {
    try await runner(proxy).run(request()) { _ in startedContinuation.finish() }
  }
  for await _ in started {}
  test.cancel()
  await #expect(throws: CancellationError.self) { try await test.value }
  #expect(folder.markerText() == "canceled\n")
}

@Test(arguments: SpeedTestImageTheme.allCases)
func imagesAreMadeFromTheResultOnStandardInput(theme: SpeedTestImageTheme) async throws {
  let result = speedTestResult()
  let proxy = StubProxy { invocation, _ in
    #expect(invocation.arguments == ["speed-test-image", "--theme", theme.rawValue])
    #expect(invocation.environment["RESTIC_PROXY_PORT"] == "0")
    #expect(invocation.environment["RESTIC_PROXY_DEFAULT_SESSION_TOKEN"] == nil)
    #expect(invocation.retainsStdout)
    guard case .data(let input) = invocation.input else { throw SpeedTestImageError.notDrawn }
    #expect(try decodeJSON(SpeedTestResult.self, from: input) == result)
    return ResticResult(exitCode: 0, stdout: png, stderr: "")
  }
  #expect(try await runner(proxy).image(of: result, theme: theme) == png)
}

@Test func imagesThatFailOrAreNotPNGsAreRefused() async {
  for proxy in [
    scripted([], exitCode: 1, stdout: png, stderr: "no download"), scripted([], stdout: Data("log line".utf8)),
    scripted([]),
  ] {
    await #expect(throws: SpeedTestImageError.notDrawn) {
      try await runner(proxy).image(of: speedTestResult(), theme: .dark)
    }
  }
}

@Test func anOldProxyThatStartsServingInsteadOfDrawingIsStopped() async {
  let proxy = StubProxy { _, _ in
    try await Task.sleep(for: .seconds(60))
    return ResticResult(exitCode: 0, stdout: png, stderr: "")
  }
  let runner = SpeedTestRunner(resticProxy: proxy, clientHeaders: headers) { delay, action in
    #expect(delay == .seconds(10))
    action()
  }
  await #expect(throws: SpeedTestImageError.notDrawn) {
    try await runner.image(of: speedTestResult(), theme: .light)
  }
}
