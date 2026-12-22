import Foundation
import Testing

@testable import BackupsCore

@Test func startedAndWaitingLinesParse() {
  #expect(SpeedTestEvent(line: #"{"type":"started","version":1}"#) == .started)
  #expect(
    SpeedTestEvent(line: #"{"type":"waiting","direction":"upload","position":3,"estimatedWaitSeconds":70}"#)
      == .waiting(.upload, position: 3, estimatedWaitSeconds: 70))
  #expect(
    SpeedTestEvent(line: #"{"type":"waiting","direction":"download","position":null,"estimatedWaitSeconds":null}"#)
      == .waiting(.download, position: nil, estimatedWaitSeconds: nil))
}

@Test(arguments: [(7500, 0.25), (45000, 1), (-10, 0)])
func runningLinesCarryTheLiveSpeed(elapsedMs: Int, fraction: Double) {
  let line = """
    {"type":"running","direction":"upload","connections":8,"bitsPerSecond":731000000,"elapsedMs":\(elapsedMs),"totalMs":30000}
    """
  #expect(
    SpeedTestEvent(line: line)
      == .running(
        .upload, SpeedTestReading(connections: 8, bitsPerSecond: 731_000_000, fractionCompleted: fraction)))
}

@Test func stageLinesCarryTheLimitTheyRanUnder() {
  let line = """
    {"type":"stage","direction":"download","connections":8,"openedConnections":7,"bitsPerSecond":961000000,"capped":true,"samples":[1],"maxBitsPerSecond":1000000000}
    """
  let stage = SpeedTestStage(connections: 8, openedConnections: 7, bitsPerSecond: 961_000_000, capped: true)
  #expect(SpeedTestEvent(line: line) == .measured(.download, stage, maxBitsPerSecond: 1_000_000_000))
}

@Test func resultLinesParse() throws {
  let json = sampleSpeedTestJSON.replacingOccurrences(of: "\n", with: "")
  let result = try decodeJSON(SpeedTestResult.self, from: Data(json.utf8))
  #expect(SpeedTestEvent(line: #"{"type":"result","result":\#(json)}"#) == .finished(result))
}

@Test(arguments: [
  ("already_queued", SpeedTestFailure.Reason.alreadyQueued), ("cooldown", .cooldown), ("queue_full", .queueFull),
  ("not_needed", .notNeeded), ("unavailable", .unavailable), ("not_allowed", .notAllowed), ("expired", .expired),
  ("network", .network), ("something_new", .stopped),
])
func errorLinesParseEveryReason(reason: String, expected: SpeedTestFailure.Reason) {
  let line = #"{"type":"error","reason":"\#(reason)","message":"raw server text","retryAfterSeconds":60}"#
  #expect(SpeedTestEvent(line: line) == .failed(SpeedTestFailure(expected, retryAfterSeconds: 60)))
}

@Test(arguments: [
  "",
  "not json",
  "[]",
  "{}",
  #"{"type":"started""#,
  #"{"type":"something-new"}"#,
  #"{"type":"waiting","direction":"sideways","position":1}"#,
  #"{"type":"running","direction":"upload","connections":8}"#,
  #"{"type":"stage","direction":"upload","connections":8,"bitsPerSecond":1e30,"maxBitsPerSecond":1}"#,
  #"{"type":"result"}"#,
  #"{"type":"result","result":{"id":"a"}}"#,
  #"{"address":"127.0.0.1:5555","port":5555}"#,
])
func unknownAndMalformedLinesAreIgnored(line: String) {
  #expect(SpeedTestEvent(line: line) == nil)
}
