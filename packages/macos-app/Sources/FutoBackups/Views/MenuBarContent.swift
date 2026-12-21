import AppKit
import BackupsCore
import SwiftUI

struct MenuBarContent: View {
  @Environment(AppModel.self) private var model
  @Environment(Updater.self) private var updater

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      MenuBarStatus(progress: model.activityProgress)
      if model.signedIn, model.activity == .backingUp {
        MenuBarUploadSpeed(progress: model.activityProgress)
      }
      if let error = model.lastError ?? model.setupError {
        Label {
          Text(error)
            .foregroundStyle(.secondary)
        } icon: {
          Image(systemName: "exclamationmark.triangle.fill")
            .foregroundStyle(.orange)
        }
        .font(.system(size: 11))
        .lineLimit(3)
        .copyable(error)
      }
      if model.signedIn {
        VStack(spacing: 8) {
          InfoRow(
            label: "Last complete backup",
            value: model.config.lastComplete.map { Format.relative($0) } ?? "None recorded")
          InfoRow(label: "Last attempt", value: model.config.lastRun.map { Format.relative($0.finishedAt) } ?? "Never")
          InfoRow(label: "Next backup", value: nextBackup)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.05)))
        if model.activity == nil {
          Button {
            model.backupNow()
          } label: {
            Text("Back Up Now")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.borderedProminent)
          .tint(Brand.fill)
          .disabled(model.config.folders.isEmpty)
        } else if !model.isCancelling, model.activity?.isCancellable == true {
          Button {
            model.cancelBackup()
          } label: {
            Text("Cancel")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.borderedProminent)
          .tint(Brand.destructive)
        }
      }
      Divider()
      HStack(spacing: 4) {
        MenuIconButton(title: "Settings", symbol: "gearshape") {
          MenuBarResidency.shared.showMainWindow()
        }
        Spacer()
        if updater.isAvailable {
          MenuIconButton(title: "Check for Updates", symbol: "arrow.trianglehead.2.clockwise.rotate.90") {
            updater.checkForUpdates()
          }
          .disabled(!updater.canCheckForUpdates)
        }
        MenuIconButton(title: "Quit", symbol: "power") { MenuBarResidency.shared.quit() }
      }
      .padding(-6)
    }
    .padding(16)
    .frame(width: 300)
  }

  private var nextBackup: String {
    if model.activity != nil { return "Running now" }
    if !model.waitingFor.isEmpty { return BackupCondition.waitingText(model.waitingFor) }
    guard let nextRun = model.nextRun else { return "Manual" }
    return nextRun <= .now ? "Due now" : Format.relative(nextRun)
  }
}

struct MenuBarLabel: View {
  let model: AppModel

  var body: some View {
    let status = StatusSummary(model: model, progress: nil)
    Image(nsImage: MenuBarIcon.image(status.menuBarBadge))
      .accessibilityLabel("FUTO Backups")
      .accessibilityValue(model.signedIn ? status.title : "Not signed in")
  }
}

enum MenuBarBadge {
  case idle
  case running
  case restoring
  case alert

  func glyph(in disc: CGRect) -> (stroke: Path, fill: Path)? {
    let center = CGPoint(x: disc.midX, y: disc.midY)
    let unit = disc.width
    var stroke = Path()
    var fill = Path()
    switch self {
    case .idle:
      return nil
    case .alert:
      stroke.move(to: CGPoint(x: center.x, y: center.y - unit * 0.22))
      stroke.addLine(to: CGPoint(x: center.x, y: center.y + unit * 0.05))
      fill.addEllipse(
        in: CGRect(x: center.x - unit * 0.08, y: center.y + unit * 0.15, width: unit * 0.16, height: unit * 0.16))
    case .running:
      stroke.addPath(Self.arrow(center: center, unit: unit, direction: -1))
    case .restoring:
      stroke.addPath(Self.arrow(center: center, unit: unit, direction: 1))
    }
    return (stroke, fill)
  }

  private static func arrow(center: CGPoint, unit: CGFloat, direction: CGFloat) -> Path {
    var path = Path()
    let tip = CGPoint(x: center.x, y: center.y + direction * unit * 0.22)
    path.move(to: CGPoint(x: center.x, y: center.y - direction * unit * 0.24))
    path.addLine(to: tip)
    path.move(to: CGPoint(x: center.x - unit * 0.2, y: tip.y - direction * unit * 0.2))
    path.addLine(to: tip)
    path.addLine(to: CGPoint(x: center.x + unit * 0.2, y: tip.y - direction * unit * 0.2))
    return path
  }
}

@MainActor
enum MenuBarIcon {
  private static let height: CGFloat = 16
  private static let disc: CGFloat = 10
  private static var images: [MenuBarBadge: NSImage] = [:]

  static func image(_ badge: MenuBarBadge) -> NSImage {
    if let image = images[badge] { return image }
    let image = render(badge)
    images[badge] = image
    return image
  }

  private static func render(_ badge: MenuBarBadge) -> NSImage {
    let bounds = EmberMark.whole.boundingRect
    let scale = height / bounds.height
    let mark = EmberMark.whole.applying(
      CGAffineTransform(scaleX: scale, y: scale).translatedBy(x: -bounds.minX, y: -bounds.minY))
    let size = NSSize(width: ceil(bounds.width * scale), height: height)
    let discRect = CGRect(x: size.width - disc, y: height - disc, width: disc, height: disc)
    let glyph = badge.glyph(in: discRect)
    let image = NSImage(size: size, flipped: true) { _ in
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      context.addPath(mark.cgPath)
      context.fillPath()
      guard let glyph else { return true }
      context.setBlendMode(.clear)
      context.fillEllipse(in: discRect.insetBy(dx: -1.5, dy: -1.5))
      context.setBlendMode(.normal)
      context.fillEllipse(in: discRect)
      context.setBlendMode(.clear)
      context.setLineWidth(disc * 0.15)
      context.setLineCap(.round)
      context.setLineJoin(.round)
      context.addPath(glyph.stroke.cgPath)
      context.strokePath()
      context.addPath(glyph.fill.cgPath)
      context.fillPath()
      return true
    }
    image.isTemplate = true
    return image
  }
}

private struct MenuBarStatus: View {
  @Environment(AppModel.self) private var model
  let progress: ActivityProgressStore

  var body: some View {
    let status = StatusSummary(model: model, progress: progress.progress, restore: progress.restore)
    HStack(spacing: 12) {
      StatusRing(
        progress: status.progress, busy: status.busy, symbol: status.symbol, tint: status.tint, size: 42)
      VStack(alignment: .leading, spacing: 2) {
        Text(model.signedIn ? status.title : "Not signed in")
          .font(.system(size: 14, weight: .semibold, design: .rounded))
        Text(model.signedIn ? status.compactSubtitle ?? status.subtitle : "Open FUTO Backups to sign in.")
          .font(.system(size: 11))
          .foregroundStyle(.secondary)
          .lineLimit(2)
      }
      Spacer(minLength: 0)
      BetaBadge()
    }
  }
}

private struct MenuBarUploadSpeed: View {
  let progress: ActivityProgressStore

  var body: some View {
    if let speed = progress.speed {
      UploadSpeedBadge(speed: speed)
    }
  }
}

struct InfoRow: View {
  let label: String
  let value: String

  var body: some View {
    HStack {
      Text(label)
        .foregroundStyle(.secondary)
      Spacer()
      Text(value)
        .fontWeight(.medium)
    }
    .font(.system(size: 12))
  }
}

private struct MenuIconButton: View {
  let title: String
  let symbol: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label(title, systemImage: symbol)
        .labelStyle(.iconOnly)
    }
    .buttonStyle(MenuIconButtonStyle())
    .help(title)
  }
}

private struct MenuIconButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    MenuIcon(configuration: configuration)
  }

  private struct MenuIcon: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    var body: some View {
      configuration.label
        .font(.system(size: 14))
        .foregroundStyle(isEnabled ? AnyShapeStyle(.secondary) : AnyShapeStyle(.tertiary))
        .frame(width: 28, height: 28)
        .background(
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(Color.primary.opacity(highlight))
        )
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }

    private var highlight: Double {
      guard isEnabled else { return 0 }
      if configuration.isPressed { return 0.16 }
      return hovering ? 0.1 : 0
    }
  }
}
