import Foundation

public struct SnapshotLoadTicket: Equatable, Sendable {
  let destination: Destination
  let generation: Int
  let repositoryId: String?
  let server: URL?
  let s3Storage: S3Storage?
}

public struct SnapshotLoadGenerations: Sendable {
  private var generations: [Destination: Int] = [:]

  public init() {}

  public mutating func invalidate(_ destination: Destination) {
    generations[destination, default: 0] += 1
  }

  public mutating func invalidateAll() {
    for destination in Destination.allCases {
      invalidate(destination)
    }
  }

  public func ticket(for destination: Destination, in config: AppConfig) -> SnapshotLoadTicket {
    SnapshotLoadTicket(
      destination: destination, generation: generations[destination] ?? 0,
      repositoryId: config.repositoryId(for: destination),
      server: destination == .futo ? config.serverURL : nil,
      s3Storage: destination == .s3 ? config.s3Storage : nil)
  }

  public func isCurrent(_ ticket: SnapshotLoadTicket, in config: AppConfig) -> Bool {
    ticket == self.ticket(for: ticket.destination, in: config)
  }
}
