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

struct S3StorageForm: View {
  @Environment(AppModel.self) private var model
  let cancelTitle: String
  let confirmTitle: String
  let cancel: () -> Void
  let saved: () -> Void
  @State private var draft = S3StorageDraft()
  @State private var checkedDraft: S3StorageDraft?
  @State private var error: String?
  @State private var busy = false
  @State private var hasStoredSecret = false

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
        field("Endpoint", text: $draft.endpoint, prompt: "https://s3.example.com")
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

  private func label(_ title: String) -> some View {
    Text(title)
      .font(.system(size: 13))
      .gridColumnAlignment(.trailing)
  }

  private func loadDraft() {
    guard let storage = model.config.s3Storage ?? model.config.previousS3Storage else { return }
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
  @State private var confirmingFuto = false

  var body: some View {
    Section("Storage") {
      LabeledContent {
        HStack(spacing: 8) {
          if model.config.usesS3Storage {
            Button("Change") { editing = true }
              .buttonStyle(.bordered)
            Button("Use FUTO Backups") { confirmingFuto = true }
              .buttonStyle(.bordered)
          } else {
            Button("Use Your Own S3 Storage") { editing = true }
              .buttonStyle(.bordered)
          }
        }
      } label: {
        storageLabel
      }
      .labeledContentStyle(.centered)
      .padding(.vertical, 4)
      Text("Each storage keeps its own backup. Switching does not move or delete anything.")
        .font(.caption)
        .foregroundStyle(.secondary)
    }
    .disabled(model.activity != nil || model.isResetting || model.backupDeletion.isRunning)
    .sheet(isPresented: $editing) {
      S3StorageSheet { editing = false }
    }
    .confirmationDialog("Back up to FUTO Backups?", isPresented: $confirmingFuto) {
      Button("Use FUTO Backups") {
        Task { await model.useFutoStorage() }
      }
    } message: {
      Text("Each storage keeps its own backup. Switching does not move or delete anything.")
    }
  }

  @ViewBuilder
  private var storageLabel: some View {
    if let storage = model.config.s3Storage {
      SettingLabel(
        systemName: "externaldrive.fill", tint: Brand.blue, title: "Your own S3 storage",
        detail: "\(storage.location) · \(storage.hostDisplayName)")
    } else {
      SettingLabel(
        systemName: "icloud.fill", tint: Brand.blue, title: "FUTO Backups", detail: model.config.serverDisplayName)
    }
  }
}
