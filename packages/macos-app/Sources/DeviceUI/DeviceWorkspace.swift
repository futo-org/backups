import BackupsCore
import SwiftUI

@MainActor @Observable
public final class DeviceWorkspace {
  private(set) var model: DeviceModel?
  private let preferences: @MainActor () -> DeviceTransferSettings
  private var appCloud: DeviceCloud?
  private var lease: FileHandle?
  private var page = DevicePage.devices
  public var busy: Bool { model?.busy == true }
  public var status: String {
    guard let model else { return "Device backups unavailable" }
    return model.busy ? model.phase : model.error ?? model.notice ?? "\(model.copies.count) local backups"
  }

  public init(preferences: @escaping @MainActor () -> DeviceTransferSettings = { DeviceTransferSettings() }) {
    self.preferences = preferences
  }

  public func useAppAccount(token: String?, endpoint: URL, consentedAt: Date?) {
    let session = InMemorySecretStore(token.map { [.accessToken: $0] } ?? [:])
    var cloud = DeviceCloud(
      cache: URL.cachesDirectory.appending(path: "org.futo.backups.devices"), home: NSHomeDirectory(),
      endpoint: endpoint, managed: true, session: session)
    cloud.telemetryConsentedAt = consentedAt
    appCloud = cloud
    model?.replaceAccount(with: cloud)
  }

  static func sharedDefaults(bundleID: String? = Bundle.main.bundleIdentifier) -> UserDefaults? {
    let domain = "org.futo.backups.devices"
    return bundleID == domain ? .standard : UserDefaults(suiteName: domain)
  }

  public func resumeSchedules() {
    if let defaults = Self.sharedDefaults(),
      let data = defaults.data(forKey: "schedule"),
      let schedules = try? JSONDecoder().decode([DeviceSchedule].self, from: data), !schedules.isEmpty
    {
      start()
    }
  }

  func start() {
    guard model == nil, let defaults = Self.sharedDefaults() else { return }
    let path = URL.applicationSupportDirectory.appending(path: "org.futo.backups.devices.lock")
    let descriptor = open(path.path, O_RDWR | O_CREAT | O_EXLOCK | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW, 0o600)
    guard descriptor >= 0 else { return }
    lease = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    let current = DeviceModel(defaults: defaults, appCloud: appCloud)
    current.preferences = preferences
    current.page = page
    model = current
    current.start()
  }

  public func select(_ value: DevicePage) { page = value; model?.page = value }
  public func importBackup() { model?.importBackup() }
  public func refresh() { Task { await model?.scan() } }
  public func cancel() { model?.active?.cancel() }

  public func terminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let job = model?.active else { return .terminateNow }
    let alert = NSAlert()
    alert.messageText = "A device task is still running"
    alert.informativeText = "Keep the app open to finish, or cancel the task and quit."
    alert.addButton(withTitle: "Keep Running")
    alert.addButton(withTitle: "Cancel Task and Quit")
    guard alert.runModal() == .alertSecondButtonReturn else { return .terminateCancel }
    job.cancel()
    Task {
      await job.value
      sender.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }
}

public struct DeviceWindow: View {
  let workspace: DeviceWorkspace
  public init(workspace: DeviceWorkspace) { self.workspace = workspace }

  public var body: some View {
    Group {
      if let model = workspace.model {
        MainView(model: model)
      } else {
        ContentUnavailableView {
          Label("Device backups unavailable", systemImage: "ipad.and.iphone")
        } description: {
          Text("Close the other app using device backups and check that Application Support is writable.")
        } actions: {
          Button("Try Again") { workspace.start() }
        }
      }
    }
    .onAppear { workspace.start() }
    .frame(minWidth: 820, minHeight: 600)
  }
}
