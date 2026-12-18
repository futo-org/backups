import AppKit
import BackupsCore
import SwiftUI

@MainActor
enum PreviewScene: String, CaseIterable {
  case welcome
  case welcomeBackupsOff = "welcome-backups-off"
  case welcomeS3SetupFailed = "welcome-s3-setup-failed"
  case welcomeFutoSignInFailed = "welcome-futo-sign-in-failed"
  case s3FormEmpty = "s3-form-empty"
  case s3FormError = "s3-form-error"
  case s3FormChecked = "s3-form-checked"
  case s3FormPlainHttp = "s3-form-plain-http"
  case s3FormUnverifiedCertificate = "s3-form-unverified-certificate"
  case s3FormCertificateError = "s3-form-certificate-error"
  case addDestination = "add-destination"
  case addFutoDestination = "add-futo-destination"
  case addingS3Failed = "adding-s3-failed"
  case chooseS3Backup = "choose-s3-backup"
  case chooseS3BackupDifferentKey = "choose-s3-backup-different-key"
  case s3OnlyOverview = "s3-only-overview"
  case s3OnlySettingsStorage = "s3-only-settings-storage"
  case s3OnlyMenuBar = "s3-only-menu-bar"
  case settingsStorage = "settings-storage-both"
  case settingsBackupOrder = "settings-backup-order"
  case settingsStorageFutoStopped = "settings-storage-futo-stopped"
  case settingsStorageS3Stopped = "settings-storage-s3-stopped"
  case settingsStorageNothingSetUp = "settings-storage-nothing-set-up"
  case stopFutoConfirmation = "stop-futo-confirmation"
  case stopS3Confirmation = "stop-s3-confirmation"
  case stopLastDestinationConfirmation = "stop-last-destination-confirmation"
  case s3SettingsSheet = "s3-settings-sheet"
  case futoSignInSheet = "futo-sign-in-sheet"
  case settingsFullBoth = "settings-full-both"
  case settingsFullS3Only = "settings-full-s3-only"
  case settingsRecoveryKeyBlocked = "settings-recovery-key-blocked"
  case changeKeyRememberedBackup = "change-key-remembered-backup"
  case changeKeyRememberedBackups = "change-key-remembered-backups"
  case oldKeyS3 = "old-key-s3"
  case unlinkSheetBoth = "unlink-sheet-both"
  case unlinkSheetS3Only = "unlink-sheet-s3-only"
  case deleteFutoSheet = "delete-futo-sheet"
  case deleteS3Sheet = "delete-s3-sheet"
  case deleteS3OnlySheet = "delete-s3-only-sheet"
  case backingUpToBoth = "backing-up-to-both"
  case backingUpSequential = "backing-up-sequential"
  case bothSucceeded = "after-run-both-succeeded"
  case futoFailed = "after-run-futo-failed"
  case s3Failed = "after-run-s3-failed"
  case bothFailed = "after-run-both-failed"
  case s3PruneWarning = "after-run-s3-prune-warning"
  case bothWarnings = "after-run-both-warnings"
  case menuBarS3Failed = "menu-bar-s3-failed"
  case historySourcePicker = "history-source-picker"
  case historyS3 = "history-s3"
  case historyS3BrowseFiles = "history-s3-browse-files"

  var size: CGSize? {
    switch self {
    case .s3OnlyMenuBar, .menuBarS3Failed: nil
    case .settingsStorageNothingSetUp, .settingsBackupOrder: CGSize(width: 760, height: 680)
    case .settingsFullBoth: CGSize(width: 760, height: 2360)
    case .settingsFullS3Only, .settingsRecoveryKeyBlocked: CGSize(width: 760, height: 2210)
    default: CGSize(width: 980, height: 680)
    }
  }

  var showsWindowButtons: Bool {
    switch self {
    case .s3OnlyMenuBar, .menuBarS3Failed, .settingsStorageNothingSetUp, .settingsBackupOrder, .settingsFullBoth,
      .settingsFullS3Only,
      .settingsRecoveryKeyBlocked:
      false
    default: true
    }
  }

  func view(defaults: UserDefaults) -> AnyView {
    switch self {
    case .welcome:
      return window(PreviewFixture.model(PreviewFixture.newConfig(), signedIn: false), defaults: defaults)
    case .welcomeBackupsOff:
      var config = PreviewFixture.bothConfig()
      config.futoStopped = true
      config.stopS3Storage()
      return window(PreviewFixture.model(config, signedIn: true), defaults: defaults)
    case .welcomeS3SetupFailed:
      var config = PreviewFixture.newConfig()
      config.useS3Storage(PreviewFixture.storage)
      let model = PreviewFixture.model(config, signedIn: false)
      model.login =
        ErrorMessage.text(for: S3Error.accessDenied, server: PreviewFixture.host).map(LoginState.failed) ?? .idle
      return window(model, defaults: defaults)
    case .welcomeFutoSignInFailed:
      let config = PreviewFixture.newConfig()
      let model = PreviewFixture.model(config, signedIn: false)
      model.login =
        ErrorMessage.text(for: URLError(.cannotFindHost), server: config.displayName(for: .futo))
        .map(LoginState.failed) ?? .idle
      return window(model, defaults: defaults)
    case .s3FormEmpty:
      return s3Form(S3StorageFormSeed(), defaults: defaults)
    case .s3FormError:
      return s3Form(
        S3StorageFormSeed(
          draft: PreviewFixture.draft, error: ErrorMessage.text(for: S3Error.accessDenied, server: PreviewFixture.host)),
        defaults: defaults)
    case .s3FormChecked:
      return s3Form(S3StorageFormSeed(draft: PreviewFixture.draft, checked: true), defaults: defaults)
    case .s3FormPlainHttp:
      return s3Form(
        S3StorageFormSeed(draft: PreviewFixture.localDraft(endpoint: "http://192.168.1.20:9000")), defaults: defaults)
    case .s3FormUnverifiedCertificate:
      var draft = PreviewFixture.localDraft(endpoint: "https://nas.local:9000")
      draft.insecureTls = true
      return s3Form(S3StorageFormSeed(draft: draft, checked: true), defaults: defaults)
    case .s3FormCertificateError:
      return s3Form(
        S3StorageFormSeed(
          draft: PreviewFixture.localDraft(endpoint: "https://nas.local:9000"),
          error: ErrorMessage.text(for: S3Error.certificateNotVerified, server: "nas.local:9000")),
        defaults: defaults)
    case .addDestination:
      var config = PreviewFixture.newConfig()
      config.recoveryKeyConfirmedAt = PreviewFixture.daysAgo(0)
      config.repositoryId = PreviewFixture.futoRepositoryId
      return window(PreviewFixture.model(config, signedIn: true), defaults: defaults)
    case .addFutoDestination:
      var config = PreviewFixture.newConfig()
      config.recoveryKeyConfirmedAt = PreviewFixture.daysAgo(0)
      config.useS3Storage(PreviewFixture.storage)
      config.setRepositoryId(PreviewFixture.s3RepositoryId, for: .s3)
      return window(PreviewFixture.model(config, signedIn: false), defaults: defaults)
    case .addingS3Failed:
      var config = PreviewFixture.bothConfig()
      config.setRepositoryId(nil, for: .s3)
      let model = PreviewFixture.model(config, signedIn: true)
      model.setupDestination = .s3
      model.login =
        ErrorMessage.text(for: S3Error.accessDenied, server: PreviewFixture.host).map(LoginState.failed) ?? .idle
      return window(model, defaults: defaults)
    case .chooseS3Backup:
      return window(PreviewFixture.choosingS3Backup(), defaults: defaults)
    case .chooseS3BackupDifferentKey:
      let failure = RepositoryChoiceFailure(
        repositoryId: PreviewFixture.s3Repositories[0].id, message: AppModel.differentRecoveryKeyText)
      return onboardingPage(RecoveryKeyOnboarding(choiceFailure: failure), PreviewFixture.choosingS3Backup(), defaults)
    case .s3OnlyOverview:
      return window(PreviewFixture.s3OnlyModel(), defaults: defaults)
    case .s3OnlySettingsStorage:
      return window(PreviewFixture.s3OnlyModel(), page: .settings, defaults: defaults)
    case .s3OnlyMenuBar:
      return hosted(MenuBarContent(), model: PreviewFixture.s3OnlyModel(), defaults: defaults)
    case .settingsStorage:
      return window(PreviewFixture.bothModel(), page: .settings, defaults: defaults)
    case .settingsBackupOrder:
      return hosted(SettingsView(), model: PreviewFixture.bothModel(), defaults: defaults)
    case .settingsStorageFutoStopped:
      var config = PreviewFixture.bothConfig()
      config.futoStopped = true
      return window(PreviewFixture.model(config, signedIn: true), page: .settings, defaults: defaults)
    case .settingsStorageS3Stopped:
      var config = PreviewFixture.bothConfig()
      config.stopS3Storage()
      return window(PreviewFixture.model(config, signedIn: true), page: .settings, defaults: defaults)
    case .settingsStorageNothingSetUp:
      return hosted(
        SettingsView(), model: PreviewFixture.model(PreviewFixture.newConfig(), signedIn: false), defaults: defaults)
    case .stopFutoConfirmation:
      return stopping(.futo, PreviewFixture.bothModel(), defaults: defaults)
    case .stopS3Confirmation:
      return stopping(.s3, PreviewFixture.bothModel(), defaults: defaults)
    case .stopLastDestinationConfirmation:
      return stopping(.s3, PreviewFixture.s3OnlyModel(), defaults: defaults)
    case .s3SettingsSheet:
      return window(PreviewFixture.bothModel(), page: .settings, defaults: defaults) { S3StorageSheet {} }
    case .futoSignInSheet:
      let model = PreviewFixture.s3OnlyModel()
      model.login = .waiting(userCode: "WDJB-MJHT", url: "https://futo.cloud/device")
      return window(model, page: .settings, defaults: defaults) { FutoSignInSheet {} }
    case .settingsFullBoth:
      return hosted(SettingsView(expandsPerformance: true), model: PreviewFixture.bothModel(), defaults: defaults)
    case .settingsFullS3Only:
      return hosted(SettingsView(expandsPerformance: true), model: PreviewFixture.s3OnlyModel(), defaults: defaults)
    case .settingsRecoveryKeyBlocked:
      let model = PreviewFixture.model(PreviewFixture.bothConfig(), signedIn: false)
      return hosted(SettingsView(expandsPerformance: true), model: model, defaults: defaults)
    case .changeKeyRememberedBackup:
      var config = PreviewFixture.bothConfig()
      config.stopS3Storage()
      return window(PreviewFixture.model(config, signedIn: true), page: .settings, defaults: defaults) {
        ChangeRecoveryKeySheet()
      }
    case .changeKeyRememberedBackups:
      var config = PreviewFixture.bothConfig()
      config.stopS3Storage()
      config.switchServer(to: AppConfig.devServerURL)
      config.repositoryId = "2d5e8f1a-6b3c-4e9d-a7f0-1c2b3d4e5f60"
      return window(PreviewFixture.model(config, signedIn: true), page: .settings, defaults: defaults) {
        ChangeRecoveryKeySheet()
      }
    case .oldKeyS3:
      var config = PreviewFixture.bothConfig()
      config.stopS3Storage()
      config.markBackupsKeepingOldKey(fingerprint: "previous-key")
      config.useS3Storage(PreviewFixture.storage)
      return window(PreviewFixture.model(config, signedIn: true), defaults: defaults)
    case .unlinkSheetBoth:
      return window(PreviewFixture.bothModel(), page: .settings, defaults: defaults) { ResetThisMacSheet {} }
    case .unlinkSheetS3Only:
      return window(PreviewFixture.s3OnlyModel(), page: .settings, defaults: defaults) { ResetThisMacSheet {} }
    case .deleteFutoSheet:
      return window(PreviewFixture.bothModel(), page: .settings, defaults: defaults) {
        DeleteBackupSheet(destination: .futo) {}
      }
    case .deleteS3Sheet:
      return window(PreviewFixture.bothModel(), page: .settings, defaults: defaults) {
        DeleteBackupSheet(destination: .s3) {}
      }
    case .deleteS3OnlySheet:
      return window(PreviewFixture.s3OnlyModel(), page: .settings, defaults: defaults) {
        DeleteBackupSheet(destination: .s3) {}
      }
    case .backingUpToBoth:
      let model = PreviewFixture.bothModel()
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
    case .backingUpSequential:
      let model = PreviewFixture.bothModel()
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
              DestinationProgress(destination: .s3, percentDone: 0, isWaiting: true),
            ])))
      return window(model, defaults: defaults)
    case .bothSucceeded:
      return window(PreviewFixture.bothModel(after: PreviewFixture.bothSucceeded), defaults: defaults)
    case .futoFailed:
      return window(PreviewFixture.bothModel(after: PreviewFixture.futoFailedS3Succeeded), defaults: defaults)
    case .s3Failed:
      return window(PreviewFixture.bothModel(after: PreviewFixture.futoSucceededS3Failed), defaults: defaults)
    case .bothFailed:
      return window(PreviewFixture.bothModel(after: PreviewFixture.bothFailed), defaults: defaults)
    case .s3PruneWarning:
      return window(PreviewFixture.bothModel(after: PreviewFixture.s3PruneFailed), defaults: defaults)
    case .bothWarnings:
      return window(PreviewFixture.bothModel(after: PreviewFixture.bothWarnings), defaults: defaults)
    case .menuBarS3Failed:
      let model = PreviewFixture.bothModel(after: PreviewFixture.futoSucceededS3Failed)
      return hosted(MenuBarContent(), model: model, defaults: defaults)
    case .historySourcePicker:
      return window(PreviewFixture.bothModel(after: PreviewFixture.bothSucceeded), page: .history, defaults: defaults)
    case .historyS3:
      let model = PreviewFixture.bothModel(after: PreviewFixture.bothSucceeded)
      model.historyDestination = .s3
      return window(model, page: .history, defaults: defaults)
    case .historyS3BrowseFiles:
      let model = PreviewFixture.bothModel(after: PreviewFixture.bothSucceeded)
      model.historyDestination = .s3
      let browser = model.snapshotBrowser(for: model.snapshots(for: .s3)[0], in: .s3)
      return window(model, page: .history, defaults: defaults) {
        SnapshotBrowserView(browser: browser, canRestore: true, restore: { _ in }, close: {})
      }
    }
  }

  private func window(_ model: AppModel, page: SidebarItem = .overview, defaults: UserDefaults) -> AnyView {
    defaults.set(page.rawValue, forKey: SidebarItem.storageKey)
    return hosted(MainWindow(), model: model, defaults: defaults)
  }

  private func window(
    _ model: AppModel, page: SidebarItem, defaults: UserDefaults, @ViewBuilder sheet: () -> some View
  ) -> AnyView {
    defaults.set(page.rawValue, forKey: SidebarItem.storageKey)
    let content = sheet()
    return hosted(MainWindow().sheet(isPresented: .constant(true)) { content }, model: model, defaults: defaults)
  }

  private func stopping(_ destination: Destination, _ model: AppModel, defaults: UserDefaults) -> AnyView {
    defaults.set(SidebarItem.settings.rawValue, forKey: SidebarItem.storageKey)
    return hosted(
      MainWindow().modifier(StopDestinationDialog(stopping: .constant(destination))), model: model,
      defaults: defaults)
  }

  private func s3Form(_ seed: S3StorageFormSeed, defaults: UserDefaults) -> AnyView {
    onboardingPage(
      WelcomeView(s3Form: seed), PreviewFixture.model(PreviewFixture.newConfig(), signedIn: false), defaults)
  }

  private func onboardingPage(_ page: some View, _ model: AppModel, _ defaults: UserDefaults) -> AnyView {
    hosted(
      page
        .fullWindow(reservingBanner: false)
        .background(OnboardingBackground())
        .frame(minWidth: 820, minHeight: 580),
      model: model, defaults: defaults)
  }

  private func hosted(_ content: some View, model: AppModel, defaults: UserDefaults) -> AnyView {
    AnyView(
      content
        .environment(model)
        .environment(Updater(startingUpdater: false))
        .tint(Brand.controlTint)
        .defaultAppStorage(defaults))
  }
}

@MainActor
enum PreviewFixture {
  static let host = "s3.us-west-004.backblazeb2.com"
  static let futoServer = "futo.cloud"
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

  static func localDraft(endpoint: String) -> S3StorageDraft {
    var draft = S3StorageDraft()
    draft.endpoint = endpoint
    draft.bucket = "photos-backup"
    draft.prefix = "futo-backups"
    draft.accessKeyId = "minio-mac"
    draft.secretAccessKey = "minio-secret-key"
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

  static func s3OnlyConfig() -> AppConfig {
    var config = newConfig()
    let home = NSHomeDirectory()
    config.folders = [home + "/Documents", home + "/Pictures", home + "/Desktop"]
    config.recoveryKeyConfirmedAt = daysAgo(40)
    config.onboardingCompletedAt = daysAgo(40)
    config.useS3Storage(storage)
    config.setRepositoryId(s3RepositoryId, for: .s3)
    config.throttle = Throttle(bytesPerSec: 4 * 1024 * 1024)
    return config
  }

  static func bothConfig() -> AppConfig {
    var config = s3OnlyConfig()
    config.repositoryId = futoRepositoryId
    return config
  }

  static func bothModel(after run: BackupRun? = nil) -> AppModel {
    var config = bothConfig()
    if let run {
      config.record(run)
    }
    let model = model(config, signedIn: true)
    model.snapshotsByDestination = snapshots
    model.snapshotsLoads = [.futo: .loaded, .s3: .loaded]
    model.lastError = run.flatMap(AppModel.problemText(of:))
    return model
  }

  static func s3OnlyModel() -> AppModel {
    var config = s3OnlyConfig()
    config.record(BackupRun(records: [.s3: record(.complete, hoursAgo: 1)]))
    let model = model(config, signedIn: false)
    model.snapshotsByDestination = [.s3: snapshots[.s3] ?? []]
    model.snapshotsLoads = [.s3: .loaded]
    return model
  }

  static func choosingS3Backup() -> AppModel {
    var config = bothConfig()
    config.setRepositoryId(nil, for: .s3)
    let model = model(config, signedIn: true)
    model.setupDestination = .s3
    model.recoveryKeyStep = .chooseRepository(s3Repositories)
    return model
  }

  static let s3Repositories = [
    RemoteRepository(id: s3RepositoryId, name: "Studio MacBook Pro", worm: false, connectionType: "restic"),
    RemoteRepository(
      id: "9b2d4e7a-1c3f-4a5b-8d6e-0f1a2b3c4d5e", name: "Office iMac", worm: false, connectionType: "restic"),
  ]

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

  private static func record(
    _ status: BackupStatus, hoursAgo: Double, message: String? = nil, warnings: BackupWarnings? = nil
  ) -> RunRecord {
    RunRecord(
      startedAt: daysAgo(0, hours: hoursAgo + 0.3), finishedAt: daysAgo(0, hours: hoursAgo), status: status,
      snapshotId: [.complete, .warn].contains(status) ? "3fa85f6457174562" : nil, filesNew: 42, dataAdded: 318_000_000,
      message: message, warnings: warnings)
  }

  static var futoSucceededS3Failed: BackupRun {
    BackupRun(records: [
      .futo: record(.complete, hoursAgo: 1),
      .s3: record(.failed, hoursAgo: 1, message: ConnectionFailure.unreachable.message(server: host)),
    ])
  }

  static var futoFailedS3Succeeded: BackupRun {
    BackupRun(records: [
      .futo: record(.failed, hoursAgo: 1, message: ConnectionFailure.unavailable.message(server: futoServer)),
      .s3: record(.complete, hoursAgo: 1),
    ])
  }

  static var bothFailed: BackupRun {
    BackupRun(records: [
      .futo: record(.failed, hoursAgo: 1, message: ConnectionFailure.unavailable.message(server: futoServer)),
      .s3: record(.failed, hoursAgo: 1, message: ConnectionFailure.unreachable.message(server: host)),
    ])
  }

  static var s3PruneFailed: BackupRun {
    BackupRun(records: [
      .futo: record(.complete, hoursAgo: 1),
      .s3: record(.complete, hoursAgo: 1, message: "Could not delete old snapshots: repository is already locked"),
    ])
  }

  static var bothWarnings: BackupRun {
    let home = NSHomeDirectory()
    return BackupRun(records: [
      .futo: record(
        .warn, hoursAgo: 1,
        warnings: BackupWarnings(
          items: [BackupWarning(path: home + "/Documents/Taxes/2025.numbers", reason: "Permission denied")],
          total: 1)),
      .s3: record(
        .warn, hoursAgo: 1,
        warnings: BackupWarnings(
          items: [
            BackupWarning(
              path: home + "/Pictures/Library.photoslibrary/database/Photos.sqlite", reason: "Resource busy"),
            BackupWarning(path: home + "/Desktop/render.mov", reason: "Input/output error"),
          ],
          total: 2)),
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
