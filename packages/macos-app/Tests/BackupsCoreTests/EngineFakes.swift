import Foundation
import Testing

@testable import BackupsCore

enum APICall: Equatable {
  case list
  case create(name: String)
  case start(repositoryId: String)
  case end(repositoryId: String, status: BackupStatus, durationMs: Int)
  case size(repositoryId: String, sizeBytes: Int64)
  case schedule(repositoryId: String, report: ScheduleReport)
}

actor FakeAPI: YuccaRepositoryAPI {
  var calls: [APICall] = []
  var logs: [StructuredLog] = []
  var created = RemoteRepository(id: "new-repo", name: "created", worm: false)
  var submitFailures = false
  var throwIfCancelled = false
  var repositories: [RemoteRepository] = []
  private var logsBlocked = false
  private var schedulesBlocked = false
  private var scheduleWaits: [CheckedContinuation<Void, Never>] = []
  private var logsHanging = false
  private var logWaits: [CheckedContinuation<Void, Never>] = []
  private var masterKeyProbe: (@Sendable () -> Bool)?
  private var onBackupStart: (@Sendable () -> Void)?
  private(set) var sawMasterKeyAtCreate: Bool?

  func setMasterKeyProbe(_ probe: @escaping @Sendable () -> Bool) {
    masterKeyProbe = probe
  }

  func setOnBackupStart(_ hook: @escaping @Sendable () -> Void) {
    onBackupStart = hook
  }

  func listRepositories() async throws -> [RemoteRepository] {
    calls.append(.list)
    return repositories
  }

  func createRepository(name: String) async throws -> RemoteRepository {
    sawMasterKeyAtCreate = masterKeyProbe?()
    calls.append(.create(name: name))
    return created
  }

  func submitBackupStart(repositoryId: String) async throws {
    calls.append(.start(repositoryId: repositoryId))
    onBackupStart?()
    if submitFailures {
      throw APIError.submit
    }
  }

  func submitBackupEnd(repositoryId: String, status: BackupStatus, durationMs: Int) async throws {
    if throwIfCancelled {
      try Task.checkCancellation()
    }
    calls.append(.end(repositoryId: repositoryId, status: status, durationMs: durationMs))
    if submitFailures {
      throw APIError.submit
    }
  }

  func submitStructuredLog(_ log: StructuredLog) async throws {
    if logsBlocked {
      await withCheckedContinuation { (wait: CheckedContinuation<Void, Never>) in
        logWaits.append(wait)
      }
    }
    if logsHanging {
      try await Task.sleep(for: .seconds(3600))
    }
    if throwIfCancelled {
      try Task.checkCancellation()
    }
    logs.append(log)
  }

  func submitRepositorySize(repositoryId: String, sizeBytes: Int64) async throws {
    calls.append(.size(repositoryId: repositoryId, sizeBytes: sizeBytes))
    if submitFailures {
      throw APIError.submit
    }
  }

  func reportSchedule(repositoryId: String, report: ScheduleReport) async throws {
    if schedulesBlocked {
      await withCheckedContinuation { (wait: CheckedContinuation<Void, Never>) in
        scheduleWaits.append(wait)
      }
    }
    calls.append(.schedule(repositoryId: repositoryId, report: report))
    if submitFailures {
      throw APIError.submit
    }
  }

  func setSubmitFailures(_ value: Bool) {
    submitFailures = value
  }

  func setThrowIfCancelled(_ value: Bool) {
    throwIfCancelled = value
  }

  var heldSchedules: Int { scheduleWaits.count }

  func blockSchedules() {
    schedulesBlocked = true
  }

  func releaseSchedules() {
    schedulesBlocked = false
    let waits = scheduleWaits
    scheduleWaits = []
    for wait in waits {
      wait.resume()
    }
  }

  func blockLogs() {
    logsBlocked = true
  }

  func releaseLogs() {
    logsBlocked = false
    let waits = logWaits
    logWaits = []
    for wait in waits {
      wait.resume()
    }
  }

  func hangStructuredLogs() {
    logsHanging = true
  }

  func setRepositories(_ value: [RemoteRepository]) {
    repositories = value
  }
}

enum APIError: Error { case submit }

struct ResticScript {
  var lines: [String] = []
  var afterLines: (@Sendable () async -> Void)?
  var exitCode: Int32 = 0
  var stdout = ""
  var stderr = ""
  var error: (any Error)?
}

final class CallTimeline: @unchecked Sendable {
  private let lock = NSLock()
  private var stored: [String] = []

  func record(_ entry: String) {
    lock.withLock { stored.append(entry) }
  }

  var entries: [String] {
    lock.withLock { stored }
  }
}

final class FakeRestic: ResticExecuting, @unchecked Sendable {
  private let lock = NSLock()
  private var recorded: [ResticInvocation] = []
  private var scripts: [String: ResticScript] = [
    "version": ResticScript(stdout: "{\"version\":\"0.19.1+futo.3\"}")
  ]
  private var passwordScripts: [String: [String: ResticScript]] = [:]
  private var gateActive = false
  private var gateChecksCancellation = false
  private var gateWaits: [CheckedContinuation<Void, Never>] = []
  private var timeline: CallTimeline?
  private var succeeded: (@Sendable (ResticInvocation) -> Void)?
  private var runningBackups = 0
  private var mostBackupsAtOnce = 0

  var peakConcurrentBackups: Int {
    lock.withLock { mostBackupsAtOnce }
  }

  func onSuccess(_ hook: @escaping @Sendable (ResticInvocation) -> Void) {
    lock.withLock { succeeded = hook }
  }

  func setTimeline(_ value: CallTimeline) {
    lock.withLock { timeline = value }
  }

  func set(_ script: ResticScript, for command: String) {
    lock.withLock { scripts[command] = script }
  }

  func set(_ script: ResticScript, for command: String, password: String) {
    lock.withLock { passwordScripts[command, default: [:]][password] = script }
  }

  func invocations() -> [ResticInvocation] {
    lock.withLock { recorded }
  }

  func commands() -> [String] {
    invocations().map { $0.arguments.first ?? "" }
  }

  func gateNextBackup(checkingCancellation: Bool = false) {
    lock.withLock {
      gateActive = true
      gateChecksCancellation = checkingCancellation
    }
  }

  var waitingAtGate: Int {
    lock.withLock { gateWaits.count }
  }

  func releaseBackups() {
    let waits = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
      gateActive = false
      let waits = gateWaits
      gateWaits = []
      return waits
    }
    for wait in waits {
      wait.resume()
    }
  }

  func run(_ invocation: ResticInvocation, onLine: @escaping @Sendable (String) -> Void) async throws
    -> ResticResult
  {
    let command = invocation.arguments.first ?? ""
    let (script, gated, checksCancellation) = lock.withLock { () -> (ResticScript, Bool, Bool) in
      recorded.append(invocation)
      timeline?.record(command)
      return (
        passwordScripts[command]?[invocation.environment["RESTIC_PASSWORD"] ?? ""] ?? scripts[command]
          ?? ResticScript(),
        gateActive && command == "backup", gateChecksCancellation
      )
    }
    if command == "backup" {
      lock.withLock {
        runningBackups += 1
        mostBackupsAtOnce = max(mostBackupsAtOnce, runningBackups)
      }
    }
    defer {
      if command == "backup" {
        lock.withLock { runningBackups -= 1 }
      }
    }
    if gated {
      await withCheckedContinuation { (wait: CheckedContinuation<Void, Never>) in
        let stillGated = lock.withLock { () -> Bool in
          guard gateActive else { return false }
          gateWaits.append(wait)
          return true
        }
        if !stillGated {
          wait.resume()
        }
      }
      if checksCancellation {
        try Task.checkCancellation()
      }
    }
    for line in script.lines {
      onLine(line)
    }
    await script.afterLines?()
    if let error = script.error {
      throw error
    }
    if script.exitCode == 0 {
      lock.withLock { succeeded }?(invocation)
    }
    return ResticResult(exitCode: script.exitCode, stdout: Data(script.stdout.utf8), stderr: script.stderr)
  }
}

struct ProxyStartArg: Equatable {
  var apiRoot: URL
  var throttle: Throttle
}

final class FakeProxyHandle: ResticProxyHandle, @unchecked Sendable {
  let address = "127.0.0.1:4000"
  private let launcher: FakeProxyLauncher

  init(launcher: FakeProxyLauncher) {
    self.launcher = launcher
  }

  var uploadedBytes: Int64 {
    launcher.uploadedBytes
  }

  func setThrottle(_ throttle: Throttle) throws {}

  func networkChanged() throws {
    launcher.recordNetworkChange()
  }

  func stop() async {
    launcher.recordStop()
  }
}

final class FakeProxyLauncher: ResticProxyLaunching, @unchecked Sendable {
  private let lock = NSLock()
  private var started: [ProxyStartArg] = []
  private var stops = 0
  private var networkChanges = 0
  private var failure: (any Error)?
  private var onStartHook: (@Sendable () -> Void)?
  private var uploaded: Int64 = 0

  var uploadedBytes: Int64 {
    get { lock.withLock { uploaded } }
    set { lock.withLock { uploaded = newValue } }
  }

  func setStartFailure(_ error: any Error) {
    lock.withLock { failure = error }
  }

  func setOnStart(_ hook: @escaping @Sendable () -> Void) {
    lock.withLock { onStartHook = hook }
  }

  var starts: [ProxyStartArg] {
    lock.withLock { started }
  }

  var stopCount: Int {
    lock.withLock { stops }
  }

  func recordStop() {
    lock.withLock { stops += 1 }
  }

  var networkChangeCount: Int {
    lock.withLock { networkChanges }
  }

  func recordNetworkChange() {
    lock.withLock { networkChanges += 1 }
  }

  func start(apiRoot: URL, throttle: Throttle) async throws -> any ResticProxyHandle {
    let result = lock.withLock { () -> (failure: (any Error)?, hook: (@Sendable () -> Void)?) in
      started.append(ProxyStartArg(apiRoot: apiRoot, throttle: throttle))
      return (failure, onStartHook)
    }
    if let failure = result.failure {
      throw failure
    }
    result.hook?()
    return FakeProxyHandle(launcher: self)
  }
}

final class FakeDiskSnapshots: DiskSnapshotting, @unchecked Sendable {
  private let lock = NSLock()
  private var recorded: [String] = []
  private var createFailure: DiskSnapshotError?
  private var mountFailure: DiskSnapshotError?
  private var unmountFailure: DiskSnapshotError?
  private var deleteFailure: DiskSnapshotError?
  private var listFailure: DiskSnapshotError?
  private var deleteFailures: [String: DiskSnapshotError] = [:]
  private var mounted: [String: String] = [:]
  private var existing: Set<String> = []
  private var extraExisting: Set<String> = []
  private var timeline: CallTimeline?
  private var createGateActive = false
  private var createGateWaits: [CheckedContinuation<Void, Never>] = []
  private var mountGateActive = false
  private var mountGateWaits: [CheckedContinuation<Void, Never>] = []

  var calls: [String] {
    lock.withLock { recorded }
  }

  var createError: DiskSnapshotError? {
    get { lock.withLock { createFailure } }
    set { lock.withLock { createFailure = newValue } }
  }

  var mountError: DiskSnapshotError? {
    get { lock.withLock { mountFailure } }
    set { lock.withLock { mountFailure = newValue } }
  }

  var unmountError: DiskSnapshotError? {
    get { lock.withLock { unmountFailure } }
    set { lock.withLock { unmountFailure = newValue } }
  }

  var deleteError: DiskSnapshotError? {
    get { lock.withLock { deleteFailure } }
    set { lock.withLock { deleteFailure = newValue } }
  }

  var deleteErrors: [String: DiskSnapshotError] {
    get { lock.withLock { deleteFailures } }
    set { lock.withLock { deleteFailures = newValue } }
  }

  var listError: DiskSnapshotError? {
    get { lock.withLock { listFailure } }
    set { lock.withLock { listFailure = newValue } }
  }

  var mountedNames: [String: String] {
    get { lock.withLock { mounted } }
    set { lock.withLock { mounted = newValue } }
  }

  var extraExistingDates: Set<String> {
    get { lock.withLock { extraExisting } }
    set { lock.withLock { extraExisting = newValue } }
  }

  func setTimeline(_ value: CallTimeline) {
    lock.withLock { timeline = value }
  }

  func gateNextCreate() {
    lock.withLock { createGateActive = true }
  }

  func releaseCreates() {
    let waits = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
      createGateActive = false
      let waits = createGateWaits
      createGateWaits = []
      return waits
    }
    for wait in waits {
      wait.resume()
    }
  }

  func gateNextMount() {
    lock.withLock { mountGateActive = true }
  }

  func releaseMounts() {
    let waits = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
      mountGateActive = false
      let waits = mountGateWaits
      mountGateWaits = []
      return waits
    }
    for wait in waits {
      wait.resume()
    }
  }

  func create() async throws -> DiskSnapshot {
    let (failure, gated) = lock.withLock { () -> (DiskSnapshotError?, Bool) in
      record("create")
      return (createFailure, createGateActive)
    }
    if gated {
      await withCheckedContinuation { (wait: CheckedContinuation<Void, Never>) in
        lock.withLock { createGateWaits.append(wait) }
      }
    }
    if let failure {
      throw failure
    }
    let snapshot = DiskSnapshot(date: "2026-11-23-120000")
    lock.withLock { existing.insert(snapshot.date) }
    return snapshot
  }

  func mount(_ snapshot: DiskSnapshot, at mountPoint: URL) async throws {
    let (failure, gated) = lock.withLock { () -> (DiskSnapshotError?, Bool) in
      record("mount \(snapshot.name) \(mountPoint.path)")
      return (mountFailure, mountGateActive)
    }
    if gated {
      await withCheckedContinuation { (wait: CheckedContinuation<Void, Never>) in
        lock.withLock { mountGateWaits.append(wait) }
      }
    }
    if let failure {
      throw failure
    }
    lock.withLock {
      mounted[mountPoint.path] = snapshot.name
    }
  }

  func unmount(_ mountPoint: URL) async throws {
    let failure = lock.withLock { () -> DiskSnapshotError? in
      record("unmount \(mountPoint.path)")
      return unmountFailure
    }
    if let failure {
      throw failure
    }
    lock.withLock {
      _ = mounted.removeValue(forKey: mountPoint.path)
    }
  }

  func delete(_ snapshot: DiskSnapshot) async throws {
    let failure = lock.withLock { () -> DiskSnapshotError? in
      record("delete \(snapshot.date)")
      return deleteFailure ?? deleteFailures[snapshot.date]
    }
    if let failure {
      throw failure
    }
    lock.withLock {
      _ = existing.remove(snapshot.date)
    }
  }

  func mountedSnapshotName(at mountPoint: URL) -> String? {
    lock.withLock {
      record("isMounted \(mountPoint.path)")
      return mounted[mountPoint.path]
    }
  }

  func existingSnapshotDates() async throws -> Set<String> {
    let failure = lock.withLock { () -> DiskSnapshotError? in
      record("list")
      return listFailure
    }
    if let failure {
      throw failure
    }
    return lock.withLock { existing.union(extraExisting) }
  }

  private func record(_ entry: String) {
    recorded.append(entry)
    timeline?.record(entry)
  }
}

final class FakeRestoreDirectories: @unchecked Sendable {
  private let lock = NSLock()
  private var existing: Set<String>
  private var attempted: [String] = []
  private var recordedMoves: [String] = []
  private var removed: [String] = []
  private var unstagedNames: Set<String> = []
  private var failingMoveNames: Set<String> = []
  private var removalFailure: (any Error)?

  init(existing: Set<String> = []) {
    self.existing = existing
  }

  func add(_ path: String) {
    lock.withLock { _ = existing.insert(path) }
  }

  func leaveUnstaged(_ name: String) {
    lock.withLock { _ = unstagedNames.insert(name) }
  }

  func failMoving(_ name: String) {
    lock.withLock { _ = failingMoveNames.insert(name) }
  }

  func failRemovals(with error: any Error) {
    lock.withLock { removalFailure = error }
  }

  var attempts: [String] {
    lock.withLock { attempted }
  }

  func create(_ url: URL) -> Bool {
    lock.withLock {
      attempted.append(url.path)
      return existing.insert(url.path).inserted
    }
  }

  func stage(_ invocation: ResticInvocation) {
    guard invocation.arguments.first == "restore", let target = argumentAfter(invocation.arguments, "--target")
    else { return }
    let names = zip(invocation.arguments, invocation.arguments.dropFirst()).compactMap { flag, value in
      flag == "--include" ? Self.unescaped(value) : nil
    }
    lock.withLock {
      for name in names where !unstagedNames.contains(name) {
        existing.insert(target + "/" + name)
      }
    }
  }

  private static func unescaped(_ pattern: String) -> String {
    var name = ""
    var escaping = false
    for scalar in pattern.unicodeScalars.dropFirst() {
      if !escaping, scalar == "\\" {
        escaping = true
        continue
      }
      escaping = false
      name.unicodeScalars.append(scalar)
    }
    return name
  }

  var moves: [String] {
    lock.withLock { recordedMoves }
  }

  var removals: [String] {
    lock.withLock { removed }
  }

  func move(_ source: URL, _ destination: URL) throws -> Bool {
    try lock.withLock {
      if failingMoveNames.contains(source.lastPathComponent) {
        throw POSIXError(.EIO)
      }
      guard existing.contains(source.path) else { throw POSIXError(.ENOENT) }
      guard existing.insert(destination.path).inserted else { return false }
      existing.remove(source.path)
      recordedMoves.append("\(source.path) -> \(destination.path)")
      return true
    }
  }

  func remove(_ url: URL) throws {
    try lock.withLock {
      removed.append(url.path)
      if let removalFailure {
        throw removalFailure
      }
      existing = existing.filter { $0 != url.path && !$0.hasPrefix(url.path + "/") }
    }
  }
}

struct CloudOnlyScanCall: Equatable {
  var folders: [String]
  var excludes: [String]
}

final class FakeCloudOnlyScanner: CloudOnlyScanning, @unchecked Sendable {
  private let lock = NSLock()
  private let cloudOnly: Set<String>
  private let result: CloudOnlySkip?
  private let hangs: Bool
  private var recorded: [CloudOnlyScanCall] = []
  private var wasCancelled = false

  init(cloudOnly: Set<String> = [], result: CloudOnlySkip? = CloudOnlySkip(), hangs: Bool = false) {
    self.cloudOnly = cloudOnly
    self.result = result
    self.hangs = hangs
  }

  var calls: [CloudOnlyScanCall] {
    lock.withLock { recorded }
  }

  var cancelled: Bool {
    lock.withLock { wasCancelled }
  }

  func isCloudOnly(_ path: String) -> Bool {
    cloudOnly.contains(path)
  }

  func scan(folders: [String], excludes: [String]) async -> CloudOnlySkip? {
    lock.withLock { recorded.append(CloudOnlyScanCall(folders: folders, excludes: excludes)) }
    if hangs {
      try? await Task.sleep(for: .seconds(3600))
      lock.withLock { wasCancelled = Task.isCancelled }
      return nil
    }
    return result
  }
}

final class TokenLog: @unchecked Sendable {
  private let lock = NSLock()
  private var stored: [String] = []

  func append(_ token: String) {
    lock.withLock { stored.append(token) }
  }

  var values: [String] {
    lock.withLock { stored }
  }
}

final class Counter: @unchecked Sendable {
  private let lock = NSLock()
  private var stored = 0

  func increment() {
    lock.withLock { stored += 1 }
  }

  var value: Int {
    lock.withLock { stored }
  }
}

final class FixedClock: @unchecked Sendable {
  private let lock = NSLock()
  private let wallStep: TimeInterval
  private let elapsedBase = ContinuousClock.now
  private var ticks = 0
  private var elapsedTicks = 0

  init(wallStep: TimeInterval = 1) {
    self.wallStep = wallStep
  }

  func now() -> Date {
    lock.withLock {
      let date = Date(timeIntervalSince1970: 1_700_000_000) + Double(ticks) * wallStep
      ticks += 1
      return date
    }
  }

  func elapsedNow() -> ContinuousClock.Instant {
    lock.withLock {
      let instant = elapsedBase + .seconds(elapsedTicks)
      elapsedTicks += 1
      return instant
    }
  }
}

final class FakeNetworkChanges: @unchecked Sendable {
  private let lock = NSLock()
  private var continuations: [AsyncStream<Void>.Continuation] = []
  private var terminated = 0

  func stream() -> AsyncStream<Void> {
    let (stream, continuation) = AsyncStream<Void>.makeStream()
    continuation.onTermination = { _ in self.lock.withLock { self.terminated += 1 } }
    lock.withLock { continuations.append(continuation) }
    return stream
  }

  func change() {
    for continuation in lock.withLock({ continuations }) {
      continuation.yield()
    }
  }

  var terminatedCount: Int {
    lock.withLock { terminated }
  }
}

final class FakeUploadTicks: @unchecked Sendable {
  let stream: AsyncStream<ContinuousClock.Instant>
  private let continuation: AsyncStream<ContinuousClock.Instant>.Continuation
  let base = ContinuousClock.now

  init() {
    (stream, continuation) = AsyncStream<ContinuousClock.Instant>.makeStream()
  }

  func tick(atSecond second: Double) {
    continuation.yield(base + .milliseconds(Int(second * 1000)))
  }
}

final class Barrier: @unchecked Sendable {
  private let lock = NSLock()
  private let timeout: Duration
  private var remaining: Int
  private var waits: [CheckedContinuation<Bool, Never>] = []

  init(parties: Int, timeout: Duration = .seconds(10)) {
    remaining = parties
    self.timeout = timeout
  }

  func arriveAndWait() async {
    let met = await withCheckedContinuation { (wait: CheckedContinuation<Bool, Never>) in
      let released = lock.withLock { () -> [CheckedContinuation<Bool, Never>] in
        remaining -= 1
        waits.append(wait)
        guard remaining <= 0 else { return [] }
        defer { waits = [] }
        return waits
      }
      for waiting in released {
        waiting.resume(returning: true)
      }
      if released.isEmpty {
        let timeout = timeout
        Task {
          try? await Task.sleep(for: timeout)
          self.expire()
        }
      }
    }
    if !met {
      Issue.record("Not every party reached the barrier within \(timeout)")
    }
  }

  private func expire() {
    let expired = lock.withLock { () -> [CheckedContinuation<Bool, Never>] in
      defer { waits = [] }
      return waits
    }
    for waiting in expired {
      waiting.resume(returning: false)
    }
  }
}

final class ActivityLog: @unchecked Sendable {
  private let lock = NSLock()
  private var stored: [EngineActivity] = []

  func record(_ activity: EngineActivity) {
    lock.withLock { stored.append(activity) }
  }

  var all: [EngineActivity] {
    lock.withLock { stored }
  }

  func waitForCount(_ count: Int, timeout: Duration = .seconds(5)) async {
    let deadline = ContinuousClock.now + timeout
    while all.count < count, ContinuousClock.now < deadline {
      try? await Task.sleep(for: .milliseconds(5))
    }
  }
}

let testMasterKey = String(repeating: "00112233445566778899aabbccddeeff", count: 2)
let testServerURL = URL(string: "http://server.test/yucca.json")!
let testAPIRoot = URL(string: "http://server.test/api")!

struct EngineFixture {
  var environment: EngineEnvironment
  var api: FakeAPI
  var restic: FakeRestic
  var proxy: FakeProxyLauncher
  var secrets: InMemorySecretStore
  var discoverCount: Counter
  var apiTokens: TokenLog
  var diskSnapshots: FakeDiskSnapshots
  var restoreDirectories: FakeRestoreDirectories
  var s3: FakeS3Bucket
}

extension EngineFixture {
  func deliveredCalls(_ engine: BackupEngine) async -> [APICall] {
    await engine.flushOutbox()
    return await api.calls
  }

  func deliveredLogs(_ engine: BackupEngine) async -> [StructuredLog] {
    await engine.flushOutbox()
    return await api.logs
  }
}

func makeFixture(
  connectionsMath: String = "16", packSizeMiB: Int = 16, token: String? = "tok", masterKey: String? = testMasterKey,
  appVersion: String = "dev", telemetryTimeout: Duration = .seconds(10),
  diskSnapshots: FakeDiskSnapshots = FakeDiskSnapshots(), snapshotDirectory: URL? = nil,
  clock: FixedClock = FixedClock(),
  dataVolumePath: @escaping @Sendable (String) -> String? = { _ in nil },
  cloudOnlyScanner: any CloudOnlyScanning = NoCloudOnlyScan(),
  uploadTicks: @escaping @Sendable () -> AsyncStream<ContinuousClock.Instant> = { AsyncStream { $0.finish() } },
  networkChanges: @escaping @Sendable () -> AsyncStream<Void> = { AsyncStream { $0.finish() } },
  s3Secret: String? = nil, s3: FakeS3Bucket = FakeS3Bucket()
) -> EngineFixture {
  let api = FakeAPI()
  let restic = FakeRestic()
  let proxy = FakeProxyLauncher()
  var secretValues: [SecretKey: String] = [:]
  if let token {
    secretValues[.accessToken] = token
  }
  if let masterKey {
    secretValues[.masterKey] = masterKey
  }
  if let s3Secret {
    secretValues[.s3SecretAccessKey] = s3Secret
  }
  let secrets = InMemorySecretStore(secretValues)
  let discoverCount = Counter()
  let apiTokens = TokenLog()
  let restoreDirectories = FakeRestoreDirectories()
  restic.onSuccess { restoreDirectories.stage($0) }
  let environment = EngineEnvironment(
    secrets: secrets,
    discover: { _ in
      discoverCount.increment()
      return ServerInfo(
        apiRoot: testAPIRoot, resticPackSizeMiB: packSizeMiB, connectionsMath: connectionsMath)
    },
    makeAPI: { _, token in
      apiTokens.append(token)
      return api
    },
    restic: restic,
    proxyLauncher: proxy,
    cacheDirectory: URL(fileURLWithPath: "/tmp/cache"),
    home: "/Users/test",
    processorCount: 8,
    now: { clock.now() },
    elapsedNow: { clock.elapsedNow() },
    appVersion: appVersion,
    telemetryTimeout: telemetryTimeout,
    diskSnapshots: diskSnapshots,
    snapshotDirectory: snapshotDirectory,
    dataVolumePath: dataVolumePath,
    createRestoreDirectory: { restoreDirectories.create($0) },
    createRestoreStaging: { restoreDirectories.create($0) },
    moveRestoredItem: { try restoreDirectories.move($0, $1) },
    removeRestoreStaging: { try restoreDirectories.remove($0) },
    cloudOnlyScanner: cloudOnlyScanner,
    cloudOnlyScanPriority: .medium,
    uploadTicks: uploadTicks,
    networkChanges: networkChanges,
    s3Transport: { _ in s3 },
    newRepositoryId: { "s3-new-repo" })
  return EngineFixture(
    environment: environment, api: api, restic: restic, proxy: proxy, secrets: secrets,
    discoverCount: discoverCount, apiTokens: apiTokens, diskSnapshots: diskSnapshots,
    restoreDirectories: restoreDirectories, s3: s3)
}

func testConfig(
  repositoryId: String? = "repo-1", folders: [String] = ["/data"], consented: Bool = true
) -> AppConfig {
  var config = AppConfig.defaults(host: "test-host", home: "/Users/test")
  config.serverURL = testServerURL
  config.folders = folders
  config.excludes = []
  config.repositoryId = repositoryId
  if consented {
    config.telemetryConsentedAt = Date(timeIntervalSince1970: 1_690_000_000)
  }
  return config
}

func testS3Config(repositoryId: String? = "s3-repo", folders: [String] = ["/data"]) -> AppConfig {
  var config = testConfig(repositoryId: nil, folders: folders)
  config.useS3Storage(testS3Storage)
  config.setRepositoryId(repositoryId, for: .s3)
  return config
}

func testBothConfig(
  futoRepositoryId: String = "repo-1", s3RepositoryId: String = "s3-repo", order: DestinationOrder? = nil
) -> AppConfig {
  var config = testS3Config(repositoryId: s3RepositoryId)
  config.repositoryId = futoRepositoryId
  config.destinationOrder = order
  return config
}

struct NotASingleDestinationRun: Error {}

extension BackupEngine {
  func backup(config: AppConfig, onActivity: @escaping @Sendable (EngineActivity) -> Void) async throws -> RunRecord {
    let run = try await backup(
      config: config, destinations: config.destinationsWithRepositories, onActivity: onActivity)
    guard run.records.count == 1, let record = run.records.values.first else { throw NotASingleDestinationRun() }
    return record
  }
}

func argumentAfter(_ arguments: [String], _ flag: String) -> String? {
  guard let index = arguments.firstIndex(of: flag), arguments.indices.contains(index + 1) else {
    return nil
  }
  return arguments[index + 1]
}
