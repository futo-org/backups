import AppKit
import BackupsCore
import SwiftUI

@MainActor
enum PreviewScene: String, CaseIterable {
  case welcome
  case s3FormEmpty = "s3-form-empty"
  case s3FormError = "s3-form-error"
  case s3FormChecked = "s3-form-checked"
  case addDestination = "add-destination"
  case settingsStorage = "settings-storage-both"
  case backingUpToBoth = "backing-up-to-both"
  case s3Failed = "after-run-s3-failed"
  case historySourcePicker = "history-source-picker"

  var size: CGSize { CGSize(width: 980, height: 680) }

  func view(defaults: UserDefaults) -> AnyView {
    switch self {
    case .welcome:
      return window(PreviewFixture.model(PreviewFixture.newConfig(), signedIn: false), defaults: defaults)
    case .s3FormEmpty:
      return s3Form(S3StorageFormSeed(), defaults: defaults)
    case .s3FormError:
      return s3Form(
        S3StorageFormSeed(
          draft: PreviewFixture.draft, error: ErrorMessage.text(for: S3Error.accessDenied, server: PreviewFixture.host)),
        defaults: defaults)
    case .s3FormChecked:
      return s3Form(S3StorageFormSeed(draft: PreviewFixture.draft, checked: true), defaults: defaults)
    case .addDestination:
      var config = PreviewFixture.newConfig()
      config.recoveryKeyConfirmedAt = PreviewFixture.daysAgo(0)
      config.repositoryId = PreviewFixture.futoRepositoryId
      return window(PreviewFixture.model(config, signedIn: true), defaults: defaults)
    case .settingsStorage:
      return window(
        PreviewFixture.model(PreviewFixture.bothConfig(), signedIn: true), page: .settings, defaults: defaults)
    case .backingUpToBoth:
      let model = PreviewFixture.model(PreviewFixture.bothConfig(), signedIn: true)
      model.snapshotsByDestination = PreviewFixture.snapshots
      model.activity = .backingUp
      model.activityProgress.receive(
        .backup(
          BackupSample(
            progress: BackupProgress(
              percentDone: 0.4, totalFiles: 48_210, filesDone: 19_284, totalBytes: 86_400_000_000,
              bytesDone: 34_560_000_000, secondsRemaining: 2_460),
            speed: PreviewFixture.speed,
            destinations: [
              DestinationProgress(destination: .futo, percentDone: 0.4),
              DestinationProgress(destination: .s3, percentDone: 0.55),
            ])))
      return window(model, defaults: defaults)
    case .s3Failed:
      var config = PreviewFixture.bothConfig()
      let run = PreviewFixture.futoSucceededS3Failed
      config.record(run)
      let model = PreviewFixture.model(config, signedIn: true)
      model.snapshotsByDestination = PreviewFixture.snapshots
      model.lastError = AppModel.problemText(of: run)
      return window(model, defaults: defaults)
    case .historySourcePicker:
      var config = PreviewFixture.bothConfig()
      config.record(PreviewFixture.bothSucceeded)
      let model = PreviewFixture.model(config, signedIn: true)
      model.snapshotsByDestination = PreviewFixture.snapshots
      model.snapshotsLoads = [.futo: .loaded, .s3: .loaded]
      return window(model, page: .history, defaults: defaults)
    }
  }

  private func window(_ model: AppModel, page: SidebarItem = .overview, defaults: UserDefaults) -> AnyView {
    defaults.set(page.rawValue, forKey: SidebarItem.storageKey)
    return AnyView(
      MainWindow()
        .environment(model)
        .environment(Updater(startingUpdater: false))
        .tint(Brand.blue)
        .defaultAppStorage(defaults))
  }

  private func s3Form(_ seed: S3StorageFormSeed, defaults: UserDefaults) -> AnyView {
    AnyView(
      WelcomeView(s3Form: seed)
        .fullWindow(reservingBanner: false)
        .background(OnboardingBackground())
        .frame(minWidth: 820, minHeight: 580)
        .environment(PreviewFixture.model(PreviewFixture.newConfig(), signedIn: false))
        .environment(Updater(startingUpdater: false))
        .tint(Brand.blue)
        .defaultAppStorage(defaults))
  }
}

@MainActor
enum PreviewFixture {
  static let host = "s3.us-west-004.backblazeb2.com"
  static let futoRepositoryId = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
  static let s3RepositoryId = "f47ac10b-58cc-4372-a567-0e02b2c3d479"

  static let storage = S3Storage(
    endpoint: URL(string: "https://\(host)")!, region: "us-west-004", bucket: "photos-backup",
    prefix: "futo-backups", accessKeyId: "0045f2c8e1a3b7d0000000003")

  static var draft: S3StorageDraft {
    var draft = S3StorageDraft(storage)
    draft.secretAccessKey = "K004xPq7mZ2vT9wLr3NcY8sB1dHfJ6gE"
    return draft
  }

  static func daysAgo(_ days: Double, hours: Double = 0) -> Date {
    Date().addingTimeInterval(-(days * 86_400 + hours * 3_600))
  }

  static func newConfig() -> AppConfig {
    var config = AppConfig.defaults(host: "Studio MacBook Pro", home: NSHomeDirectory())
    config.telemetryConsentedAt = daysAgo(0)
    return config
  }

  static func bothConfig() -> AppConfig {
    var config = newConfig()
    let home = NSHomeDirectory()
    config.folders = [home + "/Documents", home + "/Pictures", home + "/Desktop"]
    config.recoveryKeyConfirmedAt = daysAgo(40)
    config.onboardingCompletedAt = daysAgo(40)
    config.repositoryId = futoRepositoryId
    config.useS3Storage(storage)
    config.setRepositoryId(s3RepositoryId, for: .s3)
    config.throttle = Throttle(bytesPerSec: 4 * 1024 * 1024)
    return config
  }

  static func model(_ config: AppConfig, signedIn: Bool) -> AppModel {
    let model = AppModel(
      previewing: config,
      secrets: InMemorySecretStore([
        .masterKey: String(repeating: "5f2c8e1a3b7d4096", count: 4), .s3SecretAccessKey: draft.secretAccessKey,
      ]))
    model.hasSession = signedIn
    model.hasMasterKey = true
    if signedIn {
      model.account = AuthInfo(id: "user-1", name: "Sam Rivera", email: "sam.rivera@example.com")
    }
    return model
  }

  private static func record(_ status: BackupStatus, hoursAgo: Double, message: String? = nil) -> RunRecord {
    RunRecord(
      startedAt: daysAgo(0, hours: hoursAgo + 0.3), finishedAt: daysAgo(0, hours: hoursAgo), status: status,
      snapshotId: status == .complete ? "3fa85f6457174562" : nil, filesNew: 42, dataAdded: 318_000_000,
      message: message)
  }

  static var futoSucceededS3Failed: BackupRun {
    BackupRun(records: [
      .futo: record(.complete, hoursAgo: 1),
      .s3: record(.failed, hoursAgo: 1, message: ConnectionFailure.unreachable.message(server: host)),
    ])
  }

  static var bothSucceeded: BackupRun {
    BackupRun(records: [.futo: record(.complete, hoursAgo: 1), .s3: record(.complete, hoursAgo: 1)])
  }

  static var snapshots: [Destination: [Snapshot]] {
    let home = NSHomeDirectory()
    let paths = [home + "/Documents", home + "/Pictures", home + "/Desktop"]
    let futo = (0..<5).map { index in
      snapshot(
        index: index, hoursAgo: 1 + Double(index) * 24, paths: paths, bytes: 86_400_000_000 - Int64(index) * 900_000_000
      )
    }
    let s3 = (0..<3).map { index in
      snapshot(
        index: index + 10, hoursAgo: 25 + Double(index) * 24, paths: paths,
        bytes: 85_500_000_000 - Int64(index) * 900_000_000)
    }
    return [.futo: futo, .s3: s3]
  }

  private static func snapshot(index: Int, hoursAgo: Double, paths: [String], bytes: Int64) -> Snapshot {
    let id = String(format: "%08x", 0x3fa8_5f64 + index * 7919) + "57174562b3fc2c963f66afa6"
    return Snapshot(
      id: id, shortId: String(id.prefix(8)), time: daysAgo(0, hours: hoursAgo), paths: paths,
      hostname: "Studio MacBook Pro", tags: ["disk-snapshot"], totalFilesProcessed: 48_210 - index * 120,
      totalBytesProcessed: bytes, dataAdded: Int64(318_000_000 - index * 21_000_000))
  }

  static var speed: UploadSpeed {
    let history = (0..<40).map { second in
      UploadSpeed.Point(
        secondsAgo: Double(40 - second), bytesPerSecond: 1_900_000 + 250_000 * sin(Double(second) / 4))
    }
    return UploadSpeed(
      uploadedBytes: 12_400_000_000, bytesPerSecond: 2_050_000, averageBytesPerSecond: 1_980_000,
      peakBytesPerSecond: 2_150_000, history: history, throttle: Throttle(bytesPerSec: 2 * 1024 * 1024))
  }
}
