import Foundation
import Testing

@testable import BackupsCore

private let paris = TimeZone(identifier: "Europe/Paris")!

private func config(schedule: Schedule, conditions: BackupConditions? = nil, folders: [String] = ["/data"]) -> AppConfig
{
  var config = AppConfig.defaults(host: "test-host", home: "/Users/test")
  config.schedule = schedule
  config.conditions = conditions
  config.folders = folders
  return config
}

@Test func reportsTheScheduleInTheGivenTimeZone() {
  let report = config(schedule: .daily(hour: 12, minute: 0)).scheduleReport(timeZone: paris)
  #expect(
    report
      == ScheduleReport(
        schedules: [ScheduleReport.Entry(cron: "0 12 * * *", timezone: "Europe/Paris")], paused: false, graceSeconds: 0)
  )
}

@Test func reportsManualBackupsWithoutSchedules() {
  #expect(config(schedule: .manual).scheduleReport(timeZone: paris).schedules.isEmpty)
}

@Test func addsTheDaysConditionsMayHoldABackupBack() {
  let conditions = BackupConditions(power: true, runAnywayAfterDays: 3)
  #expect(config(schedule: .hourly, conditions: conditions).scheduleReport(timeZone: paris).graceSeconds == 3 * 86_400)
}

@Test func capsTheGraceWhenConditionsWaitIndefinitely() {
  let conditions = BackupConditions(ethernet: true, runAnywayAfterDays: nil)
  #expect(
    config(schedule: .hourly, conditions: conditions).scheduleReport(timeZone: paris).graceSeconds
      == ScheduleReport.maximumGraceSeconds)
}

@Test func ignoresTheRunAnywayDelayWithoutConditions() {
  let conditions = BackupConditions(runAnywayAfterDays: 14)
  #expect(config(schedule: .hourly, conditions: conditions).scheduleReport(timeZone: paris).graceSeconds == 0)
}

@Test func reportsThePausedStateWithoutFolders() {
  #expect(config(schedule: .daily(hour: 12, minute: 0), folders: []).scheduleReport(timeZone: paris).paused)
  #expect(!config(schedule: .daily(hour: 12, minute: 0)).scheduleReport(timeZone: paris).paused)
}

@Test(arguments: [(Int.max, ScheduleReport.maximumGraceSeconds), (-5, 0), (45, ScheduleReport.maximumGraceSeconds)])
func clampsTheRunAnywayDelayBeforeConvertingIt(days: Int, expected: Int) {
  let conditions = BackupConditions(power: true, runAnywayAfterDays: days)
  #expect(config(schedule: .hourly, conditions: conditions).scheduleReport(timeZone: paris).graceSeconds == expected)
}
