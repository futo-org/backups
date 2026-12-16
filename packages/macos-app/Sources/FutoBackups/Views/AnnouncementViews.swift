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
          Text(announcement.body)
            .foregroundStyle(.secondary)
            .lineLimit(6)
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
    case .info: Brand.blue
    case .success: .green
    case .warning: .orange
    case .danger: .red
    }
  }
}
