import BackupsCore
import Foundation
import Testing

private var calendar: Calendar {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = TimeZone(identifier: "Europe/Paris")!
  return calendar
}

private func date(_ day: Int, hour: Int = 0) -> Date {
  calendar.date(from: DateComponents(year: 2026, month: 11, day: day, hour: hour))!
}

private let dock = USBDevice(vendorId: 0x2188, productId: 0x0610, name: "CalDigit TS4")
private let keyboard = USBDevice(vendorId: 0x05ac, productId: 0x029c, name: "Magic Keyboard")

private let desk = MachineState(
  onPower: true, onEthernet: true, onMeteredConnection: false, hasExternalDisplay: true, usbDevices: [keyboard, dock])
private let couch = MachineState(
  onPower: false, onEthernet: false, onMeteredConnection: true, hasExternalDisplay: false, usbDevices: [])

private func config(
  _ conditions: BackupConditions?, schedule: Schedule = .daily(hour: 12, minute: 0),
  lastRun: Date = date(20, hour: 12), waitingSince: Date? = nil
) -> AppConfig {
  var config = AppConfig.defaults(host: "book-pro", home: "/Users/test")
  config.conditions = conditions
  config.schedule = schedule
  config.scheduleAnchor = lastRun
  config.waitingForConditionsSince = waitingSince
  return config
}

@Test func requiredListsEnabledConditionsInOrder() {
  let conditions = BackupConditions(power: true, ethernet: false, externalDisplay: true, usbDevice: dock)
  #expect(conditions.required == [.power, .externalDisplay, .usbDevice(dock)])
  #expect(BackupConditions.none.required.isEmpty)
}

@Test func unmetListsOnlyMissingConditions() {
  let conditions = BackupConditions(power: true, ethernet: true, externalDisplay: true, usbDevice: dock)
  #expect(conditions.unmet(in: desk).isEmpty)
  #expect(conditions.unmet(in: couch) == [.power, .ethernet, .externalDisplay, .usbDevice(dock)])
  var docked = couch
  docked.onPower = true
  docked.usbDevices = [dock]
  #expect(conditions.unmet(in: docked) == [.ethernet, .externalDisplay])
}

@Test func unmeteredConnectionIsUnmetOnlyOnAMeteredConnection() {
  let conditions = BackupConditions(requiresUnmeteredConnection: true)
  #expect(conditions.required == [.unmeteredConnection])
  #expect(conditions.unmet(in: desk).isEmpty)
  #expect(conditions.unmet(in: couch) == [.unmeteredConnection])
}

@Test func conditionsSavedBeforeTheMeteredOptionDoNotRequireAnUnmeteredConnection() throws {
  let json = #"{"power":true,"ethernet":false,"externalDisplay":false,"runAnywayAfterDays":3}"#
  let decoded = try JSONDecoder().decode(BackupConditions.self, from: Data(json.utf8))
  #expect(!decoded.requiresUnmeteredConnection)
  #expect(decoded.required == [.power])
}

@Test func modelCodeIsHexVendorAndProduct() {
  #expect(dock.modelCode == "2188:0610")
}

@Test func usbDeviceMatchesByModelNotName() {
  let renamed = USBDevice(vendorId: dock.vendorId, productId: dock.productId, name: "TS4 Hub")
  let other = USBDevice(vendorId: dock.vendorId, productId: 0x0611, name: dock.name)
  let conditions = BackupConditions(usbDevice: dock)
  var machine = couch
  machine.usbDevices = [renamed]
  #expect(conditions.unmet(in: machine).isEmpty)
  machine.usbDevices = [other]
  #expect(conditions.unmet(in: machine) == [.usbDevice(dock)])
}

@Test(
  "waitingText",
  arguments: [
    ([BackupCondition](), ""),
    ([BackupCondition.power], "Waiting for power"),
    ([.power, .ethernet], "Waiting for power and Ethernet"),
    ([.ethernet, .externalDisplay, .usbDevice(dock)], "Waiting for Ethernet, an external display and CalDigit TS4"),
    ([.unmeteredConnection], "Waiting for an unmetered connection"),
  ])
func waitingText(conditions: [BackupCondition], expected: String) {
  #expect(BackupCondition.waitingText(conditions) == expected)
}

@Test func notDueBeforeTheScheduledTime() {
  let decision = config(BackupConditions(power: true)).scheduledRunDecision(
    now: date(21, hour: 11), calendar: calendar, machine: { couch })
  #expect(decision == .notDue)
}

@Test func runsWithoutConditionsWithoutProbingTheMachine() {
  var probed = false
  let decision = config(nil).scheduledRunDecision(now: date(21, hour: 12), calendar: calendar) {
    probed = true
    return couch
  }
  #expect(decision == .run)
  #expect(!probed)
}

@Test func runsWhenAllConditionsAreMet() {
  let decision = config(BackupConditions(power: true, ethernet: true)).scheduledRunDecision(
    now: date(21, hour: 12), calendar: calendar, machine: { desk })
  #expect(decision == .run)
}

@Test func waitsWhileAConditionIsUnmet() {
  var onBattery = desk
  onBattery.onPower = false
  let decision = config(BackupConditions(power: true, ethernet: true)).scheduledRunDecision(
    now: date(22, hour: 9), calendar: calendar, machine: { onBattery })
  #expect(decision == .wait(unmet: [.power]))
}

@Test func runsAnywayOnceItHasWaitedLongEnough() {
  let conditions = BackupConditions(power: true, ethernet: true, runAnywayAfterDays: 3)
  let waiting = config(conditions, waitingSince: date(21, hour: 12))
  let stillWaiting = waiting.scheduledRunDecision(now: date(24, hour: 11), calendar: calendar, machine: { couch })
  #expect(stillWaiting == .wait(unmet: [.power, .ethernet]))
  let overdue = waiting.scheduledRunDecision(now: date(24, hour: 12), calendar: calendar, machine: { couch })
  #expect(overdue == .runAnyway(unmet: [.power, .ethernet]))
}

@Test(
  "the first due check waits even when the last backup is older than the deadline",
  arguments: [
    (Schedule.weekly(weekday: 7, hour: 12, minute: 0), date(14, hour: 12), date(21, hour: 12), 3),
    (Schedule.daily(hour: 12, minute: 0), date(20, hour: 12), date(21, hour: 12), 1),
    (Schedule.hourly, date(10, hour: 12), date(21, hour: 12), 1),
  ])
func firstDueCheckWaits(schedule: Schedule, lastRun: Date, now: Date, days: Int) {
  let conditions = BackupConditions(ethernet: true, runAnywayAfterDays: days)
  let decision = config(conditions, schedule: schedule, lastRun: lastRun).scheduledRunDecision(
    now: now, calendar: calendar, machine: { couch })
  #expect(decision == .wait(unmet: [.ethernet]))
}

@Test func neverRunsAnywayWithoutADeadline() {
  let conditions = BackupConditions(ethernet: true, runAnywayAfterDays: nil)
  let decision = config(conditions, waitingSince: date(21, hour: 12)).scheduledRunDecision(
    now: date(30, hour: 12), calendar: calendar, machine: { couch })
  #expect(decision == .wait(unmet: [.ethernet]))
}

@Test func newConditionsRunAnywayAfterThreeDays() {
  #expect(BackupConditions().runAnywayAfterDays == 3)
}

@Test func configDefaultsToKeepingAwakeWithoutConditions() throws {
  let json =
    #"{"serverURL":"https://meta.futo.cloud","folders":[],"excludes":[],"schedule":{"kind":"manual"},"throttle":{"bytesPerSec":0,"quietHours":""},"host":"book-pro"}"#
  let decoded = try JSONDecoder().decode(AppConfig.self, from: Data(json.utf8))
  #expect(decoded.keepsAwake)
  #expect(decoded.backupConditions == .none)
}

@Test func conditionsRoundTrip() throws {
  var original = config(BackupConditions(power: true, usbDevice: dock, runAnywayAfterDays: nil))
  original.keepAwake = false
  original.waitingForConditionsSince = date(21, hour: 12)
  let decoded = try JSONDecoder().decode(AppConfig.self, from: JSONEncoder().encode(original))
  #expect(decoded.conditions == original.conditions)
  #expect(decoded.keepsAwake == false)
  #expect(decoded.waitingForConditionsSince == original.waitingForConditionsSince)
}

@Test func retrySurvivesRestartAndYieldsToScheduleAndConditions() throws {
  var config = AppConfig.defaults(host: "test", home: "/home")
  config.repositoryId = "repo"
  config.schedule = .hourly
  let now = date(1)
  var run = RunRecord(
    startedAt: now, finishedAt: now, status: .failed, message: ConnectionFailure.unreachable.message(server: "test"))
  config.pendingRetry = BackupRetry.after(run, config: config, calendar: calendar)
  config.lastRun = run
  config = try JSONDecoder().decode(AppConfig.self, from: JSONEncoder().encode(config))
  #expect(config.nextBackup(now: now, calendar: calendar) == now.addingTimeInterval(120))
  #expect(config.scheduledRunDecision(now: now, calendar: calendar, machine: { desk }) == .notDue)
  #expect(config.scheduledRunDecision(now: now.addingTimeInterval(120), calendar: calendar, machine: { desk }) == .run)
  config.conditions = BackupConditions(power: true)
  #expect(
    config.scheduledRunDecision(now: now.addingTimeInterval(120), calendar: calendar, machine: { couch })
      == .wait(unmet: [.power]))
  #expect(config.retry(at: now.addingTimeInterval(3600)) == nil)
  run.message = "Permission denied"
  #expect(BackupRetry.after(run, config: config, calendar: calendar) == nil)
  run.message = ConnectionFailure.offline.message(server: "test")
  run.status = .cancelled
  #expect(BackupRetry.after(run, config: config, calendar: calendar) == nil)
  config.schedule = .manual
  #expect(config.nextBackup(now: now, calendar: calendar) == nil)
}
