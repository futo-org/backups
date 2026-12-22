import Accessibility
import AppKit
import BackupsCore
import SwiftUI
import UniformTypeIdentifiers

struct SpeedTestSection: View {
  @Environment(AppModel.self) private var model
  @State private var sharedResult: SpeedTestResult?

  var body: some View {
    if speedTests.isOffered {
      Section("Connection speed") {
        LabeledContent {
          testButton
        } label: {
          SettingLabel(
            systemName: "gauge.with.dots.needle.67percent", tint: .green, title: "Test connection speed",
            detail: SpeedTestText.explanation)
        }
        .labeledContentStyle(.centered)
        .padding(.vertical, 4)
        if speedTests.state.isActive {
          SpeedTestProgress(state: speedTests.state)
          if let upload = speedTests.measuredUpload {
            SpeedTestTable(upload: upload, download: nil, currentSetting: model.backupConnections)
          }
        } else {
          if case .failed(let failure) = speedTests.state {
            InlineError(text: failure.message)
          }
          if let explanation = speedTests.conflictExplanation {
            Text(explanation)
              .font(.system(size: 11))
              .foregroundStyle(.secondary)
          }
          if let latest = speedTests.latest {
            SpeedTestResultView(
              result: latest, currentSetting: model.backupConnections ?? latest.connections
            ) {
              sharedResult = latest
            }
          }
        }
      }
      .sheet(item: $sharedResult) { SpeedTestShareSheet(result: $0) }
      .onChange(of: speedTests.state) { previous, state in
        announce(state, after: previous)
      }
    }
  }

  private var speedTests: SpeedTests { model.speedTests }

  @ViewBuilder
  private var testButton: some View {
    if speedTests.state.isActive {
      Button("Cancel") { speedTests.cancel() }
        .buttonStyle(.bordered)
        .disabled(speedTests.state == .cancelling)
    } else {
      Button("Start Test") { speedTests.start() }
        .buttonStyle(.bordered)
        .disabled(!speedTests.canStart)
    }
  }

  private func announce(_ state: SpeedTestState, after previous: SpeedTestState) {
    switch state {
    case .failed(let failure):
      AccessibilityNotification.Announcement(failure.message).post()
    case .idle where previous.isActive && previous != .cancelling:
      guard let latest = speedTests.latest else { return }
      AccessibilityNotification.Announcement("The speed test finished. \(latest.summary())").post()
    default:
      break
    }
  }
}

private struct SpeedTestProgress: View {
  let state: SpeedTestState

  var body: some View {
    switch state {
    case .waiting(let direction, let position, let estimatedWaitSeconds):
      busy(
        SpeedTestText.waiting(direction),
        detail: SpeedTestText.queue(position: position, estimatedWaitSeconds: estimatedWaitSeconds))
    case .running(let direction, let reading):
      running(direction, reading)
    case .cancelling:
      busy("Canceling the test")
    case .starting, .idle, .failed:
      busy("Starting the test")
    }
  }

  private func busy(_ title: String, detail: String = "") -> some View {
    HStack(spacing: 12) {
      ProgressView()
        .controlSize(.small)
      VStack(alignment: .leading, spacing: 2) {
        Text(title)
        if !detail.isEmpty {
          Text(detail)
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .monospacedDigit()
        }
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func running(_ direction: SpeedTestDirection, _ reading: SpeedTestReading) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(SpeedTestText.testing(direction))
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(ConnectionSpeed.text(reading.bitsPerSecond))
          .font(.system(size: 26, weight: .semibold, design: .rounded))
          .monospacedDigit()
        Text(SpeedTestText.connections(reading.connections))
          .font(.system(size: 12))
          .foregroundStyle(.secondary)
          .monospacedDigit()
      }
      ProgressView(value: reading.fractionCompleted)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(SpeedTestText.testing(direction))
    .accessibilityValue(
      "\(ConnectionSpeed.spokenText(reading.bitsPerSecond)), \(SpeedTestText.connections(reading.connections))"
    )
    .accessibilityAddTraits(.updatesFrequently)
  }
}

private struct SpeedTestResultView: View {
  let result: SpeedTestResult
  let currentSetting: Int
  let share: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .top, spacing: 32) {
        SpeedTestHeadline(systemName: "arrow.up", title: "Upload", measurement: result.upload)
        SpeedTestHeadline(systemName: "arrow.down", title: "Download", measurement: result.download)
        Spacer(minLength: 0)
        if result.isShareable {
          Button("Share", systemImage: "square.and.arrow.up", action: share)
            .buttonStyle(.bordered)
        }
      }
      if result.latency != nil || result.loadedLatency != nil {
        VStack(alignment: .leading, spacing: 4) {
          if let latency = result.latency {
            Text(latency.text())
              .accessibilityLabel(latency.spokenText())
          }
          if let loadedLatency = result.loadedLatency {
            Text(loadedLatency.text())
              .accessibilityLabel(loadedLatency.spokenText())
          }
        }
        .font(.system(size: 12))
        .foregroundStyle(.secondary)
        .monospacedDigit()
      }
      SpeedTestTable(upload: result.upload, download: result.download, currentSetting: currentSetting)
      VStack(alignment: .leading, spacing: 4) {
        if let measuredAt = result.measuredAt {
          Text("Last tested: \(Format.relative(measuredAt, inSentence: true))")
        }
        if result.trigger == .automatic {
          Text(SpeedTestText.automaticNote)
        } else if !result.measured(at: currentSetting) {
          Text(SpeedTestText.settingNotMeasured(currentSetting))
        }
        Text(SpeedTestText.backupsCanBeSlower)
      }
      .font(.system(size: 11))
      .foregroundStyle(.secondary)
      .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.vertical, 4)
  }
}

private struct SpeedTestHeadline: View {
  let systemName: String
  let title: String
  let measurement: SpeedTestMeasurement?

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Label(title, systemImage: systemName)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
      if let headline = measurement?.headline() {
        Text(headline)
          .font(.system(size: 26, weight: .semibold, design: .rounded))
          .monospacedDigit()
      } else {
        Text(SpeedTestText.notMeasured)
          .foregroundStyle(.secondary)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityValue(measurement?.spokenHeadline() ?? SpeedTestText.notMeasured)
  }
}

private struct SpeedTestTable: View {
  let upload: SpeedTestMeasurement
  let download: SpeedTestMeasurement?
  let currentSetting: Int?

  var body: some View {
    VStack(spacing: 0) {
      row(connections: "Connections", upload: "Upload", download: "Download", isCurrentSetting: false)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
      ForEach(SpeedTestRow.rows(upload: upload, download: download, currentSetting: currentSetting)) { speeds in
        Divider()
        row(
          connections: "\(speeds.connections)", upload: speeds.upload, download: speeds.download ?? "",
          isCurrentSetting: speeds.isCurrentSetting
        )
        .fontWeight(speeds.isCurrentSetting ? .semibold : .regular)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(speeds.accessibilityLabel)
      }
    }
    .monospacedDigit()
  }

  private func row(connections: String, upload: String, download: String, isCurrentSetting: Bool) -> some View {
    HStack(spacing: 12) {
      HStack(spacing: 8) {
        Text(connections)
        if isCurrentSetting {
          Text("Your setting")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(Brand.accent)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Capsule().fill(Brand.accent.opacity(0.12)))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Text(upload)
        .frame(width: 110, alignment: .trailing)
      Text(download)
        .frame(width: 110, alignment: .trailing)
    }
    .padding(.vertical, 5)
  }
}

private struct SpeedTestShareSheet: View {
  private struct Drawing: Equatable {
    var theme: SpeedTestImageTheme
    var attempt: Int
  }

  private static let imageSize = CGSize(width: 1200, height: 630)

  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let result: SpeedTestResult
  @State private var theme = SpeedTestImageTheme.dark
  @State private var images: [SpeedTestImageTheme: Data] = [:]
  @State private var failure: String?
  @State private var attempt = 1
  @State private var copied = false

  var body: some View {
    VStack(spacing: 18) {
      Text("Share your connection speed")
        .font(.system(size: 20, weight: .bold, design: .rounded))
      Text("The image shows only your speeds, latency, jitter and the date of the test.")
        .font(.system(size: 13))
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
      Picker("Colors", selection: $theme) {
        Text("Dark").tag(SpeedTestImageTheme.dark)
        Text("Light").tag(SpeedTestImageTheme.light)
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      .fixedSize()
      preview
      HStack(spacing: 12) {
        Button("Close") { dismiss() }
          .keyboardShortcut(.cancelAction)
        Spacer()
        Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc", action: copy)
          .disabled(images[theme] == nil)
        Button("Save Image", systemImage: "square.and.arrow.down", action: save)
          .disabled(images[theme] == nil)
      }
      .buttonStyle(.bordered)
    }
    .padding(28)
    .frame(width: 640)
    .task(id: Drawing(theme: theme, attempt: attempt)) { await draw(theme) }
    .onChange(of: failure) {
      guard let failure else { return }
      AccessibilityNotification.Announcement(failure).post()
    }
  }

  private var preview: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(Color.primary.opacity(0.05))
      if let data = images[theme], let image = NSImage(data: data) {
        Image(nsImage: image)
          .resizable()
          .interpolation(.high)
          .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .accessibilityLabel(result.summary())
      } else if let failure {
        VStack(spacing: 12) {
          Text(failure)
            .foregroundStyle(.secondary)
          Button("Try Again") { attempt += 1 }
            .buttonStyle(.bordered)
        }
        .padding()
      } else {
        ProgressView()
      }
    }
    .aspectRatio(Self.imageSize, contentMode: .fit)
  }

  private func draw(_ theme: SpeedTestImageTheme) async {
    copied = false
    failure = nil
    guard images[theme] == nil else { return }
    do {
      images[theme] = try await model.speedTests.image(of: result, theme: theme)
    } catch let error as SpeedTestImageError {
      failure = error.message
    } catch {
      return
    }
  }

  private func copy() {
    guard let image = images[theme] else { return }
    Clipboard.copy(png: image)
    copied = true
  }

  private func save() {
    guard let image = images[theme] else { return }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = "FUTO Backups speed test.png"
    panel.allowedContentTypes = [.png]
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try image.write(to: url, options: .atomic)
    } catch {
      NSAlert(error: error).runModal()
    }
  }
}
