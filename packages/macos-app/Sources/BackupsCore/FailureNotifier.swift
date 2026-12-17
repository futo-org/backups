import Foundation
import Observation

@MainActor
public protocol FailureNotificationCenter: AnyObject {
  func authorization() async -> NotificationAuthorization
  func requestAuthorization() async -> NotificationAuthorization?
  func post(_ notice: FailureNotice, id: String, isCurrent: @escaping @MainActor () -> Bool) async -> Bool
  func withdraw(id: String)
  func withdrawAll()
}

@MainActor
public protocol FailureNotificationHost: AnyObject {
  var config: AppConfig { get }
  func updateConfig(_ change: (inout AppConfig) -> Void)
  func failureNotice(for reason: BackupFailureReason, destination: Destination) -> FailureNotice
}

@MainActor
@Observable
public final class FailureNotifier {
  @ObservationIgnored public weak var host: (any FailureNotificationHost)?
  public private(set) var authorization: NotificationAuthorization?
  public private(set) var isRequestingAuthorization = false
  @ObservationIgnored private let center: any FailureNotificationCenter
  @ObservationIgnored private let now: () -> Date
  @ObservationIgnored private var authorizationRequest: Task<NotificationAuthorization?, Never>?
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var pendingNotices: [Destination: UUID] = [:]
  @ObservationIgnored private var deliveredNotices: [Destination: [String]] = [:]

  public init(center: any FailureNotificationCenter, now: @escaping () -> Date = Date.init) {
    self.center = center
    self.now = now
  }

  public var isPostingNotice: Bool { !pendingNotices.isEmpty }

  public var toggle: FailureNotificationToggle {
    FailureNotificationToggle(
      enabled: host?.config.notifiesOnFailure == true, authorization: authorization,
      isRequesting: isRequestingAuthorization)
  }

  public var showsHint: Bool {
    host?.config.showsFailureNotificationHint(toggle) == true
  }

  public func refreshAuthorization() async {
    authorization = await center.authorization()
  }

  public func requestPermissionIfNeeded() async {
    guard host?.config.shouldRequestNotificationPermission == true else { return }
    _ = await requestAuthorization()
  }

  public func scheduleChanged(from previous: Schedule) async {
    guard previous == .manual else { return }
    await requestPermissionIfNeeded()
  }

  public func setEnabled(_ enabled: Bool) async {
    host?.updateConfig {
      $0.failureNotificationsEnabled = enabled
      $0.failureNotificationHintDismissedAt = $0.failureNotificationHintDismissedAt ?? now()
    }
    guard enabled else {
      pendingNotices = [:]
      return
    }
    _ = await requestAuthorization()
  }

  public func dismissHint() {
    host?.updateConfig { $0.failureNotificationHintDismissedAt = now() }
  }

  public func invalidate() {
    generation += 1
    authorizationRequest = nil
    isRequestingAuthorization = false
    pendingNotices = [:]
  }

  @discardableResult
  public func backupFinished(
    _ outcome: BackupRunOutcome, scheduled: Bool, destination: Destination = .futo
  ) -> Task<Void, Never>? {
    guard let host else { return nil }
    let step = FailureNoticeStep.after(
      outcome, scheduled: scheduled, notifies: host.config.notifiesOnFailure,
      streakNotified: host.config.failureNotifiedAt(for: destination) != nil,
      noticePending: pendingNotices[destination] != nil)
    switch step {
    case .nothing:
      return nil
    case .endStreak:
      endStreak(for: destination)
      return nil
    case .post(let reason):
      return post(reason, destination: destination)
    }
  }

  public func endStreak() {
    pendingNotices = [:]
    deliveredNotices = [:]
    if Destination.allCases.contains(where: { host?.config.failureNotifiedAt(for: $0) != nil }) {
      host?.updateConfig { config in
        for destination in Destination.allCases {
          config.setFailureNotifiedAt(nil, for: destination)
        }
      }
    }
    center.withdrawAll()
  }

  public func endStreak(for destination: Destination) {
    pendingNotices[destination] = nil
    if host?.config.failureNotifiedAt(for: destination) != nil {
      host?.updateConfig { $0.setFailureNotifiedAt(nil, for: destination) }
    }
    let delivered = deliveredNotices.removeValue(forKey: destination) ?? []
    let streakContinues = Destination.allCases.contains { host?.config.failureNotifiedAt(for: $0) != nil }
    if streakContinues {
      for id in delivered {
        center.withdraw(id: id)
      }
    } else {
      deliveredNotices = [:]
      center.withdrawAll()
    }
  }

  public func cancelPendingNotice() {
    pendingNotices = [:]
  }

  private func requestAuthorization() async -> NotificationAuthorization? {
    if let authorizationRequest {
      return await authorizationRequest.value
    }
    let generation = generation
    let request = Task { () -> NotificationAuthorization? in
      let answer = await center.requestAuthorization()
      guard generation == self.generation else { return nil }
      authorizationRequest = nil
      isRequestingAuthorization = false
      if let answer {
        record(answer)
      }
      return answer
    }
    authorizationRequest = request
    isRequestingAuthorization = true
    return await request.value
  }

  private func record(_ answer: NotificationAuthorization) {
    authorization = answer
    host?.updateConfig { $0.notificationPermissionRequestedAt = now() }
  }

  private func post(_ reason: BackupFailureReason, destination: Destination) -> Task<Void, Never> {
    let token = UUID()
    pendingNotices[destination] = token
    return Task {
      if let authorizationRequest {
        _ = await authorizationRequest.value
      }
      guard pendingNotices[destination] == token, host?.config.notifiesOnFailure == true,
        let notice = host?.failureNotice(for: reason, destination: destination)
      else {
        if pendingNotices[destination] == token { pendingNotices[destination] = nil }
        return
      }
      let id = "backup-failed.\(token.uuidString)"
      let accepted = await center.post(notice, id: id) { self.pendingNotices[destination] == token }
      guard pendingNotices[destination] == token else {
        if accepted { center.withdraw(id: id) }
        return
      }
      pendingNotices[destination] = nil
      if accepted {
        deliveredNotices[destination, default: []].append(id)
        host?.updateConfig { $0.setFailureNotifiedAt(now(), for: destination) }
      }
    }
  }
}
