import BackupsCore
import SwiftUI

enum SidebarItem: String, CaseIterable, Identifiable {
  case overview
  case folders
  case history
  case settings

  static let storageKey = "sidebarPage"

  var id: String { rawValue }

  var title: String {
    rawValue.prefix(1).uppercased() + rawValue.dropFirst()
  }

  var systemImage: String {
    switch self {
    case .overview: return "gauge.with.dots.needle.67percent"
    case .folders: return "folder"
    case .history: return "clock.arrow.circlepath"
    case .settings: return "gearshape"
    }
  }
}

private enum MainScreen {
  case launch
  case telemetryConsent
  case addDestination(Destination)
  case pendingSetup(Destination)
  case onboarding
  case dashboard
  case recoveryKey
  case oldRecoveryKey(Destination)
  case welcome
}

struct MainWindow: View {
  @Environment(AppModel.self) private var model
  @AppStorage(SidebarItem.storageKey) private var selection: SidebarItem = .overview

  var body: some View {
    VStack(spacing: 0) {
      if showsTopBanners {
        topBanners
      }
      screenContent
    }
    .background {
      if showsOnboardingBackground {
        OnboardingBackground()
      }
    }
    .frame(minWidth: 820, minHeight: 580)
  }

  private var showsOnboardingBackground: Bool {
    switch screen {
    case .telemetryConsent, .addDestination, .pendingSetup, .onboarding, .recoveryKey, .oldRecoveryKey, .welcome: true
    case .launch, .dashboard: false
    }
  }

  private var topBanners: some View {
    VStack(spacing: 8) {
      if showsTopAnnouncements {
        AnnouncementBanners()
      }
      if showsConfigLoadFailure, let failure = model.configLoadFailure {
        Banner(systemName: "exclamationmark.triangle.fill", tint: .orange, text: failure, copyable: true) {
          model.configLoadFailure = nil
        }
      }
    }
    .frame(maxWidth: 640)
    .padding(.horizontal, 28)
    .padding(.top, 16)
  }

  @ViewBuilder
  private var screenContent: some View {
    Group {
      switch screen {
      case .launch:
        LaunchView()
          .fullWindow(reservingBanner: reservesTopBanners)
      case .telemetryConsent:
        TelemetryConsentView()
          .fullWindow(reservingBanner: reservesTopBanners)
      case .addDestination(let destination):
        AddDestinationView(destination: destination)
          .fullWindow(reservingBanner: reservesTopBanners)
      case .pendingSetup(let destination):
        PendingSetupView(destination: destination)
          .fullWindow(reservingBanner: reservesTopBanners)
      case .onboarding:
        FirstRunOnboarding()
          .fullWindow(reservingBanner: reservesTopBanners)
      case .dashboard:
        NavigationSplitView {
          sidebar
        } detail: {
          detail
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      case .recoveryKey:
        RecoveryKeyOnboarding()
          .fullWindow(reservingBanner: reservesTopBanners)
      case .oldRecoveryKey(let destination):
        OldRecoveryKeyView(destination: destination)
          .fullWindow(reservingBanner: reservesTopBanners)
      case .welcome:
        WelcomeView()
          .fullWindow(reservingBanner: reservesTopBanners)
      }
    }
  }

  private var screen: MainScreen {
    if !model.sessionLoaded { return .launch }
    if model.config.telemetryConsentedAt == nil { return .telemetryConsent }
    if model.recoveryKeyStep != nil { return .recoveryKey }
    if let destination = model.destinationAwaitingOldKey { return .oldRecoveryKey(destination) }
    guard model.isSetUp else { return .welcome }
    if let destination = model.otherDestinationToOffer { return .addDestination(destination) }
    if model.isAddingDestination, let destination = model.setupDestination { return .pendingSetup(destination) }
    return model.needsOnboarding ? .onboarding : .dashboard
  }

  private var showsTopAnnouncements: Bool {
    !isDashboard && !model.visibleAnnouncements.isEmpty
  }

  private var isDashboard: Bool {
    if case .dashboard = screen { return true }
    return false
  }

  private var showsConfigLoadFailure: Bool {
    model.sessionLoaded && !model.isSetUp && model.configLoadFailure != nil
  }

  private var showsTopBanners: Bool {
    showsTopAnnouncements || showsConfigLoadFailure
  }

  private var reservesTopBanners: Bool {
    model.configLoadFailure != nil || showsTopBanners
  }

  private var sidebar: some View {
    List(selection: sidebarSelection) {
      ForEach(SidebarItem.allCases) { item in
        Label(item.title, systemImage: item.systemImage)
          .badge(badge(for: item))
          .tag(item)
      }
    }
    .tint(nil)
    .navigationSplitViewColumnWidth(min: 210, ideal: 230, max: 280)
    .safeAreaInset(edge: .top) {
      HStack(spacing: 8) {
        Text("FUTO Backups")
          .font(.system(size: 13, weight: .semibold, design: .rounded))
        BetaBadge()
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 18)
      .padding(.top, 6)
      .padding(.bottom, 4)
    }
    .safeAreaInset(edge: .bottom) {
      AccountChip()
        .padding(12)
    }
  }

  @ViewBuilder
  private var detail: some View {
    VStack(spacing: 0) {
      if !model.visibleAnnouncements.isEmpty {
        AnnouncementBanners()
          .padding(.horizontal, 28)
          .padding(.top, 16)
      }
      if let text = model.setupError ?? model.lastError {
        Banner(systemName: "exclamationmark.triangle.fill", tint: .orange, text: text, copyable: true) {
          model.setupError = nil
          model.lastError = nil
        }
        .padding(.horizontal, 28)
        .padding(.top, 16)
      }
      switch selection {
      case .overview: OverviewView(showFolders: { selection = .folders }).navigationTitle("Overview")
      case .folders: FoldersView()
      case .history: HistoryView()
      case .settings: SettingsView().navigationTitle("Settings")
      }
    }
    .toolbar {
      if selection != .overview {
        ToolbarItem(placement: .primaryAction) {
          BackUpNowToolbarButton()
            .buttonStyle(.borderedProminent)
            .tint(Brand.fill)
        }
      }
    }
  }

  private var sidebarSelection: Binding<SidebarItem?> {
    Binding(get: { selection }, set: { if let page = $0 { selection = page } })
  }

  private func badge(for item: SidebarItem) -> Text? {
    guard item == .overview, model.activity == .backingUp || model.activity == .restoring else { return nil }
    let progress = model.activityProgress
    if let fraction = progress.wholePercentFraction {
      return Text(fraction, format: .percent.precision(.fractionLength(0)))
    }
    guard let step = progress.restore, step.partCount > 1 else { return nil }
    return Text("\(step.part)/\(step.partCount)")
  }
}

struct AccountChip: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    HStack(spacing: 10) {
      Circle()
        .fill(Brand.gradient)
        .frame(width: 30, height: 30)
        .overlay(
          Text(initial)
            .font(.system(size: 13, weight: .bold, design: .rounded))
            .foregroundStyle(.white))
      VStack(alignment: .leading, spacing: 1) {
        Text(title)
          .font(.system(size: 12, weight: .semibold))
          .lineLimit(1)
          .truncationMode(.middle)
        Text(model.activeDestinations.map { model.config.displayName(for: $0) }.joined(separator: " + "))
          .font(.system(size: 11))
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
    }
    .padding(10)
    .background(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(Color.primary.opacity(0.05)))
  }

  private var title: String {
    model.hasSession ? model.account?.email ?? "Signed in" : Destination.s3.title
  }

  private var initial: String {
    String(model.account?.email.first ?? "F").uppercased()
  }
}

extension View {
  func fullWindow(reservingBanner: Bool) -> some View {
    toolbar(removing: .title)
      .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
      .ignoresSafeArea(edges: reservingBanner ? [] : .top)
  }
}
