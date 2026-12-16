import BackupsCore
import Foundation
import Testing

private let now = Date(timeIntervalSince1970: 1_800_000_000)

private func announcement(_ id: String, dismissable: Bool = true, expiresIn: TimeInterval = 3600) -> Announcement {
  Announcement(
    id: id, title: "Title \(id)", body: "", dismissable: dismissable, expiresAt: now.addingTimeInterval(expiresIn))
}

private func withStore(_ body: (AnnouncementDismissalStore, UserDefaults) throws -> Void) throws {
  let suite = "AnnouncementBoardTests.\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: suite))
  defer { defaults.removePersistentDomain(forName: suite) }
  try body(AnnouncementDismissalStore(defaults: defaults), defaults)
}

@Test func showsEveryLiveAnnouncementInServerOrder() {
  var board = AnnouncementBoard()
  board.receive([announcement("b"), announcement("a")])
  #expect(board.visible(at: now).map(\.id) == ["b", "a"])
}

@Test func hidesDismissedAnnouncements() {
  var board = AnnouncementBoard()
  board.receive([announcement("a"), announcement("b")])
  let dismissed = board.dismiss("a")
  #expect(dismissed)
  #expect(board.visible(at: now).map(\.id) == ["b"])
  #expect(board.dismissedIds == ["a"])
}

@Test func cannotDismissANonDismissableAnnouncement() {
  var board = AnnouncementBoard()
  board.receive([announcement("a", dismissable: false)])
  let dismissed = board.dismiss("a")
  #expect(!dismissed)
  #expect(board.dismissedIds.isEmpty)
  #expect(board.visible(at: now).map(\.id) == ["a"])
}

@Test func cannotDismissAnUnknownAnnouncement() {
  var board = AnnouncementBoard()
  board.receive([announcement("a")])
  let dismissed = board.dismiss("zzz")
  #expect(!dismissed)
  #expect(board.dismissedIds.isEmpty)
}

@Test func showsAnAnnouncementThatBecameNonDismissableAfterItWasDismissed() {
  var board = AnnouncementBoard(dismissedIds: ["a"])
  board.receive([announcement("a", dismissable: false)])
  #expect(board.visible(at: now).map(\.id) == ["a"])
}

@Test func hidesExpiredAnnouncements() {
  var board = AnnouncementBoard()
  board.receive([announcement("old", expiresIn: -1), announcement("edge", expiresIn: 0), announcement("live")])
  #expect(board.visible(at: now).map(\.id) == ["live"])
}

@Test func receivingPrunesDismissalsTheServerNoLongerReturns() {
  var board = AnnouncementBoard(dismissedIds: ["gone", "kept"])
  board.receive([announcement("kept"), announcement("new")])
  #expect(board.dismissedIds == ["kept"])
  #expect(board.visible(at: now).map(\.id) == ["new"])
}

@Test func receivingAnEmptyListForgetsEveryDismissal() {
  var board = AnnouncementBoard(dismissedIds: ["a", "b"])
  board.receive([])
  #expect(board.dismissedIds.isEmpty)
}

@Test func forgettingAnnouncementsKeepsDismissals() {
  var board = AnnouncementBoard()
  board.receive([announcement("a"), announcement("b")])
  board.dismiss("a")
  board.forgetAnnouncements()
  #expect(board.visible(at: now).isEmpty)
  #expect(board.dismissedIds == ["a"])
  board.receive([announcement("a")])
  #expect(board.visible(at: now).isEmpty)
}

@Test func dismissalsSurviveARelaunch() throws {
  try withStore { store, defaults in
    var board = AnnouncementBoard(dismissedIds: store.load())
    board.receive([announcement("a"), announcement("b")])
    board.dismiss("b")
    store.save(board.dismissedIds)

    var relaunched = AnnouncementBoard(dismissedIds: AnnouncementDismissalStore(defaults: defaults).load())
    #expect(relaunched.dismissedIds == ["b"])
    relaunched.receive([announcement("a"), announcement("b")])
    #expect(relaunched.visible(at: now).map(\.id) == ["a"])
  }
}

@Test func savingNoDismissalsRemovesTheStoredKey() throws {
  try withStore { store, defaults in
    store.save(["a"])
    #expect(defaults.stringArray(forKey: AnnouncementDismissalStore.standardKey) == ["a"])
    store.save([])
    #expect(defaults.object(forKey: AnnouncementDismissalStore.standardKey) == nil)
    #expect(store.load().isEmpty)
  }
}
