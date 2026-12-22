import Foundation
import Testing

@testable import BackupsCore

@Test(arguments: SpeedTestFailure.Reason.allCases)
func everyReasonHasItsOwnPlainMessage(reason: SpeedTestFailure.Reason) {
  let message = SpeedTestFailure(reason).message
  #expect(message.hasSuffix("."))
  #expect(!message.contains(reason.rawValue) || !reason.rawValue.contains("_"))
  let others = SpeedTestFailure.Reason.allCases.filter { $0 != reason }.map { SpeedTestFailure($0).message }
  #expect(!others.contains(message))
}

@Test(arguments: [
  (60, "You tested your speed a moment ago. Try again in 1 minute."),
  (42, "You tested your speed a moment ago. Try again in 45 seconds."),
  (nil, "You reached the limit for speed tests in one day. Try again tomorrow."),
])
func theCooldownSaysWhenToTryAgain(retryAfterSeconds: Int?, message: String) {
  #expect(SpeedTestFailure(.cooldown, retryAfterSeconds: retryAfterSeconds).message == message)
}

@Test func otherErrorsBecomeFailures() {
  #expect(SpeedTestFailure(SpeedTestFailure(.queueFull)) == SpeedTestFailure(.queueFull))
  #expect(SpeedTestFailure(URLError(.notConnectedToInternet)) == SpeedTestFailure(.network))
  #expect(SpeedTestFailure(YuccaError.decoding("bad")) == SpeedTestFailure(.stopped))
}

@Test(arguments: [
  (ActivityPhase.preparing, SpeedTestConflict.backup),
  (.finishing(.removingDiskSnapshot), .backup),
  (.pruning, .backup),
  (.restoring, .restore),
])
func backupsAndRestoresConflict(activity: ActivityPhase, conflict: SpeedTestConflict) {
  #expect(SpeedTestConflict(activity) == conflict)
}

@Test func anIdleMacHasNoConflict() {
  #expect(SpeedTestConflict(nil) == nil)
}

@Test func conflictsExplainThemselvesBeforeAndDuringATest() {
  #expect(SpeedTestConflict.backup.explanation.hasPrefix("A backup is running."))
  #expect(SpeedTestConflict.restore.explanation.hasPrefix("A restore is running."))
  #expect(SpeedTestConflict.backup.interruption == .backupStarted)
  #expect(SpeedTestConflict.restore.interruption == .restoreStarted)
}
