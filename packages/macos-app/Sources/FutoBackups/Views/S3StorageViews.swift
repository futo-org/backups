import BackupsCore
import SwiftUI

struct S3StorageIntro: View {
  var body: some View {
    VStack(spacing: 6) {
      Text("Your own S3 storage")
        .font(.system(size: 17, weight: .semibold))
      Text("Back up to any S3-compatible bucket, such as Backblaze B2, Cloudflare R2 or MinIO.")
        .font(.system(size: 12))
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

struct S3StorageFormSeed: Equatable {
  var draft: S3StorageDraft?
  var checked = false
  var error: String?
}

struct S3StorageForm: View {
  @Environment(AppModel.self) private var model
  let cancelTitle: String
  let confirmTitle: String
  let cancel: () -> Void
  let saved: () -> Void
  private let seeded: Bool
  @State private var draft: S3StorageDraft
  @State private var checkedDraft: S3StorageDraft?
  @State private var error: String?
  @State private var busy = false
  @State private var hasStoredSecret = false

  init(
    cancelTitle: String, confirmTitle: String, seed: S3StorageFormSeed = S3StorageFormSeed(),
    cancel: @escaping () -> Void, saved: @escaping () -> Void
  ) {
    self.cancelTitle = cancelTitle
    self.confirmTitle = confirmTitle
    self.cancel = cancel
    self.saved = saved
    seeded = seed.draft != nil
    let draft = seed.draft ?? S3StorageDraft()
    _draft = State(initialValue: draft)
    _checkedDraft = State(initialValue: seed.checked ? draft : nil)
    _error = State(initialValue: seed.error)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
        field("Endpoint", text: $draft.endpoint, prompt: "https://s3.example.com")
        if draft.usesPlainHttp {
          GridRow {
            emptyCell
            Label {
              Text(
                "This address is not encrypted. Your backups stay encrypted, but anyone on the network can see and block the traffic."
              )
              .fixedSize(horizontal: false, vertical: true)
            } icon: {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            }
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
          }
        }
        field("Region", text: $draft.region, prompt: S3Storage.defaultRegion)
        field("Bucket", text: $draft.bucket, prompt: "")
        field("Folder", text: $draft.prefix, prompt: "Optional")
        field("Access key ID", text: $draft.accessKeyId, prompt: "")
        GridRow {
          label("Secret access key")
          SecureField(
            "Secret access key", text: $draft.secretAccessKey, prompt: Text(hasStoredSecret ? "Unchanged" : "")
          )
          .textFieldStyle(.roundedBorder)
          .labelsHidden()
        }
        if !draft.usesPlainHttp {
          GridRow {
            emptyCell
            VStack(alignment: .leading, spacing: 3) {
              Toggle("Don't verify the certificate", isOn: $draft.insecureTls)
                .toggleStyle(.checkbox)
              Text(
                "Only for storage with a self-signed certificate. Anyone on the network could intercept the connection."
              )
              .font(.system(size: 11))
              .foregroundStyle(.secondary)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.leading, 20)
            }
          }
        }
      }
      status
        .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
      HStack(spacing: 12) {
        Button(cancelTitle, action: cancel)
          .buttonStyle(.bordered)
          .keyboardShortcut(.cancelAction)
        Spacer()
        if isChecked {
          Button(confirmTitle, action: save)
            .buttonStyle(.borderedProminent)
            .tint(Brand.fill)
            .keyboardShortcut(.defaultAction)
        } else {
          Button("Check", action: check)
            .buttonStyle(.borderedProminent)
            .tint(Brand.fill)
            .keyboardShortcut(.defaultAction)
        }
      }
    }
    .disabled(busy)
    .onAppear(perform: loadDraft)
    .task {
      guard model.config.s3Storage ?? model.config.previousS3Storage != nil else { return }
      hasStoredSecret = await model.storedS3Secret() != nil
    }
    .onChange(of: draft) { _, _ in
      checkedDraft = nil
      error = nil
    }
  }

  private var isChecked: Bool { checkedDraft == draft }

  @ViewBuilder
  private var status: some View {
    if busy {
      HStack(spacing: 8) {
        ProgressView()
          .controlSize(.small)
        Text("Checking")
          .font(.system(size: 12))
          .foregroundStyle(.secondary)
      }
    } else if let error {
      Label {
        Text(error)
          .fixedSize(horizontal: false, vertical: true)
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill")
          .foregroundStyle(.orange)
      }
      .font(.system(size: 12))
      .copyable(error)
    } else if isChecked {
      Label("FUTO Backups can reach this bucket.", systemImage: "checkmark.circle.fill")
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(.green)
    }
  }

  private func field(_ title: String, text: Binding<String>, prompt: String) -> some View {
    GridRow {
      label(title)
      TextField(title, text: text, prompt: Text(prompt))
        .textFieldStyle(.roundedBorder)
        .labelsHidden()
        .autocorrectionDisabled()
    }
  }

  private var emptyCell: some View {
    Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
  }

  private func label(_ title: String) -> some View {
    Text(title)
      .font(.system(size: 13))
      .gridColumnAlignment(.trailing)
  }

  private func loadDraft() {
    guard !seeded, let storage = model.config.s3Storage ?? model.config.previousS3Storage else { return }
    draft = S3StorageDraft(storage)
  }

  private func check() {
    let attempt = draft
    busy = true
    Task {
      let failure = await model.checkS3Storage(attempt)
      busy = false
      guard attempt == draft else { return }
      error = failure
      checkedDraft = failure == nil ? attempt : nil
    }
  }

  private func save() {
    busy = true
    Task {
      let failure = await model.useS3Storage(draft)
      busy = false
      if let failure {
        error = failure
        checkedDraft = nil
      } else {
        saved()
      }
    }
  }
}

struct S3StorageSheet: View {
  let close: () -> Void

  var body: some View {
    VStack(spacing: 18) {
      S3StorageIntro()
      S3StorageForm(cancelTitle: "Cancel", confirmTitle: "Save", cancel: close, saved: close)
    }
    .padding(28)
    .frame(width: 500)
  }
}

struct StorageSection: View {
  @Environment(AppModel.self) private var model
  @State private var editing = false
  @State private var signingIn = false
  @State private var stopping: Destination?

  var body: some View {
    Section("Storage") {
      futoRow
      s3Row
      Text("Each place keeps its own backup. Stopping does not delete anything.")
        .font(.caption)
        .foregroundStyle(.secondary)
      if model.activeDestinations.count > 1 {
        BackupOrderPicker()
          .padding(.vertical, 4)
      }
    }
    .disabled(model.activity != nil || model.isResetting || model.backupDeletion.isRunning)
    .sheet(isPresented: $editing) {
      S3StorageSheet { editing = false }
    }
    .sheet(isPresented: $signingIn) {
      FutoSignInSheet { signingIn = false }
    }
    .modifier(StopDestinationDialog(stopping: $stopping))
  }

  private var futoRow: some View {
    LabeledContent {
      HStack(spacing: 8) {
        if !model.hasSession {
          Button("Sign In") {
            model.startLogin()
            signingIn = true
          }
          .buttonStyle(.bordered)
        } else if !model.config.usesFuto {
          Button("Back Up Here") { model.resumeFuto() }
            .buttonStyle(.bordered)
        } else if model.activeDestinations.contains(.futo) {
          Button("Stop Backing Up Here") { stopping = .futo }
            .buttonStyle(.bordered)
        }
      }
    } label: {
      SettingLabel(systemName: "icloud.fill", tint: Brand.accent, title: Destination.futo.title, detail: futoDetail)
    }
    .labeledContentStyle(.centered)
    .padding(.vertical, 4)
  }

  private var s3Row: some View {
    LabeledContent {
      HStack(spacing: 8) {
        if model.config.s3Storage == nil {
          Button("Set Up") { editing = true }
            .buttonStyle(.bordered)
        } else {
          Button("Change") { editing = true }
            .buttonStyle(.bordered)
          Button("Stop Backing Up Here") { stopping = .s3 }
            .buttonStyle(.bordered)
        }
      }
    } label: {
      SettingLabel(systemName: "externaldrive.fill", tint: .teal, title: Destination.s3.title, detail: s3Detail)
    }
    .labeledContentStyle(.centered)
    .padding(.vertical, 4)
  }

  private var futoDetail: String {
    guard model.hasSession else { return "Not signed in" }
    let account = model.account?.email ?? "your FUTO account"
    guard model.config.usesFuto else { return "Signed in as \(account). Not backing up here." }
    guard model.activeDestinations.contains(.futo) else { return "Setting up" }
    return "Signed in as \(account) · \(model.config.serverDisplayName)"
  }

  private var s3Detail: String {
    guard let storage = model.config.s3Storage else { return "Back up to any S3-compatible bucket." }
    guard model.activeDestinations.contains(.s3) else { return "Setting up" }
    return "\(storage.location) · \(storage.hostDisplayName)"
  }

}

struct BackupOrderPicker: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Back up")
      Picker("Back up", selection: Binding(get: { model.config.backupOrder }, set: { model.setBackupOrder($0) })) {
        ForEach(DestinationOrder.allCases, id: \.self) { order in
          Text(order.title).tag(order)
        }
      }
      .pickerStyle(.radioGroup)
      .labelsHidden()
      Text("One after another uses your full upload speed for each.")
        .font(.caption)
        .foregroundStyle(.secondary)
    }
  }
}

struct StopDestinationDialog: ViewModifier {
  @Environment(AppModel.self) private var model
  @Binding var stopping: Destination?

  func body(content: Content) -> some View {
    content
      .confirmationDialog(
        "Stop backing up to \(stopping?.titleInSentence ?? "")?", isPresented: stoppingBinding,
        presenting: stopping
      ) { destination in
        Button("Stop Backing Up Here", role: .destructive) {
          switch destination {
          case .futo: model.stopFuto()
          case .s3: model.stopS3Storage()
          }
        }
      } message: { destination in
        Text(stopMessage(destination))
      }
  }

  private var stoppingBinding: Binding<Bool> {
    Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } })
  }

  private func stopMessage(_ destination: Destination) -> String {
    guard let other = model.activeDestinations.first(where: { $0 != destination }) else {
      return
        "This is the only place this Mac backs up to. No backups will run until you set up storage again. Your backup stays where it is."
    }
    return "Your backup there stays where it is. Backups to \(other.titleInSentence) continue."
  }
}

struct FutoSignInSheet: View {
  @Environment(AppModel.self) private var model
  let close: () -> Void

  var body: some View {
    VStack(spacing: 18) {
      VStack(spacing: 6) {
        Text("Sign in to FUTO Backups")
          .font(.system(size: 17, weight: .semibold))
        Text("This Mac also backs up to FUTO Backups once you approve it in your browser.")
          .font(.system(size: 12))
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
      switch model.login {
      case .failed(let message):
        LoginFailure(message: message)
        HStack {
          Button("Cancel", action: close)
            .keyboardShortcut(.cancelAction)
          Spacer()
          Button("Try Again") { model.startLogin() }
            .buttonStyle(.borderedProminent)
            .tint(Brand.fill)
        }
      case .idle:
        ProgressView()
          .controlSize(.small)
      case .waiting, .finishing:
        LoginProgress()
      }
    }
    .padding(28)
    .frame(width: 460)
    .onChange(of: model.login) { _, login in
      if login == .idle { close() }
    }
  }
}
