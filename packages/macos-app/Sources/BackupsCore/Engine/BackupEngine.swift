import Foundation

public actor BackupEngine {
  struct Session: Sendable {
    var proxy: (any ResticProxyHandle)?
    var context: ResticContext

    func stop() async {
      await proxy?.stop()
    }
  }

  struct BackupLane: Sendable {
    let destination: Destination
    let repositoryId: String
    let throttle: Throttle
    var api: (any YuccaRepositoryAPI)?
    var session: Session?
    var result: ResticResult?
    var interruption: (any Error)?
    var summary: BackupSummary?
    var lastError: String?
    var status: BackupStatus = .failed
    var message: String?
    var failureDetail: String?
    var caughtFailure: (any Error)?
    var warnings: BackupWarnings?
    var snapshotFailure: DiskSnapshotError?

    init(destination: Destination, repositoryId: String, throttle: Throttle) {
      self.destination = destination
      self.repositoryId = repositoryId
      self.throttle = throttle
    }

    var isReady: Bool { session != nil }

    var keptWarnings: BackupWarnings? {
      status == .warn ? warnings.flatMap { $0.total > 0 ? $0 : nil } : nil
    }
  }

  struct RunTelemetry {
    let api: any YuccaRepositoryAPI
    let repositoryId: String

    init?(_ lane: BackupLane) {
      guard let api = lane.api else { return nil }
      self.api = api
      repositoryId = lane.repositoryId
    }
  }

  struct BackupSource: Sendable {
    var paths: [String]
    var excludes: [String]
    var currentDirectory: String?
    var tags: [String] = []
    var snapshotMounts: [String] = []
  }

  final class SnapshotHold {
    var snapshot: DiskSnapshot?
    var mountPoint: URL?
    var journal: URL?
    var lock: SnapshotLock?
    var mounted = false
    var cleanedUp = false

    var isPending: Bool { snapshot != nil && !cleanedUp }
  }

  private struct SnapshotRemoval {
    var error: DiskSnapshotError?
    var deleted: Bool
  }

  private final class Outbox: @unchecked Sendable {
    private let continuation: AsyncStream<@Sendable () async -> Void>.Continuation
    private let consumer: Task<Void, Never>

    init(timeout: Duration) {
      let (stream, continuation) = AsyncStream<@Sendable () async -> Void>.makeStream()
      self.continuation = continuation
      self.consumer = Task {
        for await job in stream {
          await withTaskGroup(of: Void.self) { group in
            group.addTask { await job() }
            group.addTask { try? await Task.sleep(for: timeout) }
            _ = await group.next()
            group.cancelAll()
          }
        }
      }
    }

    func enqueue(_ job: @escaping @Sendable () async -> Void) {
      continuation.yield(job)
    }

    func flush() async {
      await withCheckedContinuation { (wait: CheckedContinuation<Void, Never>) in
        continuation.yield { wait.resume() }
      }
    }

    deinit {
      continuation.finish()
    }
  }

  let environment: EngineEnvironment
  private let outbox: Outbox
  var running = false
  private var staleCleanupTask: Task<Void, Never>?
  private var serverCache: [URL: ServerInfo] = [:]
  private var futoResticCache: Bool?
  private var reportedSchedule: ReportedSchedule?
  private(set) var desiredSchedule: ReportedSchedule?
  private var scheduleDelivery: Task<Void, Never>?

  struct ReportedSchedule: Equatable {
    var serverURL: URL
    var token: String
    var repositoryId: String
    var report: ScheduleReport
  }

  public init(environment: EngineEnvironment) {
    self.environment = environment
    self.outbox = Outbox(timeout: environment.telemetryTimeout)
  }

  public func flushOutbox() async {
    await outbox.flush()
  }

  public func masterKey() throws -> String {
    if let stored = try environment.secrets.get(.masterKey) {
      return stored
    }
    let generated = RepositoryKeys.generateMasterKey()
    try environment.secrets.set(generated, for: .masterKey)
    return generated
  }

  public func storedMasterKey() throws -> String? {
    try environment.secrets.get(.masterKey)
  }

  public func importMasterKey(_ input: String) throws {
    guard let key = RepositoryKeys.normalizedMasterKey(input) else {
      throw RepositoryKeysError.invalidMasterKey
    }
    try environment.secrets.set(key, for: .masterKey)
  }

  public func setUpRepository(
    config: AppConfig, destination: Destination = .futo, offeringExisting: Bool
  ) async throws -> RepositorySetup {
    if offeringExisting, config.repositoryId(for: destination) == nil {
      let existing = try await macRepositories(config: config, destination: destination)
      if !existing.isEmpty, let masterKey = try storedMasterKey() {
        return .chooseExisting(existing, masterKey: masterKey)
      }
      try Task.checkCancellation()
    }
    return .ready(repositoryId: try await ensureRepository(config: config, destination: destination))
  }

  public func reportSchedule(config: AppConfig, timeZone: TimeZone) async {
    guard config.usesFuto, let repositoryId = config.repositoryId, let token = try? accessToken() else {
      return
    }
    desiredSchedule = ReportedSchedule(
      serverURL: config.serverURL, token: token, repositoryId: repositoryId,
      report: config.scheduleReport(timeZone: timeZone))
    let previous = scheduleDelivery
    let delivery = Task {
      await previous?.value
      await self.deliverDesiredSchedule()
    }
    scheduleDelivery = delivery
    await delivery.value
  }

  private func deliverDesiredSchedule() async {
    guard let desired = desiredSchedule, desired != reportedSchedule,
      let server = try? await serverInfo(for: desired.serverURL)
    else { return }
    let api = environment.makeAPI(server.apiRoot, desired.token)
    do {
      try await api.reportSchedule(repositoryId: desired.repositoryId, report: desired.report)
      reportedSchedule = desired
    } catch {}
  }

  public func ensureRepository(config: AppConfig, destination: Destination = .futo) async throws -> String {
    if running {
      throw EngineError.busy
    }
    running = true
    defer { running = false }
    if let repositoryId = config.repositoryId(for: destination) {
      return repositoryId
    }
    let token = try accessToken(for: destination)
    let api = try await repositoryAPI(destination: destination, config: config, token: token)
    let masterKey = try requireMasterKey()
    let createdId = try await createRepositoryId(destination: destination, config: config, api: api)
    let session = try await startSession(
      config: config, destination: destination, repositoryId: createdId, masterKey: masterKey, token: token)
    let result: ResticResult
    do {
      result = try await environment.restic.run(ResticCommand.initialize(session.context), onLine: { _ in })
    } catch {
      await session.stop()
      throw error
    }
    await session.stop()
    guard result.exitCode == ResticExitCode.success else {
      throw EngineError.restic(
        code: result.exitCode,
        message: ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode))
    }
    if destination == .s3 {
      try await S3Repositories(client: try s3Client(requireS3Storage(config))).writeMetadata(
        repositoryId: createdId, name: config.host, connectionType: Self.connectionType)
    }
    await report(
      api, config: config, "Created repository", ["repositoryId": .string(createdId)])
    return createdId
  }

  private func createRepositoryId(
    destination: Destination, config: AppConfig, api: (any YuccaRepositoryAPI)?
  ) async throws -> String {
    guard destination == .futo else { return environment.newRepositoryId() }
    guard let api else { throw EngineError.notLoggedIn }
    return try await api.createRepository(name: config.host).id
  }

  public func backup(
    config: AppConfig, destinations: [Destination], onActivity: @escaping @Sendable (EngineActivity) -> Void
  ) async throws -> BackupRun {
    if running {
      throw EngineError.busy
    }
    let order = config.backupOrder
    let targets = try order.sorted(destinations).map { destination in
      guard let repositoryId = config.repositoryId(for: destination) else { throw EngineError.noRepository }
      return (destination: destination, repositoryId: repositoryId)
    }
    guard !targets.isEmpty else {
      throw EngineError.noRepository
    }
    guard !config.folders.isEmpty else {
      throw EngineError.noFolders
    }
    let token = destinations.contains(.futo) ? try accessToken() : nil
    let masterKey = try requireMasterKey()
    running = true
    defer { running = false }
    let startedAt = environment.now()
    let startedElapsed = environment.elapsedNow()
    onActivity(.preparing)
    let together = order.runsTogether
    let progress = RunProgress(destinations: targets.map(\.destination), together: together, onActivity: onActivity)
    let throttle = together ? config.throttle.shared(by: targets.count) : config.throttle
    var lanes = await eachLane(
      targets.map { BackupLane(destination: $0.destination, repositoryId: $0.repositoryId, throttle: throttle) }
    ) { lane in
      await self.prepare(lane, config: config, token: token, masterKey: masterKey)
    }
    var cloudOnlyScan: Task<CloudOnlySkip?, Never>?
    let cloudOnlyScanFinished = OnceFlag()
    var everyFolderCloudOnly = false
    var snapshotMounted = false
    if lanes.contains(where: \.isReady) {
      let telemetry = lanes.lazy.filter(\.isReady).compactMap(RunTelemetry.init).first
      let scanner = environment.cloudOnlyScanner
      let folders = config.folders.filter { !scanner.isCloudOnly($0) }
      cloudOnlyScan = Task.detached(priority: environment.cloudOnlyScanPriority) {
        let result = await scanner.scan(folders: config.folders, excludes: config.excludes)
        cloudOnlyScanFinished.set()
        return result
      }
      let hold = SnapshotHold()
      do {
        guard !folders.isEmpty else {
          everyFolderCloudOnly = true
          throw CloudOnlyError.everyFolderIsCloudOnly
        }
        let source = try await prepareSource(config: config, folders: folders, hold: hold, telemetry: telemetry)
        if together {
          lanes = await eachLane(lanes) { lane in
            let backedUp = await self.backUp(
              lane, source: source, config: config, onActivity: progress.reporter(for: lane.destination))
            progress.ended(lane.destination)
            return backedUp
          }
          await releaseSnapshot(hold, after: lanes, config: config, telemetry: telemetry, onActivity: onActivity)
          lanes = await eachLane(lanes) { lane in
            await self.finish(lane, source: source, config: config, onActivity: onActivity)
          }
        } else {
          for index in lanes.indices {
            if Task.isCancelled, lanes[index].isReady {
              lanes[index] = await failed(lanes[index], CancellationError(), config: config)
            } else {
              lanes[index] = await backUp(
                lanes[index], source: source, config: config,
                onActivity: progress.reporter(for: lanes[index].destination))
            }
            if index == lanes.indices.last {
              await releaseSnapshot(hold, after: lanes, config: config, telemetry: telemetry, onActivity: onActivity)
            }
            lanes[index] = await finish(lanes[index], source: source, config: config, onActivity: onActivity)
          }
        }
      } catch {
        let snapshotFailure = error as? DiskSnapshotError
        lanes = await eachLane(lanes) { lane in
          guard lane.isReady else { return lane }
          var failed = await self.failed(lane, error, config: config)
          failed.snapshotFailure = snapshotFailure
          return failed
        }
      }
      snapshotMounted = hold.mounted
    }
    let scanned = await cloudOnlySkips(
      cloudOnlyScan, finished: cloudOnlyScanFinished, onActivity: onActivity,
      awaited: everyFolderCloudOnly || lanes.contains { $0.status == .complete || $0.status == .warn })
    let finishedAt = environment.now()
    let durationMs = Int(startedElapsed.duration(to: environment.elapsedNow()) / .milliseconds(1))
    var records: [Destination: RunRecord] = [:]
    for lane in lanes {
      let succeeded = lane.status == .complete || lane.status == .warn
      let cloudOnlySkipped = succeeded || everyFolderCloudOnly ? scanned : nil
      await reportEnd(
        lane, config: config, durationMs: durationMs, snapshotMounted: snapshotMounted,
        cloudOnlySkipped: cloudOnlySkipped)
      records[lane.destination] = RunRecord(
        startedAt: startedAt, finishedAt: finishedAt, status: lane.status, snapshotId: lane.summary?.snapshotId,
        filesNew: lane.summary?.filesNew, dataAdded: lane.summary?.dataAdded, message: lane.message,
        cloudOnlySkipped: cloudOnlySkipped.flatMap { $0.count > 0 ? $0 : nil }, warnings: lane.keptWarnings)
    }
    return BackupRun(records: records)
  }

  private func releaseSnapshot(
    _ hold: SnapshotHold, after lanes: [BackupLane], config: AppConfig, telemetry: RunTelemetry?,
    onActivity: @Sendable (EngineActivity) -> Void
  ) async {
    if hold.isPending, lanes.contains(where: { $0.result != nil }) {
      onActivity(.finishing(.removingDiskSnapshot))
    }
    await removeSnapshot(hold, config: config, telemetry: telemetry)
  }

  private func eachLane(
    _ lanes: [BackupLane], _ body: @escaping @Sendable (BackupLane) async -> BackupLane
  ) async -> [BackupLane] {
    await withTaskGroup(of: (Int, BackupLane).self) { group in
      for (index, lane) in lanes.enumerated() {
        group.addTask { (index, await body(lane)) }
      }
      var updated = lanes
      for await (index, lane) in group {
        updated[index] = lane
      }
      return updated
    }
  }

  private func prepare(_ lane: BackupLane, config: AppConfig, token: String?, masterKey: String) async -> BackupLane {
    var lane = lane
    do {
      let api = try await repositoryAPI(destination: lane.destination, config: config, token: token)
      lane.api = api
      let repositoryId = lane.repositoryId
      await report(api, config: config, "Running backup", ["repositoryId": .string(repositoryId)])
      if let api {
        outbox.enqueue {
          try? await api.submitBackupStart(repositoryId: repositoryId)
        }
      }
      let session = try await startSession(
        config: config, destination: lane.destination, repositoryId: repositoryId, masterKey: masterKey,
        token: token, throttle: lane.throttle)
      lane.session = session
      _ = try await runRestic(ResticCommand.unlock(session.context), interrupting: session.proxy)
      try Task.checkCancellation()
    } catch {
      return await failed(lane, error, config: config)
    }
    return lane
  }

  private func failed(_ lane: BackupLane, _ error: any Error, config: AppConfig) async -> BackupLane {
    var lane = lane
    await lane.session?.stop()
    lane.session = nil
    lane.result = nil
    if error is CancellationError || (Task.isCancelled && ErrorMessage.isCancellation(error)) {
      lane.status = .cancelled
    } else {
      let server = config.displayName(for: lane.destination)
      lane.status = .failed
      lane.message =
        ErrorMessage.text(for: error, server: server) ?? ConnectionFailure.unreachable.message(server: server)
      lane.failureDetail = String(describing: error)
      lane.caughtFailure = error
    }
    return lane
  }

  private func prepareSource(
    config: AppConfig, folders: [String], hold: SnapshotHold, telemetry: RunTelemetry?
  ) async throws -> BackupSource {
    let relatives = folders.map { environment.dataVolumePath($0) }
    var source = BackupSource(paths: folders, excludes: config.excludes)
    guard config.usesDiskSnapshots && relatives.contains(where: { $0 != nil }) else { return source }
    do {
      guard let snapshotDirectory = environment.snapshotDirectory else {
        throw DiskSnapshotError.unavailable
      }
      await staleCleanupTask?.value
      let mountPoint = snapshotDirectory.appendingPathComponent("Volume")
      let journal = snapshotDirectory.appendingPathComponent("pending.json")
      let lockFile = snapshotDirectory.appendingPathComponent("lock")
      hold.mountPoint = mountPoint
      hold.journal = journal
      try? FileManager.default.createDirectory(
        at: snapshotDirectory,
        withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700]
      )
      try? FileManager.default.setAttributes(
        [.posixPermissions: 0o700], ofItemAtPath: snapshotDirectory.path)
      guard let lock = SnapshotLock.acquire(at: lockFile) else {
        throw DiskSnapshotError.createFailed("another backup is using disk snapshots")
      }
      hold.lock = lock
      let staleErrors = await Task {
        await self.cleanUpStaleSnapshots(directory: snapshotDirectory)
      }.value
      for error in staleErrors {
        await report(
          telemetry, config: config, "Failed to remove disk snapshot", ["error": .string(error.telemetryCode)])
      }
      let pending = try readJournal(journal)
      let snapshot = try await Task {
        try await self.environment.diskSnapshots.create()
      }.value
      hold.snapshot = snapshot
      do {
        try writeJournal(pending + [snapshot], to: journal)
      } catch {
        throw DiskSnapshotError.createFailed("could not record the snapshot")
      }
      try Task.checkCancellation()
      try await Task {
        try await self.environment.diskSnapshots.mount(snapshot, at: mountPoint)
      }.value
      guard environment.diskSnapshots.mountedSnapshotName(at: mountPoint) == snapshot.name else {
        throw DiskSnapshotError.mountFailed("the snapshot is not mounted")
      }
      hold.mounted = true
      try Task.checkCancellation()
      let resolvedMount = DataVolume.resolvedPath(mountPoint.path)
      source.paths = folders.indices.map { relatives[$0] ?? folders[$0] }
      for exclude in config.excludes {
        if let relative = DataVolume.snapshotRelativePath(exclude) {
          source.excludes.append(relative == "." ? resolvedMount : resolvedMount + "/" + relative)
        }
      }
      source.currentDirectory = resolvedMount
      source.tags = ["disk-snapshot"]
      source.snapshotMounts = [resolvedMount, mountPoint.path]
      return source
    } catch {
      await removeSnapshot(hold, config: config, telemetry: telemetry)
      if !(error is CancellationError) {
        await report(
          telemetry, config: config, "Failed to create disk snapshot",
          [
            "error": .string(
              (error as? DiskSnapshotError)?.telemetryCode ?? String(describing: type(of: error)))
          ])
      }
      throw error
    }
  }

  private func removeSnapshot(_ hold: SnapshotHold, config: AppConfig, telemetry: RunTelemetry?) async {
    defer {
      hold.lock?.release()
      hold.lock = nil
    }
    guard hold.isPending, let snapshot = hold.snapshot, let mountPoint = hold.mountPoint, let journal = hold.journal
    else { return }
    hold.cleanedUp = true
    let removal = await Task {
      await self.removeSnapshot(snapshot, mountPoint: mountPoint)
    }.value
    if removal.deleted {
      do {
        try writeJournal(readJournal(journal).filter { $0 != snapshot }, to: journal)
      } catch {
        await report(
          telemetry, config: config, "Failed to remove disk snapshot",
          ["error": .string((error as? DiskSnapshotError)?.telemetryCode ?? String(describing: type(of: error)))])
      }
    }
    if let error = removal.error {
      await report(telemetry, config: config, "Failed to remove disk snapshot", ["error": .string(error.telemetryCode)])
    }
  }

  private func backUp(
    _ lane: BackupLane, source: BackupSource, config: AppConfig,
    onActivity: @escaping @Sendable (EngineActivity) -> Void
  ) async -> BackupLane {
    guard var session = lane.session else { return lane }
    var lane = lane
    if lane.destination == .s3 {
      session.context.uploadLimitKiB = s3UploadLimitKiB(lane.throttle)
      lane.session = session
    }
    let output = BackupOutput()
    do {
      lane.result = try await runBackupCommand(
        ResticCommand.backup(
          session.context, paths: source.paths, excludes: source.excludes, host: config.host,
          currentDirectory: source.currentDirectory, tags: source.tags),
        proxy: session.proxy, throttle: lane.throttle, output: output, onActivity: onActivity)
      lane.summary = output.summary
      lane.lastError = output.lastError
    } catch {
      lane.interruption = error
    }
    return lane
  }

  private func finish(
    _ lane: BackupLane, source: BackupSource, config: AppConfig,
    onActivity: @escaping @Sendable (EngineActivity) -> Void
  ) async -> BackupLane {
    guard let session = lane.session else { return lane }
    if let interruption = lane.interruption {
      return await failed(lane, interruption, config: config)
    }
    guard let result = lane.result else { return lane }
    var lane = lane
    let api = lane.api
    let repositoryId = lane.repositoryId
    if result.exitCode == ResticExitCode.success {
      lane.status = .complete
    } else if result.exitCode == ResticExitCode.couldNotReadSource {
      lane.status = .warn
      let collected = BackupWarnings.collect(stderr: result.stderr, snapshotMounts: source.snapshotMounts)
      lane.warnings = collected
      lane.message =
        collected.summary
        ?? BackupWarnings.livePaths(
          in: ResticOutput.lastItemError(stderr: result.stderr) ?? lane.lastError
            ?? ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode),
          snapshotMounts: source.snapshotMounts)
    } else {
      lane.status = .failed
      let detail = ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode)
      lane.message = ErrorMessage.resticText(detail, server: config.displayName(for: lane.destination))
      lane.failureDetail = detail
    }
    var pruneInterrupted = false
    let retention = config.snapshotRetention
    let forgetInvocation = ResticCommand.forget(session.context, host: config.host, retention: retention)
    if lane.status == .complete, case .policy = retention, forgetInvocation == nil {
      lane.message = "FUTO Backups kept the old snapshots because the snapshot retention setting is not valid"
      await report(
        api, config: config, "Skipped repository prune",
        ["repositoryId": .string(repositoryId), "error": .string("invalid retention policy")])
    }
    if lane.status == .complete, let forgetInvocation {
      onActivity(.pruning)
      await report(
        api, config: config, "Running repository prune",
        [
          "repositoryId": .string(repositoryId),
          "retentionPolicy": .string(retention.telemetryValue),
        ])
      var pruneError: String?
      do {
        let forget = try await runRestic(forgetInvocation, interrupting: session.proxy)
        if forget.exitCode != ResticExitCode.success {
          let detail = ResticOutput.errorMessage(stderr: forget.stderr, exitCode: forget.exitCode)
          pruneError = detail
          lane.message = "Could not delete old snapshots: " + detail
        }
      } catch is CancellationError {
        pruneInterrupted = true
        pruneError = "cancelled"
        lane.message = "Deleting old snapshots stopped early"
      } catch {
        pruneError = String(describing: error)
        lane.message = "Could not delete old snapshots: \(error.localizedDescription)"
      }
      if let pruneError {
        await report(
          api, config: config, "Finished repository prune",
          ["repositoryId": .string(repositoryId), "error": .string(pruneError)])
      } else {
        await report(api, config: config, "Finished repository prune", ["repositoryId": .string(repositoryId)])
      }
    }
    if let api, lane.status == .complete || lane.status == .warn, !pruneInterrupted {
      var totalSize: Int64?
      var statsError: String?
      do {
        let stats = try await runRestic(ResticCommand.stats(session.context), interrupting: session.proxy)
        if stats.exitCode == ResticExitCode.success {
          do {
            totalSize = try ResticOutput.parseStatsTotalSize(stats.stdout)
          } catch {
            statsError = String(describing: error)
          }
        } else {
          statsError = ResticOutput.errorMessage(stderr: stats.stderr, exitCode: stats.exitCode)
        }
      } catch {
        if !(error is CancellationError) {
          statsError = String(describing: error)
        }
      }
      if let statsError {
        await report(
          api, config: config, "Failed to read repository stats",
          ["repositoryId": .string(repositoryId), "error": .string(statsError)])
      }
      if let totalSize {
        outbox.enqueue {
          try? await api.submitRepositorySize(repositoryId: repositoryId, sizeBytes: totalSize)
        }
      }
    }
    await session.stop()
    lane.session = nil
    return lane
  }

  private func cloudOnlySkips(
    _ scan: Task<CloudOnlySkip?, Never>?, finished: OnceFlag, onActivity: @Sendable (EngineActivity) -> Void,
    awaited: Bool
  ) async -> CloudOnlySkip? {
    guard let scan else { return nil }
    guard awaited else {
      scan.cancel()
      return nil
    }
    if !finished.isSet {
      onActivity(.finishing(.checkingCloudOnlyFiles))
    }
    return await withTaskCancellationHandler {
      await scan.value
    } onCancel: {
      scan.cancel()
    }
  }

  private func reportEnd(
    _ lane: BackupLane, config: AppConfig, durationMs: Int, snapshotMounted: Bool, cloudOnlySkipped: CloudOnlySkip?
  ) async {
    guard let api = lane.api else {
      if let caughtFailure = lane.caughtFailure {
        environment.logUnreportedFailure(caughtFailure)
      }
      return
    }
    let repositoryId = lane.repositoryId
    let status = lane.status
    outbox.enqueue {
      try? await api.submitBackupEnd(repositoryId: repositoryId, status: status, durationMs: durationMs)
    }
    var data: [String: TelemetryValue] = [
      "repositoryId": .string(repositoryId),
      "lastBackupStatus": .string(status.rawValue),
      "durationMs": .int(Int64(durationMs)),
      "diskSnapshot": .bool(snapshotMounted),
    ]
    if let cloudOnlySkipped {
      data["cloudOnlyFiles"] = .int(Int64(cloudOnlySkipped.count))
      data["cloudOnlySize"] = .string(cloudOnlySkipped.telemetrySizeBucket)
    }
    if let keptWarnings = lane.keptWarnings {
      data["warningCount"] = .int(Int64(keptWarnings.total))
    }
    if let snapshotFailure = lane.snapshotFailure {
      data["error"] = .string("disk snapshot: \(snapshotFailure.telemetryCode)")
    } else if status == .failed || status == .warn, let message = lane.message {
      data["error"] = .string(lane.failureDetail ?? message)
    }
    await report(api, config: config, "Backup finished", data)
  }

  private func runBackupCommand(
    _ invocation: ResticInvocation, proxy: (any ResticProxyHandle)?, throttle: Throttle, output: BackupOutput,
    onActivity: @escaping @Sendable (EngineActivity) -> Void
  ) async throws -> ResticResult {
    let tracker = BackingUpActivity(throttle: throttle, measured: proxy != nil)
    let sampler = proxy.map { proxy in
      let ticks = environment.uploadTicks()
      return Task.detached {
        for await instant in ticks {
          if let activity = tracker.sampled(proxy.uploadedBytes, at: instant) {
            onActivity(activity)
          }
        }
      }
    }
    do {
      let result = try await runRestic(
        invocation, interrupting: proxy,
        onLine: { line in
          let message = ResticOutput.parseLine(line)
          if case .status(let progress) = message {
            onActivity(tracker.progressed(progress))
          } else {
            output.record(message)
          }
        })
      sampler?.cancel()
      await sampler?.value
      return result
    } catch {
      sampler?.cancel()
      await sampler?.value
      throw error
    }
  }

  private func runRestic(
    _ invocation: ResticInvocation, interrupting proxy: (any ResticProxyHandle)?,
    onLine: @escaping @Sendable (String) -> Void = { _ in }
  ) async throws -> ResticResult {
    let restic = environment.restic
    return try await withTaskCancellationHandler {
      try await restic.run(invocation, onLine: onLine)
    } onCancel: {
      try? proxy?.networkChanged()
    }
  }

  private func readJournal(_ url: URL) throws -> [DiskSnapshot] {
    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      if isMissingFile(error) {
        return []
      }
      throw DiskSnapshotError.journalUnreadable
    }
    do {
      return try JSONDecoder().decode([DiskSnapshot].self, from: data)
    } catch {
      throw DiskSnapshotError.journalUnreadable
    }
  }

  private func writeJournal(_ entries: [DiskSnapshot], to url: URL) throws {
    if entries.isEmpty {
      do {
        try FileManager.default.removeItem(at: url)
      } catch {
        if !isMissingFile(error) {
          throw error
        }
      }
      return
    }
    try JSONEncoder().encode(entries).write(to: url, options: .atomic)
  }

  private func isMissingFile(_ error: any Error) -> Bool {
    let nsError = error as NSError
    let cocoaNotFound =
      nsError.domain == NSCocoaErrorDomain
      && (nsError.code == NSFileNoSuchFileError || nsError.code == NSFileReadNoSuchFileError)
    let posixNotFound = (error as? POSIXError).map { $0.code.rawValue == Int32(ENOENT) } ?? false
    return cocoaNotFound || posixNotFound
  }

  private func removeSnapshot(_ snapshot: DiskSnapshot, mountPoint: URL) async -> SnapshotRemoval {
    var firstError: DiskSnapshotError?
    if environment.diskSnapshots.mountedSnapshotName(at: mountPoint) == snapshot.name {
      do {
        try await environment.diskSnapshots.unmount(mountPoint)
      } catch {
        firstError = (error as? DiskSnapshotError) ?? .deleteFailed(String(describing: error))
      }
    }
    var deleted = false
    do {
      try await environment.diskSnapshots.delete(snapshot)
      deleted = true
    } catch {
      let mapped = (error as? DiskSnapshotError) ?? .deleteFailed(String(describing: error))
      if let dates = try? await environment.diskSnapshots.existingSnapshotDates(),
        !dates.contains(snapshot.date)
      {
        deleted = true
      } else if firstError == nil {
        firstError = mapped
      }
    }
    return SnapshotRemoval(error: firstError, deleted: deleted)
  }

  private func cleanUpStaleSnapshots(directory: URL) async -> [DiskSnapshotError] {
    let journal = directory.appendingPathComponent("pending.json")
    let mountPoint = directory.appendingPathComponent("Volume")
    let entries: [DiskSnapshot]
    do {
      entries = try readJournal(journal)
    } catch {
      return [(error as? DiskSnapshotError) ?? .journalUnreadable]
    }
    var kept: [DiskSnapshot] = []
    var errors: [DiskSnapshotError] = []
    for entry in entries {
      let removal = await removeSnapshot(entry, mountPoint: mountPoint)
      if !removal.deleted {
        kept.append(entry)
      }
      if let error = removal.error {
        errors.append(error)
      }
    }
    try? writeJournal(kept, to: journal)
    return errors
  }

  public func cleanUpStaleDiskSnapshots() async {
    guard let directory = environment.snapshotDirectory, !running else { return }
    let task = Task {
      guard let lock = SnapshotLock.acquire(at: directory.appendingPathComponent("lock")) else {
        return
      }
      _ = await self.cleanUpStaleSnapshots(directory: directory)
      lock.release()
    }
    staleCleanupTask = task
    await task.value
    staleCleanupTask = nil
  }

  private static let snapshotMountSuffix = "/Library/Application Support/FUTO Backups/Snapshot/Volume"

  private func mapSnapshotPaths(_ snapshots: [Snapshot]) -> [Snapshot] {
    var mounts: [String] = []
    if let snapshotDirectory = environment.snapshotDirectory {
      let mount = snapshotDirectory.appendingPathComponent("Volume").path
      mounts = [mount, DataVolume.resolvedPath(mount)]
    }
    return snapshots.map { snapshot in
      guard snapshot.tags.contains("disk-snapshot") else { return snapshot }
      var copy = snapshot
      copy.paths = snapshot.paths.map { Self.livePath(of: $0, mounts: mounts) }
      return copy
    }
  }

  private static func livePath(of path: String, mounts: [String]) -> String {
    for mount in mounts {
      if let live = livePath(of: path, mountedAt: mount) {
        return live
      }
    }
    var searchStart = path.startIndex
    while let match = path.range(of: snapshotMountSuffix, range: searchStart..<path.endIndex) {
      if let live = livePath(of: path, mountedAt: String(path[..<match.upperBound])) {
        return live
      }
      searchStart = match.upperBound
    }
    return path
  }

  private static func livePath(of path: String, mountedAt mount: String) -> String? {
    if path == mount {
      return "/"
    }
    if path.hasPrefix(mount + "/") {
      return "/" + path.dropFirst(mount.count + 1)
    }
    return nil
  }

  public func snapshots(config: AppConfig, destination: Destination = .futo) async throws -> [Snapshot] {
    guard let repositoryId = config.repositoryId(for: destination) else {
      throw EngineError.noRepository
    }
    let token = try accessToken(for: destination)
    let session = try await startSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: try requireMasterKey(),
      token: token)
    let api = try await repositoryAPI(destination: destination, config: config, token: token)
    let result: ResticResult
    do {
      result = try await environment.restic.run(ResticCommand.snapshots(session.context), onLine: { _ in })
    } catch {
      await session.stop()
      if !(error is CancellationError) {
        await report(
          api, config: config, "Failed to get repository snapshot listing",
          ["repositoryId": .string(repositoryId), "error": .string(String(describing: error))])
      }
      throw error
    }
    await session.stop()
    guard result.exitCode == ResticExitCode.success else {
      let detail = ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode)
      await report(
        api, config: config, "Failed to get repository snapshot listing",
        ["repositoryId": .string(repositoryId), "error": .string(detail)])
      throw EngineError.restic(code: result.exitCode, message: detail)
    }
    do {
      return mapSnapshotPaths(try ResticOutput.parseSnapshots(result.stdout)).sorted { $0.time > $1.time }
    } catch {
      await report(
        api, config: config, "Failed to get repository snapshot listing",
        ["repositoryId": .string(repositoryId), "error": .string(String(describing: error))])
      throw error
    }
  }

  public func listDirectory(
    config: AppConfig, destination: Destination = .futo, snapshotId: String, path: String
  ) async throws -> [SnapshotEntry] {
    guard let repositoryId = config.repositoryId(for: destination) else {
      throw EngineError.noRepository
    }
    let token = try accessToken(for: destination)
    let session = try await startSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: try requireMasterKey(),
      token: token)
    let api = try await repositoryAPI(destination: destination, config: config, token: token)
    do {
      let result = try await runRestic(
        ResticCommand.ls(session.context, snapshotId: snapshotId, directory: path), interrupting: session.proxy)
      guard result.exitCode == ResticExitCode.success else {
        throw EngineError.restic(
          code: result.exitCode, message: ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode))
      }
      let entries = try SnapshotListing.parse(result.stdout, directory: path)
      await session.stop()
      return entries
    } catch {
      await session.stop()
      if !(error is CancellationError) {
        await report(
          api, config: config, "Failed to list snapshot files",
          [
            "repositoryId": .string(repositoryId), "snapshotId": .string(snapshotId),
            "error": .string(telemetryDescription(error)),
          ])
      }
      throw error
    }
  }

  @discardableResult
  public func restore(
    config: AppConfig, destination: Destination = .futo, snapshotId: String, items: [RestoreItem],
    onActivity: @escaping @Sendable (EngineActivity) -> Void
  ) async throws -> [URL] {
    try await restoring(
      config: config, destination: destination, snapshotId: snapshotId, isEmpty: items.isEmpty
    ) { session in
      try await self.collectingRestored { restored in
        for (index, item) in items.enumerated() {
          let reporter = RestoreReporter(
            part: index + 1, of: items.count, batch: .folder(item), onActivity: onActivity)
          restored.append(
            try await self.restoreFolder(
              item, snapshotId: snapshotId, session: session, reporter: reporter, avoiding: restored.names))
        }
      }
    }
  }

  @discardableResult
  public func restore(
    config: AppConfig, destination: Destination = .futo, snapshotId: String, selection: [SnapshotEntry],
    into target: URL, onActivity: @escaping @Sendable (EngineActivity) -> Void
  ) async throws -> [URL] {
    try await restoring(
      config: config, destination: destination, snapshotId: snapshotId, isEmpty: selection.isEmpty,
      extraData: ["itemCount": .int(Int64(selection.count))]
    ) { session in
      try await self.collectingRestored { restored in
        let batches = RestorePlan.batches(for: selection, into: target)
        for (index, batch) in batches.enumerated() {
          let reporter = RestoreReporter(part: index + 1, of: batches.count, batch: batch, onActivity: onActivity)
          switch batch {
          case .folder(let item):
            restored.append(
              try await self.restoreFolder(
                item, snapshotId: snapshotId, session: session, reporter: reporter, avoiding: restored.names))
          case .children(let children, let parent):
            try await self.restoreChildren(
              children, of: parent, into: target, snapshotId: snapshotId, session: session, reporter: reporter,
              restored: &restored)
          }
        }
      }
    }
  }

  private func collectingRestored(_ body: (inout RestoredItems) async throws -> Void) async throws -> [URL] {
    var restored = RestoredItems()
    do {
      try await body(&restored)
    } catch var incomplete as RestoreIncomplete {
      incomplete.restored = restored.urls
      throw incomplete
    } catch let error where !restored.urls.isEmpty {
      throw RestoreIncomplete(restored: restored.urls, cause: error)
    }
    return restored.urls
  }

  private func restoring(
    config: AppConfig, destination: Destination, snapshotId: String, isEmpty: Bool,
    extraData: [String: TelemetryValue] = [:],
    _ body: (Session) async throws -> [URL]
  ) async throws -> [URL] {
    if running {
      throw EngineError.busy
    }
    guard let repositoryId = config.repositoryId(for: destination) else {
      throw EngineError.noRepository
    }
    guard !isEmpty else {
      throw EngineError.noFolders
    }
    let token = try accessToken(for: destination)
    let masterKey = try requireMasterKey()
    running = true
    defer { running = false }
    let session = try await startSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: masterKey, token: token)
    let api = try await repositoryAPI(destination: destination, config: config, token: token)
    var restoreData: [String: TelemetryValue] = [
      "repositoryId": .string(repositoryId),
      "snapshotId": .string(snapshotId),
    ].merging(extraData) { current, _ in current }
    await report(api, config: config, "Running repository snapshot restore", restoreData)
    let restored: [URL]
    do {
      restored = try await body(session)
    } catch {
      await session.stop()
      restoreData["error"] = .string(telemetryDescription(error))
      await report(api, config: config, "Finished repository snapshot restore", restoreData)
      throw error
    }
    await session.stop()
    await report(api, config: config, "Finished repository snapshot restore", restoreData)
    return restored
  }

  private func restoreFolder(
    _ item: RestoreItem, snapshotId: String, session: Session, reporter: RestoreReporter,
    avoiding taken: Set<String>
  ) async throws -> URL {
    let target = try RestorePlan.claimTarget(
      for: item, avoiding: taken, createDirectory: environment.createRestoreDirectory)
    try await runRestore(
      ResticCommand.restore(
        session.context, snapshotId: snapshotId, subfolder: item.snapshotPath, target: target.path),
      session: session, reporter: reporter)
    reporter.finished()
    return target
  }

  private func restoreChildren(
    _ children: [SnapshotEntry], of parent: String, into target: URL, snapshotId: String, session: Session,
    reporter: RestoreReporter, restored: inout RestoredItems
  ) async throws {
    let staging = try RestorePlan.claimStaging(
      in: target, avoiding: Set(children.map { RestorePlan.nameKey($0.name) }),
      createDirectory: environment.createRestoreStaging)
    do {
      try await runRestore(
        ResticCommand.restore(
          session.context, snapshotId: snapshotId, subfolder: parent, target: staging.path,
          includingChildren: children.map(\.name)),
        session: session, reporter: reporter)
      for child in children {
        let source = staging.appendingPathComponent(child.name)
        restored.append(
          try RestorePlan.claimName(for: child, in: target, avoiding: restored.names) {
            try self.environment.moveRestoredItem(source, $0)
          })
      }
    } catch {
      try removeStaging(staging, after: error)
      throw error
    }
    try removeStaging(staging, after: nil)
    reporter.finished()
  }

  private func removeStaging(_ staging: URL, after failure: (any Error)?) throws {
    do {
      try environment.removeRestoreStaging(staging)
    } catch {
      throw RestoreIncomplete(restored: [], leftoverStaging: staging, cause: failure ?? error)
    }
  }

  private func runRestore(_ invocation: ResticInvocation, session: Session, reporter: RestoreReporter) async throws {
    reporter.started()
    let result = try await runRestic(invocation, interrupting: session.proxy, onLine: reporter.received)
    guard result.exitCode == ResticExitCode.success else {
      throw EngineError.restic(
        code: result.exitCode, message: ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode))
    }
  }

  private func telemetryDescription(_ error: any Error) -> String {
    switch error {
    case is CancellationError: return "cancelled"
    case EngineError.restic(_, let message): return message
    case let incomplete as RestoreIncomplete: return telemetryDescription(incomplete.cause)
    default: return String(describing: error)
    }
  }

  public func macRepositories(config: AppConfig, destination: Destination = .futo) async throws -> [RemoteRepository] {
    let repositories: [RemoteRepository]
    switch destination {
    case .futo:
      repositories = try await makeAPI(config: config, token: try accessToken()).listRepositories()
    case .s3:
      repositories = try await S3Repositories(client: try s3Client(requireS3Storage(config))).list()
    }
    return repositories.filter { $0.connectionType == Self.connectionType }.sorted { lhs, rhs in
      let lhsIsThisMac = lhs.name == config.host
      if lhsIsThisMac != (rhs.name == config.host) {
        return lhsIsThisMac
      }
      switch (lhs.lastBackup, rhs.lastBackup) {
      case let (left?, right?):
        if left != right {
          return left > right
        }
      case (.some, .none):
        return true
      case (.none, .some):
        return false
      case (.none, .none):
        break
      }
      return lhs.name < rhs.name
    }
  }

  public func verifyMasterKey(
    _ masterKey: String, config: AppConfig, destination: Destination = .futo, repositoryId: String
  ) async throws -> Bool {
    if running {
      throw EngineError.busy
    }
    guard let normalized = RepositoryKeys.normalizedMasterKey(masterKey) else {
      throw RepositoryKeysError.invalidMasterKey
    }
    let token = try accessToken(for: destination)
    running = true
    defer { running = false }
    let session = try await startSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: normalized, token: token)
    let result: ResticResult
    do {
      result = try await environment.restic.run(ResticCommand.catConfig(session.context), onLine: { _ in })
    } catch {
      await session.stop()
      throw error
    }
    await session.stop()
    switch result.exitCode {
    case ResticExitCode.success:
      return true
    case ResticExitCode.wrongPassword:
      return false
    default:
      throw EngineError.restic(
        code: result.exitCode,
        message: ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode))
    }
  }

  public func unlockExistingRepository(
    _ repositoryId: String, with key: ExistingBackupKey, config: AppConfig, destination: Destination = .futo
  ) async throws -> ExistingBackupUnlock {
    switch key {
    case .stored(let stored):
      guard
        try await verifyMasterKey(stored, config: config, destination: destination, repositoryId: repositoryId)
      else { return .needsKey }
      try importMasterKey(stored)
    case .entered(let entered):
      guard
        try await verifyMasterKey(entered, config: config, destination: destination, repositoryId: repositoryId)
      else { return .wrongKey }
      try importMasterKey(entered)
    }
    return .unlocked
  }

  public func checkStoredKey(
    _ storedKey: String, against repositoryIds: [String], config: AppConfig, destination: Destination = .futo,
    onCheck: @escaping @Sendable (String, StoredKeyCheck) async -> Void
  ) async {
    for repositoryId in repositoryIds {
      guard !Task.isCancelled else { return }
      await onCheck(repositoryId, .checking)
      guard !Task.isCancelled else { return }
      let check: StoredKeyCheck
      do {
        check =
          try await verifyMasterKey(storedKey, config: config, destination: destination, repositoryId: repositoryId)
          ? .opens : .doesNotOpen
      } catch {
        check = .unknown
      }
      guard !Task.isCancelled else { return }
      await onCheck(repositoryId, check)
    }
  }

  static let connectionType = "macos"

  func accessToken() throws -> String {
    guard let token = try environment.secrets.get(.accessToken) else {
      throw EngineError.notLoggedIn
    }
    return token
  }

  func accessToken(for destination: Destination) throws -> String? {
    destination == .futo ? try accessToken() : nil
  }

  func makeAPI(config: AppConfig, token: String) async throws -> any YuccaRepositoryAPI {
    let server = try await serverInfo(for: config.serverURL)
    return environment.makeAPI(server.apiRoot, token)
  }

  func repositoryAPI(
    destination: Destination, config: AppConfig, token: String?
  ) async throws -> (any YuccaRepositoryAPI)? {
    guard destination == .futo, let token else { return nil }
    return try await makeAPI(config: config, token: token)
  }

  func requireS3Storage(_ config: AppConfig) throws -> S3Storage {
    guard let storage = config.s3Storage else { throw EngineError.noRepository }
    return storage
  }

  func s3Client(_ storage: S3Storage) throws -> S3Client {
    guard let secret = try environment.secrets.get(.s3SecretAccessKey) else {
      throw EngineError.missingStorageKey
    }
    return S3Client(
      storage: storage, secretAccessKey: secret, transport: environment.s3Transport(storage), now: environment.now,
      pageSize: environment.s3PageSize)
  }

  public func checkS3Storage(_ storage: S3Storage, secretAccessKey: String) async throws {
    try await S3Client(
      storage: storage, secretAccessKey: secretAccessKey, transport: environment.s3Transport(storage),
      now: environment.now
    ).checkAccess()
  }

  public func deleteS3Repository(config: AppConfig) async throws {
    if running {
      throw EngineError.busy
    }
    guard let storage = config.s3Storage, let repositoryId = config.repositoryId(for: .s3) else {
      throw EngineError.noRepository
    }
    running = true
    defer { running = false }
    try await S3Repositories(client: try s3Client(storage)).delete(repositoryId: repositoryId)
  }

  func requireMasterKey() throws -> String {
    guard let masterKey = try storedMasterKey() else {
      throw EngineError.missingMasterKey
    }
    return masterKey
  }

  func serverInfo(for url: URL) async throws -> ServerInfo {
    if let cached = serverCache[url] {
      return cached
    }
    let server = try await environment.discover(url)
    serverCache[url] = server
    return server
  }

  private func report(
    _ telemetry: RunTelemetry?, config: AppConfig, _ summary: String, _ data: [String: TelemetryValue]
  ) async {
    guard let telemetry else { return }
    await report(
      telemetry.api, config: config, summary,
      data.merging(["repositoryId": .string(telemetry.repositoryId)]) { current, _ in current })
  }

  func report(
    _ api: (any YuccaRepositoryAPI)?, config: AppConfig, _ summary: String,
    _ data: [String: TelemetryValue]
  ) async {
    guard let api, config.telemetryConsentedAt != nil else {
      return
    }
    let log = StructuredLog(summary: summary, data: data, version: environment.appVersion)
    outbox.enqueue {
      try? await api.submitStructuredLog(log)
    }
  }

  private func isFutoRestic() async -> Bool {
    if let cached = futoResticCache {
      return cached
    }
    guard
      let result = try? await environment.restic.run(
        ResticCommand.version(home: environment.home), onLine: { _ in }),
      result.exitCode == ResticExitCode.success,
      let version = try? ResticOutput.parseVersion(result.stdout)
    else {
      return false
    }
    let futo = version.contains("+futo.")
    futoResticCache = futo
    return futo
  }

  func startSession(
    config: AppConfig, destination: Destination, repositoryId: String, masterKey: String, token: String?,
    throttle: Throttle? = nil
  ) async throws -> Session {
    let throttle = throttle ?? config.throttle
    if destination == .s3 {
      return Session(
        proxy: nil,
        context: try await s3Context(
          config: config, storage: try requireS3Storage(config), repositoryId: repositoryId, masterKey: masterKey,
          throttle: throttle))
    }
    guard let token else {
      throw EngineError.notLoggedIn
    }
    let server = try await serverInfo(for: config.serverURL)
    let proxy = NetworkWatchedProxy(
      try await environment.proxyLauncher.start(apiRoot: server.apiRoot, throttle: throttle),
      changes: environment.networkChanges())
    do {
      let context = ResticContext(
        repository: resticProxyRepositoryURL(
          address: proxy.address, repositoryId: repositoryId, accessToken: token),
        password: try RepositoryKeys.password(masterKey: masterKey, repositoryId: repositoryId),
        cacheDirectory: environment.cacheDirectory,
        home: environment.home,
        connections: config.uploadConnections.map { max(1, $0) }
          ?? max(1, Int(server.connectionsMath.trimmingCharacters(in: .whitespaces)) ?? environment.processorCount),
        packSizeMiB: min(
          max(server.resticPackSizeMiB, ResticContext.packSizeRangeMiB.lowerBound),
          ResticContext.packSizeRangeMiB.upperBound),
        walkConcurrency: await isFutoRestic() ? 64 : nil,
        readConcurrency: config.readConcurrency.map { max(1, $0) })
      return Session(proxy: proxy, context: context)
    } catch {
      await proxy.stop()
      throw error
    }
  }

  private func s3Context(
    config: AppConfig, storage: S3Storage, repositoryId: String, masterKey: String, throttle: Throttle
  ) async throws -> ResticContext {
    guard let secret = try environment.secrets.get(.s3SecretAccessKey) else {
      throw EngineError.missingStorageKey
    }
    return ResticContext(
      repository: storage.resticRepository(repositoryId),
      password: try RepositoryKeys.password(masterKey: masterKey, repositoryId: repositoryId),
      cacheDirectory: environment.cacheDirectory,
      home: environment.home,
      connections: config.uploadConnections.map { max(1, $0) } ?? S3Storage.defaultConnections,
      walkConcurrency: await isFutoRestic() ? 64 : nil,
      readConcurrency: config.readConcurrency.map { max(1, $0) },
      backend: .s3(
        S3Access(
          accessKeyId: storage.accessKeyId, secretAccessKey: secret, region: storage.signingRegion,
          insecureTls: storage.insecureTls)),
      uploadLimitKiB: s3UploadLimitKiB(throttle))
  }

  private func s3UploadLimitKiB(_ throttle: Throttle) -> Int? {
    throttle.activeLimit(at: environment.now()).map { max(1, $0 / 1024) }
  }
}

final class NetworkWatchedProxy: ResticProxyHandle {
  private let proxy: any ResticProxyHandle
  private let watcher: Task<Void, Never>

  init(_ proxy: any ResticProxyHandle, changes: AsyncStream<Void>) {
    self.proxy = proxy
    watcher = Task.detached {
      for await _ in changes {
        try? proxy.networkChanged()
      }
    }
  }

  var address: String { proxy.address }

  var uploadedBytes: Int64 { proxy.uploadedBytes }

  func setThrottle(_ throttle: Throttle) throws {
    try proxy.setThrottle(throttle)
  }

  func networkChanged() throws {
    try proxy.networkChanged()
  }

  func stop() async {
    watcher.cancel()
    await proxy.stop()
  }
}

final class RunProgress: @unchecked Sendable {
  private let lock = NSLock()
  private let destinations: [Destination]
  private let together: Bool
  private let onActivity: @Sendable (EngineActivity) -> Void
  private var latest: [Destination: BackupProgress] = [:]
  private var ended: Set<Destination> = []
  private var speed: UploadSpeed?

  init(destinations: [Destination], together: Bool, onActivity: @escaping @Sendable (EngineActivity) -> Void) {
    self.destinations = destinations
    self.together = together
    self.onActivity = onActivity
  }

  func reporter(for destination: Destination) -> @Sendable (EngineActivity) -> Void {
    guard destinations.count > 1 else { return onActivity }
    guard together else { return { activity in self.receive(activity, fromOneOf: destination) } }
    return { activity in self.receive(activity, from: destination) }
  }

  func ended(_ destination: Destination) {
    lock.withLock { _ = ended.insert(destination) }
  }

  private func receive(_ activity: EngineActivity, fromOneOf destination: Destination) {
    guard case .backingUp(let progress, let speed, _) = activity else {
      onActivity(activity)
      return
    }
    let waiting = destinations.drop { $0 != destination }.dropFirst().map {
      DestinationProgress(destination: $0, percentDone: 0, isWaiting: true)
    }
    onActivity(
      .backingUp(
        progress, speed,
        destinations: [DestinationProgress(destination: destination, percentDone: progress.percentDone)] + waiting))
  }

  private func receive(_ activity: EngineActivity, from destination: Destination) {
    guard case .backingUp(let progress, let speed, _) = activity else {
      onActivity(activity)
      return
    }
    let combined = lock.withLock { () -> EngineActivity? in
      latest[destination] = progress
      if destination == .futo || !destinations.contains(.futo) || ended.contains(.futo) {
        self.speed = speed
      }
      let uploading = destinations.filter { !ended.contains($0) }
      let reported = uploading.compactMap { destination in latest[destination].map { (destination, $0) } }
      guard let slowest = reported.map(\.1).min(by: { $0.percentDone < $1.percentDone }) else { return nil }
      let each = reported.map { DestinationProgress(destination: $0.0, percentDone: $0.1.percentDone) }
      return .backingUp(slowest, self.speed, destinations: each.count == uploading.count ? each : [])
    }
    if let combined {
      onActivity(combined)
    }
  }
}

final class BackingUpActivity: @unchecked Sendable {
  private let lock = NSLock()
  private var meter: UploadSpeedMeter
  private let measured: Bool
  private var progress: BackupProgress?

  init(throttle: Throttle, measured: Bool = true) {
    meter = UploadSpeedMeter(throttle: throttle)
    self.measured = measured
  }

  func progressed(_ progress: BackupProgress) -> EngineActivity {
    lock.withLock {
      self.progress = progress
      return .backingUp(progress, measured ? meter.speed : nil)
    }
  }

  func sampled(_ uploadedBytes: Int64, at instant: ContinuousClock.Instant) -> EngineActivity? {
    lock.withLock {
      let speed = meter.record(uploadedBytes, at: instant)
      return progress.map { .backingUp($0, speed) }
    }
  }
}

final class RestoreReporter: @unchecked Sendable {
  private let step: RestoreStep
  private let onActivity: @Sendable (EngineActivity) -> Void
  private let lock = NSLock()
  private var summary: RestoreProgress?

  init(part: Int, of partCount: Int, batch: RestoreBatch, onActivity: @escaping @Sendable (EngineActivity) -> Void) {
    step = RestoreStep(part: part, partCount: partCount, name: batch.name)
    self.onActivity = onActivity
  }

  func started() {
    onActivity(.restoring(step))
  }

  func received(_ line: String) {
    switch RestoreMessage.parse(line) {
    case .status(let progress): report(progress)
    case .summary(let progress): lock.withLock { summary = progress }
    case nil: break
    }
  }

  func finished() {
    guard let summary = lock.withLock({ summary }) else { return }
    report(summary)
  }

  private func report(_ progress: RestoreProgress) {
    var step = step
    step.progress = progress
    onActivity(.restoring(step))
  }
}

private final class BackupOutput: @unchecked Sendable {
  private let lock = NSLock()
  private var storedSummary: BackupSummary?
  private var storedLastError: String?

  func record(_ message: ResticMessage) {
    lock.withLock {
      switch message {
      case .summary(let value): storedSummary = value
      case .error(let text): storedLastError = text
      case .status, .other: break
      }
    }
  }

  var summary: BackupSummary? {
    lock.withLock { storedSummary }
  }

  var lastError: String? {
    lock.withLock { storedLastError }
  }
}
