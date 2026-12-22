import BackupsCore
import Foundation
import Testing

private let now = Date(timeIntervalSince1970: 1_800_000_000)

@Test func newInstallsTestAtOnceAndExistingOnesWithinADay() {
  let new = AutomaticSpeedTest.first(telemetryConsentedAt: now - 60, now: now) { _ in 5000 }
  #expect(new.notBefore == now)
  let existing = AutomaticSpeedTest.first(telemetryConsentedAt: now - 7200, now: now) { range in
    #expect(range == 0..<86400)
    return 5000
  }
  #expect(existing.notBefore == now + 5000)
}

@Test func aPlanIsDueFromItsTimeUntilItFinishes() {
  #expect(!AutomaticSpeedTest(notBefore: now + 1).isDue(at: now))
  #expect(AutomaticSpeedTest(notBefore: now).isDue(at: now))
  #expect(AutomaticSpeedTest(notBefore: now - 1).isDue(at: now))
  #expect(!AutomaticSpeedTest(notBefore: now - 1, finishedAt: now).isDue(at: now))
}

@Test func aClockThatMovedBackDoesNotPostponeThePlanForever() {
  #expect(AutomaticSpeedTest(notBefore: now + 30 * 86400).isDue(at: now))
}

private let open = NetworkConditions(isConnected: true)

@Test(arguments: [
  (open, 0, true, true),
  (open, 0, false, false),
  (open, 500_000, true, false),
  (NetworkConditions(), 0, true, false),
  (NetworkConditions(isConnected: true, isExpensive: true), 0, true, false),
  (NetworkConditions(isConnected: true, isConstrained: true), 0, true, false),
])
func automaticTestsNeedConsentAnOpenNetworkAndNoLimit(
  network: NetworkConditions, limit: Int, hasConsent: Bool, allowed: Bool
) {
  var config = AppConfig.defaults(host: "mac", home: "/Users/test")
  config.telemetryConsentedAt = hasConsent ? now : nil
  config.throttle.bytesPerSec = limit
  #expect(config.allowsAutomaticSpeedTest(on: network) == allowed)
}

@Test func thePlanSurvivesARestartAndOlderConfigsHaveNone() throws {
  var config = AppConfig.defaults(host: "mac", home: "/Users/test")
  let older = try JSONDecoder().decode(AppConfig.self, from: JSONEncoder().encode(config))
  #expect(older.automaticSpeedTest == nil)
  config.automaticSpeedTest = AutomaticSpeedTest(notBefore: now, finishedAt: now + 60)
  let restored = try JSONDecoder().decode(AppConfig.self, from: JSONEncoder().encode(config))
  #expect(restored.automaticSpeedTest == config.automaticSpeedTest)
}
