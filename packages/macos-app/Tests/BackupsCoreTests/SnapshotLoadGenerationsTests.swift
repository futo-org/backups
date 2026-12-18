import Foundation
import Testing

@testable import BackupsCore

@Test func invalidatingOneDestinationKeepsTheOthersLoadCurrent() {
  var generations = SnapshotLoadGenerations()
  let config = testBothConfig()
  let futo = generations.ticket(for: .futo, in: config)
  let s3 = generations.ticket(for: .s3, in: config)
  generations.invalidate(.futo)
  #expect(!generations.isCurrent(futo, in: config))
  #expect(generations.isCurrent(s3, in: config))
  #expect(generations.isCurrent(generations.ticket(for: .futo, in: config), in: config))
}

@Test func invalidatingEveryDestinationDropsEveryLoad() {
  var generations = SnapshotLoadGenerations()
  let config = testBothConfig()
  let tickets = Destination.allCases.map { generations.ticket(for: $0, in: config) }
  generations.invalidateAll()
  #expect(tickets.allSatisfy { !generations.isCurrent($0, in: config) })
}

@Test func aLoadStartedForAnotherRepositoryOrStorageIsStale() {
  let generations = SnapshotLoadGenerations()
  let config = testBothConfig()
  let s3 = generations.ticket(for: .s3, in: config)
  let futo = generations.ticket(for: .futo, in: config)

  var otherRepository = config
  otherRepository.setRepositoryId("s3-other", for: .s3)
  #expect(!generations.isCurrent(s3, in: otherRepository))
  #expect(generations.isCurrent(futo, in: otherRepository))

  var otherStorage = config
  var storage = testS3Storage
  storage.prefix = "elsewhere"
  otherStorage.s3Storage = storage
  #expect(!generations.isCurrent(s3, in: otherStorage))
  #expect(generations.isCurrent(futo, in: otherStorage))

  var newCredentials = config
  storage = testS3Storage
  storage.accessKeyId = "AKIDOTHER"
  newCredentials.useS3Storage(storage)
  #expect(newCredentials.repositoryId(for: .s3) == config.repositoryId(for: .s3))
  #expect(!generations.isCurrent(s3, in: newCredentials))

  var stopped = config
  stopped.stopS3Storage()
  #expect(!generations.isCurrent(s3, in: stopped))

  var otherServer = config
  otherServer.serverURL = URL(string: "https://elsewhere.test")!
  #expect(!generations.isCurrent(futo, in: otherServer))
  #expect(generations.isCurrent(s3, in: otherServer))
}
