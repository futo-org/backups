import Foundation

public enum Destination: String, Codable, CaseIterable, Comparable, Sendable {
  case futo
  case s3

  public var title: String {
    switch self {
    case .futo: "FUTO Backups"
    case .s3: "Your own S3 storage"
    }
  }

  public var titleInSentence: String {
    switch self {
    case .futo: "FUTO Backups"
    case .s3: "your own S3 storage"
    }
  }

  public static func < (lhs: Destination, rhs: Destination) -> Bool {
    allCases.firstIndex(of: lhs)! < allCases.firstIndex(of: rhs)!
  }
}

public enum DestinationOrder: String, Codable, CaseIterable, Sendable {
  case futoFirst
  case s3First
  case together

  public var title: String {
    switch self {
    case .futoFirst: "FUTO Backups first, then your own S3 storage"
    case .s3First: "Your own S3 storage first, then FUTO Backups"
    case .together: "Both at the same time"
    }
  }

  public var runsTogether: Bool { self == .together }

  public func sorted(_ destinations: [Destination]) -> [Destination] {
    let sorted = destinations.sorted()
    return self == .s3First ? sorted.reversed() : sorted
  }
}

public struct BackupRun: Equatable, Sendable {
  public var records: [Destination: RunRecord]

  public init(records: [Destination: RunRecord]) {
    self.records = records
  }

  public var status: BackupStatus { BackupStatus.worst(of: records.values.map(\.status)) ?? .failed }

  public var destinations: [Destination] { records.keys.sorted() }
}

extension BackupStatus {
  var severity: Int {
    switch self {
    case .complete: 0
    case .skipped, .cancelled, .incomplete: 1
    case .warn: 2
    case .failed: 3
    }
  }

  public static func worst(of statuses: [BackupStatus]) -> BackupStatus? {
    statuses.reduce(nil) { worst, status in
      guard let worst, worst.severity >= status.severity else { return status }
      return worst
    }
  }
}

extension AppConfig {
  public var usesFuto: Bool { futoStopped != true }

  public func repositoryId(for destination: Destination) -> String? {
    switch destination {
    case .futo: repositoryId
    case .s3: s3Storage == nil ? nil : s3Repository?.id
    }
  }

  public mutating func setRepositoryId(_ id: String?, for destination: Destination) {
    switch destination {
    case .futo:
      repositoryId = id
    case .s3:
      guard let id else {
        s3Repository = nil
        return
      }
      if s3Repository?.id != id {
        s3Repository = RememberedRepository(id: id)
      }
    }
  }

  public func lastRun(for destination: Destination) -> RunRecord? {
    switch destination {
    case .futo: lastRun
    case .s3: s3Repository?.lastRun
    }
  }

  public mutating func record(_ run: BackupRun) {
    for (destination, record) in run.records {
      switch destination {
      case .futo: lastRun = record
      case .s3: s3Repository?.lastRun = record
      }
    }
  }

  public func failureNotifiedAt(for destination: Destination) -> Date? {
    switch destination {
    case .futo: failureNotifiedAt
    case .s3: s3Repository?.failureNotifiedAt
    }
  }

  public mutating func setFailureNotifiedAt(_ date: Date?, for destination: Destination) {
    switch destination {
    case .futo: failureNotifiedAt = date
    case .s3: s3Repository?.failureNotifiedAt = date
    }
  }

  public var destinationsWithRepositories: [Destination] {
    Destination.allCases.filter { repositoryId(for: $0) != nil }
  }

  public func activeDestinations(signedIn: Bool) -> [Destination] {
    Destination.allCases.filter { isActive($0, signedIn: signedIn) }
  }

  public func isActive(_ destination: Destination, signedIn: Bool) -> Bool {
    guard oldKeyFingerprint(for: destination) == nil else { return false }
    switch destination {
    case .futo: return signedIn && usesFuto && repositoryId != nil
    case .s3: return repositoryId(for: .s3) != nil
    }
  }

  public func oldKeyFingerprint(for destination: Destination) -> String? {
    switch destination {
    case .futo: repositoryId == nil ? nil : oldKeyFingerprint
    case .s3: repositoryId(for: .s3) == nil ? nil : s3Repository?.oldKeyFingerprint
    }
  }

  public func destinationAwaitingOldKey(signedIn: Bool) -> Destination? {
    Destination.allCases.first { wants($0, signedIn: signedIn) && oldKeyFingerprint(for: $0) != nil }
  }

  public mutating func clearOldKey(for destination: Destination) {
    switch destination {
    case .futo:
      oldKeyFingerprint = nil
      repositoriesByServer?[serverURL.absoluteString]?.oldKeyFingerprint = nil
    case .s3:
      s3Repository?.oldKeyFingerprint = nil
      if let storage = s3Storage {
        repositoriesByServer?[storage.destinationKey]?.oldKeyFingerprint = nil
      }
    }
  }

  public var keyRotationTargets: [Destination] {
    destinationsWithRepositories.filter { oldKeyFingerprint(for: $0) == nil }
  }

  public var backupsKeepingCurrentKey: [String] {
    rememberedKeysKeepingCurrentKey.map(Self.rememberedBackupName)
  }

  public var keyChangeWarning: String? {
    let names = backupsKeepingCurrentKey
    switch names.count {
    case 0:
      return nil
    case 1:
      return "This backup keeps your current recovery key: \(names[0]). Keep your current key to restore it."
    default:
      return "These backups keep your current recovery key: \(names.joined(separator: ", ")). "
        + "Keep your current key to restore them."
    }
  }

  @discardableResult
  public mutating func markBackupsKeepingOldKey(fingerprint: String) -> Bool {
    let keys = rememberedKeysKeepingCurrentKey
    for key in keys {
      repositoriesByServer?[key]?.oldKeyFingerprint = fingerprint
    }
    return !keys.isEmpty
  }

  @discardableResult
  public mutating func clearOldKeys(matching fingerprint: String) -> Bool {
    var cleared = false
    if oldKeyFingerprint == fingerprint {
      oldKeyFingerprint = nil
      cleared = true
    }
    if s3Repository?.oldKeyFingerprint == fingerprint {
      s3Repository?.oldKeyFingerprint = nil
      cleared = true
    }
    for (key, repository) in repositoriesByServer ?? [:] where repository.oldKeyFingerprint == fingerprint {
      repositoriesByServer?[key]?.oldKeyFingerprint = nil
      cleared = true
    }
    return cleared
  }

  public func remembers(repositoryId id: String) -> Bool {
    repositoryId == id || s3Repository?.id == id || repositoriesByServer?.values.contains { $0.id == id } == true
  }

  private var rememberedKeysKeepingCurrentKey: [String] {
    let reKeyed = Set(keyRotationTargets.compactMap { repositoryId(for: $0) })
    return (repositoriesByServer ?? [:])
      .filter { $0.value.oldKeyFingerprint == nil && !reKeyed.contains($0.value.id) }
      .map(\.key)
      .sorted()
  }

  static func rememberedBackupName(_ key: String) -> String {
    guard key.hasPrefix("s3:") else {
      return URL(string: key).map(serverDisplayName) ?? key
    }
    let location = key.dropFirst("s3:".count)
    guard let schemeEnd = location.range(of: "://") else { return String(location) }
    return String(location[schemeEnd.upperBound...])
  }

  public func wants(_ destination: Destination, signedIn: Bool) -> Bool {
    switch destination {
    case .futo: signedIn && usesFuto
    case .s3: s3Storage != nil
    }
  }

  public func displayName(for destination: Destination) -> String {
    switch destination {
    case .futo: serverDisplayName
    case .s3: s3Storage?.hostDisplayName ?? previousS3Storage?.hostDisplayName ?? Destination.s3.title
    }
  }

  public mutating func useS3Storage(_ storage: S3Storage) {
    if let current = s3Storage, current.destinationKey == storage.destinationKey {
      s3Storage = storage
      return
    }
    rememberS3Repository()
    s3Storage = storage
    previousS3Storage = nil
    s3Repository = repositoriesByServer?[storage.destinationKey].map {
      RememberedRepository(id: $0.id, lastRun: $0.lastRun, oldKeyFingerprint: $0.oldKeyFingerprint)
    }
  }

  public mutating func stopS3Storage() {
    guard let storage = s3Storage else { return }
    rememberS3Repository()
    previousS3Storage = storage
    s3Storage = nil
    s3Repository = nil
  }

  public mutating func forgetS3Repository() {
    guard let storage = s3Storage else { return }
    forgetRememberedRepository(at: storage.destinationKey)
    s3Repository = nil
  }

  public func recoveryKeyChangeBlocker(signedIn: Bool) -> String? {
    if repositoryId != nil, !signedIn, repositoryId(for: .s3) != nil {
      return "Sign in to FUTO Backups to change the recovery key. Your backup there uses it too."
    }
    return nil
  }

  public var keepsAnyBackup: Bool {
    repositoryId != nil || s3Repository != nil || repositoriesByServer?.isEmpty == false
  }

  public func keepsBackup(besides destination: Destination) -> Bool {
    var remaining = self
    remaining.forgetBackup(of: destination)
    return remaining.keepsAnyBackup
  }

  public mutating func forgetBackup(of destination: Destination) {
    switch destination {
    case .futo:
      forgetRememberedRepository(at: serverURL.absoluteString)
      repositoryId = nil
      lastRun = nil
      failureNotifiedAt = nil
      oldKeyFingerprint = nil
    case .s3:
      forgetS3Repository()
      stopS3Storage()
    }
  }

  private mutating func forgetRememberedRepository(at key: String) {
    repositoriesByServer?[key] = nil
    if repositoriesByServer?.isEmpty == true {
      repositoriesByServer = nil
    }
  }

  private mutating func rememberS3Repository() {
    guard let storage = s3Storage, let repository = s3Repository else { return }
    var remembered = repositoriesByServer ?? [:]
    remembered[storage.destinationKey] = RememberedRepository(
      id: repository.id, lastRun: repository.lastRun, oldKeyFingerprint: repository.oldKeyFingerprint)
    repositoriesByServer = remembered
  }
}
