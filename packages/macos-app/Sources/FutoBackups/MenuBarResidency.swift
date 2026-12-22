import AppKit
import BackupsCore
import SwiftUI

@MainActor
final class MenuBarResidency {
  static let shared = MenuBarResidency()
  static let mainWindowID = "main"

  var openMainWindow: (() -> Void)?
  private var quitPolicy = QuitPolicy()

  func quit() {
    quitPolicy.chooseQuit()
    NSApp.terminate(nil)
  }

  func cancelQuit() {
    quitPolicy.cancelQuit()
  }

  func updateWillRelaunch() {
    quitPolicy.updateWillRelaunch()
  }

  func updateCycleEnded() {
    quitPolicy.updateCycleEnded()
  }

  func showMainWindow() {
    NSApp.setActivationPolicy(.regular)
    if let window = mainWindows.first {
      window.makeKeyAndOrderFront(nil)
    } else {
      openMainWindow?()
    }
    NSApp.activate()
  }

  func hideToMenuBar() {
    for window in NSApp.windows where isMainWindow(window) || isDeviceWindow(window) {
      window.close()
    }
    NSApp.setActivationPolicy(.accessory)
  }

  func mainWindowWillClose(_ window: NSWindow) {
    guard isMainWindow(window) || isDeviceWindow(window) else { return }
    DispatchQueue.main.async {
      if NSApp.windows.allSatisfy({ !$0.isVisible || !(self.isMainWindow($0) || self.isDeviceWindow($0)) }) {
        NSApp.setActivationPolicy(.accessory)
      }
    }
  }

  func terminateReply() -> NSApplication.TerminateReply {
    switch quitPolicy.decision(for: Self.currentQuitEvent()) {
    case .quit:
      return .terminateNow
    case .stayInMenuBar:
      hideToMenuBar()
      return .terminateCancel
    }
  }

  static func launchedAsLoginItem() -> Bool {
    guard let event = NSAppleEventManager.shared().currentAppleEvent,
      event.eventClass == AEEventClass(kCoreEventClass), event.eventID == AEEventID(kAEOpenApplication)
    else { return false }
    return event.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue
      == OSType(keyAELaunchedAsLogInItem)
  }

  private static func currentQuitEvent() -> QuitEvent? {
    guard let event = NSAppleEventManager.shared().currentAppleEvent,
      event.eventClass == AEEventClass(kCoreEventClass), event.eventID == AEEventID(kAEQuitApplication)
    else { return nil }
    let sender = event.attributeDescriptor(forKeyword: AEKeyword(keySenderPIDAttr))?.int32Value ?? 0
    return QuitEvent(
      hasQuitReason: event.paramDescriptor(forKeyword: AEKeyword(kAEQuitReason)) != nil
        || event.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason)) != nil,
      senderBundleIdentifier: NSRunningApplication(processIdentifier: sender)?.bundleIdentifier)
  }

  private var mainWindows: [NSWindow] {
    NSApp.windows.filter(isMainWindow)
  }

  private func isDeviceWindow(_ window: NSWindow) -> Bool {
    window.identifier?.rawValue.hasPrefix("device-backups") == true
  }

  private func isMainWindow(_ window: NSWindow) -> Bool {
    window.identifier?.rawValue.hasPrefix(Self.mainWindowID) == true
  }
}

struct MainWindowOpener: ViewModifier {
  @Environment(\.openWindow) private var openWindow

  func body(content: Content) -> some View {
    content.onAppear {
      MenuBarResidency.shared.openMainWindow = { openWindow(id: MenuBarResidency.mainWindowID) }
    }
  }
}

extension View {
  func registersMainWindowOpener() -> some View {
    modifier(MainWindowOpener())
  }
}
