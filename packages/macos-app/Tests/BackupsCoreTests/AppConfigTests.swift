import BackupsCore
import Foundation
import Testing

@Test("defaults expand home in excludes and keep globs verbatim")
func defaults() {
  let config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  #expect(AppConfig.devServerURL.absoluteString == "http://localhost:8081/.well-known/yucca.json")
  #expect(AppConfig.productionServerURL.absoluteString == "https://meta.futo.cloud/.well-known/yucca.json")
  #expect(config.serverURL == AppConfig.productionServerURL)
  #expect(config.folders == [])
  #expect(
    config.excludes == [
      "/Users/test/Library/Caches",
      "/Users/test/Library/Mobile Documents",
      "/Users/test/Library/CloudStorage",
      "/Users/test/Library/Containers/*/Data/Library/Caches",
      "/Users/test/.Trash",
      "**/node_modules",
      "**/.DS_Store",
      "/Users/test/Library/Group Containers/HUAQ24HBR6.dev.orbstack/data",
      "/Users/test/Library/Containers/com.docker.docker/Data/vms",
      "/Users/test/Library/Application Support/rancher-desktop/lima",
      "/Users/test/Library/Application Support/Claude/vm_bundles",
      "/Users/test/.colima/_lima",
      "/Users/test/.lima/*/basedisk",
      "/Users/test/.lima/*/diffdisk",
      "/Users/test/.local/share/containers/podman/machine",
      "/Users/test/Library/Application Support/FileProvider",
      "/Users/test/Library/Application Support/com.apple.TCC",
      "/Users/test/Library/Group Containers/group.com.apple.secure-control-center-preferences",
      "/Users/test/Library/Biome",
      "/Users/test/Library/Metadata/CoreSpotlight",
      "/Users/test/Library/Daemon Containers",
      "/Users/test/Library/Trial",
      "/Users/test/Library/DuetExpertCenter",
    ])
  #expect(config.schedule == .daily(hour: 12, minute: 0))
  #expect(config.throttle == .unthrottled)
  #expect(config.host == "book-pro")
  #expect(config.repositoryId == nil)
  #expect(config.lastRun == nil)
  #expect(config.scheduleAnchor == nil)
  #expect(config.diskSnapshots == nil)
}

@Test("AppConfig round trips through JSON with a lastRun")
func roundTripWithLastRun() throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.serverURL = AppConfig.devServerURL
  config.folders = ["/Users/test/Documents", "/Users/test/Pictures"]
  config.repositoryId = "0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f"
  config.schedule = .hourly
  config.throttle = Throttle(bytesPerSec: 1_048_576, quietHours: "22:00-07:00")
  config.lastRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_781_092_800),
    finishedAt: Date(timeIntervalSince1970: 1_781_093_100),
    status: .warn,
    snapshotId: "b1e3c9f0",
    filesNew: 12,
    dataAdded: 123_456_789,
    message: "lock file held"
  )
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  encoder.dateEncodingStrategy = .iso8601
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(AppConfig.self, from: encoder.encode(config))
  #expect(decoded == config)
  #expect(decoded.lastRun?.startedAt == Date(timeIntervalSince1970: 1_781_092_800))
  #expect(decoded.lastRun?.status == .warn)
  #expect(decoded.lastRun?.snapshotId == "b1e3c9f0")
  #expect(decoded.lastRun?.filesNew == 12)
  #expect(decoded.lastRun?.dataAdded == 123_456_789)
  #expect(decoded.lastRun?.message == "lock file held")
}

@Test("optional RunRecord fields round trip as nil")
func roundTripBareRunRecord() throws {
  let record = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_781_092_800),
    finishedAt: Date(timeIntervalSince1970: 1_781_092_805),
    status: .failed
  )
  let decoded = try JSONDecoder().decode(RunRecord.self, from: JSONEncoder().encode(record))
  #expect(decoded == record)
  #expect(decoded.snapshotId == nil)
  #expect(decoded.filesNew == nil)
  #expect(decoded.dataAdded == nil)
  #expect(decoded.message == nil)
}

@Test("RunRecord saved before cloud-only skips existed decodes without them")
func decodeRunRecordWithoutCloudOnlySkips() throws {
  let json = #"{"startedAt":0,"finishedAt":5,"status":"complete","snapshotId":"abc","filesNew":3}"#
  let decoded = try JSONDecoder().decode(RunRecord.self, from: Data(json.utf8))
  #expect(decoded.status == .complete)
  #expect(decoded.snapshotId == "abc")
  #expect(decoded.cloudOnlySkipped == nil)
}

@Test("RunRecord round trips cloud-only skips")
func roundTripCloudOnlySkips() throws {
  let record = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_781_092_800),
    finishedAt: Date(timeIntervalSince1970: 1_781_092_805),
    status: .complete,
    cloudOnlySkipped: CloudOnlySkip(count: 12, bytes: 340_000_000, sample: ["/Users/test/Documents/ws.pptx"]))
  let decoded = try JSONDecoder().decode(RunRecord.self, from: JSONEncoder().encode(record))
  #expect(decoded == record)
  #expect(decoded.cloudOnlySkipped?.count == 12)
  #expect(decoded.cloudOnlySkipped?.bytes == 340_000_000)
  #expect(decoded.cloudOnlySkipped?.sample == ["/Users/test/Documents/ws.pptx"])
}

@Test("RunRecord saved before backup warnings existed decodes without them")
func decodeRunRecordWithoutWarnings() throws {
  let json = #"{"startedAt":0,"finishedAt":5,"status":"warn","message":"/a: permission denied"}"#
  let decoded = try JSONDecoder().decode(RunRecord.self, from: Data(json.utf8))
  #expect(decoded.status == .warn)
  #expect(decoded.message == "/a: permission denied")
  #expect(decoded.warnings == nil)
}

@Test("RunRecord round trips backup warnings")
func roundTripWarnings() throws {
  let warnings = BackupWarnings(
    items: [BackupWarning(path: "/Users/test/Documents/locked.txt", reason: "Permission denied")], total: 640)
  let record = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_781_092_800),
    finishedAt: Date(timeIntervalSince1970: 1_781_092_805),
    status: .warn, message: "/Users/test/Documents/locked.txt: permission denied", warnings: warnings)
  let decoded = try JSONDecoder().decode(RunRecord.self, from: JSONEncoder().encode(record))
  #expect(decoded == record)
  #expect(decoded.warnings == warnings)
}

@Test("scheduleReference prefers lastRun then anchor then nil")
func scheduleReferencePrecedence() {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  #expect(config.scheduleReference == nil)
  let anchor = Date(timeIntervalSince1970: 1_700_000_000)
  config.scheduleAnchor = anchor
  #expect(config.scheduleReference == anchor)
  config.lastRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_700_003_600),
    finishedAt: Date(timeIntervalSince1970: 1_700_003_900),
    status: .complete
  )
  #expect(config.scheduleReference == Date(timeIntervalSince1970: 1_700_003_600))
}

@Test("config decodes without a scheduleAnchor key")
func decodeWithoutScheduleAnchor() throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.scheduleAnchor = Date(timeIntervalSince1970: 1_700_000_000)
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  encoder.dateEncodingStrategy = .iso8601
  let object = try #require(
    try JSONSerialization.jsonObject(with: encoder.encode(config)) as? [String: Any])
  var stripped = object
  stripped.removeValue(forKey: "scheduleAnchor")
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(AppConfig.self, from: JSONSerialization.data(withJSONObject: stripped))
  #expect(decoded.scheduleAnchor == nil)
  #expect(decoded.scheduleReference == nil)
  var expected = config
  expected.scheduleAnchor = nil
  #expect(decoded == expected)
}

@Test("anchoring the schedule defers the first run to the slot after the anchor")
func anchorSemantics() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
  let anchor = try #require(
    calendar.date(from: DateComponents(year: 2026, month: 6, day: 10, hour: 9, minute: 0)))
  let noon = try #require(
    calendar.date(from: DateComponents(year: 2026, month: 6, day: 10, hour: 12, minute: 0)))
  let daily = Schedule.daily(hour: 12, minute: 0)
  #expect(!daily.isDue(lastRun: anchor, now: anchor.addingTimeInterval(60), calendar: calendar))
  #expect(daily.isDue(lastRun: anchor, now: noon, calendar: calendar))
  #expect(Schedule.hourly.isDue(lastRun: noon, now: noon.addingTimeInterval(3660), calendar: calendar))
}

@Test func configWithoutRecoveryKeyConfirmationDecodesAsUnconfirmed() throws {
  let config = AppConfig.defaults(host: "Mac", home: "/Users/test")
  let encoder = JSONEncoder()
  var object = try #require(JSONSerialization.jsonObject(with: encoder.encode(config)) as? [String: Any])
  object.removeValue(forKey: "recoveryKeyConfirmedAt")
  let legacy = try JSONSerialization.data(withJSONObject: object)
  let decoded = try JSONDecoder().decode(AppConfig.self, from: legacy)
  #expect(decoded.recoveryKeyConfirmedAt == nil)
  #expect(decoded == config)
}

@Test("config JSON without a telemetryConsentedAt key decodes with nil")
func decodeWithoutTelemetryConsentedAt() throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.telemetryConsentedAt = Date(timeIntervalSince1970: 1_781_092_800)
  let encoder = JSONEncoder()
  encoder.dateEncodingStrategy = .iso8601
  let object = try #require(JSONSerialization.jsonObject(with: encoder.encode(config)) as? [String: Any])
  var stripped = object
  stripped.removeValue(forKey: "telemetryConsentedAt")
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(AppConfig.self, from: JSONSerialization.data(withJSONObject: stripped))
  #expect(decoded.telemetryConsentedAt == nil)
  var expected = config
  expected.telemetryConsentedAt = nil
  #expect(decoded == expected)
}

@Test("round trip keeps a set telemetryConsentedAt and defaults leave it nil")
func roundTripTelemetryConsentedAt() throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  #expect(config.telemetryConsentedAt == nil)
  config.telemetryConsentedAt = Date(timeIntervalSince1970: 1_781_092_800)
  let encoder = JSONEncoder()
  encoder.dateEncodingStrategy = .iso8601
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(AppConfig.self, from: encoder.encode(config))
  #expect(decoded == config)
  #expect(decoded.telemetryConsentedAt == Date(timeIntervalSince1970: 1_781_092_800))
}

@Test("config JSON without a diskSnapshots key decodes with nil and uses disk snapshots")
func decodeWithoutDiskSnapshots() throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.diskSnapshots = false
  let encoder = JSONEncoder()
  encoder.dateEncodingStrategy = .iso8601
  let object = try #require(JSONSerialization.jsonObject(with: encoder.encode(config)) as? [String: Any])
  var stripped = object
  stripped.removeValue(forKey: "diskSnapshots")
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(AppConfig.self, from: JSONSerialization.data(withJSONObject: stripped))
  #expect(decoded.diskSnapshots == nil)
  #expect(decoded.usesDiskSnapshots)
  var expected = config
  expected.diskSnapshots = nil
  #expect(decoded == expected)
}

@Test("diskSnapshots false round trips and defaults leave it nil")
func roundTripDiskSnapshots() throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  #expect(config.diskSnapshots == nil)
  #expect(config.usesDiskSnapshots)
  config.diskSnapshots = false
  let encoder = JSONEncoder()
  encoder.dateEncodingStrategy = .iso8601
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(AppConfig.self, from: encoder.encode(config))
  #expect(decoded == config)
  #expect(decoded.diskSnapshots == false)
  #expect(!decoded.usesDiskSnapshots)
}

@Test(
  "server display name shows futo.cloud for production and host:port otherwise",
  arguments: [
    ("https://meta.futo.cloud/.well-known/yucca.json", "futo.cloud"),
    ("http://localhost:8081/.well-known/yucca.json", "localhost:8081"),
    ("http://localhost:3020/api/meta", "localhost:3020"),
    ("https://backups.example.org/.well-known/yucca.json", "backups.example.org"),
  ])
func serverDisplayName(url: String, expected: String) throws {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.serverURL = try #require(URL(string: url))
  #expect(config.serverDisplayName == expected)
}

@Test("a repository the account still lists is kept")
func forgetRepositoryKeepsListed() {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.repositoryId = "mine"
  config.recoveryKeyConfirmedAt = Date(timeIntervalSince1970: 1_781_092_800)
  config.lastRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_781_092_800),
    finishedAt: Date(timeIntervalSince1970: 1_781_093_100),
    status: .complete)
  let repositories = [
    RemoteRepository(id: "other", name: "other", worm: false),
    RemoteRepository(id: "mine", name: "book-pro", worm: false, connectionType: "restic"),
  ]
  let forgot = config.forgetRepository(unlessListedIn: repositories)
  #expect(!forgot)
  #expect(config.repositoryId == "mine")
  #expect(config.recoveryKeyConfirmedAt == Date(timeIntervalSince1970: 1_781_092_800))
  #expect(config.lastRun != nil)
}

@Test("a repository the account doesn't list is forgotten with its key confirmation")
func forgetRepositoryClearsUnlisted() {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.repositoryId = "previous-account"
  config.recoveryKeyConfirmedAt = Date(timeIntervalSince1970: 1_781_092_800)
  config.folders = ["/Users/test/Documents"]
  config.lastRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_781_092_800),
    finishedAt: Date(timeIntervalSince1970: 1_781_093_100),
    status: .complete)
  let forgot = config.forgetRepository(unlessListedIn: [RemoteRepository(id: "mine", name: "book-pro", worm: false)])
  #expect(forgot)
  #expect(config.repositoryId == nil)
  #expect(config.recoveryKeyConfirmedAt == nil)
  #expect(config.lastRun == nil)
  #expect(config.folders == ["/Users/test/Documents"])
  let forgotAgain = config.forgetRepository(unlessListedIn: [])
  #expect(!forgotAgain)
}

@Test("without a repository there is nothing to forget")
func forgetRepositoryWithoutRepository() {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.recoveryKeyConfirmedAt = Date(timeIntervalSince1970: 1_781_092_800)
  let forgot = config.forgetRepository(unlessListedIn: [])
  #expect(!forgot)
  #expect(config.recoveryKeyConfirmedAt == Date(timeIntervalSince1970: 1_781_092_800))
}

@Test func newInstallsGetEveryDefaultExcludeAndTheCurrentVersion() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  #expect(config.excludeDefaultsVersion == AppConfig.currentExcludeDefaultsVersion)
  #expect(config.excludes.contains("/Users/t/Library/Group Containers/HUAQ24HBR6.dev.orbstack/data"))
  #expect(config.excludes.contains("/Users/t/.lima/*/diffdisk"))
  let changed1 = config.addNewDefaultExcludes(home: "/Users/t")

  #expect(!changed1)
}

@Test func olderConfigsGainOnlyTheNewDefaultsOnce() throws {
  let json = """
    {"serverURL":"https://meta.futo.cloud/.well-known/yucca.json","folders":["/Users/t"],
     "excludes":["/Users/t/Library/Caches","*.iso","/Users/t/Library/Containers/com.docker.docker/Data/vms"],
     "schedule":{"kind":"manual"},"throttle":{"bytesPerSec":0,"quietHours":""},"host":"mac"}
    """
  var config = try JSONDecoder().decode(AppConfig.self, from: Data(json.utf8))
  #expect(config.excludeDefaultsVersion == nil)
  let changed2 = config.addNewDefaultExcludes(home: "/Users/t")

  #expect(changed2)
  #expect(
    config.excludes.prefix(3) == [
      "/Users/t/Library/Caches", "*.iso", "/Users/t/Library/Containers/com.docker.docker/Data/vms",
    ])
  #expect(config.excludes.contains("/Users/t/Library/Group Containers/HUAQ24HBR6.dev.orbstack/data"))
  #expect(config.excludes.filter { $0.hasSuffix("com.docker.docker/Data/vms") }.count == 1)
  #expect(!config.excludes.contains("/Users/t/.Trash"))
  #expect(config.excludeDefaultsVersion == AppConfig.currentExcludeDefaultsVersion)
  let removed = config.excludes.filter { !$0.contains("orbstack") }
  config.excludes = removed
  let changed3 = config.addNewDefaultExcludes(home: "/Users/t")

  #expect(!changed3)
  #expect(!config.excludes.contains { $0.contains("orbstack") })
}

@Test func pinningToProductionRestoresTheRememberedProductionRepository() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.repositoryId = "prod-repo"
  let unchanged = config.pinToProductionServer()
  #expect(!unchanged)
  #expect(config.repositoryId == "prod-repo")
  config.switchServer(to: AppConfig.devServerURL)
  config.repositoryId = "dev-repo"
  let pinned = config.pinToProductionServer()
  #expect(pinned)
  #expect(config.serverURL == AppConfig.productionServerURL)
  #expect(config.repositoryId == "prod-repo")
}

@Test func pinningToProductionWithoutARememberedRepositoryForgetsAnotherServersRepository() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.serverURL = AppConfig.devServerURL
  config.repositoryId = "dev-repo"
  let pinned = config.pinToProductionServer()
  #expect(pinned)
  #expect(config.repositoryId == nil)
  #expect(config.repositoriesByServer?[AppConfig.devServerURL.absoluteString]?.id == "dev-repo")
}

@Test func switchingServersRemembersEachServersRepositoryAcrossReloads() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ConfigStore(fileURL: root.appendingPathComponent("config.json"))
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.repositoryId = "prod-repo"
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.serverURL == AppConfig.devServerURL)
  #expect(config.repositoryId == nil)
  config.repositoryId = "dev-repo"
  try store.save(config)
  var reloaded = try store.load(defaultHost: "ignored", home: "/ignored")
  reloaded.switchServer(to: AppConfig.productionServerURL)
  #expect(reloaded.repositoryId == "prod-repo")
  reloaded.switchServer(to: AppConfig.devServerURL)
  #expect(reloaded.repositoryId == "dev-repo")
  reloaded.switchServer(to: AppConfig.devServerURL)
  #expect(reloaded.repositoryId == "dev-repo")
}

@Test func switchingServersKeepsEachRepositorysRunHistory() {
  let prodRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_700_000_000), finishedAt: Date(timeIntervalSince1970: 1_700_000_600),
    status: .failed)
  let devRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_800_000_000), finishedAt: Date(timeIntervalSince1970: 1_800_000_600),
    status: .complete)
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.repositoryId = "prod-repo"
  config.lastRun = prodRun
  config.scheduleAnchor = Date(timeIntervalSince1970: 1_600_000_000)
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.lastRun == nil)
  #expect(config.scheduleAnchor == nil)
  config.repositoryId = "dev-repo"
  config.lastRun = devRun
  config.scheduleAnchor = Date(timeIntervalSince1970: 1_650_000_000)
  config.switchServer(to: AppConfig.productionServerURL)
  #expect(config.lastRun == prodRun)
  #expect(config.scheduleAnchor == Date(timeIntervalSince1970: 1_600_000_000))
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.lastRun == devRun)
  #expect(config.scheduleAnchor == Date(timeIntervalSince1970: 1_650_000_000))
}

@Test func switchingServersForgetsARepositoryRejectedAtSignIn() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.repositoryId = "prod-repo"
  config.switchServer(to: AppConfig.devServerURL)
  config.switchServer(to: AppConfig.productionServerURL)
  #expect(config.repositoryId == "prod-repo")
  let forgotten = config.forgetRepository(unlessListedIn: [])
  #expect(forgotten)
  config.switchServer(to: AppConfig.devServerURL)
  config.switchServer(to: AppConfig.productionServerURL)
  #expect(config.repositoryId == nil)
  #expect(config.repositoriesByServer == nil)
}

@Test func switchingServersWithoutRepositoriesStoresNothing() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.repositoriesByServer == nil)
  #expect(config.repositoryId == nil)
}

@Test func configsOnTheSecondDefaultsGainTheProtectedSystemFolders() throws {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.excludeDefaultsVersion = 2
  config.excludes = config.excludes.filter { !$0.contains("FileProvider") && !$0.contains("Biome") }
  let changed = config.addNewDefaultExcludes(home: "/Users/t")
  #expect(changed)
  #expect(config.excludes.contains("/Users/t/Library/Application Support/FileProvider"))
  #expect(config.excludes.contains("/Users/t/Library/Biome"))
  #expect(config.excludeDefaultsVersion == AppConfig.currentExcludeDefaultsVersion)
}

@Test func newDefaultsSkipPatternsThatWouldExcludeAChosenFolder() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.excludeDefaultsVersion = 2
  config.excludes = Array(config.excludes.prefix(AppConfig.defaultExcludesByVersion[0...1].joined().count))
  config.folders = ["/Users/t/Library/Biome/streams", "/Users/t/Library/Trial", "/Users/t/Documents"]
  let changed = config.addNewDefaultExcludes(home: "/Users/t")
  #expect(changed)
  #expect(!config.excludes.contains("/Users/t/Library/Biome"))
  #expect(!config.excludes.contains("/Users/t/Library/Trial"))
  #expect(config.excludes.contains("/Users/t/Library/Application Support/FileProvider"))
  #expect(config.excludes.contains("/Users/t/Library/DuetExpertCenter"))
}

private let s3Destination = S3Storage(
  endpoint: URL(string: "https://s3.test")!, bucket: "bucket", prefix: "macs", accessKeyId: "AKID")

@Test func addingS3KeepsTheFutoRepositoryAndStoppingRemembersIt() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ConfigStore(fileURL: root.appendingPathComponent("config.json"))
  let futoRun = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_700_000_000), finishedAt: Date(timeIntervalSince1970: 1_700_000_600),
    status: .complete)
  let s3Run = RunRecord(
    startedAt: Date(timeIntervalSince1970: 1_700_000_000), finishedAt: Date(timeIntervalSince1970: 1_700_000_900),
    status: .failed, message: "boom")
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.repositoryId = "futo-repo"
  config.lastRun = futoRun
  config.useS3Storage(s3Destination)
  #expect(config.repositoryId(for: .futo) == "futo-repo")
  #expect(config.lastRun(for: .futo) == futoRun)
  #expect(config.repositoryId(for: .s3) == nil)
  #expect(config.displayName(for: .s3) == "s3.test")
  config.setRepositoryId("s3-repo", for: .s3)
  config.record(BackupRun(records: [.s3: s3Run]))
  #expect(config.destinationsWithRepositories == [.futo, .s3])
  try store.save(config)
  var reloaded = try store.load(defaultHost: "ignored", home: "/ignored")
  #expect(reloaded == config)
  reloaded.stopS3Storage()
  #expect(reloaded.s3Storage == nil)
  #expect(reloaded.repositoryId(for: .s3) == nil)
  #expect(reloaded.repositoryId(for: .futo) == "futo-repo")
  #expect(reloaded.lastRun(for: .futo) == futoRun)
  #expect(reloaded.previousS3Storage == s3Destination)
  reloaded.useS3Storage(s3Destination)
  #expect(reloaded.repositoryId(for: .s3) == "s3-repo")
  #expect(reloaded.lastRun(for: .s3) == s3Run)
  #expect(reloaded.previousS3Storage == nil)
  #expect(reloaded.repositoryId(for: .futo) == "futo-repo")
}

@Test func changingS3CredentialsKeepsTheRepositoryButAnotherBucketDoesNot() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.useS3Storage(s3Destination)
  config.setRepositoryId("s3-repo", for: .s3)
  var rotated = s3Destination
  rotated.accessKeyId = "AKID-2"
  config.useS3Storage(rotated)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
  #expect(config.s3Storage == rotated)
  var otherBucket = rotated
  otherBucket.bucket = "other"
  config.useS3Storage(otherBucket)
  #expect(config.repositoryId(for: .s3) == nil)
  config.useS3Storage(rotated)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
}

@Test func changingTheServerMovesOnlyTheFutoRepository() {
  var config = AppConfig.defaults(host: "mac", home: "/Users/t")
  config.repositoryId = "prod-repo"
  config.useS3Storage(s3Destination)
  config.setRepositoryId("s3-repo", for: .s3)
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.serverURL == AppConfig.devServerURL)
  #expect(config.repositoryId(for: .futo) == nil)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
  config.switchServer(to: AppConfig.productionServerURL)
  #expect(config.repositoryId(for: .futo) == "prod-repo")
  #expect(config.repositoryId(for: .s3) == "s3-repo")
}

private let releasedFutoOnlyConfig = """
  {
    "conditions" : {
      "ethernet" : false,
      "externalDisplay" : false,
      "power" : true,
      "runAnywayAfterDays" : 3,
      "unmeteredConnection" : false
    },
    "diskSnapshots" : true,
    "excludeDefaultsVersion" : 3,
    "excludes" : [
      "/Users/sam/Library/Caches",
      "**/node_modules"
    ],
    "failureNotificationsEnabled" : true,
    "failureNotifiedAt" : "2026-11-20T08:00:00Z",
    "folders" : [
      "/Users/sam/Documents",
      "/Users/sam/Pictures"
    ],
    "host" : "Sam's MacBook Pro",
    "keepAwake" : true,
    "lastRun" : {
      "dataAdded" : 52428800,
      "filesNew" : 12,
      "finishedAt" : "2026-11-20T12:05:00Z",
      "snapshotId" : "4f1c2b9a8d7e6f50",
      "startedAt" : "2026-11-20T12:00:00Z",
      "status" : "complete"
    },
    "notificationPermissionRequestedAt" : "2026-10-01T09:00:00Z",
    "onboardingCompletedAt" : "2026-10-01T09:00:00Z",
    "recoveryKeyConfirmedAt" : "2026-10-01T08:58:00Z",
    "repositoriesByServer" : {
      "http://localhost:8081/.well-known/yucca.json" : {
        "id" : "dev-repo"
      }
    },
    "repositoryId" : "0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f",
    "retention" : {
      "keepWithin" : "60d"
    },
    "schedule" : {
      "hour" : 12,
      "kind" : "daily",
      "minute" : 0
    },
    "scheduleAnchor" : "2026-10-01T09:00:00Z",
    "serverURL" : "https://meta.futo.cloud/.well-known/yucca.json",
    "telemetryConsentedAt" : "2026-10-01T08:55:00Z",
    "throttle" : {
      "bytesPerSec" : 1048576,
      "quietHours" : "22:00-07:00"
    },
    "uploadConnections" : 8
  }
  """

@Test func releasedFutoOnlyConfigLoadsWithFutoOnAndS3Off() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let store = ConfigStore(fileURL: root.appendingPathComponent("config.json"))
  try Data(releasedFutoOnlyConfig.utf8).write(to: store.fileURL)
  let config = try store.load(defaultHost: "ignored", home: "/ignored")
  let finished = try #require(ISO8601DateFormatter().date(from: "2026-11-20T12:05:00Z"))
  #expect(config.usesFuto)
  #expect(config.s3Storage == nil)
  #expect(config.repositoryId(for: .futo) == "0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f")
  #expect(config.repositoryId(for: .s3) == nil)
  #expect(config.lastRun(for: .futo)?.finishedAt == finished)
  #expect(config.lastRun(for: .futo)?.status == .complete)
  #expect(config.failureNotifiedAt(for: .futo) == ISO8601DateFormatter().date(from: "2026-11-20T08:00:00Z"))
  #expect(config.failureNotifiedAt(for: .s3) == nil)
  #expect(config.destinationsWithRepositories == [.futo])
  #expect(config.activeDestinations(signedIn: true) == [.futo])
  #expect(config.activeDestinations(signedIn: false).isEmpty)
  #expect(config.scheduleReference == ISO8601DateFormatter().date(from: "2026-11-20T12:00:00Z"))
  #expect(config.repositoriesByServer?[AppConfig.devServerURL.absoluteString]?.id == "dev-repo")
  #expect(config.throttle == Throttle(bytesPerSec: 1_048_576, quietHours: "22:00-07:00"))
  try store.save(config)
  #expect(try store.load(defaultHost: "ignored", home: "/ignored") == config)
}

@Test func aConfigSavedBeforeTheBackupOrderExistedBacksUpFutoFirst() throws {
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let config = try decoder.decode(AppConfig.self, from: Data(releasedFutoOnlyConfig.utf8))
  #expect(config.destinationOrder == nil)
  #expect(config.backupOrder == .futoFirst)
}

@Test(arguments: DestinationOrder.allCases)
func theBackupOrderRoundTrips(order: DestinationOrder) throws {
  var config = AppConfig.defaults(host: "host", home: "/Users/test")
  #expect(config.backupOrder == .futoFirst)
  config.destinationOrder = order
  let decoded = try JSONDecoder().decode(AppConfig.self, from: try JSONEncoder().encode(config))
  #expect(decoded.backupOrder == order)
}
