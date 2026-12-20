import Foundation

public struct ResumedFiles: Equatable, Sendable {
  public var count: Int
  public var bytes: Int64

  init?(count: Int?, bytes: Int64?) {
    guard let count, count > 0 else { return nil }
    self.count = count
    self.bytes = bytes ?? 0
  }

  public func text(locale: Locale = .current, formatBytes: (Int64) -> String) -> String {
    let files = count == 1 ? "1 file" : "\(count.formatted(.number.locale(locale))) files"
    return "\(files) (\(formatBytes(bytes))) resumed from the interrupted backup"
  }
}

extension BackupProgress {
  public var resumed: ResumedFiles? {
    ResumedFiles(count: filesResumed, bytes: bytesResumed)
  }
}

extension BackupSummary {
  public var resumed: ResumedFiles? {
    ResumedFiles(count: filesResumed, bytes: bytesResumed)
  }
}

extension RunRecord {
  public var resumed: ResumedFiles? {
    ResumedFiles(count: filesResumed, bytes: bytesResumed)
  }

  public func resumed(forSnapshot snapshotId: String) -> ResumedFiles? {
    self.snapshotId == snapshotId ? resumed : nil
  }
}
