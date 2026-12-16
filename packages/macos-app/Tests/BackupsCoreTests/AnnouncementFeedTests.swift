import BackupsCore
import Foundation
import Testing

private let start = Date(timeIntervalSince1970: 1_800_000_000)
private let refreshInterval: Duration = .seconds(15 * 60)

private struct FetchFailed: Error {}

@MainActor
private final class ManualClock {
  private struct Sleeper {
    let id: UUID
    let deadline: Date
    let continuation: CheckedContinuation<Void, any Error>
  }

  var now = start
  private var sleepers: [Sleeper] = []

  var pendingDeadlines: [Date] { sleepers.map(\.deadline) }

  func sleep(for duration: Duration) async throws {
    let id = UUID()
    let deadline = now.addingTimeInterval(duration.timeInterval)
    try await withTaskCancellationHandler(
      operation: { () async throws -> Void in
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
          self.register(Sleeper(id: id, deadline: deadline, continuation: continuation))
        }
      },
      onCancel: { [weak self] in
        Task { @MainActor in self?.cancel(id) }
      })
  }

  private func register(_ sleeper: Sleeper) {
    if Task.isCancelled {
      sleeper.continuation.resume(throwing: CancellationError())
    } else {
      sleepers.append(sleeper)
    }
  }

  func advance(to date: Date) {
    now = date
    let due = sleepers.filter { $0.deadline <= date }
    sleepers.removeAll { $0.deadline <= date }
    for sleeper in due { sleeper.continuation.resume() }
  }

  func releaseAll() {
    let pending = sleepers
    sleepers = []
    for sleeper in pending { sleeper.continuation.resume(throwing: CancellationError()) }
  }

  private func cancel(_ id: UUID) {
    guard let index = sleepers.firstIndex(where: { $0.id == id }) else { return }
    sleepers.remove(at: index).continuation.resume(throwing: CancellationError())
  }
}

@MainActor
private final class Fixture {
  let clock = ManualClock()
  let defaults: UserDefaults
  let suite = "AnnouncementFeedTests.\(UUID().uuidString)"
  private(set) var feed: AnnouncementFeed!
  private(set) var fetches = 0

  init() throws {
    defaults = try #require(UserDefaults(suiteName: suite))
    let clock = clock
    feed = AnnouncementFeed(
      dismissals: AnnouncementDismissalStore(defaults: defaults), refreshInterval: refreshInterval,
      now: { clock.now }, sleep: { try await clock.sleep(for: $0) })
  }

  var storedDismissals: Set<String> {
    AnnouncementDismissalStore(defaults: defaults).load()
  }

  func restart(for reason: AnnouncementRefreshReason, with result: Result<[Announcement], FetchFailed>) {
    feed.restart(for: reason) { [weak self] in
      self?.fetches += 1
      return try result.get()
    }
  }

  func settle() async {
    for _ in 0..<200 { await Task.yield() }
  }

  func tearDown() {
    feed.stop()
    clock.releaseAll()
    defaults.removePersistentDomain(forName: suite)
  }
}

private func announcement(_ id: String, dismissable: Bool = true, expiresIn: TimeInterval = 3600) -> Announcement {
  Announcement(
    id: id, title: "Title \(id)", body: "", dismissable: dismissable, expiresAt: start.addingTimeInterval(expiresIn))
}

@MainActor
@Test func showsFetchedAnnouncements() async throws {
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  fixture.restart(for: .launch, with: .success([announcement("a"), announcement("b")]))
  await fixture.settle()
  #expect(fixture.feed.visible.map(\.id) == ["a", "b"])
}

@MainActor
@Test func hidesAnAnnouncementWhenItExpiresWithoutARefresh() async throws {
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  fixture.restart(
    for: .launch, with: .success([announcement("short", expiresIn: 60), announcement("long", expiresIn: 600)]))
  await fixture.settle()
  #expect(fixture.feed.visible.map(\.id) == ["short", "long"])

  fixture.clock.advance(to: start.addingTimeInterval(59))
  await fixture.settle()
  #expect(fixture.feed.visible.map(\.id) == ["short", "long"])

  fixture.clock.advance(to: start.addingTimeInterval(60))
  await fixture.settle()
  #expect(fixture.feed.visible.map(\.id) == ["long"])

  fixture.clock.advance(to: start.addingTimeInterval(600))
  await fixture.settle()
  #expect(fixture.feed.visible.isEmpty)
  #expect(fixture.fetches == 1)
}

@MainActor
@Test func waitsOnlyForTheEarliestVisibleExpiry() async throws {
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  fixture.restart(
    for: .launch, with: .success([announcement("dismissed", expiresIn: 60), announcement("kept", expiresIn: 600)]))
  await fixture.settle()
  fixture.feed.dismiss("dismissed")
  await fixture.settle()
  #expect(fixture.feed.visible.map(\.id) == ["kept"])
  #expect(
    Set(fixture.clock.pendingDeadlines)
      == [start.addingTimeInterval(600), start.addingTimeInterval(refreshInterval.timeInterval)])
}

@MainActor
@Test(arguments: [AnnouncementRefreshReason.signOut, .serverChange, .reset])
func forgetsThePreviousAudiencesAnnouncementsEvenWhenTheNextFetchFails(reason: AnnouncementRefreshReason)
  async throws
{
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  fixture.restart(
    for: .signIn, with: .success([announcement("targeted"), announcement("dismissed"), announcement("other")]))
  await fixture.settle()
  fixture.feed.dismiss("dismissed")
  #expect(fixture.feed.visible.map(\.id) == ["targeted", "other"])

  fixture.restart(for: reason, with: .failure(FetchFailed()))
  #expect(fixture.feed.visible.isEmpty)
  #expect(fixture.feed.board.announcements.isEmpty)
  await fixture.settle()
  #expect(fixture.feed.visible.isEmpty)
  #expect(fixture.feed.board.dismissedIds == ["dismissed"])
  #expect(fixture.storedDismissals == ["dismissed"])
}

@MainActor
@Test func signingInKeepsTheSignedOutAnnouncementsUntilTheNextFetchSucceeds() async throws {
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  fixture.restart(for: .launch, with: .success([announcement("public")]))
  await fixture.settle()
  fixture.restart(for: .signIn, with: .failure(FetchFailed()))
  await fixture.settle()
  #expect(fixture.feed.visible.map(\.id) == ["public"])
}

@MainActor
@Test func aSupersededFetchDoesNotRepopulateTheBoard() async throws {
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  var release: CheckedContinuation<Void, Never>?
  fixture.feed.restart(for: .signIn) {
    await withCheckedContinuation { release = $0 }
    return [announcement("targeted")]
  }
  while release == nil { await Task.yield() }
  fixture.restart(for: .signOut, with: .failure(FetchFailed()))
  release?.resume()
  await fixture.settle()
  #expect(fixture.feed.visible.isEmpty)
}

@MainActor
@Test func dismissingPersistsAndHidesTheAnnouncement() async throws {
  let fixture = try Fixture()
  defer { fixture.tearDown() }
  fixture.restart(for: .launch, with: .success([announcement("a"), announcement("pinned", dismissable: false)]))
  await fixture.settle()
  fixture.feed.dismiss("a")
  fixture.feed.dismiss("pinned")
  #expect(fixture.feed.visible.map(\.id) == ["pinned"])
  #expect(fixture.storedDismissals == ["a"])
}

extension Duration {
  fileprivate var timeInterval: TimeInterval {
    TimeInterval(components.seconds) + TimeInterval(components.attoseconds) / 1e18
  }
}
