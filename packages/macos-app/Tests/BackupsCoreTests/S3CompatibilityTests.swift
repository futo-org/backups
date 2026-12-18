import Darwin
import Foundation
import Testing

@testable import BackupsCore

struct S3CompatTarget: Decodable, Sendable, CustomTestStringConvertible {
  var name: String
  var endpoint: String
  var region: String?
  var accessKeyId: String
  var secretAccessKey: String
  var insecureTls: Bool?

  var testDescription: String { name }
}

private let s3CompatTargetsJSON = ProcessInfo.processInfo.environment["S3_COMPAT_TARGETS"]

private func decodeS3CompatTargets() throws -> [S3CompatTarget] {
  try JSONDecoder().decode([S3CompatTarget].self, from: Data((s3CompatTargetsJSON ?? "").utf8))
}

private let s3CompatTargets = (try? decodeS3CompatTargets()) ?? []

private let s3CompatTargetsWithUnverifiedCertificates = s3CompatTargets.filter { $0.insecureTls == true }

private let compatResticExecutable: URL? = ProcessInfo.processInfo.environment["FUTO_BACKUPS_RESTIC"].flatMap {
  FileManager.default.isExecutableFile(atPath: $0) ? URL(fileURLWithPath: $0) : nil
}

private let compatHost = "compat-mac"

private enum S3CompatFailure: Error {
  case futoContacted
  case backupsDidNotStartTogether
  case bucketRequest(method: String, bucket: String, status: Int, body: String)
  case listingDidNotAdvance(prefix: String, startAfter: String?)
}

private func shortId() -> String {
  String(UUID().uuidString.lowercased().prefix(8))
}

private func realPath(of path: String) -> String {
  guard let resolved = realpath(path, nil) else { return path }
  defer { free(resolved) }
  return String(cString: resolved)
}

private struct S3CompatBucket {
  let target: S3CompatTarget
  let name: String

  init(target: S3CompatTarget) {
    self.target = target
    name = "futo-mac-" + shortId()
  }

  func storage(prefix: String = "", bucket: String? = nil, insecureTls: Bool? = nil) throws -> S3Storage {
    var draft = S3StorageDraft()
    draft.endpoint = target.endpoint
    draft.region = target.region ?? ""
    draft.bucket = bucket ?? name
    draft.prefix = prefix
    draft.accessKeyId = target.accessKeyId
    draft.insecureTls = insecureTls ?? target.insecureTls ?? false
    return try draft.storage()
  }

  func client(_ storage: S3Storage, pageSize: Int? = nil) -> S3Client {
    S3Client(
      storage: storage, secretAccessKey: target.secretAccessKey, transport: S3Client.liveTransport(for: storage),
      pageSize: pageSize)
  }

  func create() async throws {
    let region = target.region ?? ""
    let body =
      region.isEmpty || region == S3Storage.defaultRegion
      ? nil
      : Data(
        "<CreateBucketConfiguration><LocationConstraint>\(region)</LocationConstraint></CreateBucketConfiguration>"
          .utf8)
    try await send("PUT", body: body)
  }

  func remove() async throws {
    try await client(try storage()).deleteObjects(under: "")
    try await send("DELETE")
  }

  private func send(_ method: String, body: Data? = nil) async throws {
    let storage = try storage()
    let url = storage.endpoint.appendingPathComponent(name)
    let request = S3Signer.signed(
      HTTPRequest(method: method, url: url, body: body),
      credentials: S3Credentials(accessKeyId: target.accessKeyId, secretAccessKey: target.secretAccessKey),
      region: storage.signingRegion, date: Date())
    let response = try await S3Client.liveTransport(for: storage).send(request)
    guard (200..<300).contains(response.status) else {
      throw S3CompatFailure.bucketRequest(
        method: method, bucket: name, status: response.status, body: String(decoding: response.body, as: UTF8.self))
    }
  }
}

private func withBucket(_ target: S3CompatTarget, _ body: (S3CompatBucket) async throws -> Void) async throws {
  let bucket = S3CompatBucket(target: target)
  try await bucket.create()
  do {
    try await body(bucket)
  } catch {
    try? await bucket.remove()
    throw error
  }
  try await bucket.remove()
}

private final class BackupSpans: @unchecked Sendable {
  private let lock = NSLock()
  private var events: [String] = []

  func begin(_ destination: Destination) {
    lock.withLock { events.append("start \(destination)") }
  }

  func end(_ destination: Destination) {
    lock.withLock { events.append("end \(destination)") }
  }

  var all: [String] {
    lock.withLock { events }
  }
}

private final class BackupStartHandshake: @unchecked Sendable {
  private let lock = NSLock()
  private let timeout: Duration
  private var arrivals = 0
  private var waiting: [CheckedContinuation<Bool, Never>] = []

  init(timeout: Duration = .seconds(60)) {
    self.timeout = timeout
  }

  func meet() async throws {
    let met = await withCheckedContinuation { (wait: CheckedContinuation<Bool, Never>) in
      let released = lock.withLock { () -> [CheckedContinuation<Bool, Never>] in
        arrivals += 1
        waiting.append(wait)
        guard arrivals >= 2 else { return [] }
        defer { waiting = [] }
        return waiting
      }
      for waiter in released {
        waiter.resume(returning: true)
      }
      if released.isEmpty {
        let timeout = timeout
        Task {
          try? await Task.sleep(for: timeout)
          self.expire()
        }
      }
    }
    guard met else { throw S3CompatFailure.backupsDidNotStartTogether }
  }

  private func expire() {
    let expired = lock.withLock { () -> [CheckedContinuation<Bool, Never>] in
      defer { waiting = [] }
      return waiting
    }
    for waiter in expired {
      waiter.resume(returning: false)
    }
  }
}

private struct FutoOnLocalDisk: ResticExecuting {
  let runner: ResticRunner
  let repository: String
  let spans: BackupSpans
  let startHandshake: BackupStartHandshake?

  func run(_ invocation: ResticInvocation, onLine: @escaping @Sendable (String) -> Void) async throws
    -> ResticResult
  {
    var routed = invocation
    let destination: Destination = routed.environment["RESTIC_REPOSITORY"]?.hasPrefix("rest:") == true ? .futo : .s3
    if destination == .futo {
      routed.environment["RESTIC_REPOSITORY"] = repository
    }
    guard invocation.arguments.first == "backup" else { return try await runner.run(routed, onLine: onLine) }
    try await startHandshake?.meet()
    spans.begin(destination)
    defer { spans.end(destination) }
    return try await runner.run(routed, onLine: onLine)
  }
}

private struct S3CompatWorkspace {
  let root: URL
  let source: URL
  let restored: URL
  let proxy = FakeProxyLauncher()

  init() throws {
    let fileManager = FileManager.default
    let created = fileManager.temporaryDirectory.appendingPathComponent("s3-compat-" + UUID().uuidString)
    try fileManager.createDirectory(at: created, withIntermediateDirectories: true)
    root = URL(fileURLWithPath: realPath(of: created.path))
    source = root.appendingPathComponent("source")
    restored = root.appendingPathComponent("restored")
    for directory in ["cache", "home", "scratch", "restored", "source/albums"] {
      try fileManager.createDirectory(at: root.appendingPathComponent(directory), withIntermediateDirectories: true)
    }
    try Data("sunny".utf8).write(to: source.appendingPathComponent("albums/summer.txt"))
    try Data("hello".utf8).write(to: source.appendingPathComponent("notes.txt"))
  }

  func engine(_ bucket: S3CompatBucket, pageSize: Int? = nil) throws -> BackupEngine {
    let executable = try #require(compatResticExecutable, "set FUTO_BACKUPS_RESTIC to the FUTO restic binary")
    return BackupEngine(
      environment: EngineEnvironment(
        secrets: InMemorySecretStore([
          .masterKey: testMasterKey, .s3SecretAccessKey: bucket.target.secretAccessKey,
        ]),
        discover: { _ in throw S3CompatFailure.futoContacted },
        makeAPI: { _, _ in FakeAPI() },
        restic: ResticRunner(executable: executable),
        proxyLauncher: proxy,
        cacheDirectory: root.appendingPathComponent("cache"),
        home: root.appendingPathComponent("home").path,
        processorCount: 2,
        now: { Date() },
        temporaryDirectory: root.appendingPathComponent("scratch"),
        s3PageSize: pageSize))
  }

  func engineForBoth(
    _ bucket: S3CompatBucket, api: FakeAPI, spans: BackupSpans = BackupSpans(),
    startHandshake: BackupStartHandshake? = nil
  ) throws -> BackupEngine {
    let executable = try #require(compatResticExecutable, "set FUTO_BACKUPS_RESTIC to the FUTO restic binary")
    return BackupEngine(
      environment: EngineEnvironment(
        secrets: InMemorySecretStore([
          .masterKey: testMasterKey, .s3SecretAccessKey: bucket.target.secretAccessKey, .accessToken: "tok",
        ]),
        discover: { _ in ServerInfo(apiRoot: testAPIRoot, resticPackSizeMiB: 16, connectionsMath: "2") },
        makeAPI: { _, _ in api },
        restic: FutoOnLocalDisk(
          runner: ResticRunner(executable: executable), repository: root.appendingPathComponent("futo").path,
          spans: spans, startHandshake: startHandshake),
        proxyLauncher: proxy,
        cacheDirectory: root.appendingPathComponent("cache"),
        home: root.appendingPathComponent("home").path,
        processorCount: 2,
        now: { Date() },
        temporaryDirectory: root.appendingPathComponent("scratch")))
  }

  func config(_ storage: S3Storage) -> AppConfig {
    var config = AppConfig.defaults(host: compatHost, home: root.appendingPathComponent("home").path)
    config.folders = [source.path]
    config.excludes = []
    config.useS3Storage(storage)
    return config
  }

  func remove() {
    try? FileManager.default.removeItem(at: root)
  }
}

private func put(_ client: S3Client, _ key: String, _ text: String) async throws {
  try await client.putObject(key, data: Data(text.utf8), contentType: "application/octet-stream")
}

private func objectKeys(_ client: S3Client, under prefix: String) async throws -> [String] {
  var keys: [String] = []
  var startAfter: String?
  while true {
    let page = try await client.listPage(prefix: prefix, delimiter: nil, maxKeys: nil, startAfter: startAfter)
    keys += page.within(prefix).keys
    guard page.isTruncated else { return keys }
    guard let next = page.nextStartAfter(delimiter: nil), next != startAfter else {
      throw S3CompatFailure.listingDidNotAdvance(prefix: prefix, startAfter: startAfter)
    }
    startAfter = next
  }
}

@Suite(.enabled(if: s3CompatTargetsJSON != nil, "set S3_COMPAT_TARGETS to a JSON list of S3 servers to run"))
struct S3CompatibilityTests {
  @Test func targetsAreListed() throws {
    #expect(try !decodeS3CompatTargets().isEmpty)
  }

  @Test(arguments: s3CompatTargets)
  func checkingSettingsReportsEachProblem(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let engine = try workspace.engine(bucket)
      let storage = try bucket.storage(prefix: "nested/" + shortId())
      try await engine.checkS3Storage(storage, secretAccessKey: target.secretAccessKey)
      await #expect(throws: S3Error.accessDenied) {
        try await engine.checkS3Storage(storage, secretAccessKey: "not-the-secret")
      }
      await #expect(throws: S3Error.bucketNotFound) {
        try await engine.checkS3Storage(
          try bucket.storage(bucket: bucket.name + "-missing"), secretAccessKey: target.secretAccessKey)
      }
    }
  }

  @Test(arguments: s3CompatTargetsWithUnverifiedCertificates)
  func checkingReportsAnUnverifiedCertificateUntilVerificationIsSkipped(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let engine = try workspace.engine(bucket)
      let verified = try bucket.storage(insecureTls: false)
      await #expect(throws: S3Error.certificateNotVerified) {
        try await engine.checkS3Storage(verified, secretAccessKey: target.secretAccessKey)
      }
      #expect(
        ErrorMessage.text(for: S3Error.certificateNotVerified, server: verified.hostDisplayName)
          == "The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate."
      )
      try await engine.checkS3Storage(try bucket.storage(), secretAccessKey: target.secretAccessKey)
    }
  }

  @Test(arguments: s3CompatTargets)
  func backsUpAndRestoresWithoutTheProxy(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let engine = try workspace.engine(bucket)
      let storage = try bucket.storage(prefix: "nested/" + shortId())
      var config = workspace.config(storage)
      let repositoryId = try await engine.ensureRepository(config: config, destination: .s3)
      config.setRepositoryId(repositoryId, for: .s3)

      let record = try await engine.backup(config: config) { _ in }
      #expect(record.status == .complete, "\(record.message ?? "")")
      let snapshots = try await engine.snapshots(config: config, destination: .s3)
      try #require(snapshots.count == 1)
      #expect(snapshots[0].id == record.snapshotId)
      #expect(snapshots[0].paths == [workspace.source.path])
      #expect(snapshots[0].hostname == compatHost)

      let restored = try await engine.restore(
        config: config, destination: .s3, snapshotId: snapshots[0].id,
        items: RestorePlan.items(paths: snapshots[0].paths, into: workspace.restored)
      ) { _ in }
      let target = try #require(restored.first)
      #expect(try String(contentsOf: target.appendingPathComponent("albums/summer.txt"), encoding: .utf8) == "sunny")
      #expect(try String(contentsOf: target.appendingPathComponent("notes.txt"), encoding: .utf8) == "hello")

      #expect(workspace.proxy.starts.isEmpty)
      let metadata = try await bucket.client(storage).object(storage.metadataKey(repositoryId))
      #expect(
        S3RepositoryMetadata(parsing: metadata) == S3RepositoryMetadata(name: compatHost, connectionType: "macos"))
    }
  }

  @Test(arguments: s3CompatTargets)
  func offersOnlyMacBackupsListedAcrossPages(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let prefix = "nested/" + shortId()
      let storage = try bucket.storage(prefix: prefix)
      let engine = try workspace.engine(bucket, pageSize: 2)
      let config = workspace.config(storage)
      let created = try await engine.ensureRepository(config: config, destination: .s3)
      let client = bucket.client(storage)
      let standalone = UUID().uuidString.lowercased()
      try await put(client, "\(prefix)/studio/futo-backups.json", #"{"name":"Studio","connectionType":"macos"}"#)
      try await put(
        client, "\(prefix)/older/futo-backups.json", #"{"name":"Älteres MacBook 📷","connectionType":"macos"}"#)
      try await put(
        client, "\(prefix)/\(standalone)/futo-backups.json", #"{"name":"Immich","connectionType":"standalone"}"#)
      try await put(client, "\(prefix)/\(standalone)/config", "restic")
      try await put(client, "\(prefix)/pc/futo-backups.json", #"{"name":"Desktop","connectionType":"windows"}"#)
      try await put(client, "\(prefix)/pc/config", "restic")
      try await put(client, "\(prefix)/unnamed/config", "restic")
      try await put(client, "\(prefix)/loose.txt", "not a repository")
      try await put(
        client, "\(prefix)-sibling/elsewhere/futo-backups.json", #"{"name":"Elsewhere","connectionType":"macos"}"#)

      let listed = try await S3Repositories(client: bucket.client(storage, pageSize: 2)).list()
      #expect(
        Set(listed.map { [$0.id, $0.name, $0.connectionType ?? "-"] }) == [
          [created, compatHost, "macos"], ["studio", "Studio", "macos"], ["older", "Älteres MacBook 📷", "macos"],
          [standalone, "Immich", "standalone"], ["pc", "Desktop", "windows"], ["unnamed", "unnamed", "-"],
        ])
      #expect(listed.count == 6)

      let offered = try await engine.macRepositories(config: config, destination: .s3)
      #expect(offered.map(\.id) == [created, "studio", "older"])
      #expect(
        try await engine.setUpRepository(config: config, destination: .s3, offeringExisting: true)
          == .chooseExisting(offered, masterKey: testMasterKey))
    }
  }

  @Test(arguments: s3CompatTargets)
  func writingMetadataKeepsKeysItDoesNotKnow(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let prefix = "nested/" + shortId()
      let storage = try bucket.storage(prefix: prefix)
      let client = bucket.client(storage)
      try await put(
        client, storage.metadataKey("shared"),
        #"{"name":"Old","connectionType":"windows","addedByAnotherClient":true,"nested":{"count":2}}"#)

      try await S3Repositories(client: client).writeMetadata(
        repositoryId: "shared", name: "New", connectionType: "macos")
      try await S3Repositories(client: client).writeMetadata(
        repositoryId: "fresh", name: "Fresh", connectionType: "macos")

      let merged = try #require(try await client.object(storage.metadataKey("shared")))
      let object = try #require(try JSONSerialization.jsonObject(with: merged) as? [String: Any])
      #expect(object["name"] as? String == "New")
      #expect(object["connectionType"] as? String == "macos")
      #expect(object["addedByAnotherClient"] as? Bool == true)
      #expect((object["nested"] as? [String: Any])?["count"] as? Int == 2)
      #expect(
        S3RepositoryMetadata(parsing: try await client.object(storage.metadataKey("fresh")))
          == S3RepositoryMetadata(name: "Fresh", connectionType: "macos"))
    }
  }

  @Test(arguments: s3CompatTargets)
  func deletingABackupRemovesEveryPageAndSparesItsNeighbours(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let prefix = "nested/" + shortId()
      let storage = try bucket.storage(prefix: prefix)
      let engine = try workspace.engine(bucket, pageSize: 3)
      var config = workspace.config(storage)
      let repositoryId = try await engine.ensureRepository(config: config, destination: .s3)
      config.setRepositoryId(repositoryId, for: .s3)
      let client = bucket.client(storage)
      for index in 0..<7 {
        try await put(client, "\(prefix)/\(repositoryId)/extra/\(index)", "x")
      }
      try await put(client, "\(prefix)/\(repositoryId)-x/config", "neighbour")
      try await put(client, "\(prefix)/\(repositoryId)0/config", "neighbour")
      try await put(client, "\(prefix)-sibling/\(repositoryId)/config", "elsewhere")

      try await engine.deleteS3Repository(config: config)

      let remaining = try await objectKeys(client, under: "nested/")
      #expect(
        Set(remaining) == [
          "\(prefix)-sibling/\(repositoryId)/config", "\(prefix)/\(repositoryId)-x/config",
          "\(prefix)/\(repositoryId)0/config",
        ])
      #expect(remaining.count == 3)
      #expect(try await engine.macRepositories(config: config, destination: .s3).isEmpty)
    }
  }

  @Test(arguments: s3CompatTargets)
  func keepsBackupsAtTheBucketRoot(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let storage = try bucket.storage()
      let engine = try workspace.engine(bucket, pageSize: 2)
      var config = workspace.config(storage)
      let repositoryId = try await engine.ensureRepository(config: config, destination: .s3)
      config.setRepositoryId(repositoryId, for: .s3)
      #expect(storage.metadataKey(repositoryId) == repositoryId + "/futo-backups.json")

      let record = try await engine.backup(config: config) { _ in }
      #expect(record.status == .complete, "\(record.message ?? "")")
      #expect(try await engine.snapshots(config: config, destination: .s3).count == 1)
      #expect(try await engine.macRepositories(config: config, destination: .s3).map(\.id) == [repositoryId])

      try await engine.deleteS3Repository(config: config)
      let remaining = try await objectKeys(bucket.client(storage), under: "")
      #expect(remaining.isEmpty)
      #expect(try await engine.macRepositories(config: config, destination: .s3).isEmpty)
    }
  }

  @Test(arguments: s3CompatTargets)
  func backsUpToFutoAndS3AtOnce(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let api = FakeAPI()
      let engine = try workspace.engineForBoth(bucket, api: api, startHandshake: BackupStartHandshake())
      let storage = try bucket.storage(prefix: "nested/" + shortId())
      var config = workspace.config(storage)
      config.destinationOrder = .together
      config.setRepositoryId(try await engine.ensureRepository(config: config, destination: .futo), for: .futo)
      config.setRepositoryId(try await engine.ensureRepository(config: config, destination: .s3), for: .s3)
      let s3RepositoryId = try #require(config.repositoryId(for: .s3))

      let run = try await engine.backup(config: config, destinations: [.futo, .s3]) { _ in }
      #expect(run.status == .complete, "\(run.records.mapValues { $0.message ?? "" })")
      let futoSnapshots = try await engine.snapshots(config: config, destination: .futo)
      let s3Snapshots = try await engine.snapshots(config: config, destination: .s3)
      #expect(futoSnapshots.map(\.id) == [run.records[.futo]?.snapshotId].compactMap { $0 })
      #expect(s3Snapshots.map(\.id) == [run.records[.s3]?.snapshotId].compactMap { $0 })
      #expect(s3Snapshots.first?.paths == [workspace.source.path])

      let restored = try await engine.restore(
        config: config, destination: .s3, snapshotId: try #require(s3Snapshots.first).id,
        items: RestorePlan.items(paths: [workspace.source.path], into: workspace.restored)
      ) { _ in }
      let target = try #require(restored.first)
      #expect(try String(contentsOf: target.appendingPathComponent("notes.txt"), encoding: .utf8) == "hello")

      #expect(workspace.proxy.starts.count == 3)
      await engine.flushOutbox()
      let reported = String(describing: await api.calls)
      #expect(reported.contains("new-repo"))
      #expect(!reported.contains(s3RepositoryId))
      #expect(try await engine.macRepositories(config: config, destination: .s3).map(\.id) == [s3RepositoryId])
    }
  }

  @Test(arguments: s3CompatTargets)
  func backsUpToS3ThenFutoOneAfterTheOther(target: S3CompatTarget) async throws {
    try await withBucket(target) { bucket in
      let workspace = try S3CompatWorkspace()
      defer { workspace.remove() }
      let api = FakeAPI()
      let spans = BackupSpans()
      let engine = try workspace.engineForBoth(bucket, api: api, spans: spans)
      let storage = try bucket.storage(prefix: "nested/" + shortId())
      var config = workspace.config(storage)
      config.destinationOrder = .s3First
      config.throttle = Throttle(bytesPerSec: 4 * 1024 * 1024)
      config.setRepositoryId(try await engine.ensureRepository(config: config, destination: .futo), for: .futo)
      config.setRepositoryId(try await engine.ensureRepository(config: config, destination: .s3), for: .s3)
      let s3RepositoryId = try #require(config.repositoryId(for: .s3))

      let run = try await engine.backup(config: config, destinations: [.futo, .s3]) { _ in }
      #expect(run.status == .complete, "\(run.records.mapValues { $0.message ?? "" })")
      #expect(spans.all == ["start s3", "end s3", "start futo", "end futo"])
      #expect(workspace.proxy.starts.last?.throttle == config.throttle)
      let s3Snapshots = try await engine.snapshots(config: config, destination: .s3)
      #expect(s3Snapshots.map(\.id) == [run.records[.s3]?.snapshotId].compactMap { $0 })
      #expect(s3Snapshots.first?.paths == [workspace.source.path])
      #expect(
        try await engine.snapshots(config: config, destination: .futo).map(\.id)
          == [run.records[.futo]?.snapshotId].compactMap { $0 })

      let restored = try await engine.restore(
        config: config, destination: .s3, snapshotId: try #require(s3Snapshots.first).id,
        items: RestorePlan.items(paths: [workspace.source.path], into: workspace.restored)
      ) { _ in }
      let target = try #require(restored.first)
      #expect(try String(contentsOf: target.appendingPathComponent("notes.txt"), encoding: .utf8) == "hello")

      await engine.flushOutbox()
      let reported = String(describing: await api.calls)
      #expect(reported.contains("new-repo"))
      #expect(!reported.contains(s3RepositoryId))
    }
  }
}
