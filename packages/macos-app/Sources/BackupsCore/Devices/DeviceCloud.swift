import CryptoKit
import Foundation

public struct DeviceTransferSettings: Sendable {
  let connections: Int?
  let readers: Int?
  let throttle: Throttle

  public init(config: AppConfig? = nil) {
    connections = config?.uploadConnections
    readers = config?.readConcurrency
    throttle = config?.throttle ?? .unthrottled
  }
}

public struct DeviceAccount: Sendable {
  public func repositoryName(for deviceID: String) -> String {
    let input = Data((user.id + "/" + deviceID.lowercased()).utf8)
    let suffix = SHA256.hash(data: input).prefix(16).map { String(format: "%02x", $0) }.joined()
    return DeviceCloud.prefix + "v1-" + suffix
  }

  public func matches(for deviceID: String) -> [RemoteRepository] {
    let name = repositoryName(for: deviceID)
    return repositories.filter { $0.name == name }
  }

  public func destination(for deviceID: String) -> RemoteRepository? {
    let found = matches(for: deviceID)
    return found.count == 1 ? found.first : nil
  }

  public let user: AuthInfo
  public let repositories: [RemoteRepository]
  public init(user: AuthInfo, repositories: [RemoteRepository]) { self.user = user; self.repositories = repositories }
}

public struct DeviceCloud: Sendable {
  public static let prefix = "FUTO Devices "
  public let managed: Bool
  public var telemetryConsentedAt: Date?
  private let session: any SecretStore
  private let keys: @Sendable (String) -> any SecretStore
  private let endpoint: URL
  private let transport: any HTTPTransport
  private let cache: URL
  private let home: String
  private let streamTool: URL
  private let networkChanges: @Sendable () -> AsyncStream<Void>
  private let locate: @Sendable (Helper) -> URL?
  private let now: @Sendable () -> Date

  public init(
    cache: URL, home: String, endpoint: URL = AppConfig.productionServerURL,
    transport: any HTTPTransport = URLSessionTransport(),
    streamTool: URL = Bundle.main.bundleURL.appending(path: "Contents/Helpers/device-stream"),
    networkChanges: @escaping @Sendable () -> AsyncStream<Void> = { NetworkChanges.live() },
    managed: Bool = false, session: any SecretStore = KeychainSecretStore(service: "org.futo.backups.devices.login"),
    keys: @escaping @Sendable (String) -> any SecretStore = {
      KeychainSecretStore(service: "org.futo.backups.devices." + $0)
    },
    locate: @escaping @Sendable (Helper) -> URL? = { HelperLocator.locate($0, environment: [:]) },
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.cache = cache
    self.home = home
    self.endpoint = endpoint
    self.transport = transport
    self.streamTool = streamTool
    self.networkChanges = networkChanges
    self.managed = managed
    self.session = session
    self.keys = keys
    self.locate = locate
    self.now = now
  }

  public func signedIn() throws -> Bool { try session.get(.accessToken) != nil }

  private func api() async throws -> YuccaClient {
    let server = try await Discovery(transport: transport).resolve(endpoint)
    return YuccaClient(apiRoot: server.apiRoot, transport: transport)
  }

  public func signIn(show: @Sendable (DeviceAuthorization) -> Void) async throws -> DeviceAccount {
    guard !managed else { throw DeviceFailure("Sign in through FUTO Backups.") }
    let client = try await api()
    let authorization = try await client.startDeviceAuthorization()
    show(authorization)
    let token = try await DeviceLogin(client: client).waitForToken(
      authorization, connectionType: "macos", connectionName: "FUTO Devices")
    let result = try await account(client.withAccessToken(token))
    try Task.checkCancellation()
    try session.set(token, for: .accessToken)
    return result
  }

  private func account(_ client: YuccaClient) async throws -> DeviceAccount {
    let user = try await client.me()
    let repositories = try await client.listRepositories().filter { $0.name.hasPrefix(Self.prefix) }
    return DeviceAccount(user: user, repositories: repositories)
  }

  public func refresh() async throws -> DeviceAccount {
    guard let token = try session.get(.accessToken) else { throw EngineError.notLoggedIn }
    return try await account(api().withAccessToken(token))
  }

  public func signOut() async throws {
    guard !managed else { throw DeviceFailure("Sign out through FUTO Backups.") }
    guard let token = try session.get(.accessToken) else { return }
    try session.delete(.accessToken)
    do { try await api().withAccessToken(token).logout() } catch {
      throw DeviceFailure(
        "Signed out locally. Couldn’t revoke the connection online. Review your FUTO account connections.")
    }
  }

  func config(_ name: String, repository: String? = nil, folder: URL? = nil) -> AppConfig {
    var result = AppConfig.defaults(host: name, home: home)
    result.serverURL = endpoint
    result.folders = folder.map { [$0.path] } ?? []
    result.repositoryId = repository
    result.excludes = []
    result.diskSnapshots = false
    result.retention = .keepAll
    result.schedule = .manual
    result.telemetryConsentedAt = telemetryConsentedAt
    return result
  }

  private func engine(key: String) throws -> BackupEngine {
    guard let token = try session.get(.accessToken) else { throw EngineError.notLoggedIn }
    guard let restic = locate(.restic), let proxy = locate(.resticProxy) else {
      throw DeviceFailure("FUTO Cloud requires the packaged app with its backup helpers.")
    }
    try FileManager.default.createDirectory(
      at: cache, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let discovery = Discovery(transport: transport)
    let environment = EngineEnvironment(
      secrets: InMemorySecretStore([.accessToken: token, .masterKey: key]),
      discover: { try await discovery.resolve($0) },
      makeAPI: { YuccaClient(apiRoot: $0, transport: transport, accessToken: $1) },
      restic: ResticRunner(executable: restic), proxyLauncher: ResticProxyLauncher(executable: proxy),
      cacheDirectory: cache, home: home, processorCount: ProcessInfo.processInfo.activeProcessorCount, now: now,
      appVersion: "devices-0.2.0")
    return BackupEngine(environment: environment)
  }

  public func create(for deviceID: String, key: String, confirmation: String) async throws -> RemoteRepository {
    guard RepositoryKeys.isValidMasterKey(key), RepositoryKeys.matches(confirmation, masterKey: key) else {
      throw DeviceFailure("The saved key and confirmation don’t match.")
    }
    guard DeviceIdentity.valid(deviceID) else { throw DeviceFailure("Select an iPhone or iPad first.") }
    let owner = try await refresh()
    let matches = owner.matches(for: deviceID)
    guard !owner.user.id.isEmpty, matches.count <= 1 else {
      throw DeviceFailure("Couldn’t identify a unique device repository.")
    }
    try Task.checkCancellation()
    let name = owner.repositoryName(for: deviceID)
    let engine = try engine(key: key)
    let id: String
    if let existing = matches.first {
      guard existing.lastBackup == nil, (existing.sizeBytes ?? 0) == 0,
        try await engine.finishEmptyRepository(config: config(name), repositoryId: existing.id)
      else { throw DeviceFailure("This device already has a repository. Open it with its recovery key.") }
      id = existing.id
    } else {
      id = try await engine.ensureRepository(config: config(name))
    }
    try keys(id).set(key, for: .masterKey)
    return RemoteRepository(id: id, name: name, worm: false)
  }

  public func unlock(_ repository: RemoteRepository, input: String) async throws {
    guard repository.name.hasPrefix(Self.prefix), let key = RepositoryKeys.normalizedMasterKey(input),
      try await engine(key: key).verifyMasterKey(key, config: config(repository.name), repositoryId: repository.id)
    else { throw DeviceFailure("This key couldn’t open the selected device repository.") }
    try keys(repository.id).set(key, for: .masterKey)
  }

  public func savedKey(_ repository: RemoteRepository) throws -> String? {
    guard repository.name.hasPrefix(Self.prefix) else { throw EngineError.noRepository }
    return try keys(repository.id).get(.masterKey)
  }

  private func engine(_ repository: RemoteRepository) throws -> BackupEngine {
    guard let key = try savedKey(repository) else { throw EngineError.missingMasterKey }
    return try engine(key: key)
  }

  public func stream(
    _ device: ConnectedDevice, full: Bool, to repository: RemoteRepository,
    settings: DeviceTransferSettings = DeviceTransferSettings(),
    cache: DeviceUpload? = nil, resume: Bool = false,
    progress: @escaping @Sendable (DeviceStreamProgress) -> Void
  ) async throws -> CloudReceipt {
    let owner = try await refresh()
    if resume {
      guard cache?.repository == repository.id, cache?.device.id == device.id,
        owner.repositories.contains(where: { $0.id == repository.id })
      else { throw DeviceFailure("Open the original repository to resume this upload.") }
    } else if owner.destination(for: device.id)?.id != repository.id {
      throw DeviceFailure("Choose this device’s own repository.")
    }
    try Task.checkCancellation()
    guard FileManager.default.isExecutableFile(atPath: streamTool.path), let proxyTool = locate(.resticProxy) else {
      throw DeviceFailure("This build is missing the direct backup helper.")
    }
    guard let token = try session.get(.accessToken) else { throw EngineError.notLoggedIn }
    guard let key = try savedKey(repository) else { throw EngineError.missingMasterKey }
    let password = try RepositoryKeys.password(masterKey: key, repositoryId: repository.id)
    let server = try await Discovery(transport: transport).resolve(endpoint)
    let proxy = NetworkWatchedProxy(
      try await ResticProxyLauncher(executable: proxyTool).start(apiRoot: server.apiRoot, throttle: settings.throttle),
      changes: networkChanges())
    let repositoryURL = resticProxyRepositoryURL(
      address: proxy.address, repositoryId: repository.id, accessToken: token)
    let stream = DeviceStream(
      runner: ResticRunner(executable: streamTool, terminationGrace: .seconds(10)), home: home,
      temporaryDirectory: FileManager.default.temporaryDirectory)
    func transfer(resuming: Bool) async throws -> CloudReceipt {
      try await stream.capture(
        device, full: full, repositoryID: repository.id,
        repositoryURL: repositoryURL, password: password,
        connections: settings.connections ?? Int(server.connectionsMath.trimmingCharacters(in: .whitespaces))
          ?? ProcessInfo.processInfo.activeProcessorCount,
        packSizeMiB: server.resticPackSizeMiB, cache: cache, resume: resuming, progress: progress)
    }
    do {
      if cache != nil && !resume {
        _ = try await transfer(resuming: false)
        try Task.checkCancellation()
      }
      let receipt = try await transfer(resuming: resume || cache != nil)
      if let cache, try cache.receipt().snapshot != receipt.snapshot {
        throw DeviceFailure("Could not verify the saved recovery point.")
      }
      await proxy.stop()
      return receipt
    } catch {
      await proxy.stop()
      throw error
    }
  }

  public func upload(
    _ copy: DeviceCopy, from library: DeviceLibrary, to repository: RemoteRepository,
    settings: DeviceTransferSettings = DeviceTransferSettings(),
    activity: @escaping @Sendable (EngineActivity) -> Void
  ) async throws -> DeviceCopy {
    let owner = try await refresh()
    guard owner.destination(for: copy.device.id)?.id == repository.id else {
      throw DeviceFailure("Choose this device’s own repository.")
    }
    try Task.checkCancellation()
    let ready = try await library.verified(copy)
    let name = copy.device.name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
    let host = "iOS • \(String(name.prefix(80))) · \(copy.device.id.suffix(4))"
    var configuration = config(host, repository: repository.id, folder: ready)
    configuration.uploadConnections = settings.connections
    configuration.readConcurrency = settings.readers
    configuration.throttle = settings.throttle
    let run = try await engine(repository).backup(config: configuration, exactArchive: true, onActivity: activity)
    if run.status == .cancelled { throw CancellationError() }
    guard run.status == .complete, let snapshot = run.snapshotId else {
      throw DeviceFailure(run.message ?? "The cloud backup did not complete. Your local copy is safe.")
    }
    return try await library.record(
      CloudReceipt(repository: repository.id, snapshot: snapshot, added: run.dataAdded), for: copy.id)
  }

  public func snapshots(_ repository: RemoteRepository) async throws -> [Snapshot] {
    try await engine(repository).snapshots(config: config(repository.name, repository: repository.id))
      .filter { $0.paths.count == 1 && $0.paths.first?.hasSuffix("/ready") == true }.sorted { $0.time > $1.time }
  }

  public func recover(
    _ snapshot: Snapshot, from repository: RemoteRepository, into library: DeviceLibrary,
    activity: @escaping @Sendable (EngineActivity) -> Void
  ) async throws -> DeviceCopy {
    guard snapshot.paths.count == 1, snapshot.paths.first?.hasSuffix("/ready") == true else {
      throw DeviceFailure("Select a FUTO Devices snapshot.")
    }
    let receipt = CloudReceipt(repository: repository.id, snapshot: snapshot.id, added: snapshot.dataAdded)
    let engine = try engine(repository)
    let configuration = config(repository.name, repository: repository.id)
    return try await library.recover(receipt) { staging in
      let items = RestorePlan.items(paths: snapshot.paths, into: staging)
      let urls = try await engine.restore(
        config: configuration, snapshotId: snapshot.id, items: items, onActivity: activity)
      guard urls.count == 1, let url = urls.first else { throw DeviceFailure("The cloud restore was incomplete.") }
      return url
    }
  }
}
