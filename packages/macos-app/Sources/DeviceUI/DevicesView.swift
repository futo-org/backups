import BackupsCore
import SwiftUI

struct DevicesView: View {
  @Bindable var model: DeviceModel
  @State private var schedule: ConnectedDevice?
  @State private var discarding: DeviceUpload?
  var body: some View {
    ForEach(model.pending) { upload in
      Panel {
        Label("Saved upload for \(upload.device.name)", systemImage: "icloud.and.arrow.up").font(.headline)
        if model.unlocked.contains(upload.repository) {
          Text("The device backup is complete. You can finish uploading without reconnecting it.")
          Button("Resume Upload") { model.stream(upload.device, to: upload.repository, resume: upload) }.disabled(
            model.busy)
        } else {
          Text("Open the original device repository in FUTO Cloud to resume this upload.")
          Button("FUTO Cloud") { model.page = .cloud }
        }
        Button("Discard Saved Upload…", role: .destructive) { discarding = upload }.disabled(model.busy)
      }
    }
    if model.devices.isEmpty {
      Panel {
        VStack(spacing: 16) {
          Image(systemName: "ipad.and.iphone")
            .font(.system(size: 60, weight: .light))
            .foregroundStyle(.orange.gradient)
          Text("Connect your iPhone or iPad").font(.title.bold())
          Text("Use a USB cable, unlock your device and trust this Mac.\nDevices appear here automatically.")
            .foregroundStyle(.secondary).multilineTextAlignment(.center)
          HStack {
            Button("Import Finder Backup…") { model.importBackup() }.buttonStyle(.borderedProminent)
            Button("Check Again") { Task { await model.scan() } }.disabled(model.checking)
          }.controlSize(.large).disabled(model.busy)
        }.frame(maxWidth: .infinity).padding(.vertical, 16)
      }
      if let problem = model.connectionError {
        Label(problem, systemImage: "cable.connector").foregroundStyle(.secondary)
      }
      Text("Before your first backup").font(.title3.bold())
      Panel {
        instruction(
          "lock.shield", "Enable encryption in Finder",
          "Select your device in Finder. Choose to back up to this Mac, then select Encrypt local backup.")
        Divider()
        instruction(
          "key", "Keep the Apple backup password",
          "You’ll need it to restore the device. The app never asks for it.")
        Divider()
        instruction(
          "icloud.and.arrow.up", "Choose where to save",
          "Upload to FUTO Cloud as you back up, or save a full copy on this Mac.")
      }
    } else {
      Intro("Connected devices", "Backups are encrypted on the device. Keep it connected and approve any prompts.")
      ForEach(model.devices) { device in
        Panel {
          HStack(spacing: 16) {
            Image(systemName: "ipad.and.iphone").font(.largeTitle).foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 5) {
              Text(device.name).font(.title2.bold())
              Text("\(device.wireless ? "Wi-Fi" : "USB")  ·  \(device.id.suffix(8))").foregroundStyle(.secondary)
            }
            Spacer()
            Button("Save Locally") { model.capture(device) }.controlSize(.large)
              .disabled(model.busy || model.libraryError != nil)
            if let repo = model.destination(device.id) {
              Button("Stream to Cloud") { model.stream(device, to: repo.id) }
                .controlSize(.large).buttonStyle(.borderedProminent).disabled(model.busy)
            } else {
              Button("Set Up Cloud…") { model.page = .cloud }
                .controlSize(.large).buttonStyle(.borderedProminent).disabled(model.busy)
            }
          }
          if let repo = model.destination(device.id) {
            Text("Streaming saves to \(repo.name). No local copy is kept after verification.")
              .foregroundStyle(.secondary)
          }
          Divider()
          HStack {
            if let latest = model.copies.first(where: { $0.device.id.lowercased() == device.id.lowercased() }) {
              Text("Last local backup \(latest.created.formatted())  ·  \(size(latest.inventory.bytes))")
            } else {
              Text("No local backup yet")
            }
            Spacer()
            Button("Schedule…") { schedule = device }
            Menu {
              Button("Save a Full Local Backup") { model.capture(device, incremental: false) }.disabled(
                model.libraryError != nil)
              if let repo = model.destination(device.id) {
                Button("Stream a Full Backup to Cloud") { model.stream(device, to: repo.id, full: true) }
              }
            } label: {
              Image(systemName: "ellipsis")
            }.fixedSize().disabled(model.busy)
          }
        }
      }
    }
    if !model.schedules.isEmpty {
      Text("Daily backups").font(.title3.bold())
      Panel {
        ForEach(model.schedules) { item in
          HStack {
            Label(item.name, systemImage: item.repositoryID == nil ? "externaldrive" : "icloud")
            if let id = item.repositoryID, model.destination(item.id)?.id != id {
              Text("Paused · Open the scheduled repository").foregroundStyle(.secondary)
            }
            Spacer()
            Text(String(format: "%02d:%02d", item.hour, item.minute)).monospacedDigit()
            Button("Edit…") { schedule = ConnectedDevice(id: item.id, name: item.name, wireless: false) }
            Button("Remove") { model.schedules.removeAll { $0.id == item.id } }
          }
        }
        Text(
          "Once per day when connected after the scheduled time. Keep the app running. Your device may require approval."
        )
        .foregroundStyle(.secondary)
      }
    }
    Color.clear.frame(height: 0).sheet(item: $schedule) { selected in
      ScheduleSheet(model: model, device: selected)
    }.alert(
      "Discard saved upload?",
      isPresented: Binding(
        get: { discarding != nil }, set: { if !$0 { discarding = nil } }), presenting: discarding
    ) { upload in
      Button("Cancel", role: .cancel) {}
      Button("Discard", role: .destructive) {
        model.run("Discard saved upload") {
          try await model.library.discardUpload(upload)
          return "Saved upload discarded."
        }
      }
    } message: { upload in
      Text(
        "The unfinished upload for \(upload.device.name) will be lost. You’ll need to back up the device again. Existing cloud backups will stay intact."
      )
    }
  }

  func instruction(_ icon: String, _ title: String, _ body: String) -> some View {
    HStack(alignment: .top, spacing: 16) {
      Image(systemName: icon).font(.title2).foregroundStyle(.secondary).frame(width: 28)
      VStack(alignment: .leading, spacing: 4) {
        Text(title).font(.headline)
        Text(body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

struct ScheduleSheet: View {
  @Bindable var model: DeviceModel
  let device: ConnectedDevice
  @Environment(\.dismiss) private var dismiss
  @State private var time = Date()
  @State private var repositoryID: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 20) {
      Intro(
        "Daily backup",
        "Back up \(device.name) once it connects after this time. If approval fails, retry manually or wait until tomorrow."
      )
      Picker("Save to", selection: $repositoryID) {
        Text("This Mac").tag(nil as String?)
        if let repo = model.destination(device.id) {
          Text("Stream to " + repo.name).tag(Optional(repo.id))
        }
        if let saved = repositoryID, saved != model.destination(device.id)?.id {
          Text("Paused · Repository unavailable").tag(Optional(saved))
        }
      }
      if repositoryID != nil {
        Text("Streaming pauses when the selected cloud repository is unavailable.").foregroundStyle(.secondary)
      }
      DatePicker("Start after", selection: $time, displayedComponents: .hourAndMinute)
      HStack {
        Spacer()
        Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
        Button("Save Schedule") {
          let parts = Calendar.current.dateComponents([.hour, .minute], from: time)
          model.saveSchedule(device, hour: parts.hour ?? 0, minute: parts.minute ?? 0, repositoryID: repositoryID)
          dismiss()
        }.keyboardShortcut(.defaultAction)
      }
    }.frame(width: 370).padding(26).onAppear {
      if let saved = model.schedules.first(where: { $0.id == device.id }) {
        repositoryID = saved.repositoryID
        time = Calendar.current.date(bySettingHour: saved.hour, minute: saved.minute, second: 0, of: Date()) ?? Date()
      }
    }
  }
}

struct LibraryView: View {
  @Bindable var model: DeviceModel
  @State private var removing: DeviceCopy?
  @State private var uploading: DeviceCopy?
  @State private var filter = ""
  var body: some View {
    Intro(
      "Local backups",
      "Each recovery point is complete. Sizes show all files in each backup. APFS can share unchanged data between captures."
    )
    if model.copies.isEmpty {
      ContentUnavailableView {
        Label("No backups yet", systemImage: "archivebox")
      } description: {
        Text("Back up a connected device, import a Finder backup or recover a cloud snapshot.")
      } actions: {
        Button("Import Finder Backup…") { model.importBackup() }.disabled(model.busy)
      }
    } else {
      TextField("Filter by device name", text: $filter).textFieldStyle(.roundedBorder)
      ForEach(model.copies.filter { filter.isEmpty || $0.device.name.localizedCaseInsensitiveContains(filter) }) {
        copy in
        Panel {
          HStack {
            Label(copy.device.name, systemImage: "lock.fill").font(.title3.bold())
            Spacer()
            Text(copy.created.formatted()).foregroundStyle(.secondary)
          }
          Text(
            [
              copy.source.rawValue, copy.device.model, copy.device.version.map { "OS \($0)" },
              size(copy.inventory.bytes),
              "\(copy.inventory.files.formatted()) files",
            ].compactMap { $0 }.joined(separator: "  ·  ")
          ).foregroundStyle(.secondary)
          if let date = copy.device.backupDate { Text("Device backup from \(date.formatted())").font(.callout) }
          if let receipt = copy.cloud {
            Label(
              "Cloud snapshot \(receipt.snapshot.prefix(8))" + (receipt.added.map { "  ·  \(size($0)) added" } ?? ""),
              systemImage: "icloud.and.arrow.up"
            ).foregroundStyle(.secondary)
          }
          Divider()
          HStack {
            Button("Verify") { model.verify(copy) }
            Button("Export for Finder…") { model.export(copy) }
            if let repo = model.destination(copy.device.id), copy.cloud?.repository != repo.id {
              Button("Upload…") { uploading = copy }
            } else if model.destination(copy.device.id) == nil {
              Button("Connect Cloud") { model.page = .cloud }
            }
            Spacer()
            Button("Trash", systemImage: "trash") { removing = copy }.labelStyle(.iconOnly).help(
              "Move local backup to Trash")
          }.disabled(model.busy)
        }
      }
      Text(
        "To restore, export the backup and copy the device folder into ~/Library/Application Support/MobileSync/Backup. Archive any existing Finder backup first. Then choose Restore Backup in Finder."
      )
      .foregroundStyle(.secondary).textSelection(.enabled)
    }
    Color.clear.frame(height: 0)
      .alert(
        "Move this local backup to Trash?",
        isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
      ) { copy in
        Button("Move to Trash", role: .destructive) { model.trash(copy) }
        Button("Cancel", role: .cancel) {}
      } message: { copy in
        Text(
          "\(copy.device.name) from \(copy.created.formatted()) will be removed from this library. Cloud snapshots stay in place."
        )
      }
      .alert(
        "Upload this backup?", isPresented: Binding(get: { uploading != nil }, set: { if !$0 { uploading = nil } }),
        presenting: uploading
      ) { copy in
        Button("Upload") { if let repo = model.destination(copy.device.id) { model.upload(copy, to: repo) } }
        Button("Cancel", role: .cancel) {}
      } message: { copy in
        Text(
          "Send \(copy.device.name) to \(model.destination(copy.device.id)?.name ?? "FUTO Cloud") for \(model.account?.user.email ?? "this account")."
        )
      }
  }
}

struct PreferencesView: View {
  @Bindable var model: DeviceModel
  var body: some View {
    Intro(
      "Local storage", "Switching libraries leaves earlier backups in place. Select their parent folder to reopen them."
    )
    Panel {
      Label(model.library.root.path, systemImage: "externaldrive").textSelection(.enabled)
      if let free = model.free { Text("\(size(free)) available").foregroundStyle(.secondary) }
      HStack {
        Button("Choose Folder…") {
          if let url = model.selectDirectory("Select a parent folder for the FUTO Devices library.", "Choose") {
            model.changeLocation(url)
          }
        }
        Button("Use Default") { model.changeLocation(nil) }.disabled(model.library.root.path == model.defaultRoot.path)
      }.disabled(model.busy)
    }
    Panel {
      Toggle("Cache encrypted uploads on this Mac", isOn: $model.cacheUploads)
      Text(
        "Upload while backing up. Keep 5 GiB free and stream directly when space runs low. Completed captures can resume without the device."
      )
      .foregroundStyle(.secondary)
    }.disabled(model.busy)
    Text("Device discovery and scheduling").font(.title3.bold())
    Panel {
      Toggle("Include paired devices over Wi-Fi", isOn: $model.wireless)
        .onChange(of: model.wireless) { Task { await model.scan() } }
      Text("First pair by USB and enable Show this device when on Wi-Fi in Finder.").foregroundStyle(.secondary)
      Divider()
      Toggle("Open at login", isOn: Binding(get: { model.atLogin }, set: { enabled in model.toggleLogin(enabled) }))
      Text("Closing the window keeps the menu bar app running. Quitting stops scheduled backups.").foregroundStyle(
        .secondary)
    }.disabled(model.busy)
    if !model.events.isEmpty {
      Text("Recent activity").font(.title3.bold())
      Panel {
        ForEach(model.events) { event in
          HStack {
            Text(event.date.formatted()).foregroundStyle(.secondary)
            Text(event.task)
            Spacer()
            Text(event.result).foregroundStyle(event.result.hasPrefix("Failed") ? Color.orange : .secondary)
          }
        }
      }
    }
  }
}
