import Foundation

public struct ScheduleReport: Codable, Equatable, Sendable {
  public struct Entry: Codable, Equatable, Sendable {
    public var cron: String
    public var timezone: String

    public init(cron: String, timezone: String) {
      self.cron = cron
      self.timezone = timezone
    }
  }

  public var schedules: [Entry]
  public var paused: Bool
  public var graceSeconds: Int

  public init(schedules: [Entry], paused: Bool, graceSeconds: Int) {
    self.schedules = schedules
    self.paused = paused
    self.graceSeconds = graceSeconds
  }

  public static let maximumGraceSeconds = 30 * 86_400
}

extension AppConfig {
  public func scheduleReport(timeZone: TimeZone) -> ScheduleReport {
    ScheduleReport(
      schedules: schedule.cronExpression.map { [ScheduleReport.Entry(cron: $0, timezone: timeZone.identifier)] } ?? [],
      paused: folders.isEmpty,
      graceSeconds: backupConditions.heldBackSeconds)
  }
}

extension BackupConditions {
  var heldBackSeconds: Int {
    guard !required.isEmpty else { return 0 }
    guard let runAnywayAfterDays else { return ScheduleReport.maximumGraceSeconds }
    return min(max(runAnywayAfterDays, 0), ScheduleReport.maximumGraceSeconds / 86_400) * 86_400
  }
}
