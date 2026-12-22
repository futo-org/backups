import Testing

@testable import BackupsCore

@Test func theExplanationCoversDataUseTheLimitAndWhoSeesResults() {
  #expect(SpeedTestText.explanation.contains("0.6 GB at 100 Mbps"))
  #expect(SpeedTestText.explanation.contains("ignores your upload limit"))
  #expect(SpeedTestText.explanation.contains("saved to your account"))
  #expect(SpeedTestText.explanation.contains("FUTO support can see them"))
}

@Test(
  arguments: [
    (1, nil, "You are next in line."),
    (3, 70, "You are number 3 in line. The wait is about 1 minute."),
    (2, 21, "You are number 2 in line. The wait is about 25 seconds."),
    (1, 0, "You are next in line."),
    (nil, 150, "The wait is about 3 minutes."),
    (nil, nil, ""),
  ] as [(Int?, Int?, String)])
func theQueueShowsPositionAndWait(position: Int?, estimatedWaitSeconds: Int?, text: String) {
  #expect(SpeedTestText.queue(position: position, estimatedWaitSeconds: estimatedWaitSeconds) == text)
}

@Test(arguments: [
  (0, "5 seconds"), (1, "5 seconds"), (6, "10 seconds"), (59, "60 seconds"), (60, "1 minute"), (89, "1 minute"),
  (90, "2 minutes"), (600, "10 minutes"),
])
func durationsAreRounded(seconds: Int, text: String) {
  #expect(SpeedTestText.duration(seconds: seconds) == text)
}

@Test func aSettingTheTestSkippedIsNamed() {
  #expect(SpeedTestText.settingNotMeasured(1) == "Backups now use 1 connection, which this test did not measure.")
  #expect(SpeedTestText.settingNotMeasured(24) == "Backups now use 24 connections, which this test did not measure.")
}
