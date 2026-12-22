import Foundation
import Testing

@testable import BackupsCore

struct DeviceScheduleTests {
  @Test func retriesAfterOfflineLaunchWithoutBlockingLocalBackup() throws {
    let device = DeviceFixture.device
    let calendar = Calendar(identifier: .gregorian)
    let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 10, minute: 30)))
    let local = DeviceSchedule(device: device, hour: 10, minute: 30)
    let cloud = DeviceSchedule(device: device, hour: 10, minute: 30, repositoryID: "cloud")
    var retry = DeviceAccountRetry()
    #expect(retry.shouldRefresh(at: now, signedIn: true, loaded: false, busy: false) == true)
    #expect(!retry.shouldRefresh(at: now.addingTimeInterval(20), signedIn: true, loaded: false, busy: false) == true)
    #expect(cloud.due(at: now, calendar: calendar, devices: [device], copies: []) == nil)
    #expect(local.due(at: now, calendar: calendar, devices: [device], copies: []) == device)
    let later = now.addingTimeInterval(30)
    #expect(!retry.shouldRefresh(at: later, signedIn: true, loaded: false, busy: true) == true)
    #expect(retry.shouldRefresh(at: later, signedIn: true, loaded: false, busy: false) == true)
    #expect(!retry.shouldRefresh(at: later, signedIn: true, loaded: true, busy: false) == true)
    #expect(
      cloud.due(at: later, calendar: calendar, devices: [device], copies: [], activeRepository: "cloud") == device)
  }

  @Test func waitsForDeviceAndAttemptsOncePerDay() throws {
    let device = DeviceFixture.device
    var schedule = DeviceSchedule(device: device, hour: 10, minute: 30)
    let calendar = Calendar(identifier: .gregorian)
    let start = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 10, minute: 30)))
    #expect(schedule.due(at: start.addingTimeInterval(-1), calendar: calendar, devices: [device], copies: []) == nil)
    #expect(schedule.due(at: start, calendar: calendar, devices: [], copies: []) == nil)
    #expect(schedule.due(at: start, calendar: calendar, devices: [device], copies: []) == device)
    schedule.lastAttempt = start
    #expect(schedule.due(at: start.addingTimeInterval(20), calendar: calendar, devices: [device], copies: []) == nil)
    #expect(
      schedule.due(at: start.addingTimeInterval(86400), calendar: calendar, devices: [device], copies: []) == device)
  }
  @Test func streamOnlyRunsWithSelectedRepository() throws {
    let device = DeviceFixture.device
    let calendar = Calendar(identifier: .gregorian)
    let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 10, minute: 30)))
    let schedule = DeviceSchedule(device: device, hour: 10, minute: 30, repositoryID: "selected")
    let saved = try JSONDecoder().decode(DeviceSchedule.self, from: JSONEncoder().encode(schedule))
    for remote in [nil, "other", "selected"] {
      #expect(
        saved.due(at: now, calendar: calendar, devices: [device], copies: [], activeRepository: remote)
          == (remote == "selected" ? device : nil))
    }
    let legacy = try JSONDecoder().decode(
      DeviceSchedule.self, from: Data(#"{"id":"id","name":"phone","hour":9,"minute":30}"#.utf8))
    #expect(legacy.repositoryID == nil)
  }
}
