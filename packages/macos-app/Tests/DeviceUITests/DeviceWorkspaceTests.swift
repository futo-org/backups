import Foundation
import Testing

@testable import DeviceUI

@MainActor
struct DeviceWorkspaceTests {
  @Test func companionUsesStandardDefaultsAndHostOpensItsSuite() throws {
    let companion = try #require(DeviceWorkspace.sharedDefaults(bundleID: "org.futo.backups.devices"))
    #expect(companion === UserDefaults.standard)
    let host = try #require(DeviceWorkspace.sharedDefaults(bundleID: "org.futo.backups.mac"))
    #expect(host !== UserDefaults.standard)
    let key = "DeviceWorkspaceTests." + UUID().uuidString
    defer { host.removeObject(forKey: key) }
    host.set("shared", forKey: key)
    let suite = try #require(UserDefaults(suiteName: "org.futo.backups.devices"))
    #expect(suite.string(forKey: key) == "shared")
  }
}
