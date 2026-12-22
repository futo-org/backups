import Foundation

public enum SpeedTestDirection: String, Codable, Sendable, CaseIterable {
  case upload
  case download
}

public enum SpeedTestTrigger: String, Codable, Sendable {
  case manual
  case automatic
}

public struct SpeedTestStage: Codable, Equatable, Sendable {
  public var connections: Int
  public var openedConnections: Int
  public var bitsPerSecond: Int64
  public var capped: Bool
  public var samples: [Int64]?

  public init(
    connections: Int, openedConnections: Int, bitsPerSecond: Int64, capped: Bool = false, samples: [Int64]? = nil
  ) {
    self.connections = connections
    self.openedConnections = openedConnections
    self.bitsPerSecond = bitsPerSecond
    self.capped = capped
    self.samples = samples
  }
}

public struct SpeedTestMeasurement: Codable, Equatable, Sendable {
  public var rttMs: Double?
  public var jitterMs: Double?
  public var loadedRttMs: Double?
  public var maxBitsPerSecond: Int64
  public var stages: [SpeedTestStage]

  public init(
    rttMs: Double? = nil, jitterMs: Double? = nil, loadedRttMs: Double? = nil, maxBitsPerSecond: Int64,
    stages: [SpeedTestStage]
  ) {
    self.rttMs = rttMs
    self.jitterMs = jitterMs
    self.loadedRttMs = loadedRttMs
    self.maxBitsPerSecond = maxBitsPerSecond
    self.stages = stages
  }

  public var latency: ConnectionLatency? {
    rttMs.map { ConnectionLatency(rttMs: $0, jitterMs: jitterMs) }
  }

  public var fastest: SpeedTestStage? {
    stages.reduce(nil) { fastest, stage in
      guard let fastest, fastest.bitsPerSecond >= stage.bitsPerSecond else { return stage }
      return fastest
    }
  }

  public func speedText(of stage: SpeedTestStage, locale: Locale = .current) -> String {
    stage.capped
      ? ConnectionSpeed.text(atLeast: Double(maxBitsPerSecond), locale: locale)
      : ConnectionSpeed.text(Double(stage.bitsPerSecond), locale: locale)
  }

  public func spokenSpeed(of stage: SpeedTestStage, locale: Locale = .current) -> String {
    stage.capped
      ? ConnectionSpeed.spokenText(atLeast: Double(maxBitsPerSecond), locale: locale)
      : ConnectionSpeed.spokenText(Double(stage.bitsPerSecond), locale: locale)
  }

  public func headline(locale: Locale = .current) -> String? {
    fastest.map { speedText(of: $0, locale: locale) }
  }

  public func spokenHeadline(locale: Locale = .current) -> String? {
    fastest.map { spokenSpeed(of: $0, locale: locale) }
  }
}

public struct SpeedTestResult: Codable, Equatable, Sendable, Identifiable {
  public var id: String
  public var createdAt: String
  public var trigger: SpeedTestTrigger
  public var siteCode: String?
  public var connectionId: String?
  public var connections: Int
  public var hostApp: String?
  public var hostVersion: String?
  public var sdkVersion: String?
  public var os: String?
  public var upload: SpeedTestMeasurement
  public var download: SpeedTestMeasurement?

  public init(
    id: String, createdAt: String, trigger: SpeedTestTrigger, siteCode: String? = nil, connectionId: String? = nil,
    connections: Int, hostApp: String? = nil, hostVersion: String? = nil, sdkVersion: String? = nil,
    os: String? = nil, upload: SpeedTestMeasurement, download: SpeedTestMeasurement? = nil
  ) {
    self.id = id
    self.createdAt = createdAt
    self.trigger = trigger
    self.siteCode = siteCode
    self.connectionId = connectionId
    self.connections = connections
    self.hostApp = hostApp
    self.hostVersion = hostVersion
    self.sdkVersion = sdkVersion
    self.os = os
    self.upload = upload
    self.download = download
  }

  public var measuredAt: Date? { Date(apiTimestamp: createdAt) }

  public var isShareable: Bool { trigger == .manual && upload.fastest != nil && download?.fastest != nil }

  public var latency: ConnectionLatency? { upload.latency ?? download?.latency }

  public var loadedLatency: LoadedLatency? {
    LoadedLatency(uploadMs: upload.loadedRttMs, downloadMs: download?.loadedRttMs)
  }

  public func measured(at connections: Int) -> Bool {
    [upload, download].contains { $0?.stages.contains { $0.connections == connections } == true }
  }

  public func summary(locale: Locale = .current) -> String {
    let upload = upload.spokenHeadline(locale: locale) ?? SpeedTestText.notMeasured
    let download = download?.spokenHeadline(locale: locale) ?? SpeedTestText.notMeasured
    let latencies = [latency?.spokenText(locale: locale), loadedLatency?.spokenText(locale: locale)]
    return (["Upload: \(upload)", "Download: \(download)"] + latencies.compactMap(\.self)).map { "\($0)." }
      .joined(separator: " ")
  }
}

public struct SpeedTestRow: Equatable, Sendable, Identifiable {
  public var connections: Int
  public var upload: String
  public var download: String?
  public var isCurrentSetting: Bool
  public var accessibilityLabel: String

  public var id: Int { connections }

  public static func rows(
    upload: SpeedTestMeasurement, download: SpeedTestMeasurement?, currentSetting: Int?, locale: Locale = .current
  ) -> [SpeedTestRow] {
    let counts = Set((upload.stages + (download?.stages ?? [])).map(\.connections)).sorted()
    return counts.map { count in
      let uploadStage = upload.stages.first { $0.connections == count }
      let downloadStage = download?.stages.first { $0.connections == count }
      let isCurrentSetting = count == currentSetting
      let spokenUpload = uploadStage.map { upload.spokenSpeed(of: $0, locale: locale) }
      let spokenDownload = download.map { download in
        downloadStage.map { download.spokenSpeed(of: $0, locale: locale) } ?? SpeedTestText.notMeasured.lowercased()
      }
      return SpeedTestRow(
        connections: count,
        upload: uploadStage.map { upload.speedText(of: $0, locale: locale) } ?? SpeedTestText.notMeasured,
        download: download.map { download in
          downloadStage.map { download.speedText(of: $0, locale: locale) } ?? SpeedTestText.notMeasured
        },
        isCurrentSetting: isCurrentSetting,
        accessibilityLabel: SpeedTestText.row(
          connections: count, isCurrentSetting: isCurrentSetting,
          upload: spokenUpload ?? SpeedTestText.notMeasured.lowercased(), download: spokenDownload))
    }
  }
}
