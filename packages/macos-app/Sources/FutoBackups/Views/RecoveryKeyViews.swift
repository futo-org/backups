import AppKit
import BackupsCore
import SwiftUI

struct RepositoryChoiceFailure: Equatable {
  var repositoryId: String
  var message: String
}

struct RecoveryKeyOnboarding: View {
  @Environment(AppModel.self) private var model
  @State private var key: String?
  private let choiceFailure: RepositoryChoiceFailure?

  init(choiceFailure: RepositoryChoiceFailure? = nil) {
    self.choiceFailure = choiceFailure
  }

  var body: some View {
    ZStack {
      ScrollView {
        VStack(spacing: 0) {
          if !model.isRecoveringLostKey, !model.isAddingDestination {
            StepIndicator(current: model.recoveryKeyStep == .save ? 1 : 2)
              .padding(.bottom, 30)
          }
          switch model.recoveryKeyStep {
          case .save, nil:
            SaveRecoveryKeyStep(key: key)
          case .confirm:
            ConfirmRecoveryKeyStep()
          case .importKey:
            ImportRecoveryKeyStep()
          case .chooseRepository(let list):
            ChooseRepositoryStep(repositories: list, failure: choiceFailure)
          case .repositoryKey(let repository, let list, let storedKeyFailed):
            RepositoryKeyStep(repository: repository, repositories: list, storedKeyFailed: storedKeyFailed)
              .id(repository.id)
          case .newBackupKey(let list):
            NewBackupKeyStep(repositories: list)
          }
        }
        .frame(maxWidth: 560)
        .padding(.horizontal, 40)
        .padding(.vertical, 48)
        .frame(maxWidth: .infinity)
      }
    }
    .task { key = await model.recoveryKey() }
  }
}

struct OnboardingBackground: View {
  var body: some View {
    RadialGradient(colors: [Brand.accent.opacity(0.2), .clear], center: .top, startRadius: 0, endRadius: 520)
      .ignoresSafeArea()
  }
}

struct StepIndicator: View {
  let current: Int
  var titles = ["Sign in", "Save key", "Confirm"]

  var body: some View {
    HStack(spacing: 10) {
      ForEach(titles.indices, id: \.self) { index in
        if index > 0 {
          Capsule()
            .fill(index <= current ? AnyShapeStyle(Brand.gradient) : AnyShapeStyle(Color.primary.opacity(0.12)))
            .frame(width: 36, height: 2)
        }
        HStack(spacing: 6) {
          ZStack {
            Circle()
              .fill(index <= current ? AnyShapeStyle(Brand.gradient) : AnyShapeStyle(Color.primary.opacity(0.1)))
              .frame(width: 20, height: 20)
            if index < current {
              Image(systemName: "checkmark")
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(.white)
            } else {
              Text("\(index + 1)")
                .font(.system(size: 11, weight: .bold, design: .rounded))
                .foregroundStyle(index == current ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
            }
          }
          Text(titles[index])
            .font(.system(size: 12, weight: index == current ? .semibold : .regular))
            .foregroundStyle(index == current ? .primary : .secondary)
        }
      }
    }
  }
}

struct StepTitle: View {
  let systemName: String
  let tint: Color
  let title: String
  var subtitle: String?

  var body: some View {
    VStack(spacing: 10) {
      IconTile(systemName: systemName, tint: tint, size: 52)
        .padding(.bottom, 6)
      Text(title)
        .font(.system(size: 28, weight: .bold, design: .rounded))
      if let subtitle {
        Text(subtitle)
          .font(.system(size: 14))
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

private struct SaveRecoveryKeyStep: View {
  @Environment(AppModel.self) private var model
  let key: String?
  @State private var saved = false
  @State private var loadingBackups = false
  @State private var backupsError: String?

  var body: some View {
    VStack(spacing: 22) {
      StepTitle(
        systemName: "key.fill", tint: .orange, title: "Save your recovery key",
        subtitle:
          "This Mac encrypts your backups with this key. Without it, FUTO cannot restore them. "
          + "If you lose the key, FUTO cannot recover it.")
      if let key {
        VStack(spacing: 10) {
          RecoveryKeyCard(key: key)
          Text("This is one key. It is split across lines only to make it easier to read.")
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
        }
        RecoveryKeyActions(key: key)
      } else {
        ProgressView()
          .frame(height: 160)
      }
      Toggle("I saved my recovery key somewhere safe.", isOn: $saved)
        .toggleStyle(.checkbox)
        .padding(.top, 4)
      Button("Continue") { model.showRecoveryKeyStep(.confirm) }
        .buttonStyle(.borderedProminent)
        .tint(Brand.fill)
        .controlSize(.large)
        .disabled(!saved || key == nil)
        .keyboardShortcut(.defaultAction)
      if model.canImportRecoveryKey {
        if loadingBackups {
          ProgressView()
            .controlSize(.small)
        } else {
          Button("I Already Have a Recovery Key") { showExistingBackups() }
            .buttonStyle(.link)
            .font(.system(size: 12))
        }
        if let backupsError {
          Text(backupsError)
            .copyable(backupsError)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.red)
        }
      }
    }
  }

  private func showExistingBackups() {
    guard !loadingBackups else { return }
    loadingBackups = true
    backupsError = nil
    Task {
      backupsError = await model.showExistingBackups()
      loadingBackups = false
    }
  }
}

private struct ConfirmRecoveryKeyStep: View {
  @Environment(AppModel.self) private var model
  @State private var input = ""
  @State private var mismatch = false
  @State private var checking = false

  var body: some View {
    VStack(spacing: 22) {
      StepTitle(
        systemName: "checkmark.shield.fill", tint: .green, title: "Confirm your recovery key",
        subtitle: "To make sure that your copy is correct, enter the key exactly as you saved it. "
          + "Spaces and capital letters do not matter.")
      KeyField(text: $input, invalid: mismatch) { confirm() }
        .onChange(of: input) { _, _ in mismatch = false }
      if mismatch {
        Label(
          "That key does not match. Compare it with your saved copy, then try again.", systemImage: "xmark.octagon.fill"
        )
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(.red)
      }
      Button("Confirm") { confirm() }
        .buttonStyle(.borderedProminent)
        .tint(Brand.fill)
        .controlSize(.large)
        .disabled(input.isEmpty || checking)
        .keyboardShortcut(.defaultAction)
      Button("View Recovery Key Again") { model.showRecoveryKeyStep(.save) }
        .buttonStyle(.link)
        .font(.system(size: 12))
    }
  }

  private func confirm() {
    checking = true
    Task {
      mismatch = !(await model.confirmRecoveryKey(input))
      checking = false
    }
  }
}

private struct ImportRecoveryKeyStep: View {
  @Environment(AppModel.self) private var model
  @State private var checking = false

  var body: some View {
    VStack(spacing: 22) {
      StepTitle(
        systemName: "key.horizontal.fill", tint: Brand.accent, title: "Enter your recovery key",
        subtitle: "This Mac's recovery key is missing. Enter it to keep backing up.")
      RecoveryKeyEntry(action: "Use This Key", checking: $checking) { await model.importRecoveryKey($0) }
    }
  }
}

struct OldRecoveryKeyView: View {
  @Environment(AppModel.self) private var model
  let destination: Destination
  @State private var checking = false

  var body: some View {
    ScrollView {
      VStack(spacing: 22) {
        StepTitle(
          systemName: "key.horizontal.fill", tint: .orange, title: "Enter the recovery key for this backup",
          subtitle: "This backup still uses the recovery key you had before you changed it.")
        Label(
          "\(destination.title) · \(model.config.displayName(for: destination))",
          systemImage: destination == .s3 ? "externaldrive.fill" : "icloud.fill"
        )
        .font(.system(size: 13, weight: .medium))
        RecoveryKeyEntry(action: "Use This Key", checking: $checking) { await model.enterOldKey($0) }
        Button("Cancel") { model.cancelOldKey() }
          .buttonStyle(.link)
          .font(.system(size: 12))
          .disabled(checking)
      }
      .frame(maxWidth: 560)
      .padding(.horizontal, 40)
      .padding(.vertical, 48)
      .frame(maxWidth: .infinity)
    }
  }
}

struct MissingRecoveryKeyNotice: View {
  @State private var entering = false

  var body: some View {
    Card(padding: 16) {
      HStack(spacing: 12) {
        IconTile(systemName: "key.horizontal.fill", tint: .orange, size: 32)
        VStack(alignment: .leading, spacing: 2) {
          Text("This Mac's recovery key is missing")
            .font(.system(size: 13, weight: .semibold))
          Text("Backups and restores cannot run until you enter it again.")
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 8)
        Button("Enter Recovery Key") { entering = true }
          .buttonStyle(.borderedProminent)
          .tint(Brand.fill)
      }
    }
    .sheet(isPresented: $entering) {
      EnterRecoveryKeySheet()
    }
  }
}

private struct EnterRecoveryKeySheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var checking = false

  var body: some View {
    VStack(spacing: 22) {
      StepTitle(
        systemName: "key.horizontal.fill", tint: Brand.accent, title: "Enter your recovery key",
        subtitle: "This Mac's recovery key is missing. Enter it to keep backing up.")
      RecoveryKeyEntry(action: "Use This Key", checking: $checking) { await model.importRecoveryKey($0) }
      Button("Cancel") { dismiss() }
        .buttonStyle(.link)
        .font(.system(size: 12))
        .disabled(checking)
    }
    .padding(36)
    .frame(width: 560)
    .background(OnboardingBackground())
    .interactiveDismissDisabled(checking)
    .onEscape { if !checking { dismiss() } }
    .onChange(of: model.isMissingRecoveryKey) { _, missing in
      if !missing { dismiss() }
    }
  }
}

private struct NewBackupKeyStep: View {
  @Environment(AppModel.self) private var model
  let repositories: [RemoteRepository]
  @State private var checking = false

  var body: some View {
    VStack(spacing: 22) {
      if repositories.isEmpty {
        StepTitle(
          systemName: "key.horizontal.fill", tint: Brand.accent, title: "Use your existing recovery key",
          subtitle: "Enter the recovery key you saved on another device. This Mac will encrypt its backups with it.")
      } else {
        StepTitle(
          systemName: "plus.circle.fill", tint: Brand.accent, title: "Start a new backup",
          subtitle: "Enter your recovery key. This Mac will encrypt its new backup with it.")
      }
      RecoveryKeyEntry(action: repositories.isEmpty ? "Use This Key" : "Start New Backup", checking: $checking) {
        await model.startNewBackup(withKey: $0)
      }
      Button("Back") {
        model.showRecoveryKeyStep(repositories.isEmpty ? .save : .chooseRepository(repositories))
      }
      .buttonStyle(.link)
      .font(.system(size: 12))
      .disabled(checking)
    }
  }
}

private struct RepositoryKeyStep: View {
  @Environment(AppModel.self) private var model
  let repository: RemoteRepository
  let repositories: [RemoteRepository]
  let storedKeyFailed: Bool
  @State private var checking = false

  var body: some View {
    VStack(spacing: 22) {
      StepTitle(
        systemName: "key.horizontal.fill", tint: Brand.accent, title: "Enter its recovery key",
        subtitle: storedKeyFailed
          ? "The key on this Mac does not open \(repository.name). Enter the one you saved for it."
          : "Enter the recovery key you saved for \(repository.name).")
      RepositoryRow(repository: repository, storedKeyCheck: nil, trailing: nil)
        .padding(6)
        .background(CardBackground())
      RecoveryKeyEntry(action: "Continue This Backup", checking: $checking) {
        await model.enterRepositoryKey($0, for: repository)
      }
      Button("Back") { model.showRecoveryKeyStep(.chooseRepository(repositories)) }
        .buttonStyle(.link)
        .font(.system(size: 12))
        .disabled(checking)
    }
  }
}

private struct RecoveryKeyEntry: View {
  let action: String
  @Binding var checking: Bool
  let submit: (String) async -> String?
  @State private var input = ""
  @State private var errorMessage: String?

  var body: some View {
    VStack(spacing: 22) {
      VStack(spacing: 10) {
        KeyField(text: $input, invalid: errorMessage != nil) { use() }
          .onChange(of: input) { _, _ in errorMessage = nil }
        Text(hint)
          .font(.system(size: 12, weight: .medium))
          .foregroundStyle(errorMessage != nil ? .red : .secondary)
          .copyable(hint)
      }
      if checking {
        ProgressView()
          .controlSize(.small)
      } else {
        Button(action) { use() }
          .buttonStyle(.borderedProminent)
          .tint(Brand.fill)
          .controlSize(.large)
          .disabled(RepositoryKeys.normalizedMasterKey(input) == nil)
          .keyboardShortcut(.defaultAction)
      }
    }
  }

  private var hint: String {
    if let errorMessage { return errorMessage }
    let length = input.filter { $0.isHexDigit }.count
    return RepositoryKeys.normalizedMasterKey(input) != nil
      ? "Looks good." : "A recovery key has 64 characters (0–9 and A–F). \(length) of 64 so far."
  }

  private func use() {
    guard RepositoryKeys.normalizedMasterKey(input) != nil, !checking else { return }
    checking = true
    Task {
      errorMessage = await submit(input)
      checking = false
    }
  }
}

private struct ChooseRepositoryStep: View {
  @Environment(AppModel.self) private var model
  let repositories: [RemoteRepository]
  @State private var verifyingId: String?
  @State private var failedId: String?
  @State private var errorMessage: String?
  @State private var starting = false

  init(repositories: [RemoteRepository], failure: RepositoryChoiceFailure?) {
    self.repositories = repositories
    _failedId = State(initialValue: failure?.repositoryId)
    _errorMessage = State(initialValue: failure?.message)
  }

  var body: some View {
    VStack(spacing: 22) {
      StepTitle(
        systemName: "externaldrive.fill.badge.checkmark", tint: Brand.accent, title: "Continue an existing backup",
        subtitle: model.setupDestination == .s3
          ? "Choose the backup in your own S3 storage to continue." : "Choose the backup for this Mac to continue.")
      VStack(spacing: 0) {
        ForEach(Array(repositories.enumerated()), id: \.element.id) { index, repository in
          if index > 0 {
            Divider()
          }
          Button {
            choose(repository)
          } label: {
            RepositoryRow(
              repository: repository, storedKeyCheck: model.storedKeyChecks[repository.id],
              trailing: verifyingId == repository.id ? .progress : .chevron)
          }
          .buttonStyle(.plain)
          .disabled(verifyingId != nil || starting)
          if failedId == repository.id, let errorMessage {
            Text(errorMessage)
              .copyable(errorMessage)
              .font(.system(size: 12, weight: .medium))
              .foregroundStyle(.red)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 12)
              .padding(.bottom, 10)
          }
        }
      }
      .padding(6)
      .frame(maxWidth: .infinity)
      .background(CardBackground())
      VStack(spacing: 10) {
        Button("Start a New Backup Instead") { startNew() }
          .buttonStyle(.bordered)
          .disabled(verifyingId != nil || starting)
        if failedId == nil, let errorMessage {
          Text(errorMessage)
            .copyable(errorMessage)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.red)
        }
      }
      Group {
        if model.isAddingDestination {
          Button("Cancel") { model.cancelDestinationSetup() }
        } else {
          Button("Back") { model.showRecoveryKeyStep(.save) }
        }
      }
      .buttonStyle(.link)
      .font(.system(size: 12))
      .disabled(verifyingId != nil || starting)
    }
  }

  private func choose(_ repository: RemoteRepository) {
    guard verifyingId == nil, !starting else { return }
    verifyingId = repository.id
    failedId = nil
    errorMessage = nil
    Task {
      let message = await model.chooseRepository(repository, among: repositories)
      verifyingId = nil
      failedId = message == nil ? nil : repository.id
      errorMessage = message
    }
  }

  private func startNew() {
    guard verifyingId == nil, !starting else { return }
    starting = true
    failedId = nil
    errorMessage = nil
    Task {
      errorMessage = await model.startNewBackup(insteadOf: repositories)
      starting = false
    }
  }
}

private struct RepositoryRow: View {
  enum Trailing {
    case chevron
    case progress
  }

  @Environment(AppModel.self) private var model
  let repository: RemoteRepository
  let storedKeyCheck: StoredKeyCheck?
  let trailing: Trailing?

  var body: some View {
    HStack(spacing: 12) {
      IconTile(systemName: "laptopcomputer", tint: Brand.accent, size: 32)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 8) {
          Text(repository.name)
            .font(.system(size: 13, weight: .semibold))
          if repository.name == model.config.host {
            Text("This Mac")
              .font(.system(size: 10, weight: .bold))
              .foregroundStyle(Brand.accent)
              .padding(.horizontal, 6)
              .padding(.vertical, 2)
              .background(Capsule().fill(Brand.accent.opacity(0.14)))
          }
        }
        Text(detail)
          .font(.system(size: 12))
          .foregroundStyle(.secondary)
        if storedKeyCheck == .opens {
          Label("This key is stored locally", systemImage: "key.fill")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(.green)
        }
      }
      Spacer(minLength: 8)
      if storedKeyCheck == .checking && trailing != .progress {
        ProgressView()
          .controlSize(.mini)
      }
      switch trailing {
      case .progress:
        ProgressView()
          .controlSize(.small)
      case .chevron:
        Image(systemName: "chevron.right")
          .foregroundStyle(.secondary)
      case nil:
        EmptyView()
      }
    }
    .contentShape(Rectangle())
    .padding(12)
  }

  private var detail: String {
    let size = Format.bytes(repository.sizeBytes)
    guard let lastBackup = repository.lastBackup, let date = parseDate(lastBackup) else {
      return "\(size) · No backups yet"
    }
    return "\(size) · \(Format.relative(date))"
  }

  private func parseDate(_ value: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: value) {
      return date
    }
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    return plain.date(from: value)
  }
}

struct KeyField: View {
  @Binding var text: String
  let invalid: Bool
  let submit: () -> Void

  var body: some View {
    TextField("Recovery key", text: $text, prompt: Text("0000 0000 0000 0000 …"), axis: .vertical)
      .textFieldStyle(.plain)
      .font(.system(size: 16, weight: .medium, design: .monospaced))
      .lineLimit(2...4)
      .autocorrectionDisabled()
      .onSubmit(submit)
      .padding(14)
      .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(Color.primary.opacity(0.05))
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .strokeBorder(invalid ? Color.red : Brand.accent.opacity(0.4), lineWidth: invalid ? 1.5 : 1)))
  }
}

struct RecoveryKeyCard: View {
  let key: String

  var body: some View {
    VStack(spacing: 6) {
      ForEach(RepositoryKeys.displayLines(key), id: \.self) { line in
        Text(line)
          .font(.system(size: 19, weight: .semibold, design: .monospaced))
          .tracking(1.5)
      }
    }
    .textSelection(.enabled)
    .padding(.vertical, 22)
    .frame(maxWidth: .infinity)
    .background(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .fill(Brand.accent.opacity(0.1))
        .overlay(
          RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(Brand.accent.opacity(0.3), lineWidth: 1)))
  }
}

struct RecoveryKeyActions: View {
  let key: String
  @State private var copied = false
  @State private var savedFile = false

  var body: some View {
    HStack(spacing: 10) {
      Button {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(singleLine, forType: .string)
        copied = true
      } label: {
        Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
      }
      Button {
        saveToFile()
      } label: {
        Label(savedFile ? "Saved" : "Save to File", systemImage: savedFile ? "checkmark" : "square.and.arrow.down")
      }
      Button {
        printKey()
      } label: {
        Label("Print", systemImage: "printer")
      }
    }
    .buttonStyle(.bordered)
  }

  private var singleLine: String {
    RepositoryKeys.displayLines(key).joined(separator: " ")
  }

  private var document: String {
    "FUTO Backups recovery key\n\n" + singleLine
      + "\n\nKeep it somewhere safe: you need it to restore your backups.\n"
  }

  private func saveToFile() {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = "FUTO Backups Recovery Key.txt"
    panel.allowedContentTypes = [.plainText]
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try document.write(to: url, atomically: true, encoding: .utf8)
      savedFile = true
    } catch {
      NSAlert(error: error).runModal()
    }
  }

  private func printKey() {
    let view = NSTextView(frame: NSRect(x: 0, y: 0, width: 468, height: 240))
    view.string = document
    view.font = .monospacedSystemFont(ofSize: 14, weight: .regular)
    NSPrintOperation(view: view).run()
  }
}
