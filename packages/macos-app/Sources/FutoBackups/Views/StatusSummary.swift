import BackupsCore
import SwiftUI

struct StatusSummary {
  enum Action {
    case backUp
    case addFolders
    case cancel
    case none
  }

  var title: String
  var subtitle: String
  var compactSubtitle: String?
  var symbol: String
  var tint: Color
  var progress: Double?
  var busy = false
  var action: Action
  var menuBarSymbol: String

  @MainActor
  init(model: AppModel, progress: BackupProgress?, restore: RestoreStep? = nil) {
    if model.isCancelling, model.activity != nil {
      self.init(
        title: "Canceling", subtitle: "Stopping safely", symbol: "xmark", tint: Brand.blue, busy: true,
        action: .none, menuBarSymbol: "arrow.clockwise.icloud")
      return
    }
    switch model.activity {
    case .backingUp where (progress?.percentDone ?? 0) >= 0.999:
      self.init(
        title: "Finishing backup", subtitle: "Uploading the last changes", symbol: "arrow.up", tint: Brand.blue,
        busy: true, action: .cancel, menuBarSymbol: "arrow.clockwise.icloud")
      return
    case .backingUp:
      self.init(
        title: "Backing up", subtitle: progress.map(Self.transferred) ?? "", symbol: "arrow.up", tint: Brand.blue,
        progress: progress?.percentDone ?? 0, action: .cancel, menuBarSymbol: "arrow.clockwise.icloud")
      return
    case .preparing:
      self.init(
        title: "Preparing backup", subtitle: "Looking for changes in your folders", symbol: "magnifyingglass",
        tint: Brand.blue, busy: true, action: .cancel, menuBarSymbol: "arrow.clockwise.icloud")
      return
    case .finishing(let step):
      self.init(
        title: "Finishing backup",
        subtitle: step == .removingDiskSnapshot
          ? "Removing the disk snapshot" : "Looking for files kept only in the cloud",
        symbol: "checkmark", tint: Brand.blue, busy: true, action: .none, menuBarSymbol: "arrow.clockwise.icloud")
      return
    case .pruning:
      self.init(
        title: "Tidying up", subtitle: "Removing old snapshots", symbol: "sparkles",
        tint: Brand.blue, busy: true, action: .none, menuBarSymbol: "arrow.clockwise.icloud")
      return
    case .restoring:
      let fraction = restore?.fraction
      self.init(
        title: restore?.title ?? "Restoring",
        subtitle: restore?.subtitle { Format.bytes($0) } ?? "Bringing your files back", symbol: "arrow.down",
        tint: Brand.blue, progress: fraction, busy: fraction == nil, action: .cancel,
        menuBarSymbol: "arrow.down.circle")
      compactSubtitle = restore?.subtitle(namingPart: false) { Format.bytes($0) }
      return
    case .changingRecoveryKey:
      self.init(
        title: "Changing recovery key", subtitle: "Updating the key for this Mac's backup", symbol: "key.fill",
        tint: Brand.blue, busy: true, action: .none, menuBarSymbol: "arrow.clockwise.icloud")
      return
    case nil:
      break
    }
    if model.config.folders.isEmpty {
      self.init(
        title: "Choose what to back up", subtitle: "Add the folders you want to keep safe.",
        symbol: "folder.badge.plus", tint: Brand.blue, action: .addFolders, menuBarSymbol: "icloud")
      return
    }
    let runs = model.lastRuns
    guard let status = BackupStatus.worst(of: runs.map(\.record.status)),
      let latest = runs.map(\.record.finishedAt).max(),
      let worst = runs.first(where: { $0.record.status == status })
    else {
      let count = model.config.folders.count
      self.init(
        title: "Ready for your first backup",
        subtitle: "\(count) \(count == 1 ? "folder" : "folders") selected. Everything is encrypted on this Mac.",
        symbol: "icloud.and.arrow.up", tint: Brand.blue, action: .backUp, menuBarSymbol: "icloud")
      return
    }
    let when = Format.relative(latest, inSentence: true)
    let lastRun = worst.record
    let othersSucceeded = runs.contains { $0.record.status == .complete || $0.record.status == .warn }
    switch status {
    case .complete:
      let protected = model.primarySnapshots.first.map { "\(Format.bytes($0.totalBytesProcessed)) protected" }
      self.init(
        title: "Your files are protected",
        subtitle: (["Last backup \(when)"] + [protected].compactMap { $0 }).joined(separator: " · "),
        symbol: "checkmark", tint: .green, action: .backUp, menuBarSymbol: "lock.icloud")
      compactSubtitle = protected ?? "All folders backed up"
    case .warn:
      self.init(
        title: "Backed up with warnings", subtitle: lastRun.message ?? "FUTO Backups could not read some files.",
        symbol: "exclamationmark", tint: .orange, action: .backUp, menuBarSymbol: "exclamationmark.icloud")
    case .failed, .incomplete:
      self.init(
        title: othersSucceeded ? "Backup to \(worst.destination.titleInSentence) failed" : "Last backup failed",
        subtitle: lastRun.message ?? "Make sure that this Mac is connected to the internet, then try again.",
        symbol: "xmark", tint: .red, action: .backUp, menuBarSymbol: "exclamationmark.icloud")
    case .cancelled, .skipped:
      self.init(
        title: "Backup canceled", subtitle: "Stopped \(when).", symbol: "pause",
        tint: .secondary, action: .backUp, menuBarSymbol: "icloud")
    }
  }

  @MainActor
  static func destinationResult(_ record: RunRecord?) -> (text: String, symbol: String, tint: Color) {
    guard let record else { return ("Not backed up yet", "circle.dashed", .secondary) }
    let when = Format.relative(record.finishedAt, inSentence: true)
    switch record.status {
    case .complete: return ("Backed up \(when)", "checkmark.circle.fill", .green)
    case .warn: return ("Backed up \(when), with warnings", "exclamationmark.triangle.fill", .orange)
    case .failed, .incomplete: return ("Failed \(when)", "xmark.circle.fill", .red)
    case .cancelled, .skipped: return ("Canceled \(when)", "pause.circle.fill", .secondary)
    }
  }

  @MainActor
  static func destinationsProgress(_ destinations: [DestinationProgress]) -> String? {
    let running = destinations.filter { !$0.isWaiting }
    guard !running.isEmpty else { return nil }
    let percents = running.map { progress in
      "\(progress.destination.title): \(progress.percentDone.formatted(.percent.precision(.fractionLength(0))))"
    }.joined(separator: ", ")
    let next = destinations.filter(\.isWaiting).map { "Then: \($0.destination.title)" }
    return ([percents] + next).joined(separator: " · ")
  }

  @MainActor
  private static func transferred(_ progress: BackupProgress) -> String {
    var parts = ["\(Format.bytes(progress.bytesDone)) of \(Format.bytes(progress.totalBytes))"]
    if let seconds = progress.secondsRemaining { parts.append(Format.duration(seconds)) }
    return parts.joined(separator: " · ")
  }

  private init(
    title: String, subtitle: String, symbol: String, tint: Color, progress: Double? = nil, busy: Bool = false,
    action: Action, menuBarSymbol: String
  ) {
    self.title = title
    self.subtitle = subtitle
    self.symbol = symbol
    self.tint = tint
    self.progress = progress
    self.busy = busy
    self.action = action
    self.menuBarSymbol = menuBarSymbol
  }
}
