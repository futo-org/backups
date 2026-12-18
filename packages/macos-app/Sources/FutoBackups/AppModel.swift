import AppKit
import BackupsCore
import Foundation
import Observation
import ServiceManagement

enum LoginState: Equatable {
  case idle
  case waiting(userCode: String, url: String)
  case finishing
  case failed(String)
}

enum SnapshotsLoad: Equatable {
  case notLoaded
  case loading
  case loaded
  case failed(String)
}

struct SnapshotBrowserUnavailable: LocalizedError {
  let message: String

  var errorDescription: String? { message }
}

struct RecoveryKeyChangeFailure: Error {
  let message: String

  init(_ message: String) {
    self.message = message
  }
}

enum RecoveryKeyStep: Equatable {
  case save
  case confirm
  case importKey
  case chooseRepository([RemoteRepository])
  case repositoryKey(RemoteRepository, among: [RemoteRepository], storedKeyFailed: Bool)
  case newBackupKey([RemoteRepository])
}

private enum RepositoryUnlockAttempt {
  case finished(ExistingBackupUnlock)
  case failed(String)
  case superseded
}

@MainActor
@Observable
final class AppModel {
  var config: AppConfig
  var account: AuthInfo?
  var login: LoginState = .idle
  var activity: ActivityPhase?
  var isCancelling = false
  var snapshotsByDestination: [Destination: [Snapshot]] = [:]
  var snapshotsLoads: [Destination: SnapshotsLoad] = [:]
  var historyDestination: Destination = .futo
  var setupDestination: Destination?
  var otherDestinationOfferDismissed = false
  var lastError: String?
  var nextRun: Date?
  var waitingFor: [BackupCondition] = []
  var setupError: String?
  var restoredFolders: [URL] = []
  var restoreStoppedEarly = false
  var recoveryKeyStep: RecoveryKeyStep?
  var storedKeyChecks: [String: StoredKeyCheck] = [:]
  var sessionLoaded = false
  var hasSession = false
  var hasMasterKey = false
  var hasFullDiskAccess = FullDiskAccess.isGranted()
  var configLoadFailure: String?
  var backupDeletion: BackupDeletionState = .idle
  var isResetting = false
  let announcements = AnnouncementFeed(
    dismissals: AnnouncementDismissalStore(), refreshInterval: .seconds(15 * 60))
  let activityProgress = ActivityProgressStore()

  private let store: ConfigStore?
  private let vault: SecretVault
  private let discovery: Discovery
  private let transport: URLSessionTransport
  private let engine: BackupEngine?
  private let missingHelperText: String?
  private var scheduler: Scheduler? = nil
  private var loginTask: Task<Void, Never>?
  private var loginGeneration = 0
  private var operationTask: Task<Void, Never>?
  private var pendingRecoveryKey: String?
  private var pendingRecoveryKeyConfirmed = false
  private var storedKeyCheckTask: Task<Void, Never>?
  private var sessionToken: String?
  private var sessionGeneration = 0
  private var futoSessionGeneration = 0
  private var onboardingGeneration = 0
  private var snapshotLoadGenerations = SnapshotLoadGenerations()
  private let appVersion: String
  private let configLoadFailed: Bool
  private var configNeedsMovingAside: Bool
  private var pendingBootstrapError: String? = nil
  private var appActiveObserver: (any NSObjectProtocol)?
  private var backupDeletionTask: Task<Void, Never>?
  private let s3StorageChange: S3StorageChange
  private(set) var operationDestinations: [Destination] = []
  private let failureNotifier: FailureNotifier
  private let machineProbe = MachineProbe()
  static let allowsServerSelection =
    Bundle.main.object(forInfoDictionaryKey: "FUTOServerSelection") as? Bool ?? true

  init() {
    let home = NSHomeDirectory()
    let host = Host.current().localizedName ?? "Mac"
    var loaded = AppConfig.defaults(host: host, home: home)
    var loadFailure: String?
    var loadFailureDetail: String?
    var pinnedToProduction = false
    do {
      loaded = try ConfigStore.standard().load(defaultHost: host, home: home)
      if loaded.addNewDefaultExcludes(home: home) {
        try? ConfigStore.standard().save(loaded)
      }
      if !Self.allowsServerSelection, loaded.pinToProductionServer() {
        try? ConfigStore.standard().save(loaded)
        pinnedToProduction = true
      }
    } catch {
      loadFailure = "FUTO Backups could not load its settings: \(error.localizedDescription)"
      loadFailureDetail = "Could not load config: \(error)"
    }
    let appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "dev"
    let cacheDirectory = URL(fileURLWithPath: home)
      .appendingPathComponent("Library")
      .appendingPathComponent("Caches")
      .appendingPathComponent("FUTO Backups")
      .appendingPathComponent("restic")
    try? FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
    let snapshotDirectory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("FUTO Backups")
      .appendingPathComponent("Snapshot")
    let discovery = Discovery(transport: URLSessionTransport(timeout: 8))
    let transport = URLSessionTransport()
    let resticURL = HelperLocator.locate(.restic)
    let proxyURL = HelperLocator.locate(.resticProxy)
    let engine: BackupEngine?
    let missingHelperText: String?
    if let resticURL, let proxyURL {
      engine = BackupEngine(
        environment: EngineEnvironment(
          secrets: KeychainSecretStore(),
          discover: { try await discovery.resolve($0) },
          makeAPI: { YuccaClient(apiRoot: $0, transport: transport, accessToken: $1) },
          restic: ResticRunner(executable: resticURL),
          proxyLauncher: ResticProxyLauncher(executable: proxyURL),
          cacheDirectory: cacheDirectory,
          home: home,
          processorCount: ProcessInfo.processInfo.activeProcessorCount,
          now: { Date() },
          appVersion: appVersion,
          diskSnapshots: TimeMachineSnapshots.live(),
          snapshotDirectory: snapshotDirectory,
          dataVolumePath: { DataVolume.relativePath(of: $0) },
          cloudOnlyScanner: CloudOnlyScanner()))
      missingHelperText = nil
    } else {
      engine = nil
      let missing = resticURL == nil ? Helper.restic : Helper.resticProxy
      missingHelperText =
        "Missing bundled helper: \(missing.rawValue). Run the bundled app or set "
        + "\(Helper.restic.environmentKey) / \(Helper.resticProxy.environmentKey)."
    }
    if let engine {
      Task {
        await engine.cleanUpStaleDiskSnapshots()
      }
    }
    self.store = ConfigStore.standard()
    self.vault = SecretVault(store: KeychainSecretStore())
    self.s3StorageChange = S3StorageChange(vault: vault)
    self.failureNotifier = FailureNotifier(center: FailureNotifications.shared)
    self.discovery = discovery
    self.transport = transport
    self.engine = engine
    self.missingHelperText = missingHelperText
    self.appVersion = appVersion
    self.configLoadFailure = loadFailure
    self.configLoadFailed = loadFailure != nil
    self.configNeedsMovingAside = loadFailure != nil
    if let loadFailureDetail {
      self.pendingBootstrapError =
        missingHelperText.map { "\(loadFailureDetail); \($0)" } ?? loadFailureDetail
    }
    config = loaded
    lastError = loadFailure
    nextRun = loaded.schedule.nextRun(after: loaded.scheduleReference, now: .now, calendar: .current)
    if loadFailure == nil, config.treatExistingFoldersAsOnboarded(at: Date()) {
      saveConfig()
    }
    failureNotifier.host = self
    scheduler = Scheduler(model: self)
    scheduler?.start()
    machineProbe.start { [weak self] in
      Task { @MainActor in self?.tick() }
    }
    let clearsSession = pinnedToProduction
    Task { @MainActor in
      if clearsSession {
        try? await vault.delete(.accessToken)
      }
      if !configLoadFailed {
        let storedToken: String? = (try? await vault.get(.accessToken)) ?? nil
        hasSession = storedToken != nil
        sessionToken = storedToken
        if let missingHelperText {
          report("Bootstrap error", ["error": .string(missingHelperText)], force: true)
        }
      }
      hasMasterKey = ((try? await engine?.storedMasterKey()) ?? nil) != nil
      await clearOldKeysUsingTheSettledKey()
      historyDestination = activeDestinations.first ?? .futo
      if hasDestination && (!isSetUp || pendingSetupDestination != nil) {
        continueSetup()
      }
      sessionLoaded = true
      restartAnnouncements(for: .launch)
      if hasSession {
        await refreshAccount()
      }
      if isSetUp {
        await finishPendingKeyRotation()
        await refreshSnapshots()
      }
    }
    appActiveObserver = NotificationCenter.default.addObserver(
      forName: NSApplication.didBecomeActiveNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.refreshFullDiskAccess()
        self?.refreshNotificationAuthorization()
      }
    }
    refreshNotificationAuthorization()
  }

  init(previewing config: AppConfig, secrets: any SecretStore) {
    self.config = config
    store = nil
    vault = SecretVault(store: secrets)
    s3StorageChange = S3StorageChange(vault: vault)
    failureNotifier = FailureNotifier(center: SilentNotificationCenter())
    discovery = Discovery(transport: URLSessionTransport(timeout: 8))
    transport = URLSessionTransport()
    engine = nil
    missingHelperText = nil
    appVersion = "preview"
    configLoadFailed = false
    configNeedsMovingAside = false
    hasFullDiskAccess = true
    sessionLoaded = true
    historyDestination = config.activeDestinations(signedIn: true).first ?? .futo
    nextRun = config.schedule.nextRun(after: config.scheduleReference, now: .now, calendar: .current)
    failureNotifier.host = self
  }

  var activeDestinations: [Destination] { config.activeDestinations(signedIn: hasSession) }

  var isSetUp: Bool { !activeDestinations.isEmpty && config.recoveryKeyConfirmedAt != nil }

  var hasDestination: Bool { Destination.allCases.contains { config.wants($0, signedIn: hasSession) } }

  var isAddingDestination: Bool {
    guard let setupDestination else { return false }
    return activeDestinations.contains { $0 != setupDestination }
  }

  var otherDestinationToOffer: Destination? {
    guard isSetUp, needsOnboarding, !otherDestinationOfferDismissed, activeDestinations.count == 1 else { return nil }
    return Destination.allCases.first { !activeDestinations.contains($0) }
  }

  func dismissOtherDestinationOffer() {
    if isAddingDestination {
      cancelDestinationSetup()
    } else {
      cancelLogin()
    }
    otherDestinationOfferDismissed = true
  }

  func snapshots(for destination: Destination) -> [Snapshot] {
    snapshotsByDestination[destination] ?? []
  }

  func snapshotsLoad(for destination: Destination) -> SnapshotsLoad {
    snapshotsLoads[destination] ?? .notLoaded
  }

  var primarySnapshots: [Snapshot] {
    activeDestinations.first.map(snapshots(for:)) ?? []
  }

  var lastRuns: [(destination: Destination, record: RunRecord)] {
    activeDestinations.compactMap { destination in config.lastRun(for: destination).map { (destination, $0) } }
  }

  var recoveryKeyChangeBlocker: String? {
    config.recoveryKeyChangeBlocker(signedIn: hasSession)
  }

  var destinationAwaitingOldKey: Destination? {
    config.destinationAwaitingOldKey(signedIn: hasSession)
  }

  private var keepsAnotherBackup: Bool {
    config.keepsBackup(besides: setupDestination ?? .futo)
  }

  private var pendingSetupDestination: Destination? {
    let needsRepository = { (destination: Destination) in
      self.config.wants(destination, signedIn: self.hasSession) && self.config.repositoryId(for: destination) == nil
    }
    if let setupDestination, needsRepository(setupDestination) {
      return setupDestination
    }
    return Destination.allCases.first(where: needsRepository)
  }

  func refreshFullDiskAccess() {
    hasFullDiskAccess = FullDiskAccess.isGranted()
  }

  var failureNotificationToggle: FailureNotificationToggle { failureNotifier.toggle }

  var isRequestingNotificationPermission: Bool { failureNotifier.isRequestingAuthorization }

  var showsFailureNotificationHint: Bool { failureNotifier.showsHint }

  var isMissingRecoveryKey: Bool { isSetUp && isRecoveringLostKey }

  func refreshNotificationAuthorization() {
    Task { await failureNotifier.refreshAuthorization() }
  }

  func setFailureNotifications(_ enabled: Bool) {
    Task { await failureNotifier.setEnabled(enabled) }
  }

  func dismissFailureNotificationHint() {
    failureNotifier.dismissHint()
  }

  func openNotificationSettings() {
    guard let url = FailureNotifications.systemSettingsURL else { return }
    NSWorkspace.shared.open(url)
  }

  var hasSnapshotFolders: Bool {
    config.folders.contains { DataVolume.relativePath(of: $0) != nil }
  }

  var launchAtLogin: Bool {
    get { SMAppService.mainApp.status == .enabled }
    set { setLaunchAtLogin(newValue) }
  }

  func setLaunchAtLogin(_ wanted: Bool) {
    let service = SMAppService.mainApp
    do {
      switch LoginItemChange.toward(openAtLogin: wanted, from: service.loginItemStatus) {
      case .none, .askForApproval: break
      case .register: try service.register()
      case .unregister: try service.unregister()
      }
    } catch {
      lastError = error.localizedDescription
      return
    }
    if wanted, service.loginItemStatus == .requiresApproval {
      lastError = "To open FUTO Backups at login, turn it on under Login Items in System Settings."
      SMAppService.openSystemSettingsLoginItems()
    }
  }

  func tick() {
    recomputeNextRun()
    reportSchedule()
    guard engine != nil, isSetUp, setupDestination == nil, !isMissingRecoveryKey, !config.folders.isEmpty,
      operationTask == nil
    else { return showWaiting(for: []) }
    if config.scheduleReference == nil {
      config.scheduleAnchor = Date()
      saveConfig()
      recomputeNextRun()
      return showWaiting(for: [])
    }
    let decision = config.scheduledRunDecision(now: .now, calendar: .current, machine: machineProbe.current)
    if case .wait(let unmet) = decision {
      recordWaitingForConditions(true)
      return showWaiting(for: unmet)
    }
    recordWaitingForConditions(false)
    showWaiting(for: [])
    switch decision {
    case .notDue, .wait:
      break
    case .run:
      backupNow(scheduled: true)
    case .runAnyway(let unmet):
      report(
        "Running scheduled backup without its conditions",
        ["unmet": .array(unmet.map { .string($0.telemetryName) })])
      backupNow(scheduled: true)
    }
  }

  private func reportSchedule() {
    guard let engine, isSetUp, activeDestinations.contains(.futo) else { return }
    let config = config
    Task { await engine.reportSchedule(config: config, timeZone: .current) }
  }

  private func showWaiting(for conditions: [BackupCondition]) {
    if waitingFor != conditions { waitingFor = conditions }
  }

  private func recordWaitingForConditions(_ waiting: Bool) {
    let since = waiting ? config.waitingForConditionsSince ?? Date() : nil
    guard config.waitingForConditionsSince != since else { return }
    config.waitingForConditionsSince = since
    saveConfig()
  }

  func setBackupConditions(_ conditions: BackupConditions) {
    config.conditions = conditions
    saveConfig()
    report(
      "Updated backup conditions",
      [
        "conditions": .array(conditions.required.map { .string($0.telemetryName) }),
        "runAnywayAfterDays": .int(Int64(conditions.runAnywayAfterDays ?? 0)),
      ])
    tick()
  }

  func setKeepAwake(_ enabled: Bool) {
    config.keepAwake = enabled
    saveConfig()
    report("Updated keep awake", ["enabled": .bool(enabled)])
  }

  func startLogin() {
    guard loginTask == nil else { return }
    guard engine != nil else {
      login = .failed(missingHelperText ?? "Setup incomplete")
      return
    }
    loginGeneration += 1
    let generation = loginGeneration
    loginTask = Task {
      do {
        let server = try await self.discovery.resolve(self.config.serverURL)
        let client = YuccaClient(apiRoot: server.apiRoot, transport: self.transport)
        let authorization = try await client.startDeviceAuthorization()
        guard generation == self.loginGeneration else { return }
        let urlString = authorization.verificationUriComplete ?? authorization.verificationUri
        self.login = .waiting(userCode: authorization.userCode, url: urlString)
        if let url = URL(string: urlString) {
          NSWorkspace.shared.open(url)
        }
        let deviceLogin = DeviceLogin(client: client)
        let token = try await deviceLogin.waitForToken(
          authorization, connectionType: "macos", connectionName: self.config.host)
        guard generation == self.loginGeneration else { return }
        try await self.vault.set(token, for: .accessToken)
        guard generation == self.loginGeneration else {
          _ = try? await self.vault.delete(.accessToken, ifEquals: token)
          return
        }
        self.sessionToken = token
        self.hasSession = true
        if self.config.futoStopped != nil {
          self.config.futoStopped = nil
          self.saveConfig()
        }
        self.restartAnnouncements(for: .signIn)
        self.login = .finishing
        let accountClient = YuccaClient(apiRoot: server.apiRoot, transport: self.transport, accessToken: token)
        self.account = try await accountClient.me()
        guard generation == self.loginGeneration else { return }
        if self.config.repositoryId != nil {
          let repositories = try await accountClient.listRepositories()
          guard generation == self.loginGeneration else { return }
          if self.config.forgetRepository(unlessListedIn: repositories) {
            self.saveConfig()
            self.failureNotifier.endStreak(for: .futo)
          }
        }
        report("Connected FUTO Backups backend")
        if let pendingBootstrapError {
          report("Bootstrap error", ["error": .string(pendingBootstrapError)], force: true)
          self.pendingBootstrapError = nil
        }
        self.loginTask = nil
        self.login = .idle
        if !self.isSetUp || self.config.repositoryId == nil {
          self.setupDestination = .futo
          self.continueSetup()
        } else {
          self.recomputeNextRun()
          await self.refreshSnapshots()
        }
      } catch {
        guard generation == self.loginGeneration else { return }
        self.loginTask = nil
        self.login = self.message(for: error, about: .futo).map(LoginState.failed) ?? .idle
      }
    }
  }

  var isRecoveringLostKey: Bool {
    !config.destinationsWithRepositories.isEmpty && !hasMasterKey
  }

  var canImportRecoveryKey: Bool {
    config.destinationsWithRepositories.isEmpty || !hasMasterKey
  }

  private var keyDestination: Destination? {
    activeDestinations.first ?? config.destinationsWithRepositories.first
  }

  func showRecoveryKeyStep(_ step: RecoveryKeyStep) {
    guard step != .importKey || isRecoveringLostKey else { return }
    onboardingGeneration += 1
    switch step {
    case .chooseRepository(let repositories):
      startStoredKeyChecks(repositories)
    case .repositoryKey, .newBackupKey:
      break
    case .save, .confirm, .importKey:
      holdRecoveryKey(nil)
    }
    recoveryKeyStep = step
  }

  func showExistingBackups() async -> String? {
    onboardingGeneration += 1
    let generation = onboardingGeneration
    guard canImportRecoveryKey else { return "This Mac already has a recovery key." }
    guard let engine else { return missingHelperText ?? "Setup incomplete" }
    let destination = pendingSetupDestination ?? .futo
    setupDestination = destination
    do {
      let repositories = try await engine.macRepositories(config: config, destination: destination)
      let storedKey = hasMasterKey ? ((try? await engine.storedMasterKey()) ?? nil) : nil
      guard generation == onboardingGeneration, hasDestination else { return nil }
      guard !repositories.isEmpty else {
        holdRecoveryKey(nil)
        showRecoveryKeyStep(.newBackupKey([]))
        return nil
      }
      holdRecoveryKey(storedKey, confirmed: false)
      showRecoveryKeyStep(.chooseRepository(repositories))
      return nil
    } catch {
      guard generation == onboardingGeneration, hasDestination else { return nil }
      return message(for: error, about: destination)
    }
  }

  func confirmRecoveryKey(_ input: String) async -> Bool {
    onboardingGeneration += 1
    let generation = onboardingGeneration
    guard let key = await recoveryKey() else { return false }
    guard generation == onboardingGeneration, hasDestination else { return false }
    guard RepositoryKeys.matches(input, masterKey: key) else { return false }
    hasMasterKey = true
    markRecoveryKeyConfirmed()
    return true
  }

  func importRecoveryKey(_ input: String) async -> String? {
    guard isRecoveringLostKey, let destination = keyDestination,
      let repositoryId = config.repositoryId(for: destination)
    else {
      return "This Mac already has a recovery key."
    }
    guard let normalized = RepositoryKeys.normalizedMasterKey(input) else {
      return "That is not a valid recovery key."
    }
    switch await unlockRepository(repositoryId, with: .entered(normalized), in: destination) {
    case .superseded: return nil
    case .failed(let message): return message
    case .finished(.unlocked):
      hasMasterKey = true
      if isSetUp {
        lastError = nil
        recoveryKeyStep = nil
        if pendingSetupDestination != nil {
          continueSetup()
        }
        Task { await refreshSnapshots() }
      } else {
        markRecoveryKeyConfirmed()
      }
      return nil
    case .finished: return "That key does not open this Mac's backup."
    }
  }

  static let differentRecoveryKeyText =
    "That backup uses a different recovery key than this Mac's other backup. Choose another backup, or start a new one."

  func chooseRepository(_ repository: RemoteRepository, among repositories: [RemoteRepository]) async -> String? {
    guard let storedKey = pendingRecoveryKey else {
      showRecoveryKeyStep(.repositoryKey(repository, among: repositories, storedKeyFailed: false))
      return nil
    }
    switch await unlockRepository(repository.id, with: .stored(storedKey), in: setupDestination ?? .futo) {
    case .superseded: return nil
    case .failed(let message):
      startStoredKeyChecks(repositories)
      return message
    case .finished(.unlocked):
      await continueRepository(repository)
      return nil
    case .finished where keepsAnotherBackup:
      return Self.differentRecoveryKeyText
    case .finished:
      showRecoveryKeyStep(.repositoryKey(repository, among: repositories, storedKeyFailed: true))
      return nil
    }
  }

  func enterRepositoryKey(_ input: String, for repository: RemoteRepository) async -> String? {
    guard let entered = RepositoryKeys.normalizedMasterKey(input) else { return "That is not a valid recovery key." }
    if keepsAnotherBackup, let stored = (try? await engine?.storedMasterKey()) ?? nil, stored != entered {
      return Self.differentRecoveryKeyText
    }
    switch await unlockRepository(repository.id, with: .entered(input), in: setupDestination ?? .futo) {
    case .superseded: return nil
    case .failed(let message): return message
    case .finished(.unlocked):
      await continueRepository(repository)
      return nil
    case .finished: return "That key does not open \(repository.name)."
    }
  }

  func startNewBackup(insteadOf repositories: [RemoteRepository]) async -> String? {
    onboardingGeneration += 1
    let generation = onboardingGeneration
    guard let engine else { return missingHelperText ?? "Setup incomplete" }
    guard let key = pendingRecoveryKey, pendingRecoveryKeyConfirmed else {
      showRecoveryKeyStep(.newBackupKey(repositories))
      return nil
    }
    await stopStoredKeyChecks()
    guard generation == onboardingGeneration, hasDestination else { return nil }
    do {
      try await engine.importMasterKey(key)
      guard generation == onboardingGeneration, hasDestination else { return nil }
    } catch {
      guard generation == onboardingGeneration, hasDestination else { return nil }
      return message(for: error)
    }
    hasMasterKey = true
    holdRecoveryKey(nil)
    markRecoveryKeyConfirmed(offeringExistingRepositories: false)
    return nil
  }

  func startNewBackup(withKey input: String) async -> String? {
    onboardingGeneration += 1
    let generation = onboardingGeneration
    guard !keepsAnotherBackup else { return "This Mac already has a backup." }
    guard let engine else { return missingHelperText ?? "Setup incomplete" }
    await stopStoredKeyChecks()
    guard generation == onboardingGeneration, hasDestination else { return nil }
    do {
      try await engine.importMasterKey(input)
      guard generation == onboardingGeneration, hasDestination else { return nil }
    } catch {
      guard generation == onboardingGeneration, hasDestination else { return nil }
      return message(for: error)
    }
    hasMasterKey = true
    holdRecoveryKey(nil)
    markRecoveryKeyConfirmed(offeringExistingRepositories: false)
    return nil
  }

  private func unlockRepository(
    _ repositoryId: String, with key: ExistingBackupKey, in destination: Destination
  ) async -> RepositoryUnlockAttempt {
    onboardingGeneration += 1
    let generation = onboardingGeneration
    guard let engine else { return .failed(missingHelperText ?? "Setup incomplete") }
    await stopStoredKeyChecks()
    guard generation == onboardingGeneration, hasDestination else { return .superseded }
    report("Running repository import", ["repositoryId": .string(repositoryId)], about: destination)
    do {
      let unlock = try await engine.unlockExistingRepository(
        repositoryId, with: key, config: config, destination: destination)
      guard generation == onboardingGeneration, hasDestination else { return .superseded }
      if case .stored = key {
        storedKeyChecks[repositoryId] = unlock == .unlocked ? .opens : .doesNotOpen
      }
      if unlock == .unlocked {
        report("Finished repository import", ["repositoryId": .string(repositoryId)], about: destination)
      } else {
        report(
          "Finished repository import",
          ["repositoryId": .string(repositoryId), "error": .string("wrong recovery key")], about: destination)
      }
      return .finished(unlock)
    } catch {
      guard generation == onboardingGeneration, hasDestination else { return .superseded }
      report(
        "Finished repository import",
        ["repositoryId": .string(repositoryId), "error": .string(String(describing: error))], about: destination)
      return message(for: error, about: destination).map(RepositoryUnlockAttempt.failed) ?? .superseded
    }
  }

  private func continueRepository(_ repository: RemoteRepository) async {
    hasMasterKey = true
    holdRecoveryKey(nil)
    config.setRepositoryId(repository.id, for: setupDestination ?? .futo)
    config.recoveryKeyConfirmedAt = Date()
    saveConfig()
    recoveryKeyStep = nil
    finishSetup()
    await refreshSnapshots()
  }

  private func finishSetup() {
    let added = setupDestination
    setupDestination = nil
    if let added, !activeDestinations.contains(historyDestination) || activeDestinations == [added] {
      historyDestination = added
    }
    recomputeNextRun()
  }

  private func holdRecoveryKey(_ key: String?, confirmed: Bool = false) {
    pendingRecoveryKeyConfirmed = key != nil && confirmed
    guard key == nil || key != pendingRecoveryKey else { return }
    storedKeyCheckTask?.cancel()
    storedKeyCheckTask = nil
    storedKeyChecks = [:]
    pendingRecoveryKey = key
  }

  private func startStoredKeyChecks(_ repositories: [RemoteRepository]) {
    guard let engine, let storedKey = pendingRecoveryKey, storedKeyCheckTask == nil else { return }
    let unchecked = repositories.map(\.id).filter { storedKeyChecks[$0] == nil || storedKeyChecks[$0] == .unknown }
    guard !unchecked.isEmpty else { return }
    let config = config
    let destination = setupDestination ?? .futo
    storedKeyCheckTask = Task { [weak self] in
      await engine.checkStoredKey(
        storedKey, against: unchecked, config: config, destination: destination
      ) { repositoryId, check in
        await MainActor.run {
          guard !Task.isCancelled else { return }
          self?.storedKeyChecks[repositoryId] = check
        }
      }
      guard !Task.isCancelled else { return }
      self?.storedKeyCheckTask = nil
    }
  }

  private func stopStoredKeyChecks() async {
    guard let task = storedKeyCheckTask else { return }
    storedKeyCheckTask = nil
    task.cancel()
    await task.value
    storedKeyChecks = storedKeyChecks.filter { $0.value != .checking }
  }

  private func markRecoveryKeyConfirmed(offeringExistingRepositories: Bool = true) {
    config.recoveryKeyConfirmedAt = Date()
    saveConfig()
    continueSetup(offeringExistingRepositories: offeringExistingRepositories)
  }

  private func continueSetup(offeringExistingRepositories: Bool = true) {
    if isRecoveringLostKey {
      recoveryKeyStep = .importKey
      return
    }
    if config.destinationsWithRepositories.isEmpty && !hasMasterKey {
      config.recoveryKeyConfirmedAt = nil
      saveConfig()
      recoveryKeyStep = .save
      return
    }
    guard config.recoveryKeyConfirmedAt != nil else {
      recoveryKeyStep = .save
      return
    }
    recoveryKeyStep = nil
    guard let destination = pendingSetupDestination else {
      finishSetup()
      Task { await refreshSnapshots() }
      return
    }
    setupDestination = destination
    guard let engine else {
      login = .failed(missingHelperText ?? "Setup incomplete")
      return
    }
    login = .finishing
    let generation = loginGeneration
    loginTask = Task {
      do {
        let setup = try await engine.setUpRepository(
          config: self.config, destination: destination, offeringExisting: offeringExistingRepositories)
        guard generation == self.loginGeneration else { return }
        self.loginTask = nil
        self.login = .idle
        switch setup {
        case .chooseExisting(let existing, let key):
          self.holdRecoveryKey(key, confirmed: true)
          self.showRecoveryKeyStep(.chooseRepository(existing))
        case .ready(let repositoryId):
          self.config.setRepositoryId(repositoryId, for: destination)
          self.saveConfig()
          self.finishSetup()
          await self.refreshSnapshots()
        }
      } catch {
        guard generation == self.loginGeneration else { return }
        self.loginTask = nil
        if (error as? EngineError) == .missingMasterKey {
          self.hasMasterKey = false
          self.config.recoveryKeyConfirmedAt = nil
          self.saveConfig()
          self.recoveryKeyStep = .save
          self.login = .idle
          return
        }
        self.login = self.message(for: error, about: destination).map(LoginState.failed) ?? .idle
      }
    }
  }

  func cancelDestinationSetup() {
    guard let destination = setupDestination, isAddingDestination else { return }
    cancelLogin()
    onboardingGeneration += 1
    recoveryKeyStep = nil
    holdRecoveryKey(nil)
    setupDestination = nil
    switch destination {
    case .futo: config.futoStopped = true
    case .s3: config.stopS3Storage()
    }
    saveConfig()
  }

  func chooseAnotherStorage() {
    loginGeneration += 1
    loginTask?.cancel()
    loginTask = nil
    login = .idle
    onboardingGeneration += 1
    holdRecoveryKey(nil)
    setupDestination = nil
    config.stopS3Storage()
    saveConfig()
    stopWorkFor(.s3)
  }

  func enterOldKey(_ input: String) async -> String? {
    guard let destination = destinationAwaitingOldKey else { return nil }
    guard let engine else { return missingHelperText ?? "Setup incomplete" }
    guard RepositoryKeys.normalizedMasterKey(input) != nil else { return "That is not a valid recovery key." }
    guard operationTask == nil, activity == nil else { return "Another operation is running" }
    let configSnapshot = config
    let generation = sessionGeneration
    activity = .changingRecoveryKey
    let change = Task { try await engine.replaceOldKey(input, config: configSnapshot, destination: destination) }
    operationDestinations = [destination]
    operationTask = Task { _ = await change.result }
    let result = await change.result
    finishOperation()
    switch result {
    case .success:
      guard generation == sessionGeneration, destinationAwaitingOldKey == destination else { return nil }
      config.clearOldKey(for: destination)
      saveConfig()
      recomputeNextRun()
      Task { await refreshSnapshots(in: destination) }
      return nil
    case .failure(let error):
      return keyChangeMessage(for: error)
    }
  }

  func cancelOldKey() {
    switch destinationAwaitingOldKey {
    case .futo: stopFuto()
    case .s3: stopS3Storage()
    case nil: break
    }
  }

  func cancelLogin() {
    guard let task = loginTask else { return }
    loginGeneration += 1
    loginTask = nil
    task.cancel()
    login = .idle
  }

  func logout() {
    let serverURL = config.serverURL
    let token = sessionToken
    sessionToken = nil
    futoSessionGeneration += 1
    account = nil
    hasSession = false
    stopWorkFor(.futo)
    if activeDestinations.isEmpty {
      sessionGeneration += 1
      onboardingGeneration += 1
      operationTask?.cancel()
      restoredFolders = []
      recoveryKeyStep = nil
      setupDestination = nil
      holdRecoveryKey(nil)
    } else if setupDestination == .futo {
      onboardingGeneration += 1
      recoveryKeyStep = nil
      setupDestination = nil
      holdRecoveryKey(nil)
    }
    loginGeneration += 1
    loginTask?.cancel()
    loginTask = nil
    login = .idle
    restartAnnouncements(for: .signOut)
    Task {
      if let token {
        _ = try? await self.vault.delete(.accessToken, ifEquals: token)
        guard let server = try? await self.discovery.resolve(serverURL) else { return }
        let client = YuccaClient(apiRoot: server.apiRoot, transport: self.transport, accessToken: token)
        try? await client.logout()
      }
    }
  }

  private func stopWorkFor(_ destination: Destination) {
    snapshotLoadGenerations.invalidate(destination)
    if operationDestinations.contains(destination) {
      sessionGeneration += 1
      operationTask?.cancel()
    }
    snapshotsByDestination[destination] = nil
    snapshotsLoads[destination] = nil
    if historyDestination == destination, let other = activeDestinations.first {
      historyDestination = other
    }
    recomputeNextRun()
  }

  func stopFuto() {
    config.futoStopped = true
    saveConfig()
    stopWorkFor(.futo)
    failureNotifier.endStreak(for: .futo)
  }

  func resumeFuto() {
    guard hasSession else { return startLogin() }
    config.futoStopped = nil
    saveConfig()
    if config.repositoryId == nil || !isSetUp {
      setupDestination = .futo
      cancelLogin()
      continueSetup()
    } else {
      recomputeNextRun()
      Task { await refreshSnapshots() }
    }
  }

  func stopS3Storage() {
    config.stopS3Storage()
    saveConfig()
    stopWorkFor(.s3)
    failureNotifier.endStreak(for: .s3)
  }

  func addFolders(_ urls: [URL]) {
    for path in urls.map(\.path) where !config.folders.contains(path) {
      config.folders.append(path)
    }
    if config.scheduleAnchor == nil {
      config.scheduleAnchor = Date()
    }
    saveConfig()
    reportRepositoryChange()
  }

  var needsOnboarding: Bool {
    config.needsOnboarding
  }

  func finishOnboarding(folders: [String], retention: RetentionPreset, backUpNow startBackup: Bool) {
    config.retention = retention.retention
    config.completeOnboarding(folders: folders, at: Date())
    saveConfig()
    recomputeNextRun()
    reportRepositoryChange()
    Task { await failureNotifier.requestPermissionIfNeeded() }
    if startBackup {
      backupNow()
    }
  }

  func removeFolder(_ path: String) {
    config.folders.removeAll { $0 == path }
    saveConfig()
    reportRepositoryChange()
  }

  var hasAllDefaultExclusions: Bool {
    Exclusions.defaults(home: NSHomeDirectory()).allSatisfy(config.excludes.contains)
  }

  func isDefaultExclusion(_ pattern: String) -> Bool {
    Exclusions.isDefault(pattern, home: NSHomeDirectory())
  }

  var customExclusions: [String] {
    let defaults = Set(Exclusions.defaults(home: NSHomeDirectory()))
    return config.excludes.filter { !defaults.contains($0) }
  }

  func addExclusions(_ urls: [URL]) {
    addExcludedPaths(urls.map(\.path))
  }

  func addExcludedPaths(_ paths: [String]) {
    updateExclusions(Exclusions.excluding(paths, in: config.excludes))
  }

  func isExcludedPath(_ path: String) -> Bool {
    Exclusions.isExcluded(path, by: config.excludes)
  }

  func canExcludePath(_ path: String) -> Bool {
    !Exclusions.wouldExcludeAnyFolder(path, folders: config.folders)
  }

  func addExclusionPattern(_ input: String) -> String? {
    guard let pattern = Exclusions.normalizedPattern(input, home: NSHomeDirectory()) else {
      return "Enter a folder, file or pattern."
    }
    do {
      try updateExclusions(Exclusions.adding([pattern], to: config.excludes))
      return nil
    } catch {
      return "That is already excluded."
    }
  }

  func removeExclusion(_ pattern: String) {
    removeExclusions([pattern])
  }

  func removeExclusions(_ patterns: Set<String>) {
    updateExclusions(config.excludes.filter { !patterns.contains($0) })
  }

  func restoreDefaultExclusions() {
    updateExclusions(Exclusions.restoringDefaults(in: config.excludes, home: NSHomeDirectory()))
  }

  private func updateExclusions(_ excludes: [String]) {
    guard excludes != config.excludes else { return }
    config.excludes = excludes
    saveConfig()
    report("Updated exclusions", ["count": .int(Int64(excludes.count))])
  }

  func setSchedule(_ schedule: Schedule) {
    let previous = config.schedule
    config.schedule = schedule
    config.scheduleAnchor = Date()
    saveConfig()
    recomputeNextRun()
    reportSchedule()
    report("Updated schedule", ["schedule": .string(scheduleDescription(schedule))])
    Task { await failureNotifier.scheduleChanged(from: previous) }
  }

  func setUploadConnections(_ connections: Int?) {
    guard connections != config.uploadConnections else { return }
    config.uploadConnections = connections
    saveConfig()
    report("Updated parallelism", ["uploadConnections": .string(connections.map(String.init) ?? "auto")])
  }

  func setReadConcurrency(_ concurrency: Int?) {
    guard concurrency != config.readConcurrency else { return }
    config.readConcurrency = concurrency
    saveConfig()
    report("Updated parallelism", ["readConcurrency": .string(concurrency.map(String.init) ?? "auto")])
  }

  func setBackupOrder(_ order: DestinationOrder) {
    guard order != config.backupOrder else { return }
    config.destinationOrder = order
    saveConfig()
  }

  func setRetention(_ retention: SnapshotRetention) {
    guard retention != config.retention else { return }
    config.retention = retention
    saveConfig()
    report("Updated snapshot retention", ["retentionPolicy": .string(retention.telemetryValue)])
  }

  func setDiskSnapshots(_ enabled: Bool) {
    config.diskSnapshots = enabled
    saveConfig()
    report("Updated disk snapshots", ["enabled": .bool(enabled)])
    if !enabled, let engine {
      Task {
        await engine.cleanUpStaleDiskSnapshots()
      }
    }
  }

  func grantTelemetryConsent() {
    config.telemetryConsentedAt = Date()
    saveConfig()
    report("Telemetry consent granted")
  }

  func setThrottle(_ throttle: Throttle) {
    config.throttle = throttle
    saveConfig()
  }

  func setServerURL(_ url: URL) {
    guard url != config.serverURL else { return }
    logout()
    failureNotifier.cancelPendingNotice()
    config.switchServer(to: url)
    saveConfig()
    restartAnnouncements(for: .serverChange)
  }

  func backupNow(scheduled: Bool = false) {
    guard activity == nil, operationTask == nil, !isResetting, backupDeletionTask == nil, !s3StorageChange.isChanging
    else { return }
    guard engine != nil else {
      lastError = missingHelperText
      return
    }
    guard hasDestination else {
      lastError = "Not signed in"
      return
    }
    guard isSetUp else {
      lastError = "Finish setting up FUTO Backups first"
      return
    }
    guard !isMissingRecoveryKey else {
      lastError = message(for: EngineError.missingMasterKey)
      return
    }
    guard !config.folders.isEmpty else {
      lastError = "No folders selected"
      return
    }
    guard let engine else { return }
    let configSnapshot = config
    let destinations = activeDestinations
    let reportsSchedule = scheduled && destinations.contains(.futo)
    let generation = sessionGeneration
    activity = .preparing
    operationDestinations = destinations
    operationTask = Task {
      let wakeLock =
        configSnapshot.keepsAwake
        ? ProcessInfo.processInfo.beginActivity(options: .idleSystemSleepDisabled, reason: "Backing up") : nil
      defer {
        if let wakeLock { ProcessInfo.processInfo.endActivity(wakeLock) }
        if reportsSchedule {
          report(
            "Finished running schedule for 1 repositories",
            ["lastFinished": .date(Date())],
            generation: generation)
        }
      }
      do {
        _ = try? await engine.finishPendingKeyRotation(config: configSnapshot)
        let run = try await engine.backup(config: configSnapshot, destinations: destinations) { activity in
          Task { @MainActor in
            guard self.operationTask != nil, generation == self.sessionGeneration else { return }
            self.show(activity)
          }
        }
        guard generation == self.sessionGeneration else {
          self.finishOperation()
          return
        }
        self.config.record(run)
        self.saveConfig()
        self.finishOperation()
        if let problem = Self.problemText(of: run) {
          self.lastError = problem
        }
        self.recomputeNextRun()
        for (destination, record) in run.records {
          self.failureNotifier.backupFinished(
            BackupRunOutcome(record: record), scheduled: scheduled, destination: destination)
        }
        await self.refreshSnapshots()
      } catch {
        guard generation == self.sessionGeneration else {
          self.finishOperation()
          return
        }
        self.finishOperation()
        if (error as? EngineError) == .missingMasterKey {
          self.hasMasterKey = false
        }
        self.lastError = self.message(for: error)
        for destination in destinations {
          self.failureNotifier.backupFinished(
            BackupRunOutcome(error: error), scheduled: scheduled, destination: destination)
        }
      }
    }
    if reportsSchedule, let repositoryId = config.repositoryId {
      report(
        "Running schedule for 1 repositories",
        [
          "lastRun": .date(Date()),
          "repositories": .array([.string(repositoryId)]),
        ])
    }
  }

  static func problemText(of run: BackupRun) -> String? {
    let problems = run.destinations.compactMap { destination -> (Destination, String)? in
      guard let record = run.records[destination], record.status == .failed || record.status == .warn,
        let message = record.message
      else { return nil }
      return (destination, message)
    }
    guard run.records.count > 1 else { return problems.first?.1 }
    return problems.isEmpty ? nil : problems.map { "\($0.0.title): \($0.1)" }.joined(separator: "\n")
  }

  var canBackUpNow: Bool {
    isSetUp && !config.folders.isEmpty && activity == nil && operationTask == nil && !isResetting
      && backupDeletionTask == nil && !s3StorageChange.isChanging
  }

  var canCancelActivity: Bool {
    operationTask != nil && !isCancelling && activity?.isCancellable == true
  }

  func cancelBackup() {
    guard let operationTask, activity?.isCancellable ?? true else { return }
    isCancelling = true
    operationTask.cancel()
  }

  func resetThisMac() async {
    guard !isResetting, backupDeletionTask == nil else { return }
    await resetLocally(signingOut: true)
  }

  func startBackupDeletion(_ destination: Destination) {
    guard backupDeletionTask == nil, !isResetting, !s3StorageChange.isChanging,
      let repositoryId = config.repositoryId(for: destination)
    else {
      return
    }
    guard destination == .futo else { return startStorageBackupDeletion() }
    backupDeletion = .starting
    let telemetryVersion = config.telemetryConsentedAt != nil ? appVersion : nil
    backupDeletionTask = Task {
      await stopRunningWork()
      do {
        let deletion = BackupDeletion(
          api: try await makeAPIClient(),
          openBrowser: { url in await MainActor.run { _ = NSWorkspace.shared.open(url) } },
          telemetryVersion: telemetryVersion)
        let result = try await deletion.run(repositoryId: repositoryId) { step in
          await self.showBackupDeletionStep(step)
        }
        backupDeletionTask = nil
        switch result {
        case .deleted:
          await finishDeletingBackup(of: .futo)
        case .connectionKeepsRepositories(let repositories):
          backupDeletion = .macStillLinked(otherRepositories: repositories, detail: nil)
        }
      } catch {
        backupDeletionTask = nil
        backupDeletion = BackupDeletionState(error: error, server: config.serverDisplayName)
      }
    }
  }

  private func startStorageBackupDeletion() {
    guard let engine else {
      backupDeletion = .failed(missingHelperText ?? "Setup incomplete")
      return
    }
    backupDeletion = .deletingFromStorage
    let config = config
    backupDeletionTask = Task {
      await stopRunningWork()
      do {
        try await engine.deleteS3Repository(config: config)
        backupDeletionTask = nil
        await finishDeletingBackup(of: .s3)
      } catch {
        backupDeletionTask = nil
        backupDeletion = BackupDeletionState(error: error, server: config.displayName(for: .s3))
      }
    }
  }

  private func finishDeletingBackup(of destination: Destination) async {
    guard config.keepsBackup(besides: destination) else {
      return await resetLocally(signingOut: false)
    }
    config.forgetBackup(of: destination)
    saveConfig()
    switch destination {
    case .futo: logout()
    case .s3: stopWorkFor(.s3)
    }
    failureNotifier.endStreak(for: destination)
    backupDeletion = .deleted
  }

  func cancelBackupDeletion() {
    backupDeletionTask?.cancel()
  }

  func dismissBackupDeletion() {
    guard backupDeletionTask == nil else { return }
    backupDeletion = .idle
  }

  func resetAfterBackupDeletion() async {
    guard backupDeletionTask == nil, !isResetting else { return }
    if config.keepsBackup(besides: .futo) {
      await finishDeletingBackup(of: .futo)
    } else {
      await resetLocally(signingOut: true)
    }
  }

  private func showBackupDeletionStep(_ step: BackupDeletionStep) {
    guard backupDeletionTask != nil else { return }
    switch step {
    case .confirmingInBrowser(let url): backupDeletion = .confirmingInBrowser(url)
    case .removingThisMac: backupDeletion = .removingThisMac
    }
  }

  private func stopRunningWork() async {
    loginGeneration += 1
    loginTask?.cancel()
    loginTask = nil
    let running = operationTask
    running?.cancel()
    await running?.value
  }

  private func resetLocally(signingOut: Bool) async {
    failureNotifier.invalidate()
    isResetting = true
    await stopRunningWork()
    let token = signingOut ? sessionToken : nil
    let server = token == nil ? nil : try? await discovery.withoutRetries.resolve(config.serverURL)
    let api = server.flatMap { server in
      token.map { YuccaClient(apiRoot: server.apiRoot, transport: transport, accessToken: $0) }
    }
    var log: StructuredLog?
    if config.telemetryConsentedAt != nil {
      var data: [String: TelemetryValue] = [:]
      data["repositoryId"] = config.repositoryId.map { .string($0) }
      log = StructuredLog(summary: "Unlink this Mac", data: data, version: appVersion)
    }
    let engine = engine
    let reset = MacReset(
      files: .standard(home: URL(fileURLWithPath: NSHomeDirectory())),
      secrets: KeychainSecretStore(),
      cleanUpDiskSnapshots: { await engine?.cleanUpStaleDiskSnapshots() })
    let failed = await reset.run(signingOut: api, log: log)
    returnToFirstScreen()
    if !failed.isEmpty {
      configLoadFailure =
        "FUTO Backups could not remove everything from this Mac: "
        + failed.map(\.title).joined(separator: ", ") + "."
    }
    isResetting = false
  }

  private func returnToFirstScreen() {
    sessionToken = nil
    sessionGeneration += 1
    onboardingGeneration += 1
    loginGeneration += 1
    config = AppConfig.defaults(host: Host.current().localizedName ?? "Mac", home: NSHomeDirectory())
    account = nil
    login = .idle
    activity = nil
    activityProgress.clear()
    operationTask = nil
    isCancelling = false
    snapshotLoadGenerations.invalidateAll()
    snapshotsByDestination = [:]
    snapshotsLoads = [:]
    historyDestination = .futo
    setupDestination = nil
    otherDestinationOfferDismissed = false
    operationDestinations = []
    lastError = nil
    setupError = nil
    hasSession = false
    hasMasterKey = false
    restoredFolders = []
    recoveryKeyStep = nil
    holdRecoveryKey(nil)
    configLoadFailure = nil
    configNeedsMovingAside = false
    pendingBootstrapError = nil
    backupDeletion = .idle
    UserDefaults.standard.removeObject(forKey: SidebarItem.storageKey)
    recomputeNextRun()
    failureNotifier.endStreak()
    restartAnnouncements(for: .reset)
  }

  var visibleAnnouncements: [Announcement] {
    announcements.visible
  }

  func dismissAnnouncement(_ id: String) {
    announcements.dismiss(id)
  }

  private func restartAnnouncements(for reason: AnnouncementRefreshReason) {
    announcements.restart(for: reason) { [weak self] in
      guard let self else { throw CancellationError() }
      return try await self.fetchAnnouncements()
    }
  }

  private func fetchAnnouncements() async throws -> [Announcement] {
    let server = try await discovery.resolve(config.serverURL)
    try Task.checkCancellation()
    let client = YuccaClient(apiRoot: server.apiRoot, transport: transport, accessToken: sessionToken)
    return try await client.announcements(for: .macos)
  }

  func restore(snapshot: Snapshot, from destination: Destination, to url: URL) {
    let items = RestorePlan.items(paths: snapshot.paths, into: url)
    startRestore(from: destination) { engine, config, onActivity in
      try await engine.restore(
        config: config, destination: destination, snapshotId: snapshot.id, items: items, onActivity: onActivity)
    }
  }

  func restore(snapshot: Snapshot, from destination: Destination, selection: [SnapshotEntry], to url: URL) {
    startRestore(from: destination) { engine, config, onActivity in
      try await engine.restore(
        config: config, destination: destination, snapshotId: snapshot.id, selection: selection, into: url,
        onActivity: onActivity)
    }
  }

  private func startRestore(
    from destination: Destination,
    _ run: @escaping (BackupEngine, AppConfig, @escaping @Sendable (EngineActivity) -> Void) async throws -> [URL]
  ) {
    guard activity == nil, operationTask == nil else {
      lastError = "Another operation is running"
      return
    }
    guard let engine else {
      lastError = missingHelperText
      return
    }
    guard isSetUp else {
      lastError = "Finish setting up FUTO Backups first"
      return
    }
    guard !isMissingRecoveryKey else {
      lastError = message(for: EngineError.missingMasterKey)
      return
    }
    guard activeDestinations.contains(destination) else {
      lastError = "No repository yet"
      return
    }
    let configSnapshot = config
    let generation = sessionGeneration
    activity = .restoring
    operationDestinations = [destination]
    restoredFolders = []
    operationTask = Task {
      do {
        let restored = try await run(engine, configSnapshot) { activity in
          Task { @MainActor in
            guard self.operationTask != nil, generation == self.sessionGeneration else { return }
            self.show(activity)
          }
        }
        guard generation == self.sessionGeneration else {
          self.finishOperation()
          return
        }
        self.finishOperation()
        self.restoreStoppedEarly = false
        self.restoredFolders = restored
      } catch let incomplete as RestoreIncomplete {
        self.finishOperation()
        guard generation == self.sessionGeneration else { return }
        self.restoreStoppedEarly = true
        self.restoredFolders = incomplete.restored
        self.lastError = self.message(for: incomplete, about: destination)
      } catch {
        guard generation == self.sessionGeneration else {
          self.finishOperation()
          return
        }
        self.finishOperation()
        self.lastError = self.message(for: error, about: destination)
      }
    }
  }

  var canRestore: Bool {
    activity == nil && operationTask == nil
  }

  func snapshotBrowser(for snapshot: Snapshot, in destination: Destination) -> SnapshotBrowser {
    let engine = engine
    let config = config
    let missingHelperText = missingHelperText
    return SnapshotBrowser(
      snapshot: snapshot,
      describe: { [weak self] error in
        self?.message(for: error, about: destination) ?? error.localizedDescription
      }
    ) { path in
      guard let engine else { throw SnapshotBrowserUnavailable(message: missingHelperText ?? "Setup incomplete") }
      return try await engine.listDirectory(
        config: config, destination: destination, snapshotId: snapshot.id, path: path)
    }
  }

  func refreshSnapshots() async {
    for destination in activeDestinations {
      await refreshSnapshots(in: destination)
    }
  }

  func refreshSnapshots(in destination: Destination) async {
    guard config.repositoryId(for: destination) != nil else { return }
    guard let engine else {
      snapshotsLoads[destination] = .failed(missingHelperText ?? "Setup incomplete")
      return
    }
    let ticket = snapshotLoadGenerations.ticket(for: destination, in: config)
    let previousLoad = snapshotsLoad(for: destination)
    snapshotsLoads[destination] = .loading
    do {
      let result = try await engine.snapshots(config: config, destination: destination)
      guard snapshotLoadGenerations.isCurrent(ticket, in: config) else { return }
      snapshotsByDestination[destination] = result
      snapshotsLoads[destination] = .loaded
    } catch {
      guard snapshotLoadGenerations.isCurrent(ticket, in: config) else { return }
      let namesDestination = activeDestinations.count > 1
      guard let text = message(for: error, about: destination) else {
        snapshotsLoads[destination] = previousLoad
        return
      }
      snapshotsLoads[destination] = .failed(text)
      lastError = namesDestination ? "\(destination.title): \(text)" : text
    }
  }

  func revealRecoveryKey() async -> String? {
    switch await OwnerAuthentication.confirm(reason: "show your recovery key") {
    case .confirmed:
      return await recoveryKey()
    case .declined:
      return nil
    case .unavailable:
      lastError = OwnerAuthentication.unavailableMessage
      return nil
    }
  }

  func recoveryKey() async -> String? {
    guard let engine else { return nil }
    if !config.destinationsWithRepositories.isEmpty {
      return try? await engine.storedMasterKey()
    }
    return try? await engine.masterKey()
  }

  var canChangeRecoveryKey: Bool {
    engine != nil && isSetUp && hasMasterKey && recoveryKeyChangeBlocker == nil && activity == nil
      && operationTask == nil && !s3StorageChange.isChanging
  }

  func changeRecoveryKey(to newKey: String) async -> Result<KeyRotationOutcome, RecoveryKeyChangeFailure> {
    guard let engine else { return .failure(RecoveryKeyChangeFailure(missingHelperText ?? "Setup incomplete")) }
    guard canChangeRecoveryKey else { return .failure(RecoveryKeyChangeFailure("Another operation is running")) }
    let configSnapshot = config
    let generation = sessionGeneration
    activity = .changingRecoveryKey
    let oldKeyMarks = OldKeyMarks(
      mark: { fingerprint in try await self.markBackupsKeepingOldKey(fingerprint: fingerprint) },
      clear: { fingerprint in await self.clearOldKeys(matching: fingerprint) })
    // Unstructured so Cancel or logout never interrupts a half-applied key change.
    let change = Task {
      try await engine.changeMasterKey(to: newKey, config: configSnapshot, oldKeyMarks: oldKeyMarks)
    }
    operationDestinations = configSnapshot.destinationsWithRepositories
    operationTask = Task { _ = await change.result }
    let result = await change.result
    finishOperation()
    switch result {
    case .success(let outcome):
      if generation == sessionGeneration {
        hasMasterKey = true
        config.recoveryKeyConfirmedAt = Date()
        saveConfig()
      }
      return .success(outcome)
    case .failure(let error):
      return .failure(RecoveryKeyChangeFailure(keyChangeMessage(for: error)))
    }
  }

  private func markBackupsKeepingOldKey(fingerprint: String) throws {
    guard config.markBackupsKeepingOldKey(fingerprint: fingerprint) else { return }
    try saveConfigOrThrow()
  }

  private func clearOldKeysUsingTheSettledKey() async {
    guard operationTask == nil, let fingerprint = (try? await engine?.settledMasterKeyFingerprint()) ?? nil else {
      return
    }
    clearOldKeys(matching: fingerprint)
  }

  private func clearOldKeys(matching fingerprint: String) {
    guard config.clearOldKeys(matching: fingerprint) else { return }
    saveConfig()
  }

  private func keyChangeMessage(for error: Error) -> String {
    if let failure = error as? DestinationFailure {
      return "\(failure.destination.title): " + keyChangeMessage(for: failure.error)
    }
    switch error as? KeyRotationError {
    case .currentKeyNotFound: return "FUTO Backups could not find this Mac's current key in the backup."
    case .newKeyRejected: return "The backup did not accept the new key."
    case .passwordFileFailed: return "FUTO Backups could not prepare the new key on this Mac."
    case .pendingRotationUnreadable: return "FUTO Backups could not finish an earlier key change."
    case .oldKeyRejected: return "That key does not open this backup."
    case nil: return message(for: error) ?? "The key change was canceled."
    }
  }

  private func finishPendingKeyRotation() async {
    guard let engine, operationTask == nil else { return }
    let generation = sessionGeneration
    _ = try? await engine.finishPendingKeyRotation(config: config)
    await clearOldKeysUsingTheSettledKey()
    guard generation == sessionGeneration, !hasMasterKey else { return }
    if ((try? await engine.storedMasterKey()) ?? nil) != nil {
      hasMasterKey = true
    }
  }

  private func refreshAccount() async {
    let generation = sessionGeneration
    let futoGeneration = futoSessionGeneration
    let isCurrent = { generation == self.sessionGeneration && futoGeneration == self.futoSessionGeneration }
    do {
      let client = try await makeAPIClient()
      let info = try await client.me()
      guard isCurrent() else { return }
      account = info
    } catch {
      guard isCurrent(), let text = message(for: error) else { return }
      lastError = activeDestinations.contains { $0 != .futo } ? "\(Destination.futo.title): \(text)" : text
    }
  }

  private func makeAPIClient() async throws -> YuccaClient {
    let server = try await discovery.resolve(config.serverURL)
    let token = try? await vault.get(.accessToken)
    return YuccaClient(apiRoot: server.apiRoot, transport: transport, accessToken: token)
  }

  private func report(
    _ summary: String,
    _ data: [String: TelemetryValue] = [:],
    force: Bool = false,
    generation: Int? = nil,
    about destination: Destination = .futo
  ) {
    if let generation, generation != sessionGeneration { return }
    guard destination == .futo, force || config.telemetryConsentedAt != nil, let token = sessionToken else { return }
    let serverURL = config.serverURL
    let capturedGeneration = sessionGeneration
    let version = appVersion
    Task {
      guard let server = try? await discovery.resolve(serverURL) else { return }
      guard capturedGeneration == sessionGeneration else { return }
      let client = YuccaClient(apiRoot: server.apiRoot, transport: transport, accessToken: token)
      try? await client.submitStructuredLog(StructuredLog(summary: summary, data: data, version: version))
    }
  }

  private func reportRepositoryChange() {
    guard activeDestinations.contains(.futo), let repositoryId = config.repositoryId else { return }
    report(
      "Updated repository",
      [
        "repositoryId": .string(repositoryId),
        "pathCount": .int(Int64(config.folders.count)),
      ])
  }

  private func scheduleDescription(_ schedule: Schedule) -> String {
    switch schedule {
    case .manual: return "manual"
    case .hourly: return "hourly"
    case .daily(let hour, let minute): return String(format: "daily %02d:%02d", hour, minute)
    case .weekly(let weekday, let hour, let minute):
      var calendar = Calendar(identifier: .gregorian)
      calendar.locale = Locale(identifier: "en_US")
      let day = Schedule.weekdayName(weekday, calendar: calendar).lowercased()
      return String(format: "weekly %@ %02d:%02d", day, hour, minute)
    }
  }

  private func finishOperation() {
    activity = nil
    activityProgress.clear()
    operationTask = nil
    operationDestinations = []
    isCancelling = false
  }

  private func show(_ engineActivity: EngineActivity) {
    let phase = engineActivity.phase
    if activity != phase { activity = phase }
    if let sample = engineActivity.sample {
      activityProgress.receive(sample)
    } else {
      activityProgress.clear()
    }
  }

  private func saveConfig() {
    do {
      try saveConfigOrThrow()
    } catch {
      lastError = error.localizedDescription
    }
  }

  private func saveConfigOrThrow() throws {
    try save(config)
  }

  private func save(_ config: AppConfig) throws {
    guard let store else { return }
    if configNeedsMovingAside {
      if let moved = try store.moveAside(at: Date()) {
        configLoadFailure = [
          configLoadFailure, "FUTO Backups kept the unreadable file as \(moved.lastPathComponent).",
        ]
        .compactMap { $0 }.joined(separator: ". ")
      }
      configNeedsMovingAside = false
    }
    try store.save(config)
  }

  private func recomputeNextRun() {
    nextRun = config.schedule.nextRun(after: config.scheduleReference, now: .now, calendar: .current)
  }

  private func message(for error: Error, about destination: Destination? = nil) -> String? {
    if ErrorMessage.signsOut(error) {
      logout()
    }
    let server = config.displayName(for: destination ?? activeDestinations.first ?? .futo)
    return ErrorMessage.text(for: error, server: server)
  }

  func storedS3Secret() async -> String? {
    (try? await vault.get(.s3SecretAccessKey)) ?? nil
  }

  func checkS3Storage(_ draft: S3StorageDraft) async -> String? {
    guard let engine else { return missingHelperText ?? "Setup incomplete" }
    let storage: S3Storage
    let secret: String
    do {
      storage = try draft.storage()
      secret = try draft.secret(stored: await storedS3Secret())
    } catch {
      return error.message
    }
    do {
      try await engine.checkS3Storage(storage, secretAccessKey: secret)
      return nil
    } catch {
      return ErrorMessage.text(for: error, server: storage.hostDisplayName)
    }
  }

  var canChangeStorage: Bool {
    activity == nil && operationTask == nil && !isResetting && backupDeletionTask == nil
  }

  func useS3Storage(_ draft: S3StorageDraft) async -> String? {
    var refreshesSnapshots = false
    let result = await s3StorageChange.change(to: draft, canChange: { canChangeStorage }) { storage in
      refreshesSnapshots = try applyS3Storage(storage)
    }
    switch result {
    case .changed:
      if refreshesSnapshots { await refreshSnapshots(in: .s3) }
      return nil
    case .busy: return "Another operation is running"
    case .invalid(let error): return error.message
    case .failed(let message): return message
    }
  }

  private func applyS3Storage(_ storage: S3Storage) throws -> Bool {
    var proposed = config
    proposed.useS3Storage(storage)
    try save(proposed)
    let changesRepository = storage.destinationKey != config.s3Storage?.destinationKey
    snapshotLoadGenerations.invalidate(.s3)
    if changesRepository {
      stopWorkFor(.s3)
      failureNotifier.endStreak(for: .s3)
    }
    config = proposed
    let interruptedSetup = changesRepository && setupDestination == .s3 && loginTask != nil
    switch S3StorageFollowUp(after: config, interruptedSetup: interruptedSetup, isSetUp: isSetUp) {
    case .awaitOldKey:
      recomputeNextRun()
    case .setUp:
      setupDestination = .s3
      cancelLogin()
      continueSetup()
    case .refreshSnapshots:
      recomputeNextRun()
      return true
    }
    return false
  }

  func retrySetup() {
    guard hasDestination else { return }
    cancelLogin()
    continueSetup()
  }

  func retryAddingDestination() {
    if setupDestination == nil {
      startLogin()
    } else {
      retrySetup()
    }
  }
}

extension AppModel: FailureNotificationHost {
  func updateConfig(_ change: (inout AppConfig) -> Void) {
    change(&config)
    saveConfig()
  }

  func failureNotice(for reason: BackupFailureReason, destination: Destination) -> FailureNotice {
    FailureNotice(
      reason: reason, server: config.serverName(for: destination), retryAt: nextRun, now: Date(), calendar: .current,
      locale: .current)
  }
}

extension SMAppService {
  fileprivate var loginItemStatus: LoginItemStatus {
    switch status {
    case .enabled: .enabled
    case .requiresApproval: .requiresApproval
    case .notFound: .notFound
    case .notRegistered: .notRegistered
    @unknown default: .notRegistered
    }
  }
}
