import Foundation

public struct BackupRetry: Codable, Equatable, Sendable {
  public let attempt: Int
  public let at: Date
  public let deadline: Date
  let repository: String
  let schedule: Schedule

  public static func after(_ run: RunRecord, config: AppConfig, calendar: Calendar) -> Self? {
    let minutes = [2, 5, 10, 15, 20]
    guard run.status == .failed, let message = run.message, let repository = config.repositoryId,
      let failure = ConnectionFailure(message: message), failure != .insecure
    else { return nil }
    let previous = config.retry(at: run.startedAt)
    let attempt = previous?.attempt ?? 0
    guard attempt < minutes.count,
      let deadline = previous?.deadline
        ?? config.schedule.nextRun(after: run.startedAt, now: run.startedAt, calendar: calendar)
    else { return nil }
    let at = run.finishedAt.addingTimeInterval(Double(minutes[attempt] * 60))
    guard at < deadline else { return nil }
    return Self(attempt: attempt + 1, at: at, deadline: deadline, repository: repository, schedule: config.schedule)
  }
}

extension AppConfig {
  public func retry(at now: Date) -> BackupRetry? {
    guard let retry = pendingRetry, retry.repository == repositoryId, retry.schedule == schedule, now < retry.deadline
    else { return nil }
    return retry
  }

  public func nextBackup(now: Date, calendar: Calendar) -> Date? {
    if let retry = pendingRetry, retry.repository == repositoryId, retry.schedule == schedule {
      return now < retry.deadline ? retry.at : retry.deadline
    }
    return nextRegularBackup ?? schedule.nextRun(after: scheduleReference, now: now, calendar: calendar)
  }
}
