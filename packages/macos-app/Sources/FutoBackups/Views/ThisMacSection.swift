import AppKit
import BackupsCore
import SwiftUI

enum BackupDeletionState: Equatable {
  case idle
  case starting
  case deletingFromStorage
  case confirmingInBrowser(URL)
  case removingThisMac
  case macStillLinked(otherRepositories: [RemoteRepository], detail: String?)
  case failed(String)
  case deleted

  init(error: any Error, server: String) {
    switch error {
    case BackupDeletionError.timedOut:
      self = .failed("You did not approve the deletion in your browser within 15 minutes. FUTO Cloud deleted nothing.")
    case BackupDeletionError.noConnection:
      self = .failed(
        "This Mac is not linked to its own connection on FUTO Cloud, so you cannot delete its backup here.")
    case BackupDeletionError.connectionNotDeleted(let detail):
      self = .macStillLinked(otherRepositories: [], detail: detail)
    case BackupDeletionError.connectionUnreachable(let failure):
      self = .macStillLinked(otherRepositories: [], detail: failure.message(server: server))
    case YuccaError.unauthorized:
      self = .failed("Your session expired. FUTO Cloud deleted nothing. Sign in, then try again.")
    default:
      self = ErrorMessage.text(for: error, server: server).map(Self.failed) ?? .idle
    }
  }

  var isRunning: Bool {
    switch self {
    case .starting, .deletingFromStorage, .confirmingInBrowser, .removingThisMac: true
    default: false
    }
  }
}

private enum ThisMacSheet: Identifiable {
  case reset
  case deleteBackup(Destination)

  var id: String {
    switch self {
    case .reset: "reset"
    case .deleteBackup(let destination): "delete-\(destination.rawValue)"
    }
  }
}

enum StoredBackups {
  case futo
  case s3
  case both

  @MainActor
  init(model: AppModel) {
    let destinations = model.activeDestinations
    switch (destinations.contains(.futo), destinations.contains(.s3)) {
    case (true, true): self = .both
    case (false, true): self = .s3
    default: self = .futo
    }
  }
}

struct ThisMacSection: View {
  @Environment(AppModel.self) private var model
  @State private var sheet: ThisMacSheet?

  var body: some View {
    Section("Remove this Mac") {
      LabeledContent {
        Button("Unlink This Mac") { sheet = .reset }
          .buttonStyle(.bordered)
          .tint(.orange)
      } label: {
        SettingLabel(
          systemName: "arrow.counterclockwise", tint: .orange, title: "Unlink this Mac", detail: unlinkDetail)
      }
      .labeledContentStyle(.centered)
      .padding(.vertical, 4)
      ForEach(deletableDestinations, id: \.self) { destination in
        LabeledContent {
          Button(
            deletableDestinations.count > 1 ? "Delete Backup" : "Delete This Mac's Backup", role: .destructive
          ) { sheet = .deleteBackup(destination) }
          .buttonStyle(.bordered)
          .tint(.red)
        } label: {
          SettingLabel(
            systemName: "trash.fill", tint: .red, title: deleteTitle(destination), detail: deleteDetail(destination))
        }
        .labeledContentStyle(.centered)
        .padding(.vertical, 4)
      }
    }
    .disabled(model.isResetting)
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .reset: ResetThisMacSheet { self.sheet = nil }
      case .deleteBackup(let destination): DeleteBackupSheet(destination: destination) { self.sheet = nil }
      }
    }
  }

  private var deletableDestinations: [Destination] {
    model.activeDestinations.isEmpty ? [.futo] : model.activeDestinations
  }

  private var unlinkDetail: String {
    switch StoredBackups(model: model) {
    case .futo:
      "Remove FUTO Backups' settings, sign-in and recovery key from this Mac. Its backup stays on FUTO Cloud and this Mac stays listed in your account."
    case .s3:
      "Remove FUTO Backups' settings and recovery key from this Mac. Its backup stays in your storage."
    case .both:
      "Remove FUTO Backups' settings, sign-in and recovery key from this Mac. Its backups stay on FUTO Cloud and in your storage, and this Mac stays listed in your account."
    }
  }

  private func deleteTitle(_ destination: Destination) -> String {
    guard deletableDestinations.count > 1 else { return "Delete this Mac's backup" }
    return destination == .futo ? "Delete this Mac's backup on FUTO Cloud" : "Delete this Mac's backup in your storage"
  }

  private func deleteDetail(_ destination: Destination) -> String {
    switch (destination, deletableDestinations.count > 1) {
    case (.futo, false):
      "Permanently delete this Mac's backup and its history from FUTO Cloud, and remove this Mac from your account."
    case (.s3, false):
      "Permanently delete this Mac's backup and its history from your storage."
    case (.futo, true):
      "Permanently delete it and its history, and remove this Mac from your account. Backups to your own S3 storage continue."
    case (.s3, true):
      "Permanently delete it and its history. Backups to FUTO Backups continue."
    }
  }
}

private struct SheetHeader: View {
  let systemName: String
  let tint: Color
  let title: String

  var body: some View {
    VStack(spacing: 10) {
      IconTile(systemName: systemName, tint: tint, size: 44)
      Text(title)
        .font(.system(size: 20, weight: .bold, design: .rounded))
        .multilineTextAlignment(.center)
    }
  }
}

private struct SheetText: View {
  let text: String

  init(_ text: String) {
    self.text = text
  }

  var body: some View {
    Text(text)
      .font(.system(size: 13))
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
  }
}

struct ResetThisMacSheet: View {
  @Environment(AppModel.self) private var model
  let close: () -> Void

  private var resetText: String {
    switch StoredBackups(model: model) {
    case .futo:
      "This removes FUTO Backups' settings, sign-in, recovery key and cache from this Mac. Your backup stays on FUTO Cloud and this Mac stays listed in your account. To continue it later, sign in and enter your recovery key."
    case .s3:
      "This removes FUTO Backups' settings, recovery key and cache from this Mac. Your backup stays in your storage. To continue it later, enter your storage settings and your recovery key."
    case .both:
      "This removes FUTO Backups' settings, sign-in, recovery key and cache from this Mac. Your backups stay on FUTO Cloud and in your storage, and this Mac stays listed in your account. To continue them later, sign in, enter your storage settings and your recovery key."
    }
  }
  @State private var recoveryKey: String?
  @State private var revealing = false
  @State private var hasRecoveryKey = false
  @State private var resetting = false

  var body: some View {
    VStack(spacing: 18) {
      SheetHeader(systemName: "arrow.counterclockwise", tint: .orange, title: "Unlink this Mac?")
      SheetText(resetText)
      if let recoveryKey {
        RecoveryKeyCard(key: recoveryKey)
        RecoveryKeyActions(key: recoveryKey)
      } else {
        Button("Show Recovery Key") {
          revealing = true
          Task {
            recoveryKey = await model.revealRecoveryKey()
            revealing = false
          }
        }
        .buttonStyle(.bordered)
        .disabled(revealing)
      }
      Toggle(isOn: $hasRecoveryKey) {
        Text("I have my recovery key. Without it, I cannot restore this Mac's backup.")
          .font(.system(size: 13, weight: .medium))
          .fixedSize(horizontal: false, vertical: true)
      }
      .toggleStyle(.checkbox)
      .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 12) {
        Button("Cancel", action: close)
          .buttonStyle(.bordered)
          .keyboardShortcut(.cancelAction)
        Spacer()
        if resetting {
          ProgressView()
            .controlSize(.small)
        }
        Button("Unlink This Mac", role: .destructive) {
          resetting = true
          Task {
            await model.resetThisMac()
            resetting = false
            close()
          }
        }
        .buttonStyle(.bordered)
        .tint(.red)
        .disabled(!hasRecoveryKey || resetting)
      }
    }
    .disabled(resetting)
    .padding(28)
    .frame(width: 480)
    .interactiveDismissDisabled(resetting)
  }
}

struct DeleteBackupSheet: View {
  @Environment(AppModel.self) private var model
  let destination: Destination
  let close: () -> Void
  @State private var understood = false

  private var otherDestination: Destination? {
    model.activeDestinations.first { $0 != destination }
  }

  private var keepsOtherBackup: Bool {
    model.config.keepsBackup(besides: destination)
  }

  var body: some View {
    VStack(spacing: 18) {
      switch model.backupDeletion {
      case .idle:
        confirmation
      case .starting:
        progress("Opening your browser")
      case .deletingFromStorage:
        progress("Deleting the backup")
      case .confirmingInBrowser(let url):
        waiting(url)
      case .removingThisMac:
        progress("Removing this Mac from your account")
      case .macStillLinked(let otherRepositories, let detail):
        stillLinked(otherRepositories, detail: detail)
      case .failed(let message):
        failed(message)
      case .deleted:
        EmptyView()
      }
    }
    .padding(28)
    .frame(width: 480)
    .interactiveDismissDisabled(model.backupDeletion.isRunning || model.isResetting)
    .onDisappear { model.dismissBackupDeletion() }
    .task(id: model.backupDeletion == .deleted) {
      if model.backupDeletion == .deleted { dismiss() }
    }
  }

  @ViewBuilder
  private var confirmation: some View {
    if destination == .s3 {
      storageConfirmation
    } else {
      futoConfirmation
    }
  }

  private var storageConfirmation: some View {
    Group {
      SheetHeader(systemName: "trash.fill", tint: .red, title: "Delete this Mac's backup?")
      SheetText(
        "FUTO Backups will permanently delete the backup that \(model.config.host) uses from \(model.config.displayName(for: .s3)), and all its history. You cannot undo this. "
          + (otherDestination != nil
            ? "Then FUTO Backups stops backing up to your storage. Backups to FUTO Backups continue."
            : keepsOtherBackup
              ? "Then FUTO Backups stops backing up to your storage. The recovery key stays on this Mac for your other backup."
              : "Then FUTO Backups clears this Mac's settings, recovery key and cache.")
      )
      Toggle(isOn: $understood) {
        Text("I understand that FUTO Backups will permanently delete this Mac's backup history.")
          .font(.system(size: 13, weight: .medium))
          .fixedSize(horizontal: false, vertical: true)
      }
      .toggleStyle(.checkbox)
      .frame(maxWidth: .infinity, alignment: .leading)
      confirmationButtons
    }
  }

  private var confirmationButtons: some View {
    HStack(spacing: 12) {
      Button("Cancel", action: dismiss)
        .buttonStyle(.bordered)
        .keyboardShortcut(.cancelAction)
      Spacer()
      Button("Delete Backup", role: .destructive) { model.startBackupDeletion(destination) }
        .buttonStyle(.bordered)
        .tint(.red)
        .disabled(!understood)
    }
  }

  private var futoConfirmation: some View {
    Group {
      SheetHeader(systemName: "trash.fill", tint: .red, title: "Delete this Mac's backup?")
      SheetText(
        "FUTO Cloud will permanently delete the backup that \(model.config.host) uses, and all its history. You cannot undo this. The backups of your other Macs do not change. "
          + (otherDestination != nil
            ? "Then FUTO Backups removes this Mac from your account and signs out. Backups to your own S3 storage continue."
            : keepsOtherBackup
              ? "Then FUTO Backups removes this Mac from your account and signs out. The recovery key stays on this Mac for your other backup."
              : "Then FUTO Backups removes this Mac from your account and clears its settings, sign-in, recovery key and cache.")
      )
      SheetText("Your browser opens. Sign in again, then click Permanently Delete.")
      Toggle(isOn: $understood) {
        Text("I understand that FUTO Cloud will permanently delete this Mac's backup history.")
          .font(.system(size: 13, weight: .medium))
          .fixedSize(horizontal: false, vertical: true)
      }
      .toggleStyle(.checkbox)
      .frame(maxWidth: .infinity, alignment: .leading)
      confirmationButtons
    }
  }

  private func progress(_ title: String) -> some View {
    VStack(spacing: 14) {
      ProgressView()
      Text(title)
        .font(.system(size: 13, weight: .medium))
    }
    .padding(.vertical, 24)
  }

  private func waiting(_ url: URL) -> some View {
    Group {
      SheetHeader(systemName: "safari", tint: Brand.accent, title: "Confirm the deletion in your browser")
      SheetText(
        "Sign in again, then click Permanently Delete. This window updates after FUTO Cloud deletes the backup.")
      ProgressView()
        .controlSize(.small)
      HStack(spacing: 12) {
        Button("Cancel") {
          model.cancelBackupDeletion()
          close()
        }
        .buttonStyle(.bordered)
        .keyboardShortcut(.cancelAction)
        Spacer()
        Button("Open Browser Again") { NSWorkspace.shared.open(url) }
          .buttonStyle(.bordered)
      }
    }
  }

  private func stillLinked(_ repositories: [RemoteRepository], detail: String?) -> some View {
    Group {
      SheetHeader(systemName: "exclamationmark.triangle.fill", tint: .orange, title: "Backup deleted")
      if repositories.isEmpty {
        SheetText(
          "FUTO Cloud deleted this Mac's backup, but FUTO Backups could not remove this Mac from your account. Try again, or clear this Mac's local data anyway. This Mac then stays listed in your account."
        )
      } else {
        SheetText(
          "FUTO Cloud deleted this Mac's backup. This Mac is still linked to other backups, so FUTO Backups did not remove it from your account:"
        )
        VStack(alignment: .leading, spacing: 6) {
          ForEach(repositories) { repository in
            Label(repository.name, systemImage: "externaldrive")
              .font(.system(size: 13, weight: .medium))
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(CardBackground())
        SheetText(
          "Delete them from the FUTO Backups website, or clear this Mac's local data now and leave them listed.")
      }
      if let detail {
        Text(detail)
          .font(.caption)
          .foregroundStyle(.secondary)
          .textSelection(.enabled)
          .lineLimit(3)
      }
      HStack(spacing: 12) {
        Button("Close", action: dismiss)
          .buttonStyle(.bordered)
          .keyboardShortcut(.cancelAction)
        Spacer()
        if repositories.isEmpty {
          Button("Try Again") { model.startBackupDeletion(destination) }
            .buttonStyle(.bordered)
        }
        Button("Clear Local Data Anyway", role: .destructive) {
          Task { await model.resetAfterBackupDeletion() }
        }
        .buttonStyle(.bordered)
        .tint(.red)
        .disabled(model.isResetting)
      }
    }
  }

  private func failed(_ message: String) -> some View {
    Group {
      SheetHeader(systemName: "exclamationmark.triangle.fill", tint: .orange, title: "Could not delete the backup")
      SheetText(message)
      HStack(spacing: 12) {
        Button("Close", action: dismiss)
          .buttonStyle(.bordered)
          .keyboardShortcut(.cancelAction)
        Spacer()
        Button("Try Again") { model.startBackupDeletion(destination) }
          .buttonStyle(.bordered)
      }
    }
  }

  private func dismiss() {
    model.dismissBackupDeletion()
    close()
  }
}
