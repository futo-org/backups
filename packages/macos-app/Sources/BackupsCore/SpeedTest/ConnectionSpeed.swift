import Foundation

public enum ConnectionSpeed {
  public static func text(_ bitsPerSecond: Double, locale: Locale = .current) -> String {
    let speed = ScaledSpeed(bitsPerSecond)
    return "\(speed.number(locale: locale)) \(speed.unit.symbol)"
  }

  public static func text(atLeast bitsPerSecond: Double, locale: Locale = .current) -> String {
    let speed = ScaledSpeed(bitsPerSecond)
    return "\(speed.number(minimumFractionDigits: 0, locale: locale))+ \(speed.unit.symbol)"
  }

  public static func spokenText(_ bitsPerSecond: Double, locale: Locale = .current) -> String {
    let speed = ScaledSpeed(bitsPerSecond)
    return "\(speed.number(locale: locale)) \(speed.unit.spokenName)s per second"
  }

  public static func spokenText(atLeast bitsPerSecond: Double, locale: Locale = .current) -> String {
    let speed = ScaledSpeed(bitsPerSecond)
    let unit = speed.value == 1 ? speed.unit.spokenName : "\(speed.unit.spokenName)s"
    return "\(speed.number(minimumFractionDigits: 0, locale: locale)) \(unit) per second or more"
  }
}

private struct ScaledSpeed {
  enum Unit {
    case megabits
    case gigabits

    var symbol: String {
      switch self {
      case .megabits: "Mbps"
      case .gigabits: "Gbps"
      }
    }

    var spokenName: String {
      switch self {
      case .megabits: "megabit"
      case .gigabits: "gigabit"
      }
    }
  }

  let value: Double
  let unit: Unit

  init(_ bitsPerSecond: Double) {
    let megabits = max(0, bitsPerSecond) / 1_000_000
    if megabits.rounded() < 1000 {
      value = megabits
      unit = .megabits
    } else {
      value = megabits / 1000
      unit = .gigabits
    }
  }

  func number(minimumFractionDigits: Int = 1, locale: Locale) -> String {
    value.shortened(minimumFractionDigits: minimumFractionDigits, locale: locale)
  }
}

extension Double {
  func shortened(minimumFractionDigits: Int = 1, locale: Locale) -> String {
    let digits = (self * 10).rounded() < 100 ? 1 : 0
    return formatted(
      .number.precision(.fractionLength(min(minimumFractionDigits, digits)...digits)).locale(locale))
  }
}
