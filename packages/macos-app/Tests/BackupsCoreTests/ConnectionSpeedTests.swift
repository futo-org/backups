import BackupsCore
import Foundation
import Testing

private let english = Locale(identifier: "en_US")

@Test(arguments: [
  (0, "0.0 Mbps"),
  (-5, "0.0 Mbps"),
  (940_000, "0.9 Mbps"),
  (9_440_000, "9.4 Mbps"),
  (9_949_999, "9.9 Mbps"),
  (9_950_000, "10 Mbps"),
  (94_400_000, "94 Mbps"),
  (412_000_000, "412 Mbps"),
  (999_499_999, "999 Mbps"),
  (999_500_000, "1.0 Gbps"),
  (1_000_000_000, "1.0 Gbps"),
  (2_340_000_000, "2.3 Gbps"),
  (9_960_000_000, "10 Gbps"),
  (12_600_000_000, "13 Gbps"),
])
func speedsHaveOneDecimalBelowTen(bitsPerSecond: Double, text: String) {
  #expect(ConnectionSpeed.text(bitsPerSecond, locale: english) == text)
}

@Test(arguments: [
  (10_000_000_000, "10+ Gbps"),
  (1_000_000_000, "1+ Gbps"),
  (2_500_000_000, "2.5+ Gbps"),
  (100_000_000, "100+ Mbps"),
  (5_000_000, "5+ Mbps"),
])
func limitsShowAPlusAndDropATrailingZero(bitsPerSecond: Double, text: String) {
  #expect(ConnectionSpeed.text(atLeast: bitsPerSecond, locale: english) == text)
}

@Test func speedsUseTheLocalesDecimalSeparator() {
  #expect(ConnectionSpeed.text(9_440_000, locale: Locale(identifier: "de_DE")) == "9,4 Mbps")
}

@Test func spokenSpeedsNameTheUnitInFull() {
  #expect(ConnectionSpeed.spokenText(94_400_000, locale: english) == "94 megabits per second")
  #expect(ConnectionSpeed.spokenText(2_340_000_000, locale: english) == "2.3 gigabits per second")
  #expect(ConnectionSpeed.spokenText(atLeast: 1_000_000_000, locale: english) == "1 gigabit per second or more")
}
