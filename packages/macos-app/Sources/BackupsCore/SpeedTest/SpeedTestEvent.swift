import Foundation

public struct SpeedTestReading: Equatable, Sendable {
  public var connections: Int
  public var bitsPerSecond: Double
  public var fractionCompleted: Double

  public init(connections: Int, bitsPerSecond: Double, fractionCompleted: Double) {
    self.connections = connections
    self.bitsPerSecond = bitsPerSecond
    self.fractionCompleted = fractionCompleted
  }
}

public enum SpeedTestEvent: Equatable, Sendable {
  case started
  case waiting(SpeedTestDirection, position: Int?, estimatedWaitSeconds: Int?)
  case running(SpeedTestDirection, SpeedTestReading)
  case measured(SpeedTestDirection, SpeedTestStage, maxBitsPerSecond: Int64)
  case finished(SpeedTestResult)
  case failed(SpeedTestFailure)

  public init?(line: String) {
    guard let line = try? JSONDecoder().decode(Line.self, from: Data(line.utf8)), let event = line.event else {
      return nil
    }
    self = event
  }
}

private struct Line: Decodable {
  var type: String
  var direction: SpeedTestDirection?
  var position: Int?
  var estimatedWaitSeconds: Int?
  var connections: Int?
  var openedConnections: Int?
  var bitsPerSecond: Double?
  var maxBitsPerSecond: Int64?
  var capped: Bool?
  var elapsedMs: Double?
  var totalMs: Double?
  var result: SpeedTestResult?
  var reason: String?
  var retryAfterSeconds: Int?

  var event: SpeedTestEvent? {
    switch type {
    case "started": .started
    case "waiting": direction.map { .waiting($0, position: position, estimatedWaitSeconds: estimatedWaitSeconds) }
    case "running": running
    case "stage": measured
    case "result": result.map(SpeedTestEvent.finished)
    case "error": .failed(failure)
    default: nil
    }
  }

  private var running: SpeedTestEvent? {
    guard let direction, let connections, let bitsPerSecond, let elapsedMs, let totalMs else { return nil }
    let fraction = totalMs > 0 ? min(max(elapsedMs / totalMs, 0), 1) : 0
    return .running(
      direction,
      SpeedTestReading(connections: connections, bitsPerSecond: bitsPerSecond, fractionCompleted: fraction))
  }

  private var measured: SpeedTestEvent? {
    guard let direction, let connections, let bitsPerSecond, let bits = Int64(exactly: bitsPerSecond.rounded()),
      let maxBitsPerSecond
    else { return nil }
    let stage = SpeedTestStage(
      connections: connections, openedConnections: openedConnections ?? connections, bitsPerSecond: bits,
      capped: capped ?? false)
    return .measured(direction, stage, maxBitsPerSecond: maxBitsPerSecond)
  }

  private var failure: SpeedTestFailure {
    SpeedTestFailure(
      reason.flatMap(SpeedTestFailure.Reason.init(rawValue:)) ?? .stopped, retryAfterSeconds: retryAfterSeconds)
  }
}
