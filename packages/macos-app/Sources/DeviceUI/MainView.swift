import BackupsCore
import SwiftUI

func size(_ bytes: Int64) -> String { ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) }

struct MainView: View {
  @Bindable var model: DeviceModel
  var body: some View {
    NavigationSplitView {
      List(DevicePage.allCases, selection: $model.page) { item in
        HStack {
          Label(item.rawValue, systemImage: item.icon)
          Spacer()
          if item == .copies { Text("\(model.copies.count)").foregroundStyle(.secondary) }
        }.padding(.vertical, 4).tag(item)
      }
      .navigationSplitViewColumnWidth(min: 175, ideal: 200, max: 240)
      .safeAreaInset(edge: .bottom) {
        VStack(alignment: .leading, spacing: 8) {
          Label("Local library", systemImage: "externaldrive").font(.headline)
          Text(model.free.map { "\(size($0)) available" } ?? "Checking storage")
            .font(.callout).foregroundStyle(.secondary)
          if let free = model.free, free < 10_000_000_000 {
            Button("Choose another disk…") { model.page = .settings }.buttonStyle(.link)
          }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(18)
      }
    } detail: {
      VStack(spacing: 0) {
        if let problem = model.libraryError { Banner(message: problem, warning: true) }
        if model.unreadable > 0 {
          Banner(
            message: "Some backup records couldn’t be read. The original folders are still on disk.", warning: true)
        }
        if model.busy {
          HStack(spacing: 12) {
            if let fraction = model.progress {
              ProgressView(value: min(1, max(0, fraction))).frame(width: 105)
              Text(fraction, format: .percent.precision(.fractionLength(0))).monospacedDigit()
            } else {
              ProgressView().controlSize(.small)
            }
            Text(model.phase)
            Spacer()
            Button("Cancel") { model.active?.cancel() }
          }.padding(.horizontal, 22).padding(.vertical, 12).background(.bar)
        } else if let message = model.error ?? model.notice {
          Banner(message: message, warning: model.error != nil) {
            model.notice = nil
            model.error = nil
          }
        }
        ScrollView {
          VStack(alignment: .leading, spacing: 20) {
            switch model.page {
            case .devices: DevicesView(model: model)
            case .copies: LibraryView(model: model)
            case .cloud: CloudView(model: model)
            case .settings: PreferencesView(model: model)
            }
          }
          .frame(maxWidth: 830, alignment: .leading)
          .padding(28)
          .frame(maxWidth: .infinity)
        }
        .id(model.page)
      }
      .navigationTitle(model.page.rawValue)
      .toolbar {
        Button("Refresh", systemImage: "arrow.clockwise") {
          if model.page == .cloud && model.hasLogin {
            model.refreshCloud()
          } else {
            Task {
              await model.reload(); await model.scan()
            }
          }
        }.disabled(model.checking || model.busy)
        Button("Import Finder Backup…", systemImage: "square.and.arrow.down") { model.importBackup() }
          .disabled(model.busy || model.libraryError != nil)
      }
    }
  }
}

struct Banner: View {
  let message: String
  let warning: Bool
  var dismiss: (() -> Void)?
  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      Image(systemName: warning ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
        .foregroundStyle(warning ? Color.orange : .green)
      Text(message).textSelection(.enabled)
      Spacer()
      if let dismiss {
        Button("Dismiss", systemImage: "xmark", action: dismiss).labelStyle(.iconOnly).buttonStyle(.plain)
      }
    }.padding(.horizontal, 22).padding(.vertical, 12).background(.bar)
  }
}

struct Panel<Content: View>: View {
  @ViewBuilder var content: Content
  var body: some View {
    VStack(alignment: .leading, spacing: 14) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(20)
      .background(.background.secondary, in: RoundedRectangle(cornerRadius: 18))
      .overlay { RoundedRectangle(cornerRadius: 18).stroke(.quaternary, lineWidth: 1) }
  }
}

struct Intro: View {
  let heading: String
  let detail: String
  init(_ heading: String, _ detail: String) { self.heading = heading; self.detail = detail }
  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      Text(heading).font(.title.bold())
      Text(detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }
  }
}
