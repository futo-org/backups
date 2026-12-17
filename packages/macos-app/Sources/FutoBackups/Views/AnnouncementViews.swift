import BackupsCore
import SwiftUI

struct AnnouncementBanners: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    let announcements = model.visibleAnnouncements
    if !announcements.isEmpty {
      VStack(spacing: 8) {
        ForEach(announcements) { announcement in
          AnnouncementBanner(announcement: announcement) {
            model.dismissAnnouncement(announcement.id)
          }
        }
      }
    }
  }
}

struct AnnouncementBanner: View {
  let announcement: Announcement
  let dismiss: () -> Void

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      Image(systemName: announcement.severity.systemImage)
        .font(.system(size: 16, weight: .semibold))
        .foregroundStyle(announcement.severity.tint)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text(announcement.title)
          .fontWeight(.semibold)
        if !announcement.body.isEmpty {
          AnnouncementBody(text: announcement.body)
        }
      }
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      if let link = announcement.link, let url = link.webURL {
        Link(link.label, destination: url)
          .buttonStyle(.bordered)
          .help(url.absoluteString)
      }
      if announcement.dismissable {
        BannerDismissButton(action: dismiss)
      }
    }
    .bannerChrome(tint: announcement.severity.tint)
    .accessibilityElement(children: .contain)
  }
}

struct AnnouncementBody: View {
  static let collapsedLineLimit = 6

  let text: String
  @State private var isExpanded = false
  @State private var collapsedHeight: CGFloat = 0
  @State private var fullHeight: CGFloat = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(text)
        .foregroundStyle(.secondary)
        .lineLimit(isExpanded ? nil : Self.collapsedLineLimit)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { height in
          if !isExpanded { collapsedHeight = height }
        }
        .background(alignment: .topLeading) {
          Text(text)
            .fixedSize(horizontal: false, vertical: true)
            .hidden()
            .accessibilityHidden(true)
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { fullHeight = $0 }
        }
      if isExpanded || fullHeight > collapsedHeight + 1 {
        Button(isExpanded ? "Show less" : "Show more") {
          isExpanded.toggle()
        }
        .buttonStyle(.link)
        .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
      }
    }
  }
}

extension AnnouncementSeverity {
  var systemImage: String {
    switch self {
    case .info: "info.circle.fill"
    case .success: "checkmark.circle.fill"
    case .warning: "exclamationmark.triangle.fill"
    case .danger: "xmark.octagon.fill"
    }
  }

  var tint: Color {
    switch self {
    case .info: Brand.accent
    case .success: .green
    case .warning: .orange
    case .danger: .red
    }
  }
}
