import BackupsCore
import SwiftUI

struct CloudView: View {
  @Bindable var model: DeviceModel
  @State private var consent = false
  @State private var presenting: KeyAction?
  var body: some View {
    Intro(
      "FUTO Cloud",
      "Keep encrypted recovery points off this Mac. Cloud uploads are optional. You’ll need both your FUTO recovery key and the Apple backup password to restore."
    )
    if let account = model.account {
      Panel {
        HStack {
          Label(account.user.email, systemImage: "person.crop.circle")
          Spacer()
          if model.cloud.managed {
            Text("Signed in through FUTO Backups").foregroundStyle(.secondary)
          } else {
            Button("Sign Out") { model.signOut() }
          }
        }
        Divider()
        ForEach(model.knownDevices) { device in
          let matches = account.matches(for: device.id)
          if matches.isEmpty {
            Button("Create repository for \(device.name) · \(device.id.suffix(4))…") { presenting = .create(device) }
          } else if matches.count > 1 {
            Text("Multiple repositories found for \(device.name). New backups are paused.").foregroundStyle(.secondary)
          }
        }
        ForEach(account.repositories) { repo in
          HStack {
            let device = model.knownDevices.first { account.destination(for: $0.id)?.id == repo.id }
            Text(device.map { "\($0.name) · \($0.id.suffix(4))" } ?? repo.name).font(.headline)
            Spacer()
            if model.repository?.id == repo.id {
              Label("Viewing", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
              Button("Show Key…") { presenting = .show(repo) }
            } else {
              if let device, !model.unlocked.contains(repo.id), repo.lastBackup == nil, (repo.sizeBytes ?? 0) == 0 {
                Button("Finish Setup…") { presenting = .finish(device) }
              }
              Button("Open…") {
                if model.unlocked.contains(repo.id) {
                  model.open(repo, key: nil)
                } else {
                  presenting = .unlock(repo)
                }
              }
            }
          }
        }
        if model.knownDevices.isEmpty && account.repositories.isEmpty {
          Text("Connect a device or import a Finder backup to create its repository.")
        }
      }.disabled(model.busy)
      if let repo = model.repository {
        if let device = model.knownDevices.first(where: { account.destination(for: $0.id)?.id == repo.id }) {
          Panel {
            Toggle("Also upload new local backups of \(device.name) automatically", isOn: $model.autoUpload)
            Text("Finder imports stay local until you choose Upload.").foregroundStyle(.secondary)
          }.disabled(model.busy)
        }
        Text("Cloud snapshots").font(.title3.bold())
        if model.snapshots.isEmpty {
          Text("Stream a device or upload a local backup to store a copy here. All snapshots are kept.")
            .foregroundStyle(.secondary)
        } else {
          Text(
            "Each row shows the full backup size and the new data restic added after deduplication, before compression."
          ).foregroundStyle(.secondary)
          ForEach(model.snapshots) { snapshot in
            Panel {
              HStack {
                VStack(alignment: .leading, spacing: 5) {
                  let name = model.copies.first(where: {
                    $0.cloud?.repository == repo.id && $0.cloud?.snapshot == snapshot.id
                  })?.device.name
                  Text(name ?? snapshot.hostname).font(.headline)
                  Text("Snapshot \(snapshot.shortId)").font(.caption.monospaced()).foregroundStyle(.secondary)
                  Text(snapshot.time.formatted()).foregroundStyle(.secondary)
                }
                Spacer()
                Button("Restore to Library") { model.recover(snapshot, from: repo) }.disabled(
                  model.busy || model.libraryError != nil)
              }
              HStack {
                if let bytes = snapshot.totalBytesProcessed { Text("\(size(bytes)) processed") }
                if let added = snapshot.dataAdded { Text("·  \(size(added)) added") }
              }.font(.callout).foregroundStyle(.secondary)
            }
          }
        }
      }
    } else if model.cloud.managed {
      Panel {
        if model.hasLogin {
          Text("Using your FUTO Backups account.")
          Button("Refresh Account") { model.refreshCloud() }.disabled(model.busy)
        } else {
          Text("Sign in through FUTO Backups to see your device repositories here.")
        }
      }
    } else if let code = model.loginCode {
      Panel {
        Text("Check this code in your browser").font(.headline)
        Text(code).font(.system(.largeTitle, design: .monospaced)).textSelection(.enabled)
        if let url = model.loginURL { Link("Open FUTO Cloud", destination: url) }
      }
    } else if model.hasLogin {
      Panel {
        Text("Reconnect to access your cloud repositories.")
        HStack {
          Button("Reconnect") { model.refreshCloud() }
          if model.cloud.managed {
            Text("Signed in through FUTO Backups").foregroundStyle(.secondary)
          } else {
            Button("Sign Out") { model.signOut() }
          }
        }.disabled(model.busy)
      }
    } else {
      Panel {
        Label("Separate from your Mac backups", systemImage: "lock.icloud").font(.headline)
        Text(
          "Each iPhone and iPad has its own repository. Its sign-in and recovery keys are kept in your Mac Keychain."
        )
        .foregroundStyle(.secondary)
        Toggle("I agree to send FUTO backup status and diagnostic information for this beta.", isOn: $consent)
        Button("Sign In with Browser…") { model.signIn(consentedAt: Date()) }.controlSize(.large).buttonStyle(
          .borderedProminent
        )
        .disabled(!consent || model.busy)
      }
    }
    Color.clear.frame(height: 0).sheet(item: $presenting) { action in KeySheet(model: model, action: action) }
  }
}

enum KeyAction: Identifiable {
  case create(ConnectedDevice)
  case finish(ConnectedDevice)
  case unlock(RemoteRepository)
  case show(RemoteRepository)

  var id: String {
    switch self {
    case .create(let device): "create-" + device.id
    case .finish(let device): "finish-" + device.id
    case .unlock(let repo): "unlock-" + repo.id
    case .show(let repo): "show-" + repo.id
    }
  }
}

struct KeySheet: View {
  let model: DeviceModel
  let action: KeyAction
  @Environment(\.dismiss) private var dismiss
  @State private var key = ""
  @State private var input = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      switch action {
      case .create(let device):
        Intro(
          "Save the key for \(device.name)",
          "Keep this key somewhere safe outside this Mac. FUTO can’t replace it. Save it now, then enter it below.")
        displayedKey
        SecureField("Confirm the saved key", text: $input)
        actions("Create Repository", valid: RepositoryKeys.matches(input, masterKey: key) && !key.isEmpty) {
          model.create(for: device, key: key, confirmation: input)
        }
      case .finish(let device):
        Intro(
          "Finish setup for \(device.name)",
          "If setup was interrupted, enter and confirm the recovery key you saved. An initialized repository can only be opened with its existing key."
        )
        SecureField("Saved recovery key", text: $key)
        SecureField("Confirm the saved key", text: $input)
        let normalized = RepositoryKeys.normalizedMasterKey(key)
        actions("Finish Setup", valid: normalized.map { RepositoryKeys.matches(input, masterKey: $0) } == true) {
          if let normalized { model.create(for: device, key: normalized, confirmation: input) }
        }
      case .unlock(let repo):
        Intro(
          "Open \(repo.name)",
          "Enter the FUTO recovery key for this repository. It will be checked and saved in Keychain.")
        SecureField("FUTO recovery key", text: $input)
        actions("Unlock", valid: RepositoryKeys.normalizedMasterKey(input) != nil) { model.open(repo, key: input) }
      case .show(let repo):
        Intro("Recovery key", repo.name)
        displayedKey
        Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
      }
    }.frame(width: 420).padding(28).onAppear {
      switch action {
      case .create: key = RepositoryKeys.generateMasterKey()
      case .show(let repo): key = (try? model.cloud.savedKey(repo)) ?? ""
      case .unlock, .finish: break
      }
    }
  }

  var displayedKey: some View {
    Text(key.isEmpty ? "Key unavailable" : RepositoryKeys.displayLines(key).joined(separator: "\n"))
      .font(.system(.title2, design: .monospaced)).textSelection(.enabled)
      .frame(maxWidth: .infinity).padding().background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
  }

  func actions(_ title: String, valid: Bool, perform: @escaping () -> Void) -> some View {
    HStack {
      Spacer()
      Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
      Button(title) {
        perform(); dismiss()
      }.keyboardShortcut(.defaultAction).disabled(!valid)
    }
  }
}
