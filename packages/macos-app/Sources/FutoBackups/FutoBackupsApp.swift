import AppKit
import BackupsCore
import SwiftUI

@main
struct FutoBackupsApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
  @State private var model: AppModel
  @State private var updater: Updater

  init() {
    let model = AppModel()
    _model = State(initialValue: model)
    AppDelegate.model = model
    _updater = State(initialValue: Updater(startingUpdater: !model.needsOnboarding))
  }

  var body: some Scene {
    Window("FUTO Backups", id: MenuBarResidency.mainWindowID) {
      MainWindow()
        .environment(model)
        .environment(updater)
        .tint(Brand.controlTint)
        .registersMainWindowOpener()
    }
    .windowToolbarStyle(.unified)
    .defaultSize(width: 980, height: 680)
    .commands {
      CommandGroup(after: .appInfo) {
        Button("Check for Updates") { updater.checkForUpdates() }
          .disabled(!updater.canCheckForUpdates)
      }
      AppCommands(model: model)
    }
    MenuBarExtra {
      MenuBarContent()
        .environment(model)
        .environment(updater)
        .tint(Brand.controlTint)
        .registersMainWindowOpener()
    } label: {
      MenuBarLabel(model: model)
    }
    .menuBarExtraStyle(.window)
  }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  static var model: AppModel?
  private var launchedAsLoginItem = false
  private var windowCloseObserver: (any NSObjectProtocol)?
  private var terminationPending = false

  func applicationWillFinishLaunching(_ notification: Notification) {
    FailureNotifications.shared.install()
    launchedAsLoginItem = MenuBarResidency.launchedAsLoginItem()
    if launchedAsLoginItem {
      NSApplication.shared.setActivationPolicy(.accessory)
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    windowCloseObserver = NotificationCenter.default.addObserver(
      forName: NSWindow.willCloseNotification, object: nil, queue: .main
    ) { notification in
      guard let window = notification.object as? NSWindow else { return }
      MainActor.assumeIsolated { MenuBarResidency.shared.mainWindowWillClose(window) }
    }
    if launchedAsLoginItem {
      DispatchQueue.main.async { MenuBarResidency.shared.hideToMenuBar() }
    } else {
      NSApplication.shared.setActivationPolicy(.regular)
      NSApp.activate()
    }
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    let trigger = MenuBarResidency.shared.quitStopTrigger()
    if terminationPending {
      Self.model?.stopForQuit(trigger)
      return .terminateLater
    }
    let reply = MenuBarResidency.shared.terminateReply()
    guard reply == .terminateNow, let stopping = Self.model?.stopForQuit(trigger) else { return reply }
    terminationPending = true
    Task.detached {
      await OperationStop.wait(for: stopping, upTo: trigger.waitLimit)
      performOnTheMainRunLoop { NSApp.reply(toApplicationShouldTerminate: true) }
    }
    return .terminateLater
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag {
      MenuBarResidency.shared.showMainWindow()
    }
    return true
  }

  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    guard let model = Self.model, model.signedIn else { return nil }
    let item: NSMenuItem
    switch QuickBackupAction(model: model) {
    case .cancel(let activity):
      dockMenuActivity = activity
      item = NSMenuItem(
        title: activity == .restoring ? "Cancel Restore" : "Cancel Backup", action: #selector(cancelBackup),
        keyEquivalent: "")
    case .backUp(let enabled):
      dockMenuActivity = nil
      item = NSMenuItem(title: "Back Up Now", action: #selector(backUpNow), keyEquivalent: "")
      item.isEnabled = enabled
    }
    item.target = self
    let menu = NSMenu()
    menu.autoenablesItems = false
    menu.addItem(item)
    return menu
  }

  private var dockMenuActivity: ActivityPhase?

  @objc private func backUpNow() {
    Self.model?.backupNow()
  }

  @objc private func cancelBackup() {
    guard let model = Self.model, let shown = dockMenuActivity, model.activity == shown else { return }
    model.cancelBackup()
  }
}

// AppKit's terminate loop runs no main-queue (MainActor) work when terminate: is entered from a main-queue block, so
// quitting enters terminate: from the main run loop, and the reply does not wait on the main actor.
func performOnTheMainRunLoop(_ body: @escaping @MainActor () -> Void) {
  let main = CFRunLoopGetMain()
  CFRunLoopPerformBlock(main, CFRunLoopMode.commonModes.rawValue) {
    MainActor.assumeIsolated(body)
  }
  CFRunLoopWakeUp(main)
}
