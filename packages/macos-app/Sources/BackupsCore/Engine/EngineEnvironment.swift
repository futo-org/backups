import Foundation
import Synchronization

public struct EngineEnvironment: Sendable {
  public var secrets: any SecretStore
  public var discover: @Sendable (URL) async throws -> ServerInfo
  public var makeAPI: @Sendable (URL, String) -> any YuccaRepositoryAPI
  public var restic: any ResticExecuting
  public var proxyLauncher: any ResticProxyLaunching
  public var cacheDirectory: URL
  public var home: String
  public var processorCount: Int
  public var now: @Sendable () -> Date
  public var elapsedNow: @Sendable () -> ContinuousClock.Instant
  public var appVersion: String
  public var telemetryTimeout: Duration
  public var diskSnapshots: any DiskSnapshotting
  public var snapshotDirectory: URL?
  public var dataVolumePath: @Sendable (String) -> String?
  public var createRestoreDirectory: @Sendable (URL) throws -> Bool
  public var createRestoreStaging: @Sendable (URL) throws -> Bool
  public var moveRestoredItem: @Sendable (URL, URL) throws -> Bool
  public var removeRestoreStaging: @Sendable (URL) throws -> Void
  public var temporaryDirectory: URL
  public var cloudOnlyScanner: any CloudOnlyScanning
  public var cloudOnlyScanPriority: TaskPriority
  public var uploadTicks: @Sendable () -> AsyncStream<ContinuousClock.Instant>
  public var networkChanges: @Sendable () -> AsyncStream<Void>
  public var logUnreportedFailure: @Sendable (any Error) -> Void
  public var s3Transport: @Sendable (S3Storage) -> any HTTPTransport
  public var s3PageSize: Int?
  public var newRepositoryId: @Sendable () -> String

  public init(
    secrets: any SecretStore,
    discover: @escaping @Sendable (URL) async throws -> ServerInfo,
    makeAPI: @escaping @Sendable (URL, String) -> any YuccaRepositoryAPI,
    restic: any ResticExecuting,
    proxyLauncher: any ResticProxyLaunching,
    cacheDirectory: URL,
    home: String,
    processorCount: Int,
    now: @escaping @Sendable () -> Date,
    elapsedNow: @escaping @Sendable () -> ContinuousClock.Instant = { .now },
    appVersion: String = "dev",
    telemetryTimeout: Duration = .seconds(10),
    diskSnapshots: any DiskSnapshotting = UnavailableDiskSnapshots(),
    snapshotDirectory: URL? = nil,
    dataVolumePath: @escaping @Sendable (String) -> String? = { _ in nil },
    createRestoreDirectory: @escaping @Sendable (URL) throws -> Bool = RestorePlan.createDirectoryExclusively,
    createRestoreStaging: @escaping @Sendable (URL) throws -> Bool = RestorePlan.createStagingExclusively,
    moveRestoredItem: @escaping @Sendable (URL, URL) throws -> Bool = RestorePlan.moveExclusively,
    removeRestoreStaging: @escaping @Sendable (URL) throws -> Void = RestorePlan.removeStaging,
    temporaryDirectory: URL = FileManager.default.temporaryDirectory,
    cloudOnlyScanner: any CloudOnlyScanning = NoCloudOnlyScan(),
    cloudOnlyScanPriority: TaskPriority = .background,
    uploadTicks: @escaping @Sendable () -> AsyncStream<ContinuousClock.Instant> = {
      UploadSpeedMeter.ticks(every: .seconds(1))
    },
    networkChanges: @escaping @Sendable () -> AsyncStream<Void> = { NetworkChanges.live() },
    logUnreportedFailure: @escaping @Sendable (any Error) -> Void = EngineDiagnostics.logUnreportedFailure,
    s3Transport: @escaping @Sendable (S3Storage) -> any HTTPTransport = { S3Client.liveTransport(for: $0) },
    s3PageSize: Int? = nil,
    newRepositoryId: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() }
  ) {
    self.secrets = secrets
    self.discover = discover
    self.makeAPI = makeAPI
    self.restic = restic
    self.proxyLauncher = proxyLauncher
    self.cacheDirectory = cacheDirectory
    self.home = home
    self.processorCount = processorCount
    self.now = now
    self.elapsedNow = elapsedNow
    self.appVersion = appVersion
    self.telemetryTimeout = telemetryTimeout
    self.diskSnapshots = diskSnapshots
    self.snapshotDirectory = snapshotDirectory
    self.dataVolumePath = dataVolumePath
    self.createRestoreDirectory = createRestoreDirectory
    self.createRestoreStaging = createRestoreStaging
    self.moveRestoredItem = moveRestoredItem
    self.removeRestoreStaging = removeRestoreStaging
    self.temporaryDirectory = temporaryDirectory
    self.cloudOnlyScanner = cloudOnlyScanner
    self.cloudOnlyScanPriority = cloudOnlyScanPriority
    self.uploadTicks = uploadTicks
    self.networkChanges = networkChanges
    self.logUnreportedFailure = logUnreportedFailure
    self.s3Transport = s3Transport
    self.s3PageSize = s3PageSize
    self.newRepositoryId = newRepositoryId
  }
}

public enum EngineError: Error, Equatable, Sendable {
  case notLoggedIn
  case noRepository
  case noFolders
  case missingMasterKey
  case missingStorageKey
  case busy
  case restic(code: Int32, message: String)
}

public enum RepositorySetup: Equatable, Sendable {
  case ready(repositoryId: String)
  case chooseExisting([RemoteRepository], masterKey: String)
}

public enum ExistingBackupKey: Equatable, Sendable {
  case stored(String)
  case entered(String)
}

public enum StoredKeyCheck: Equatable, Sendable {
  case checking
  case opens
  case doesNotOpen
  case unknown
}

public enum ExistingBackupUnlock: Equatable, Sendable {
  case unlocked
  case needsKey
  case wrongKey
}

public enum FinishingStep: Equatable, Sendable {
  case removingDiskSnapshot
  case checkingCloudOnlyFiles
}

public struct DestinationProgress: Equatable, Sendable {
  public var destination: Destination
  public var percentDone: Double
  public var isWaiting: Bool

  public init(destination: Destination, percentDone: Double, isWaiting: Bool = false) {
    self.destination = destination
    self.percentDone = percentDone
    self.isWaiting = isWaiting
  }
}

public enum EngineActivity: Equatable, Sendable {
  case preparing
  case backingUp(BackupProgress, UploadSpeed?, destinations: [DestinationProgress] = [])
  case finishing(FinishingStep)
  case pruning
  case restoring(RestoreStep)
  case changingRecoveryKey

  public var isCancellable: Bool {
    self != .changingRecoveryKey
  }
}

final class OnceFlag: Sendable {
  private let value = Atomic<Bool>(false)

  var isSet: Bool { value.load(ordering: .acquiring) }

  func set() {
    value.store(true, ordering: .releasing)
  }
}
