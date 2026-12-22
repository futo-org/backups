import DeviceUI
import SwiftUI

@MainActor
final class DevicesDelegate: NSObject, NSApplicationDelegate {
  weak var workspace: DeviceWorkspace?

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    workspace?.terminate(sender) ?? .terminateNow
  }
}

@main
struct DevicesApp: App {
  @NSApplicationDelegateAdaptor(DevicesDelegate.self) private var delegate
  @State private var workspace = DeviceWorkspace()
  @Environment(\.openWindow) private var openWindow

  var body: some Scene {
    Window("FUTO Devices", id: "main") {
      DeviceWindow(workspace: workspace)
        .frame(minWidth: 820, minHeight: 600)
        .tint(.orange)
        .onAppear {
          delegate.workspace = workspace
        }
    }
    .defaultSize(width: 1000, height: 730)
    .commands {
      CommandGroup(replacing: .newItem) {
        Button("Import Finder Backup…") { workspace.importBackup() }.keyboardShortcut("i").disabled(workspace.busy)
        Button("Refresh Devices") { workspace.refresh() }.keyboardShortcut("r").disabled(workspace.busy)
      }
      CommandGroup(replacing: .appSettings) {
        Button("Settings…") { show(.settings) }.keyboardShortcut(",")
      }
    }
    MenuBarExtra("FUTO Devices", systemImage: workspace.busy ? "arrow.triangle.2.circlepath" : "ipad.and.iphone") {
      Text(workspace.status)
      Divider()
      Button("Open FUTO Devices") { show(.devices) }
      Button("Backups") { show(.copies) }
      Button("Settings…") { show(.settings) }
      if workspace.busy { Button("Cancel Task") { workspace.cancel() } }
      Divider()
      Button("Quit FUTO Devices") { NSApp.terminate(nil) }.disabled(workspace.busy)
    }
  }

  func show(_ page: DevicePage) {
    workspace.select(page)
    openWindow(id: "main")
    NSApp.activate(ignoringOtherApps: true)
  }
}
