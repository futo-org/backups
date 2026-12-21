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
  var detail: String?
  var symbol: String
  var tint: Color
  var progress: Double?
  var busy = false
  var action: Action
  var menuBarBadge: MenuBarBadge

  @MainActor
  init(model: AppModel, progress: BackupProgress?, restore: RestoreStep? = nil) {
    if model.isCancelling, model.activity != nil {
      self.init(
        title: "Canceling", subtitle: "Stopping safely", symbol: "xmark", tint: Brand.accent, busy: true,
        action: .none, menuBarBadge: .running)
      return
    }
    switch model.activity {
    case .backingUp where (progress?.percentDone ?? 0) >= 0.999:
      self.init(
        title: "Finishing backup", subtitle: "Uploading the last changes", symbol: "arrow.up", tint: Brand.accent,
        busy: true, action: .cancel, menuBarBadge: .running)
      detail = progress?.resumed?.text { Format.bytes($0) }
      return
    case .backingUp:
      self.init(
        title: "Backing up", subtitle: progress.map(Self.transferred) ?? "", symbol: "arrow.up", tint: Brand.accent,
        progress: progress?.percentDone ?? 0, action: .cancel, menuBarBadge: .running)
      detail = progress?.resumed?.text { Format.bytes($0) }
      return
    case .preparing:
      self.init(
        title: "Preparing backup", subtitle: "Looking for changes in your folders", symbol: "magnifyingglass",
        tint: Brand.accent, busy: true, action: .cancel, menuBarBadge: .running)
      return
    case .finishing(let step):
      self.init(
        title: "Finishing backup",
        subtitle: step == .removingDiskSnapshot
          ? "Removing the disk snapshot" : "Looking for files kept only in the cloud",
        symbol: "checkmark", tint: Brand.accent, busy: true, action: .none, menuBarBadge: .running)
      return
    case .pruning:
      self.init(
        title: "Tidying up", subtitle: "Removing old snapshots", symbol: "sparkles",
        tint: Brand.accent, busy: true, action: .none, menuBarBadge: .running)
      return
    case .restoring:
      let fraction = restore?.fraction
      self.init(
        title: restore?.title ?? "Restoring",
        subtitle: restore?.subtitle { Format.bytes($0) } ?? "Bringing your files back", symbol: "arrow.down",
        tint: Brand.accent, progress: fraction, busy: fraction == nil, action: .cancel,
        menuBarBadge: .restoring)
      compactSubtitle = restore?.subtitle(namingPart: false) { Format.bytes($0) }
      return
    case .changingRecoveryKey:
      self.init(
        title: "Changing recovery key", subtitle: "Updating the key for this Mac's backup", symbol: "key.fill",
        tint: Brand.accent, busy: true, action: .none, menuBarBadge: .running)
      return
    case nil:
      break
    }
    if model.config.folders.isEmpty {
      self.init(
        title: "Choose what to back up", subtitle: "Add the folders you want to keep safe.",
        symbol: "folder.badge.plus", tint: Brand.accent, action: .addFolders, menuBarBadge: .idle)
      return
    }
    guard let lastRun = model.config.lastRun else {
      let count = model.config.folders.count
      self.init(
        title: "Ready for your first backup",
        subtitle: "\(count) \(count == 1 ? "folder" : "folders") selected. Everything is encrypted on this Mac.",
        symbol: "icloud.and.arrow.up", tint: Brand.accent, action: .backUp, menuBarBadge: .idle)
      return
    }
    let when = Format.relative(lastRun.finishedAt, inSentence: true)
    switch lastRun.status {
    case .complete:
      let protected = model.snapshots.first.map { "\(Format.bytes($0.totalBytesProcessed)) protected" }
      self.init(
        title: "Your files are protected",
        subtitle: (["Last backup \(when)"] + [protected].compactMap { $0 }).joined(separator: " · "),
        symbol: "checkmark", tint: .green, action: .backUp, menuBarBadge: .idle)
      compactSubtitle = protected ?? "All folders backed up"
      detail = lastRun.resumed?.text { Format.bytes($0) }
    case .warn:
      self.init(
        title: "Backed up with warnings", subtitle: lastRun.message ?? "FUTO Backups could not read some files.",
        symbol: "exclamationmark", tint: .orange, action: .backUp, menuBarBadge: .alert)
      detail = lastRun.resumed?.text { Format.bytes($0) }
    case .failed, .incomplete:
      self.init(
        title: "Last backup failed",
        subtitle: lastRun.message ?? "Make sure that this Mac is connected to the internet, then try again.",
        symbol: "xmark", tint: .red, action: .backUp, menuBarBadge: .alert)
    case .cancelled, .skipped:
      self.init(
        title: "Backup canceled", subtitle: "Stopped \(when).", symbol: "pause",
        tint: .secondary, action: .backUp, menuBarBadge: .idle)
    }
  }

  @MainActor
  private static func transferred(_ progress: BackupProgress) -> String {
    var parts = ["\(Format.bytes(progress.bytesDone)) of \(Format.bytes(progress.totalBytes))"]
    if let seconds = progress.secondsRemaining { parts.append(Format.duration(seconds)) }
    return parts.joined(separator: " · ")
  }

  private init(
    title: String, subtitle: String, symbol: String, tint: Color, progress: Double? = nil, busy: Bool = false,
    action: Action, menuBarBadge: MenuBarBadge
  ) {
    self.title = title
    self.subtitle = subtitle
    self.symbol = symbol
    self.tint = tint
    self.progress = progress
    self.busy = busy
    self.action = action
    self.menuBarBadge = menuBarBadge
  }
}
