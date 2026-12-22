import BackupsCore
import Foundation
import Testing

@testable import DeviceUI

private actor OfflineCloud: HTTPTransport {
  private(set) var attempted = false
  func send(_ request: HTTPRequest) async throws -> HTTPResponse {
    attempted = true
    throw URLError(.notConnectedToInternet)
  }
}

@MainActor
struct DeviceModelTests {
  let device = ConnectedDevice(id: "00000000-0000000000000001", name: "Test device", wireless: false)

  @Test func unchangedScheduleDoesNotRunTwice() throws {
    let domain = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: domain))
    defer { defaults.removePersistentDomain(forName: domain) }
    let now = Date()
    let model = DeviceModel(defaults: defaults)
    model.schedules = [DeviceSchedule(device: device, hour: 0, minute: 0, lastAttempt: now, repositoryID: "one")]
    model.saveSchedule(device, hour: 0, minute: 0, repositoryID: "one")
    let saved = try #require(DeviceModel(defaults: defaults).schedules.first)
    #expect(saved.due(at: now, calendar: .current, devices: [device], copies: [], activeRepository: "one") == nil)
    model.saveSchedule(device, hour: 0, minute: 0, repositoryID: "two")
    #expect(model.schedules.first?.lastAttempt == nil)
  }

  @Test func initialCloudCheckFinishesBeforeDiscoveryEvenWhenOffline() async throws {
    let domain = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: domain))
    let root = FileManager.default.temporaryDirectory.appending(path: domain)
    defer {
      defaults.removePersistentDomain(forName: domain)
      try? FileManager.default.removeItem(at: root)
    }
    let offline = OfflineCloud()
    let cloud = DeviceCloud(
      cache: root, home: root.path, transport: offline, managed: true,
      session: InMemorySecretStore([.accessToken: "fixture"]))
    let tools = DeviceTools { _, _ in
      let checked = await offline.attempted
      #expect(checked)
      return Data()
    }
    let model = DeviceModel(defaults: defaults, tools: tools, root: root, appCloud: cloud)
    model.automaticRepositories = ["one"]
    await model.scan()
    #expect(model.account == nil)
    #expect(!model.busy)
    #expect(model.events.first?.result == "Failed")
    #expect(throws: DeviceFailure.self) { try model.automaticDestination(for: device) }
    model.automaticRepositories = []
    #expect(try model.automaticDestination(for: device) == nil)
  }
}
