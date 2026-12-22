import Foundation
import Testing

@testable import BackupsCore

private let english = Locale(identifier: "en_US")

@Test func resultsDecodeEveryFieldOfTheServersAnswer() throws {
  let result = try decodeJSON(SpeedTestResult.self, from: Data(sampleSpeedTestJSON.utf8))
  #expect(result.id == "test-1")
  #expect(result.trigger == .manual)
  #expect(result.siteCode == "htz-fsn1")
  #expect(result.connectionId == "connection-1")
  #expect(result.connections == 16)
  #expect(result.hostApp == "macos")
  #expect(result.hostVersion == "1.2.3")
  #expect(result.sdkVersion == nil)
  #expect(result.os == "darwin")
  #expect(result.upload.rttMs == 23.4)
  #expect(result.upload.jitterMs == 1.4)
  #expect(result.upload.loadedRttMs == 85.2)
  #expect(result.upload.stages.map(\.bitsPerSecond) == [412_000_000, 731_000_000])
  #expect(result.upload.stages[0].samples == [410_000_000, 414_000_000])
  #expect(result.download?.rttMs == nil)
  #expect(result.download?.maxBitsPerSecond == 1_000_000_000)
  #expect(result.download?.stages.first?.capped == true)
  let measuredAt = try #require(result.measuredAt)
  #expect(abs(measuredAt.timeIntervalSince1970 - 1_797_934_530.123) < 0.01)
}

@Test func resultsRoundTripForTheImageHelper() throws {
  let result = try decodeJSON(SpeedTestResult.self, from: Data(sampleSpeedTestJSON.utf8))
  let decoded = try decodeJSON(SpeedTestResult.self, from: encodeJSON(result))
  #expect(decoded == result)
  #expect(decoded.createdAt == "2026-12-22T10:15:30.123Z")
}

@Test func resultsWithoutADownloadDecode() throws {
  let json = """
    {"id":"a","createdAt":"2026-12-22T10:15:30Z","trigger":"automatic","connections":4,"download":null,
     "upload":{"rttMs":1,"maxBitsPerSecond":1000000000,"stages":[]}}
    """
  let result = try decodeJSON(SpeedTestResult.self, from: Data(json.utf8))
  #expect(result.download == nil)
  #expect(result.trigger == .automatic)
  #expect(result.measuredAt != nil)
}

@Test func theHeadlineIsTheFastestStage() {
  #expect(measurement([4: 412, 8: 940, 16: 731]).headline(locale: english) == "940 Mbps")
  #expect(measurement([4: 940, 8: 940]).fastest?.connections == 4)
  #expect(measurement([:]).headline(locale: english) == nil)
}

@Test func cappedStagesShowTheLimitOfTheirDirection() {
  let capped = measurement([4: 962], cappedAt: 1_000_000_000)
  #expect(capped.headline(locale: english) == "1+ Gbps")
  #expect(capped.spokenHeadline(locale: english) == "1 gigabit per second or more")
}

@Test func onlyManualResultsWithBothDirectionsAreShareable() {
  #expect(speedTestResult().isShareable)
  #expect(!speedTestResult(trigger: .automatic).isShareable)
  #expect(!speedTestResult(download: nil).isShareable)
  #expect(!speedTestResult(download: measurement([:])).isShareable)
}

@Test func resultsKnowWhichConnectionCountsTheyMeasured() {
  let result = speedTestResult(upload: measurement([4: 1]), download: measurement([8: 1]))
  #expect(result.measured(at: 4))
  #expect(result.measured(at: 8))
  #expect(!result.measured(at: 16))
}

@Test func summariesCoverBothDirections() {
  #expect(
    speedTestResult().summary(locale: english)
      == "Upload: 731 megabits per second. Download: 940 megabits per second.")
  #expect(
    speedTestResult(download: nil).summary(locale: english)
      == "Upload: 731 megabits per second. Download: Not measured.")
  var measured = measurement([16: 731])
  measured.rttMs = 23.4
  #expect(
    speedTestResult(upload: measured).summary(locale: english)
      == "Upload: 731 megabits per second. Download: 940 megabits per second. Latency 23 milliseconds.")
  measured.loadedRttMs = 85.2
  #expect(
    speedTestResult(upload: measured, download: nil).summary(locale: english)
      == "Upload: 731 megabits per second. Download: Not measured. Latency 23 milliseconds. Latency 85 milliseconds while uploading."
  )
}

@Test func theLatencyUnderLoadNamesEachDirectionThatHasOne() {
  #expect(LoadedLatency(uploadMs: nil, downloadMs: nil) == nil)
  let both = LoadedLatency(uploadMs: 85.2, downloadMs: 9.96)
  #expect(both?.text(locale: english) == "Latency 85 ms while uploading, 10 ms while downloading")
  #expect(
    both?.spokenText(locale: english)
      == "Latency 85 milliseconds while uploading, 10 milliseconds while downloading")
  #expect(
    LoadedLatency(uploadMs: 1240.4, downloadMs: nil)?.text(locale: english) == "Latency 1,240 ms while uploading")
  #expect(
    LoadedLatency(uploadMs: nil, downloadMs: 4.04)?.text(locale: Locale(identifier: "de_DE"))
      == "Latency 4,0 ms while downloading")
}

@Test func theLatencyComesFromTheUploadUnlessItHasNone() {
  var upload = measurement([16: 731])
  var download = measurement([16: 940])
  #expect(speedTestResult(upload: upload, download: download).latency == nil)
  download.rttMs = 9.96
  download.jitterMs = 0
  #expect(
    speedTestResult(upload: upload, download: download).latency?.text(locale: english)
      == "Latency 10 ms, jitter 0.0 ms")
  upload.rttMs = 23.4
  upload.jitterMs = 1.44
  let latency = speedTestResult(upload: upload, download: download).latency
  #expect(latency?.text(locale: english) == "Latency 23 ms, jitter 1.4 ms")
  #expect(latency?.text(locale: Locale(identifier: "de_DE")) == "Latency 23 ms, jitter 1,4 ms")
  #expect(latency?.spokenText(locale: english) == "Latency 23 milliseconds, jitter 1.4 milliseconds")
}

@Test func rowsListEveryConnectionCountAndMarkTheCurrentSetting() {
  let rows = SpeedTestRow.rows(
    upload: measurement([4: 412, 16: 731]), download: measurement([4: 940]), currentSetting: 16, locale: english)
  #expect(rows.map(\.connections) == [4, 16])
  #expect(rows.map(\.upload) == ["412 Mbps", "731 Mbps"])
  #expect(rows.map(\.download) == ["940 Mbps", "Not measured"])
  #expect(rows.map(\.isCurrentSetting) == [false, true])
  #expect(
    rows.map(\.accessibilityLabel) == [
      "4 connections: upload 412 megabits per second, download 940 megabits per second",
      "16 connections, your setting: upload 731 megabits per second, download not measured",
    ])
}

@Test func rowsHaveNoDownloadUntilItIsMeasured() {
  let rows = SpeedTestRow.rows(
    upload: measurement([1: 90]), download: nil, currentSetting: nil, locale: english)
  #expect(rows.map(\.download) == [nil])
  #expect(rows.map(\.isCurrentSetting) == [false])
  #expect(rows.map(\.accessibilityLabel) == ["1 connection: upload 90 megabits per second"])
}
