import Foundation
import Testing

@testable import BackupsCore

private func run(_ status: BackupStatus, at seconds: TimeInterval = 1_700_000_000) -> RunRecord {
  RunRecord(
    startedAt: Date(timeIntervalSince1970: seconds), finishedAt: Date(timeIntervalSince1970: seconds + 60),
    status: status)
}

@Test(arguments: [
  ([BackupStatus.complete, .complete], BackupStatus.complete),
  ([.complete, .failed], .failed),
  ([.warn, .complete], .warn),
  ([.cancelled, .complete], .cancelled),
  ([.cancelled, .warn], .warn),
  ([.failed, .warn], .failed),
  ([.incomplete, .complete], .incomplete),
])
func aRunIsAsBadAsItsWorstDestination(statuses: [BackupStatus], overall: BackupStatus) {
  #expect(BackupStatus.worst(of: statuses) == overall)
  let records = Dictionary(uniqueKeysWithValues: zip(Destination.allCases, statuses.map { run($0) }))
  #expect(BackupRun(records: records).status == overall)
}

@Test func signingOutKeepsS3Running() {
  let config = testBothConfig()
  #expect(config.activeDestinations(signedIn: true) == [.futo, .s3])
  #expect(config.activeDestinations(signedIn: false) == [.s3])
  #expect(config.repositoryId(for: .futo) == "repo-1")
}

@Test func removingS3KeepsFutoRunning() {
  var config = testBothConfig()
  config.stopS3Storage()
  #expect(config.activeDestinations(signedIn: true) == [.futo])
  #expect(config.activeDestinations(signedIn: false).isEmpty)
  #expect(config.previousS3Storage == testS3Storage)
}

@Test func stoppingFutoKeepsItsBackupAndS3() {
  var config = testBothConfig()
  config.futoStopped = true
  #expect(config.activeDestinations(signedIn: true) == [.s3])
  #expect(!config.wants(.futo, signedIn: true))
  #expect(config.repositoryId(for: .futo) == "repo-1")
  #expect(config.destinationsWithRepositories == [.futo, .s3])
  config.futoStopped = nil
  #expect(config.activeDestinations(signedIn: true) == [.futo, .s3])
}

@Test func eachDestinationKeepsItsOwnHistory() throws {
  var config = testBothConfig()
  config.record(BackupRun(records: [.futo: run(.complete), .s3: run(.failed)]))
  config.setFailureNotifiedAt(Date(timeIntervalSince1970: 1_700_000_100), for: .s3)
  config.record(BackupRun(records: [.s3: run(.complete, at: 1_700_090_000)]))
  #expect(config.lastRun(for: .futo) == run(.complete))
  #expect(config.lastRun(for: .s3) == run(.complete, at: 1_700_090_000))
  #expect(config.failureNotifiedAt(for: .futo) == nil)
  #expect(config.failureNotifiedAt(for: .s3) == Date(timeIntervalSince1970: 1_700_000_100))
  #expect(config.scheduleReference == Date(timeIntervalSince1970: 1_700_090_000))
  let encoded = try JSONEncoder().encode(config)
  #expect(try JSONDecoder().decode(AppConfig.self, from: encoded) == config)
}

@Test func s3ServerNameIsTheStorageHost() {
  let config = testBothConfig()
  #expect(config.serverName(for: .s3) == "s3.test")
  #expect(config.displayName(for: .s3) == "s3.test")
  var stopped = config
  stopped.stopS3Storage()
  #expect(stopped.displayName(for: .s3) == "s3.test")
}

@Test func destinationsAreListedFutoFirst() {
  #expect(Destination.allCases.sorted() == [.futo, .s3])
  #expect([Destination.s3, .futo].sorted() == [.futo, .s3])
  #expect(Destination.futo.title == "FUTO Backups")
  #expect(Destination.s3.title == "Your own S3 storage")
  #expect(Destination.s3.titleInSentence == "your own S3 storage")
}

@Test func aDeletedS3BackupIsNotReattachedToTheSameBucket() {
  var config = testBothConfig()
  config.stopS3Storage()
  config.useS3Storage(testS3Storage)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
  config.forgetS3Repository()
  config.stopS3Storage()
  config.useS3Storage(testS3Storage)
  #expect(config.repositoryId(for: .s3) == nil)
  #expect(config.repositoriesByServer == nil)
  #expect(config.repositoryId(for: .futo) == "repo-1")
}

@Test func deletingTheActiveS3BackupKeepsAStoppedFutoBackup() {
  var config = testBothConfig()
  config.futoStopped = true
  #expect(config.activeDestinations(signedIn: true) == [.s3])
  #expect(config.keepsBackup(besides: .s3))
  config.forgetBackup(of: .s3)
  #expect(config.repositoryId(for: .s3) == nil)
  #expect(config.s3Storage == nil)
  #expect(config.repositoriesByServer == nil)
  #expect(config.repositoryId(for: .futo) == "repo-1")
  #expect(config.futoStopped == true)
  #expect(!config.keepsBackup(besides: .futo))
}

@Test func deletingTheActiveFutoBackupKeepsAStoppedS3Backup() {
  var config = testBothConfig()
  config.stopS3Storage()
  #expect(config.activeDestinations(signedIn: true) == [.futo])
  #expect(config.keepsBackup(besides: .futo))
  config.forgetBackup(of: .futo)
  #expect(config.repositoryId(for: .futo) == nil)
  #expect(config.lastRun(for: .futo) == nil)
  #expect(config.previousS3Storage == testS3Storage)
  config.useS3Storage(testS3Storage)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
}

@Test(arguments: Destination.allCases)
func deletingTheOnlyBackupKeepsNothing(destination: Destination) {
  let config = destination == .futo ? testConfig() : testS3Config()
  #expect(config.keepsAnyBackup)
  #expect(!config.keepsBackup(besides: destination))
}

@Test func deletingAFutoBackupForgetsItsRememberedCopyButKeepsOtherServers() {
  var config = testConfig()
  config.switchServer(to: AppConfig.devServerURL)
  config.repositoryId = "dev-repo"
  config.switchServer(to: testServerURL)
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.repositoryId == "dev-repo")
  #expect(config.keepsBackup(besides: .futo))
  config.forgetBackup(of: .futo)
  #expect(config.repositoriesByServer?[AppConfig.devServerURL.absoluteString] == nil)
  #expect(config.repositoriesByServer?[testServerURL.absoluteString]?.id == "repo-1")
  #expect(config.keepsAnyBackup)
}

@Test(arguments: [
  (DestinationOrder.futoFirst, [Destination.futo, .s3]),
  (.s3First, [.s3, .futo]),
  (.together, [.futo, .s3]),
])
func theBackupOrderSortsTheDestinations(order: DestinationOrder, expected: [Destination]) {
  #expect(order.sorted([.s3, .futo]) == expected)
  #expect(order.sorted([.s3]) == [.s3])
  #expect(order.runsTogether == (order == .together))
}

@Test func aStoppedS3BackupBlocksChangingTheRecoveryKeyUntilItIsTurnedBackOn() {
  var config = testBothConfig()
  #expect(config.recoveryKeyChangeBlocker(signedIn: true) == nil)
  config.stopS3Storage()
  #expect(
    config.recoveryKeyChangeBlocker(signedIn: true)
      == "Turn your own S3 storage back on to change the recovery key. Your backup there uses it too.")
  config.useS3Storage(testS3Storage)
  #expect(config.recoveryKeyChangeBlocker(signedIn: true) == nil)
}

@Test func signingOutOfFutoBlocksChangingTheRecoveryKeyWhileS3AlsoUsesIt() {
  let config = testBothConfig()
  #expect(
    config.recoveryKeyChangeBlocker(signedIn: false)
      == "Sign in to FUTO Backups to change the recovery key. Your backup there uses it too.")
  #expect(testConfig().recoveryKeyChangeBlocker(signedIn: false) == nil)
  #expect(testS3Config().recoveryKeyChangeBlocker(signedIn: false) == nil)
}

@Test func aStoppedS3StorageWithoutABackupDoesNotBlockChangingTheRecoveryKey() {
  var config = testBothConfig()
  config.forgetBackup(of: .s3)
  #expect(config.previousS3Storage == testS3Storage)
  #expect(config.recoveryKeyChangeBlocker(signedIn: true) == nil)
}

@Test func aStoppedFutoBackupSurvivesSwitchingServersAwayAndBack() {
  var config = testBothConfig()
  config.futoStopped = true
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.repositoryId(for: .futo) == nil)
  config.switchServer(to: testServerURL)
  config.futoStopped = nil
  #expect(config.repositoryId(for: .futo) == "repo-1")
  #expect(config.activeDestinations(signedIn: true) == [.futo, .s3])
}
