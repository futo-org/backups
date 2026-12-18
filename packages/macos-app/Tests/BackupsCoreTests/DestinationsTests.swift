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

private let otherS3Storage = S3Storage(
  endpoint: URL(string: "https://s3.example.com:9000")!, bucket: "archive", prefix: "mac", accessKeyId: "key")

private let previousKeyFingerprint = "previous-key"

@Test func aStoppedS3BackupNoLongerBlocksChangingTheRecoveryKeyButIsNamedInTheWarning() {
  var config = testBothConfig()
  #expect(config.keyChangeWarning == nil)
  config.stopS3Storage()
  #expect(config.recoveryKeyChangeBlocker(signedIn: true) == nil)
  #expect(config.keyRotationTargets == [.futo])
  #expect(config.backupsKeepingCurrentKey == ["s3.test/bucket/backups"])
  #expect(
    config.keyChangeWarning
      == "This backup keeps your current recovery key: s3.test/bucket/backups. Keep your current key to restore it.")
}

@Test func backupsAtOtherLocationsAndServersAreNamedInTheWarning() {
  var config = testBothConfig()
  config.useS3Storage(otherS3Storage)
  config.setRepositoryId("s3-repo-2", for: .s3)
  config.switchServer(to: AppConfig.devServerURL)
  config.repositoryId = "dev-repo"
  #expect(config.keyRotationTargets == [.futo, .s3])
  #expect(config.backupsKeepingCurrentKey == ["server.test", "s3.test/bucket/backups"])
  #expect(
    config.keyChangeWarning
      == "These backups keep your current recovery key: server.test, s3.test/bucket/backups. "
      + "Keep your current key to restore them.")
}

@Test func aRememberedFutoBackupOnTheProductionServerIsNamedByItsHost() {
  var config = testConfig()
  config.switchServer(to: AppConfig.productionServerURL)
  config.switchServer(to: testServerURL)
  #expect(config.backupsKeepingCurrentKey.isEmpty)
  config.switchServer(to: AppConfig.productionServerURL)
  #expect(config.backupsKeepingCurrentKey == ["server.test"])
  #expect(AppConfig.rememberedBackupName(AppConfig.productionServerURL.absoluteString) == "futo.cloud")
}

@Test func changingTheKeyMarksOnlyTheBackupsThatKeepTheOldOne() {
  var config = testBothConfig()
  config.stopS3Storage()
  config.markBackupsKeepingOldKey(fingerprint: previousKeyFingerprint)
  #expect(config.repositoriesByServer?[testS3Storage.destinationKey]?.oldKeyFingerprint == previousKeyFingerprint)
  #expect(config.oldKeyFingerprint == nil)
  #expect(config.backupsKeepingCurrentKey.isEmpty)
  #expect(config.keyChangeWarning == nil)

  config.markBackupsKeepingOldKey(fingerprint: "newer-key")
  #expect(config.repositoriesByServer?[testS3Storage.destinationKey]?.oldKeyFingerprint == previousKeyFingerprint)
}

@Test func resumingAStoppedS3BackupThatKeptTheOldKeyWaitsForThatKey() {
  var config = testBothConfig()
  config.stopS3Storage()
  config.markBackupsKeepingOldKey(fingerprint: previousKeyFingerprint)
  config.useS3Storage(testS3Storage)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
  #expect(config.oldKeyFingerprint(for: .s3) == previousKeyFingerprint)
  #expect(config.destinationAwaitingOldKey(signedIn: true) == .s3)
  #expect(config.activeDestinations(signedIn: true) == [.futo])
  #expect(config.keyRotationTargets == [.futo])

  config.stopS3Storage()
  #expect(config.destinationAwaitingOldKey(signedIn: true) == nil)
  #expect(config.repositoriesByServer?[testS3Storage.destinationKey]?.oldKeyFingerprint == previousKeyFingerprint)

  config.useS3Storage(testS3Storage)
  config.clearOldKey(for: .s3)
  #expect(config.destinationAwaitingOldKey(signedIn: true) == nil)
  #expect(config.activeDestinations(signedIn: true) == [.futo, .s3])
  config.stopS3Storage()
  #expect(config.repositoriesByServer?[testS3Storage.destinationKey]?.oldKeyFingerprint == nil)
}

@Test func switchingBackToAnS3LocationThatKeptTheOldKeyWaitsForThatKey() {
  var config = testS3Config()
  config.useS3Storage(otherS3Storage)
  config.setRepositoryId("s3-repo-2", for: .s3)
  config.markBackupsKeepingOldKey(fingerprint: previousKeyFingerprint)
  #expect(config.destinationAwaitingOldKey(signedIn: false) == nil)

  config.useS3Storage(testS3Storage)
  #expect(config.repositoryId(for: .s3) == "s3-repo")
  #expect(config.destinationAwaitingOldKey(signedIn: false) == .s3)
  #expect(config.activeDestinations(signedIn: false).isEmpty)
}

@Test func switchingBackToAFutoServerThatKeptTheOldKeyWaitsForThatKey() {
  var config = testConfig()
  config.switchServer(to: AppConfig.devServerURL)
  config.repositoryId = "dev-repo"
  config.markBackupsKeepingOldKey(fingerprint: previousKeyFingerprint)

  config.switchServer(to: testServerURL)
  #expect(config.repositoryId == "repo-1")
  #expect(config.destinationAwaitingOldKey(signedIn: true) == .futo)
  #expect(config.destinationAwaitingOldKey(signedIn: false) == nil)
  #expect(config.activeDestinations(signedIn: true).isEmpty)

  config.futoStopped = true
  #expect(config.destinationAwaitingOldKey(signedIn: true) == nil)
  config.futoStopped = nil
  config.clearOldKey(for: .futo)
  #expect(config.activeDestinations(signedIn: true) == [.futo])
  config.switchServer(to: AppConfig.devServerURL)
  #expect(config.repositoriesByServer?[testServerURL.absoluteString]?.oldKeyFingerprint == nil)
}

@Test func aBackupIsRetainedWhileItIsConfiguredStoppedOrRemembered() {
  var config = testBothConfig()
  #expect(config.remembers(repositoryId: "s3-repo"))
  config.stopS3Storage()
  #expect(config.remembers(repositoryId: "s3-repo"))
  config.futoStopped = true
  #expect(config.remembers(repositoryId: "repo-1"))
  #expect(config.keepsBackup(besides: .s3))
  config.useS3Storage(testS3Storage)
  config.forgetBackup(of: .s3)
  #expect(!config.remembers(repositoryId: "s3-repo"))
}

@Test(arguments: [
  (BackupStatus.complete, String?.none, false),
  (.complete, "Could not delete old snapshots: locked", true),
  (.warn, "Could not read 2 files", true),
  (.failed, "bucket is gone", false),
])
func aRunWithAMessageCarriesWarnings(status: BackupStatus, message: String?, warns: Bool) {
  var record = run(status)
  record.message = message
  #expect(record.hasWarnings == warns)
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
