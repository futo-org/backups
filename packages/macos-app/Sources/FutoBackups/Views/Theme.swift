import AppKit
import BackupsCore
import SwiftUI

enum Brand {
  static let accent = Color(
    standard: appearanceAware(light: (0.659, 0.29, 0.024), dark: (1.0, 0.718, 0.482)),
    increasedContrast: appearanceAware(light: (0.478, 0.192, 0.0), dark: (1.0, 0.843, 0.718)))
  static let controlTint = Color(
    standard: appearanceAware(light: (0.659, 0.29, 0.024), dark: (0.808, 0.416, 0.129)),
    increasedContrast: appearanceAware(light: (0.478, 0.192, 0.0), dark: (0.725, 0.322, 0.004)))
  static let destructive = Color(nsColor: .systemRed)
  static let accentTileFill = Color(
    standard: standardFill,
    increasedContrast: appearanceAware(light: (0.478, 0.192, 0.0), dark: (0.592, 0.251, 0.004)))
  static let fill = Color(standard: standardFill, increasedContrast: Color(red: 0.592, green: 0.251, blue: 0.004))
  static let charcoal = Color(red: 0.133, green: 0.133, blue: 0.133)
  static let peach = Color(red: 1.0, green: 0.718, blue: 0.482)
  static let gold = Color(red: 1.0, green: 0.875, blue: 0.533)
  static let gradient = LinearGradient(
    colors: [
      Color(
        standard: gradientStart,
        increasedContrast: appearanceAware(light: (0.659, 0.29, 0.024), dark: (0.725, 0.322, 0.004))),
      Color(
        standard: gradientEnd,
        increasedContrast: appearanceAware(light: (0.478, 0.192, 0.0), dark: (0.592, 0.251, 0.004))),
    ],
    startPoint: .topLeading, endPoint: .bottomTrailing)
  static let symbolGradient = LinearGradient(
    colors: [
      Color(
        standard: appearanceAware(light: (0.808, 0.416, 0.129), dark: (0.945, 0.62, 0.369)),
        increasedContrast: appearanceAware(light: (0.659, 0.29, 0.024), dark: (1.0, 0.843, 0.718))),
      Color(
        standard: appearanceAware(light: (0.592, 0.251, 0.004), dark: (0.808, 0.416, 0.129)),
        increasedContrast: appearanceAware(light: (0.478, 0.192, 0.0), dark: (1.0, 0.718, 0.482))),
    ],
    startPoint: .topLeading, endPoint: .bottomTrailing)
  static let ringGradient = AngularGradient(
    colors: [
      Color(red: 0.878, green: 0.518, blue: 0.251), peach, Color(red: 0.878, green: 0.518, blue: 0.251),
    ],
    center: .center)

  private static let standardFill = Color(red: 0.725, green: 0.322, blue: 0.004)
  private static let gradientStart = Color(red: 0.808, green: 0.416, blue: 0.129)
  private static let gradientEnd = Color(red: 0.592, green: 0.251, blue: 0.004)

  private static func appearanceAware(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
    Color(
      nsColor: NSColor(name: nil) { appearance in
        let (red, green, blue) = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
        return NSColor(srgbRed: red, green: green, blue: blue, alpha: 1)
      })
  }
}

struct ContrastAwareColor: ShapeStyle, Hashable {
  let standard: Color
  let increasedContrast: Color

  func resolve(in environment: EnvironmentValues) -> Color.Resolved {
    (environment.colorSchemeContrast == .increased ? increasedContrast : standard).resolve(in: environment)
  }
}

extension Color {
  init(standard: Color, increasedContrast: Color) {
    self.init(ContrastAwareColor(standard: standard, increasedContrast: increasedContrast))
  }
}

struct Card<Content: View>: View {
  var padding: CGFloat = 18
  @ViewBuilder var content: Content

  var body: some View {
    content
      .padding(padding)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(CardBackground())
  }
}

struct CardBackground: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.colorSchemeContrast) private var contrast

  var body: some View {
    RoundedRectangle(cornerRadius: 14, style: .continuous)
      .fill(fill)
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(Color.primary.opacity(borderOpacity), lineWidth: 1)
      )
      .shadow(color: .black.opacity(colorScheme == .dark ? 0 : 0.05), radius: 6, y: 2)
  }

  private var increasedContrast: Bool { contrast == .increased }

  private var fill: Color {
    colorScheme == .dark ? Color.white.opacity(Self.darkFillOpacity(contrast)) : Color.white
  }

  static func darkFillOpacity(_ contrast: ColorSchemeContrast) -> Double {
    contrast == .increased ? 0.1 : 0.045
  }

  private var borderOpacity: Double {
    if increasedContrast { return colorScheme == .dark ? 0.5 : 0.4 }
    return colorScheme == .dark ? 0.08 : 0.06
  }
}

struct IconTile: View {
  let systemName: String
  var tint: Color = Brand.accent
  var size: CGFloat = 28

  var body: some View {
    RoundedRectangle(cornerRadius: size * 0.27, style: .continuous)
      .fill(fill.gradient)
      .frame(width: size, height: size)
      .overlay(
        Image(systemName: systemName)
          .font(.system(size: size * 0.5, weight: .semibold))
          .foregroundStyle(.white)
      )
      .accessibilityHidden(true)
  }

  private var fill: Color { tint == Brand.accent ? Brand.accentTileFill : tint }
}

struct AppGlyph: View {
  var size: CGFloat = 88

  var body: some View {
    RoundedRectangle(cornerRadius: size * 0.225, style: .continuous)
      .fill(Brand.charcoal)
      .frame(width: size, height: size)
      .overlay(
        Canvas { context, canvas in
          let transform = EmberMark.tileTransform(side: canvas.width)
          context.fill(EmberMark.mountains.applying(transform), with: .color(Brand.peach))
          context.fill(EmberMark.cloud.applying(transform), with: .color(Brand.gold))
        }
      )
      .shadow(color: .black.opacity(0.3), radius: size * 0.18, y: size * 0.07)
      .accessibilityHidden(true)
  }
}

struct Wordmark: View {
  var height: CGFloat = 40
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    if let image = NSImage(named: colorScheme == .dark ? "Wordmark-dark" : "Wordmark") {
      Image(nsImage: image)
        .resizable()
        .interpolation(.high)
        .aspectRatio(contentMode: .fit)
        .frame(height: height)
        .accessibilityLabel("FUTO Backups")
    } else {
      Text("FUTO Backups")
        .font(.system(size: height * 0.85, weight: .bold, design: .rounded))
    }
  }
}

struct StatusRing: View {
  let progress: Double?
  let busy: Bool
  let symbol: String
  let tint: Color
  var size: CGFloat = 132
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ZStack {
      Circle()
        .stroke(Color.primary.opacity(0.08), lineWidth: lineWidth)
      if let progress {
        Circle()
          .trim(from: 0, to: max(0.02, progress))
          .stroke(Brand.ringGradient, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
          .rotationEffect(.degrees(-90))
          .animation(reduceMotion ? nil : .easeOut(duration: 0.4), value: progress)
        Text(progress.wholePercentFraction, format: .percent.precision(.fractionLength(0)))
          .font(.system(size: size * 0.21, weight: .bold, design: .rounded))
          .monospacedDigit()
      } else if busy {
        if reduceMotion {
          busyArc
            .rotationEffect(.degrees(-90))
        } else {
          TimelineView(.animation) { timeline in
            busyArc
              .rotationEffect(
                .degrees(timeline.date.timeIntervalSinceReferenceDate.remainder(dividingBy: 1.1) / 1.1 * 360))
          }
        }
        Image(systemName: symbol)
          .font(.system(size: size * 0.26, weight: .semibold))
          .foregroundStyle(Brand.symbolGradient)
      } else {
        Circle()
          .stroke(tint.gradient, lineWidth: lineWidth)
        Circle()
          .fill(tint.opacity(0.12))
          .padding(lineWidth * 1.6)
        Image(systemName: symbol)
          .font(.system(size: size * 0.3, weight: .bold))
          .foregroundStyle(tint.gradient)
      }
    }
    .frame(width: size, height: size)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Progress")
    .accessibilityValue(percentText)
    .accessibilityHidden(progress == nil)
  }

  private var percentText: String {
    progress?.wholePercentFraction.formatted(.percent.precision(.fractionLength(0))) ?? ""
  }

  private var busyArc: some View {
    Circle()
      .trim(from: 0, to: 0.28)
      .stroke(Brand.ringGradient, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
  }

  private var lineWidth: CGFloat { max(4, size * 0.075) }
}

struct BetaBadge: View {
  var body: some View {
    Text("BETA")
      .font(.system(size: 10, weight: .bold, design: .rounded))
      .tracking(0.6)
      .foregroundStyle(.primary)
      .padding(.horizontal, 7)
      .padding(.vertical, 2)
      .background(Capsule().fill(Color.orange.opacity(0.15)))
      .help("This Mac app is in beta")
  }
}

enum Clipboard {
  static func copy(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  static func copy(png: Data) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setData(png, forType: .png)
  }
}

extension View {
  func copyable(_ text: String) -> some View {
    textSelection(.enabled)
      .contextMenu {
        Button("Copy") { Clipboard.copy(text) }
      }
  }
}

struct Banner: View {
  let systemName: String
  let tint: Color
  let text: String
  var actionTitle: String?
  var action: (() -> Void)?
  var copyable = false
  let dismiss: () -> Void
  @State private var copied = false

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: systemName)
        .font(.system(size: 16, weight: .semibold))
        .foregroundStyle(tint)
      Text(text)
        .copyable(text)
        .lineLimit(3)
      Spacer(minLength: 8)
      if let actionTitle, let action {
        Button(actionTitle, action: action)
          .buttonStyle(.bordered)
      }
      if copyable {
        Button {
          Clipboard.copy(text)
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            copied = false
          }
        } label: {
          Image(systemName: copied ? "checkmark" : "doc.on.doc")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 22)
            .background(Circle().fill(Color.primary.opacity(0.08)))
        }
        .buttonStyle(.plain)
        .help("Copy error")
        .accessibilityLabel("Copy error")
        .accessibilityValue(copied ? "Copied" : "")
      }
      BannerDismissButton(action: dismiss)
    }
    .bannerChrome(tint: tint)
  }
}

struct BannerDismissButton: View {
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: "xmark")
        .font(.system(size: 11, weight: .bold))
        .foregroundStyle(.secondary)
        .frame(width: 22, height: 22)
        .background(Circle().fill(Color.primary.opacity(0.08)))
    }
    .buttonStyle(.plain)
    .help("Dismiss")
    .accessibilityLabel("Dismiss")
  }
}

extension View {
  func bannerChrome(tint: Color) -> some View {
    padding(.horizontal, 16)
      .padding(.vertical, 12)
      .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(tint.opacity(0.12))
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .strokeBorder(tint.opacity(0.25), lineWidth: 1)))
  }
}

enum Format {
  static func bytes(_ value: Int64?) -> String {
    ByteCountFormatter.string(fromByteCount: value ?? 0, countStyle: .file)
  }

  static func relative(_ date: Date, inSentence: Bool = false) -> String {
    let calendar = Calendar.current
    let time = date.formatted(date: .omitted, time: .shortened)
    let day =
      calendar.isDateInToday(date)
      ? "Today" : calendar.isDateInTomorrow(date) ? "Tomorrow" : calendar.isDateInYesterday(date) ? "Yesterday" : nil
    if let day { return "\(inSentence ? day.lowercased() : day) at \(time)" }
    return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute())
  }

  static func day(_ date: Date) -> String {
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return "Today" }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(.dateTime.weekday(.wide).month(.wide).day())
  }

  @MainActor
  static func duration(_ seconds: Int) -> String {
    if seconds < 60 { return "under a minute left" }
    let formatter = seconds >= 3600 ? hoursAndMinutes : minutes
    return "\(formatter.string(from: TimeInterval(seconds)) ?? "") left"
  }

  @MainActor private static let hoursAndMinutes = durationFormatter([.hour, .minute])
  @MainActor private static let minutes = durationFormatter([.minute])

  private static func durationFormatter(_ units: NSCalendar.Unit) -> DateComponentsFormatter {
    let formatter = DateComponentsFormatter()
    formatter.allowedUnits = units
    formatter.unitsStyle = .short
    return formatter
  }

  static func abbreviatedPath(_ path: String) -> String {
    let home = NSHomeDirectory()
    guard path == home || path.hasPrefix(home + "/") else { return path }
    return "~" + path.dropFirst(home.count)
  }
}
