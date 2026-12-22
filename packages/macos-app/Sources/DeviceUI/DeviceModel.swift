import AppKit
import BackupsCore
import Foundation
import Observation
import ServiceManagement

public enum DevicePage: String, CaseIterable, Identifiable {
  case devices = "Devices"
  case copies = "Backups"
  case cloud = "FUTO Cloud"
  case settings = "Settings"
  public var id: Self { self }
  var icon: String {
    switch self {
    case .devices: "ipad.and.iphone"
    case .copies: "archivebox"
    case .cloud: "icloud"
    case .settings: "gearshape"
    }
  }
}

struct DeviceEvent: Codable, Identifiable {
  let id: UUID
  let date: Date
  let task: String
  let result: String
}

@MainActor @Observable
final class DeviceModel {
  let defaults: UserDefaults
  var cloud: DeviceCloud
  var unlocked = Set<String>()
  var reconnectAfterTask = false
  var preferences: @MainActor () -> DeviceTransferSettings = { DeviceTransferSettings() }
  let tools: DeviceTools
  let defaultRoot: URL
  var library: DeviceLibrary
  var page: DevicePage = .devices
  var devices: [ConnectedDevice] = []
  var copies: [DeviceCopy] = []
  var pending: [DeviceUpload] = []
  var received: Int64 = 0
  var uploaded: Int64 = 0
  var cached: Int64 = 0
  var cacheUploads = true {
    didSet { defaults.set(!cacheUploads, forKey: "disableUploadCache") }
  }
  var schedules: [DeviceSchedule] = [] {
    didSet { defaults.set(try? JSONEncoder().encode(schedules), forKey: "schedule") }
  }
  var events: [DeviceEvent] = []
  var wireless = false {
    didSet { defaults.set(wireless, forKey: "wireless") }
  }
  var automaticRepositories = Set<String>() {
    didSet { defaults.set(Array(automaticRepositories), forKey: "automaticDeviceRepositories") }
  }
  var autoUpload: Bool {
    get { repository.map { automaticRepositories.contains($0.id) } ?? false }
    set {
      guard let repo = repository else { return }
      if newValue { automaticRepositories.insert(repo.id) } else { automaticRepositories.remove(repo.id) }
    }
  }
  var atLogin = SMAppService.mainApp.status == .enabled
  var free: Int64?
  var active: Task<Void, Never>?
  var usingCloud = false
  var checking = false
  var phase = ""
  var progress: Double?
  var notice: String?
  var error: String?
  var connectionError: String?
  var libraryError: String?
  var unreadable = 0
  var account: DeviceAccount?
  var repository: RemoteRepository?
  var snapshots: [Snapshot] = []
  var loginCode: String?
  var loginURL: URL?
  var hasLogin = false
  var started = false
  private var accountRetry = DeviceAccountRetry()
  var busy: Bool { active != nil }
  var generation = UUID()

  init(
    defaults: UserDefaults = .standard, tools: DeviceTools = DeviceTools(), root: URL? = nil,
    appCloud: DeviceCloud? = nil
  ) {
    self.defaults = defaults
    self.tools = tools
    defaultRoot = root ?? URL.applicationSupportDirectory.appending(path: "FUTO Devices")
    let location = defaults.string(forKey: "library").map { URL(fileURLWithPath: $0) } ?? defaultRoot
    library = DeviceLibrary(root: location, tools: tools)
    cloud =
      appCloud
      ?? DeviceCloud(cache: URL.cachesDirectory.appending(path: "org.futo.backups.devices"), home: NSHomeDirectory())
    if !cloud.managed { cloud.telemetryConsentedAt = defaults.object(forKey: "deviceConsent") as? Date }
    cacheUploads = !defaults.bool(forKey: "disableUploadCache")
    wireless = defaults.bool(forKey: "wireless")
    automaticRepositories = Set(defaults.stringArray(forKey: "automaticDeviceRepositories") ?? [])
    schedules =
      (try? JSONDecoder().decode([DeviceSchedule].self, from: defaults.data(forKey: "schedule") ?? Data())) ?? []
    events = (try? JSONDecoder().decode([DeviceEvent].self, from: defaults.data(forKey: "events") ?? Data())) ?? []
    hasLogin = cloud.managed ? (try? cloud.signedIn()) == true : defaults.bool(forKey: "connected")
  }

  func replaceAccount(with replacement: DeviceCloud) {
    let previouslyConnected = hasLogin
    accountRetry = DeviceAccountRetry()
    cloud = replacement
    hasLogin = (try? replacement.signedIn()) == true
    account = nil
    repository = nil
    snapshots = []
    unlocked = []
    if previouslyConnected && usingCloud { active?.cancel() }
    reconnectAfterTask = busy && hasLogin
    if hasLogin && !busy { refreshCloud() }
  }

  func destination(_ id: String) -> RemoteRepository? {
    guard let repo = account?.destination(for: id), unlocked.contains(repo.id) else { return nil }
    return repo
  }

  var knownDevices: [ConnectedDevice] {
    var result = devices
    for copy in copies where !result.contains(where: { $0.id.lowercased() == copy.device.id.lowercased() }) {
      result.append(ConnectedDevice(id: copy.device.id, name: copy.device.name, wireless: false))
    }
    return result
  }

  func start() {
    guard !started else { return }
    started = true
    Task {
      await reload(recoverInterrupted: true)
      while !Task.isCancelled {
        await scan()
        try? await Task.sleep(for: .seconds(30))
      }
    }
  }

  func reload(recoverInterrupted: Bool = false) async {
    let current = library
    do {
      let result = try await current.catalog()
      let saved = try await current.uploadCatalog(recoverInterrupted: recoverInterrupted)
      guard current === library else { return }
      pending = saved.uploads
      copies = result.copies
      unreadable = result.unreadable + saved.unreadable
      free = try? current.root.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity.map(
        Int64.init)
      libraryError = nil
    } catch {
      guard current === library else { return }
      pending = []
      copies = []
      unreadable = 0
      free = nil
      libraryError = "Library unavailable. \(error.localizedDescription)"
    }
  }

  func saveSchedule(_ device: ConnectedDevice, hour: Int, minute: Int, repositoryID: String?) {
    let saved = schedules.first {
      $0.id == device.id && $0.hour == hour && $0.minute == minute && $0.repositoryID == repositoryID
    }
    let updated = DeviceSchedule(
      device: device, hour: hour, minute: minute, lastAttempt: saved?.lastAttempt, repositoryID: repositoryID)
    schedules = schedules.filter { $0.id != device.id } + [updated]
  }

  func scan() async {
    guard !checking, !busy else { return }
    checking = true
    defer { checking = false }
    if accountRetry.shouldRefresh(at: Date(), signedIn: hasLogin, loaded: account != nil, busy: busy) {
      refreshCloud()
      await active?.value
      guard !busy, !Task.isCancelled else { return }
    }
    if libraryError != nil { await reload() }
    do {
      let includeWireless = wireless
      let found = try await tools.discover(wireless: includeWireless)
      devices = found.filter { wireless || !$0.wireless }
      connectionError = nil
    } catch {
      devices = []
      connectionError = error.localizedDescription
      return
    }
    guard !busy else { return }
    let now = Date()
    for index in schedules.indices {
      let remote = schedules[index].repositoryID
      guard remote != nil || libraryError == nil else { continue }
      if let device = schedules[index].due(
        at: now, calendar: .current, devices: devices, copies: copies,
        activeRepository: destination(schedules[index].id)?.id)
      {
        if remote != nil && pending.contains(where: { $0.device.id == device.id }) { continue }
        schedules[index].lastAttempt = now
        if let remote { stream(device, to: remote) } else { capture(device) }
        break
      }
    }
  }

  func run(_ name: String, cloudTask: Bool = false, operation: @escaping @MainActor () async throws -> String) {
    guard !busy else { return }
    let id = UUID()
    generation = id
    phase = name
    notice = nil
    error = nil
    progress = nil
    usingCloud = cloudTask
    active = Task {
      let assertion = ProcessInfo.processInfo.beginActivity(
        options: [.userInitiated, .idleSystemSleepDisabled], reason: name)
      defer {
        ProcessInfo.processInfo.endActivity(assertion)
        generation = UUID()
        usingCloud = false
        active = nil
        if reconnectAfterTask {
          reconnectAfterTask = false
          refreshCloud()
        }
        loginCode = nil
        loginURL = nil
        progress = nil
      }
      let result: String
      do {
        notice = try await operation()
        result = "Completed"
      } catch {
        if Task.isCancelled || ErrorMessage.isCancellation(error) {
          notice = "Cancelled"
          result = "Cancelled"
        } else {
          self.error = ErrorMessage.text(for: error, server: "futo.cloud")
          result = (error as? DeviceFailure)?.streamCode.map { "Failed · " + $0 } ?? "Failed"
        }
      }
      events.insert(DeviceEvent(id: id, date: Date(), task: name, result: result), at: 0)
      events = Array(events.prefix(50))
      defaults.set(try? JSONEncoder().encode(events), forKey: "events")
      await reload()
    }
  }

  func setPhase(_ message: String) {
    phase = message
    progress = nil
  }

  func activity() -> @Sendable (EngineActivity) -> Void {
    let id = generation
    return { [weak self] activity in
      Task { @MainActor in
        guard let self, self.generation == id else { return }
        switch activity {
        case .backingUp(let status, _):
          self.phase = "Uploading to FUTO Cloud"
          self.progress = status.percentDone
        case .restoring: self.setPhase("Restoring from FUTO Cloud")
        case .finishing: self.setPhase("Finishing backup")
        default: break
        }
      }
    }
  }

  func selectDirectory(_ title: String, _ prompt: String, initial: URL? = nil) -> URL? {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = true
    panel.allowsMultipleSelection = false
    panel.message = title
    panel.prompt = prompt
    panel.directoryURL = initial
    return panel.runModal() == .OK ? panel.url : nil
  }

  func importBackup() {
    let base = URL.libraryDirectory.appending(path: "Application Support/MobileSync/Backup")
    guard
      let folder = selectDirectory(
        "Choose one backup folder containing Info.plist, Manifest.plist and Status.plist.", "Import", initial: base)
    else { return }
    run("Import Finder backup") {
      self.setPhase("Checking and copying the encrypted backup")
      let copy = try await self.library.importFinder(folder)
      self.page = .copies
      return "Imported \(copy.device.name) to this Mac."
    }
  }

  func automaticDestination(for device: ConnectedDevice) throws -> RemoteRepository? {
    guard !automaticRepositories.isEmpty else { return nil }
    guard let account else {
      throw DeviceFailure(
        "Saved on this Mac. Couldn’t check automatic uploads. Reconnect FUTO Cloud and upload from Backups.")
    }
    guard let target = account.destination(for: device.id), automaticRepositories.contains(target.id) else {
      return nil
    }
    guard let repo = destination(device.id) else {
      throw DeviceFailure("Saved on this Mac. Reconnect FUTO Cloud, then upload this backup from Backups.")
    }
    return repo
  }

  func capture(_ device: ConnectedDevice, incremental: Bool = true) {
    run("Back up \(device.name)") {
      let id = self.generation
      let copy = try await self.library.capture(device, incremental: incremental) { [weak self] message in
        Task { @MainActor in
          if self?.generation == id { self?.setPhase(message) }
        }
      }
      await self.reload()
      if let repo = try self.automaticDestination(for: device) {
        self.usingCloud = true
        do { return try await self.uploadCopy(copy, repo) } catch {
          throw DeviceFailure(
            "Saved on this Mac. Upload failed. \(ErrorMessage.text(for: error, server: "futo.cloud") ?? "Retry from Backups.")"
          )
        }
      }
      return "Saved an encrypted backup of \(copy.device.name)."
    }
  }

  func changeLocation(_ parent: URL?) {
    let root = parent?.appending(path: "FUTO Devices") ?? defaultRoot
    run("Switch library") {
      let selected = DeviceLibrary(root: root, tools: self.tools)
      _ = try await selected.list()
      if self.library.root.path != root.path { self.automaticRepositories = [] }
      self.library = selected
      self.defaults.set(parent == nil ? nil : root.path, forKey: "library")
      return "Switched libraries. Previous backups remain in their original location."
    }
  }

  func toggleLogin(_ enable: Bool) {
    run("Update login setting") {
      if enable { try SMAppService.mainApp.register() } else { try await SMAppService.mainApp.unregister() }
      self.atLogin = SMAppService.mainApp.status == .enabled
      return enable && !self.atLogin
        ? "Approve this app in System Settings → Login Items." : "Login setting updated."
    }
  }

  func verify(_ copy: DeviceCopy) {
    run("Verify backup") {
      _ = try await self.library.verified(copy)
      return "Verified \(copy.inventory.files.formatted()) files against the saved SHA-256 digest."
    }
  }

  func export(_ copy: DeviceCopy) {
    guard
      let target = selectDirectory(
        "A new recovery folder will be created here. Existing backups will be left alone.", "Export")
    else { return }
    run("Export and verify") {
      let folder = try await self.library.export(copy, into: target)
      NSWorkspace.shared.activateFileViewerSelecting([folder])
      return "Export verified. Use Finder and the original Apple backup password to restore the device."
    }
  }

  func trash(_ copy: DeviceCopy) {
    run("Move local backup to Trash") {
      try await self.library.trash(copy)
      return "Moved local copy to Trash. Cloud snapshots are unchanged."
    }
  }
}
