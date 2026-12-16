import Foundation
import Observation

public enum AnnouncementRefreshReason: Sendable, CaseIterable {
  case launch
  case signIn
  case signOut
  case serverChange
  case reset

  var forgetsCurrentAnnouncements: Bool {
    switch self {
    case .launch, .signIn: false
    case .signOut, .serverChange, .reset: true
    }
  }
}

@MainActor
@Observable
public final class AnnouncementFeed {
  public private(set) var board: AnnouncementBoard
  public private(set) var visible: [Announcement] = []
  @ObservationIgnored private let dismissals: AnnouncementDismissalStore
  @ObservationIgnored private let refreshInterval: Duration
  @ObservationIgnored private let now: @MainActor () -> Date
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
  @ObservationIgnored private var pollTask: Task<Void, Never>?
  @ObservationIgnored private var expiryTask: Task<Void, Never>?

  public init(
    dismissals: AnnouncementDismissalStore,
    refreshInterval: Duration,
    now: @escaping @MainActor () -> Date = Date.init,
    sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) {
    self.board = AnnouncementBoard(dismissedIds: dismissals.load())
    self.dismissals = dismissals
    self.refreshInterval = refreshInterval
    self.now = now
    self.sleep = sleep
  }

  public func restart(
    for reason: AnnouncementRefreshReason, fetch: @escaping @MainActor () async throws -> [Announcement]
  ) {
    pollTask?.cancel()
    if reason.forgetsCurrentAnnouncements {
      board.forgetAnnouncements()
      updateVisible()
    }
    let sleep = self.sleep
    let interval = refreshInterval
    pollTask = Task { [weak self] in
      while !Task.isCancelled {
        if let items = try? await fetch(), !Task.isCancelled {
          self?.receive(items)
        }
        try? await sleep(interval)
      }
    }
  }

  public func dismiss(_ id: String) {
    guard board.dismiss(id) else { return }
    dismissals.save(board.dismissedIds)
    updateVisible()
  }

  public func stop() {
    pollTask?.cancel()
    pollTask = nil
    expiryTask?.cancel()
    expiryTask = nil
  }

  private func receive(_ items: [Announcement]) {
    board.receive(items)
    dismissals.save(board.dismissedIds)
    updateVisible()
  }

  private func updateVisible() {
    let current = now()
    let live = board.visible(at: current)
    if live != visible {
      visible = live
    }
    scheduleNextExpiry(from: current)
  }

  private func scheduleNextExpiry(from current: Date) {
    expiryTask?.cancel()
    expiryTask = nil
    guard let nextExpiry = visible.map(\.expiresAt).min() else { return }
    let delay = Duration.seconds(max(0, nextExpiry.timeIntervalSince(current)))
    let sleep = self.sleep
    expiryTask = Task { [weak self] in
      guard (try? await sleep(delay)) != nil, !Task.isCancelled else { return }
      self?.updateVisible()
    }
  }
}
