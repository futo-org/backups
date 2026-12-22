import Foundation

public struct ConnectionLatency: Equatable, Sendable {
  public var rttMs: Double
  public var jitterMs: Double?

  public init(rttMs: Double, jitterMs: Double? = nil) {
    self.rttMs = rttMs
    self.jitterMs = jitterMs
  }

  public func text(locale: Locale = .current) -> String {
    text(unit: "ms", locale: locale)
  }

  public func spokenText(locale: Locale = .current) -> String {
    text(unit: "milliseconds", locale: locale)
  }

  private func text(unit: String, locale: Locale) -> String {
    let latency = "Latency \(rttMs.shortened(locale: locale)) \(unit)"
    guard let jitterMs else { return latency }
    return "\(latency), jitter \(jitterMs.shortened(locale: locale)) \(unit)"
  }
}

public struct LoadedLatency: Equatable, Sendable {
  public var uploadMs: Double?
  public var downloadMs: Double?

  public init?(uploadMs: Double?, downloadMs: Double?) {
    guard uploadMs != nil || downloadMs != nil else { return nil }
    self.uploadMs = uploadMs
    self.downloadMs = downloadMs
  }

  public func text(locale: Locale = .current) -> String {
    text(unit: "ms", locale: locale)
  }

  public func spokenText(locale: Locale = .current) -> String {
    text(unit: "milliseconds", locale: locale)
  }

  private func text(unit: String, locale: Locale) -> String {
    let directions = [(uploadMs, "uploading"), (downloadMs, "downloading")].compactMap { milliseconds, activity in
      milliseconds.map { "\($0.shortened(locale: locale)) \(unit) while \(activity)" }
    }
    return "Latency \(directions.joined(separator: ", "))"
  }
}
