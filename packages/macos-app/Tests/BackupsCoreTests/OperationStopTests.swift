import Foundation
import Testing

@testable import BackupsCore

@Test(
  "each trigger gives restic its own time to stop",
  arguments: [
    (StopTrigger.cancel, Duration.seconds(60)),
    (.quit, .seconds(30)),
    (.signOut, .seconds(30)),
    (.sessionEnd, .seconds(20)),
    (.discard, .zero),
  ] as [(StopTrigger, Duration)])
func triggersSetTheStopGrace(trigger: StopTrigger, grace: Duration) {
  #expect(trigger.grace == grace)
  #expect(trigger.waitLimit > trigger.grace)
}

@Test func anOperationStopHasNoDeadlineUntilRequested() {
  #expect(OperationStop().killDeadline == nil)
}

@Test func theEarliestRequestedDeadlineWins() throws {
  let shortened = OperationStop()
  let before = ContinuousClock.now
  shortened.request(.cancel)
  let afterCancel = try #require(shortened.killDeadline)
  #expect(afterCancel >= before.advanced(by: .seconds(60)))
  shortened.request(.discard)
  let afterDiscard = try #require(shortened.killDeadline)
  #expect(afterDiscard < afterCancel)
  #expect(afterDiscard <= ContinuousClock.now)

  let kept = OperationStop()
  kept.request(.sessionEnd)
  let afterSessionEnd = try #require(kept.killDeadline)
  kept.request(.quit)
  #expect(kept.killDeadline == afterSessionEnd)
}

@Test func waitingForAStoppedOperationReturnsWhenItFinishes() async {
  let start = ContinuousClock.now
  let finished = await OperationStop.wait(for: Task {}, upTo: .seconds(5))
  #expect(finished)
  #expect(ContinuousClock.now - start < .seconds(1))
}

@Test func waitingForAStoppedOperationGivesUpAtTheLimit() async {
  let (stream, continuation) = AsyncStream<Void>.makeStream()
  let stuck = Task {
    for await _ in stream {}
  }
  let start = ContinuousClock.now
  let finished = await OperationStop.wait(for: stuck, upTo: .milliseconds(200))
  let elapsed = ContinuousClock.now - start
  #expect(!finished)
  #expect(elapsed >= .milliseconds(200), "elapsed \(elapsed)")
  #expect(elapsed < .seconds(2), "elapsed \(elapsed)")
  continuation.finish()
  await stuck.value
}
