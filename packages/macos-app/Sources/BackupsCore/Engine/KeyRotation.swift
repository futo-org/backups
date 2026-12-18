import Darwin
import Foundation

public struct PendingKeyRemoval: Codable, Equatable, Sendable {
  public var destination: Destination
  public var repositoryId: String
  public var oldKeyId: String

  public init(destination: Destination, repositoryId: String, oldKeyId: String) {
    self.destination = destination
    self.repositoryId = repositoryId
    self.oldKeyId = oldKeyId
  }
}

public struct PendingKeyRotation: Codable, Equatable, Sendable {
  public var removals: [PendingKeyRemoval]
  public var previousMasterKey: String
  public var newMasterKey: String

  public init(removals: [PendingKeyRemoval], previousMasterKey: String, newMasterKey: String) {
    self.removals = removals
    self.previousMasterKey = previousMasterKey
    self.newMasterKey = newMasterKey
  }

  private enum CodingKeys: String, CodingKey {
    case removals, previousMasterKey, newMasterKey, repositoryId, oldKeyId
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    previousMasterKey = try container.decode(String.self, forKey: .previousMasterKey)
    newMasterKey = try container.decode(String.self, forKey: .newMasterKey)
    if let removals = try container.decodeIfPresent([PendingKeyRemoval].self, forKey: .removals) {
      self.removals = removals
    } else {
      removals = [
        PendingKeyRemoval(
          destination: .futo, repositoryId: try container.decode(String.self, forKey: .repositoryId),
          oldKeyId: try container.decode(String.self, forKey: .oldKeyId))
      ]
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(removals, forKey: .removals)
    try container.encode(previousMasterKey, forKey: .previousMasterKey)
    try container.encode(newMasterKey, forKey: .newMasterKey)
  }

  var futoRepositoryId: String? { removals.first { $0.destination == .futo }?.repositoryId }
}

public struct AbandonedKeys: Codable, Equatable, Sendable {
  public var destination: Destination
  public var repositoryId: String
  public var keptKeyIds: [String]

  public init(destination: Destination, repositoryId: String, keptKeyIds: [String]) {
    self.destination = destination
    self.repositoryId = repositoryId
    self.keptKeyIds = keptKeyIds
  }
}

public struct DestinationFailure: Error {
  public var destination: Destination
  public var error: any Error

  public init(destination: Destination, error: any Error) {
    self.destination = destination
    self.error = error
  }
}

public struct OldKeyMarks: Sendable {
  public var mark: @Sendable (_ fingerprint: String) async throws -> Void
  public var clear: @Sendable (_ fingerprint: String) async -> Void

  public init(
    mark: @escaping @Sendable (_ fingerprint: String) async throws -> Void,
    clear: @escaping @Sendable (_ fingerprint: String) async -> Void
  ) {
    self.mark = mark
    self.clear = clear
  }
}

public enum KeyRotationError: Error, Equatable, Sendable {
  case currentKeyNotFound
  case newKeyRejected
  case passwordFileFailed
  case pendingRotationUnreadable
  case oldKeyRejected
}

public enum KeyRotationOutcome: Equatable, Sendable {
  case complete
  case oldKeyRemovalPending
}

private enum KeyRotationStage: String {
  case resume
  case mark
  case list
  case add
  case verify
  case store
  case remove
}

extension BackupEngine {
  static let passwordDirectoryPrefix = "futo-backups-key-"

  public func changeMasterKey(
    to input: String, config: AppConfig, destinations: [Destination]? = nil, oldKeyMarks: OldKeyMarks? = nil
  ) async throws -> KeyRotationOutcome {
    if running {
      throw EngineError.busy
    }
    guard let newMasterKey = RepositoryKeys.normalizedMasterKey(input) else {
      throw RepositoryKeysError.invalidMasterKey
    }
    let targets = try (destinations ?? config.keyRotationTargets).sorted().map { destination in
      guard let repositoryId = config.repositoryId(for: destination) else { throw EngineError.noRepository }
      return (destination: destination, repositoryId: repositoryId)
    }
    guard !targets.isEmpty else {
      throw EngineError.noRepository
    }
    let futoRepositoryId = targets.first { $0.destination == .futo }?.repositoryId
    let token = futoRepositoryId == nil ? nil : try accessToken()
    _ = try requireMasterKey()
    running = true
    defer { running = false }
    let api = try await repositoryAPI(destination: .futo, config: config, token: token)
    removeStalePasswordDirectories()
    var stage = KeyRotationStage.resume
    var failing: Destination?
    var openSessions: [Session] = []
    var proposed: [AbandonedKeys] = []
    var oldMasterKey: String?
    var markedFingerprint: String?
    do {
      try await cleanUpAbandonedKeys(config: config, token: token)
      try await completePendingKeyRotation(config: config, token: token)
      let retained = try loadPendingKeyRotation()?.removals ?? []
      let previousMasterKey = try requireMasterKey()
      oldMasterKey = previousMasterKey
      guard previousMasterKey != newMasterKey else {
        return .complete
      }
      if let oldKeyMarks {
        stage = .mark
        let fingerprint = try RepositoryKeys.fingerprint(previousMasterKey)
        markedFingerprint = fingerprint
        try await oldKeyMarks.mark(fingerprint)
      }
      var removals: [PendingKeyRemoval] = []
      for target in targets {
        failing = target.destination
        stage = .list
        let oldSession = try await startSession(
          config: config, destination: target.destination, repositoryId: target.repositoryId,
          masterKey: previousMasterKey, token: token)
        let oldKeyId: String
        do {
          let keys = try await listKeys(oldSession.context)
          guard let current = keys.first(where: \.current) else {
            throw KeyRotationError.currentKeyNotFound
          }
          oldKeyId = current.id
          proposed.append(
            AbandonedKeys(
              destination: target.destination, repositoryId: target.repositoryId, keptKeyIds: keys.map(\.id)))
          stage = .add
          try await addKey(
            oldSession.context,
            password: try RepositoryKeys.password(masterKey: newMasterKey, repositoryId: target.repositoryId))
        } catch {
          await oldSession.stop()
          throw error
        }
        await oldSession.stop()
        stage = .verify
        let newSession = try await startSession(
          config: config, destination: target.destination, repositoryId: target.repositoryId,
          masterKey: newMasterKey, token: token)
        openSessions.append(newSession)
        try await verifyOpens(newSession.context)
        removals.append(
          PendingKeyRemoval(destination: target.destination, repositoryId: target.repositoryId, oldKeyId: oldKeyId))
      }
      failing = nil
      stage = .store
      try commit(
        PendingKeyRotation(
          removals: removals + retained, previousMasterKey: previousMasterKey, newMasterKey: newMasterKey))
      proposed = []
      stage = .remove
      var removalError: (any Error)?
      for (removal, session) in zip(removals, openSessions) {
        do {
          try await removeKey(removal.oldKeyId, context: session.context)
        } catch {
          removalError = removalError ?? error
        }
      }
      if removalError == nil {
        do {
          try storePendingRemovals(
            retained, previousMasterKey: previousMasterKey, newMasterKey: newMasterKey)
        } catch {
          removalError = error
        }
      }
      for session in openSessions {
        await session.stop()
      }
      if let futoRepositoryId {
        var data: [String: TelemetryValue] = [
          "repositoryId": .string(futoRepositoryId),
          "oldKeyRemoved": .bool(removalError == nil),
        ]
        if let removalError {
          data["error"] = .string(keyRotationErrorCode(removalError))
        }
        await report(api, config: config, "Changed recovery key", data)
      }
      return removalError == nil ? .complete : .oldKeyRemovalPending
    } catch {
      for session in openSessions {
        await session.stop()
      }
      if let oldMasterKey, !proposed.isEmpty {
        await revoke(proposed, config: config, masterKey: oldMasterKey, insteadOf: newMasterKey, token: token)
      }
      if let oldMasterKey, let markedFingerprint, let oldKeyMarks,
        !rotationCommitted(from: oldMasterKey, to: newMasterKey)
      {
        await oldKeyMarks.clear(markedFingerprint)
      }
      if let futoRepositoryId, failing != .s3 {
        await report(
          api, config: config, "Changed recovery key",
          [
            "repositoryId": .string(futoRepositoryId),
            "stage": .string(stage.rawValue),
            "error": .string(keyRotationErrorCode(error)),
          ])
      }
      if targets.count > 1, let failing {
        throw DestinationFailure(destination: failing, error: error)
      }
      throw error
    }
  }

  @discardableResult
  public func finishPendingKeyRotation(config: AppConfig) async throws -> Bool {
    let pending = try loadPendingKeyRotation()
    let abandoned = try loadAbandonedKeys()
    guard pending != nil || abandoned != nil else {
      return false
    }
    if running {
      throw EngineError.busy
    }
    let futoRepositoryId = pending?.futoRepositoryId.flatMap { $0 == config.repositoryId ? $0 : nil }
    let token: String? = futoRepositoryId == nil ? (try? accessToken()) : try accessToken()
    running = true
    defer { running = false }
    let api = try await repositoryAPI(destination: .futo, config: config, token: futoRepositoryId == nil ? nil : token)
    removeStalePasswordDirectories()
    do {
      let cleanedUp = try await cleanUpAbandonedKeys(config: config, token: token)
      guard try await completePendingKeyRotation(config: config, token: token) else {
        return cleanedUp
      }
    } catch {
      if let futoRepositoryId {
        await report(
          api, config: config, "Finished recovery key change",
          ["repositoryId": .string(futoRepositoryId), "error": .string(keyRotationErrorCode(error))])
      }
      throw error
    }
    if let futoRepositoryId {
      await report(api, config: config, "Finished recovery key change", ["repositoryId": .string(futoRepositoryId)])
    }
    return true
  }

  @discardableResult
  private func completePendingKeyRotation(config: AppConfig, token: String?) async throws -> Bool {
    guard let pending = try loadPendingKeyRotation() else {
      return false
    }
    let stored = try environment.secrets.get(.masterKey)
    let superseded = stored != nil && stored != pending.previousMasterKey && stored != pending.newMasterKey
    let current = pending.removals.filter { isReachable($0.destination, $0.repositoryId, in: config) }
    let retained = pending.removals.filter {
      !isReachable($0.destination, $0.repositoryId, in: config) && config.remembers(repositoryId: $0.repositoryId)
    }
    guard !superseded, !current.isEmpty || !retained.isEmpty else {
      try environment.secrets.delete(.pendingKeyRotation)
      return false
    }
    if stored != pending.newMasterKey {
      try environment.secrets.set(pending.newMasterKey, for: .masterKey)
    }
    var remaining = current
    for removal in current {
      do {
        try await withSession(
          config: config, destination: removal.destination, repositoryId: removal.repositoryId,
          masterKey: pending.newMasterKey, token: token
        ) { context in
          try await removeKey(removal.oldKeyId, context: context)
        }
      } catch {
        try? storePendingRemovals(
          remaining + retained, previousMasterKey: pending.previousMasterKey, newMasterKey: pending.newMasterKey)
        throw error
      }
      remaining.removeFirst()
    }
    try storePendingRemovals(
      retained, previousMasterKey: pending.previousMasterKey, newMasterKey: pending.newMasterKey)
    return !current.isEmpty
  }

  public func replaceOldKey(
    _ input: String, config: AppConfig, destination: Destination
  ) async throws -> KeyRotationOutcome {
    if running {
      throw EngineError.busy
    }
    guard let oldMasterKey = RepositoryKeys.normalizedMasterKey(input) else {
      throw RepositoryKeysError.invalidMasterKey
    }
    guard let repositoryId = config.repositoryId(for: destination) else {
      throw EngineError.noRepository
    }
    let token = try accessToken(for: destination)
    let masterKey = try requireMasterKey()
    running = true
    defer { running = false }
    removeStalePasswordDirectories()
    let oldSession = try await startSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: oldMasterKey, token: token)
    do {
      let opens = try await environment.restic.run(ResticCommand.catConfig(oldSession.context), onLine: { _ in })
      if opens.exitCode == ResticExitCode.wrongPassword {
        throw KeyRotationError.oldKeyRejected
      }
      try requireSuccess(opens)
      let oldKeyId = try await currentKeyId(oldSession.context)
      if oldMasterKey != masterKey {
        try journal(
          PendingKeyRemoval(destination: destination, repositoryId: repositoryId, oldKeyId: oldKeyId),
          masterKey: masterKey)
        try await addKey(
          oldSession.context, password: try RepositoryKeys.password(masterKey: masterKey, repositoryId: repositoryId))
      }
    } catch KeyRotationError.oldKeyRejected {
      await oldSession.stop()
      do {
        return try await removeJournaledKeys(
          config: config, destination: destination, repositoryId: repositoryId, masterKey: masterKey, token: token)
      } catch KeyRotationError.newKeyRejected {
        throw KeyRotationError.oldKeyRejected
      }
    } catch {
      await oldSession.stop()
      throw error
    }
    await oldSession.stop()
    return try await removeJournaledKeys(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: masterKey, token: token)
  }

  private func journal(_ removal: PendingKeyRemoval, masterKey: String) throws {
    let pending = try loadPendingKeyRotation()
    let removals = pending?.removals ?? []
    guard !removals.contains(removal) else { return }
    try storePendingRemovals(
      [removal] + removals, previousMasterKey: pending?.previousMasterKey ?? masterKey,
      newMasterKey: pending?.newMasterKey ?? masterKey)
  }

  private func removeJournaledKeys(
    config: AppConfig, destination: Destination, repositoryId: String, masterKey: String, token: String?
  ) async throws -> KeyRotationOutcome {
    let pending = try loadPendingKeyRotation()
    let journaled = (pending?.removals ?? []).filter {
      $0.destination == destination && $0.repositoryId == repositoryId
    }
    let unfinished = try await withSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: masterKey, token: token
    ) { context -> [PendingKeyRemoval] in
      try await verifyOpens(context)
      var unfinished: [PendingKeyRemoval] = []
      for removal in journaled {
        do {
          try await removeKey(removal.oldKeyId, context: context)
        } catch {
          unfinished.append(removal)
        }
      }
      return unfinished
    }
    let others = (pending?.removals ?? []).filter { !journaled.contains($0) }
    try storePendingRemovals(
      others + unfinished, previousMasterKey: pending?.previousMasterKey ?? masterKey,
      newMasterKey: pending?.newMasterKey ?? masterKey)
    return unfinished.isEmpty ? .complete : .oldKeyRemovalPending
  }

  public func settledMasterKeyFingerprint() throws -> String? {
    guard !running, let stored = try environment.secrets.get(.masterKey) else { return nil }
    if let pending = try loadPendingKeyRotation(), pending.newMasterKey != stored {
      return nil
    }
    return try RepositoryKeys.fingerprint(stored)
  }

  private func isReachable(_ destination: Destination, _ repositoryId: String, in config: AppConfig) -> Bool {
    config.repositoryId(for: destination) == repositoryId && config.oldKeyFingerprint(for: destination) == nil
  }

  private func storePendingRemovals(
    _ removals: [PendingKeyRemoval], previousMasterKey: String, newMasterKey: String
  ) throws {
    guard !removals.isEmpty else {
      try environment.secrets.delete(.pendingKeyRotation)
      return
    }
    let pending = PendingKeyRotation(
      removals: removals, previousMasterKey: previousMasterKey, newMasterKey: newMasterKey)
    try environment.secrets.set(
      String(decoding: try JSONEncoder().encode(pending), as: UTF8.self), for: .pendingKeyRotation)
  }

  private func revoke(
    _ proposed: [AbandonedKeys], config: AppConfig, masterKey: String, insteadOf newMasterKey: String,
    token: String?
  ) async {
    guard !rotationCommitted(from: masterKey, to: newMasterKey) else { return }
    var unrevoked: [AbandonedKeys] = []
    for keys in proposed {
      do {
        try await removeKeys(besides: keys, config: config, masterKey: masterKey, token: token)
      } catch {
        unrevoked.append(keys)
      }
    }
    guard !unrevoked.isEmpty else { return }
    let earlier = (try? loadAbandonedKeys()) ?? nil
    try? storeAbandonedKeys((earlier ?? []) + unrevoked)
  }

  private func rotationCommitted(from masterKey: String, to newMasterKey: String) -> Bool {
    do {
      return try environment.secrets.get(.masterKey) != masterKey
        || loadPendingKeyRotation()?.newMasterKey == newMasterKey
    } catch {
      return true
    }
  }

  @discardableResult
  private func cleanUpAbandonedKeys(config: AppConfig, token: String?) async throws -> Bool {
    guard let abandoned = try loadAbandonedKeys() else {
      return false
    }
    let masterKey = try requireMasterKey()
    var retained: [AbandonedKeys] = []
    var failure: (any Error)?
    for keys in abandoned {
      guard failure == nil, isReachable(keys.destination, keys.repositoryId, in: config) else {
        if failure != nil || config.remembers(repositoryId: keys.repositoryId) {
          retained.append(keys)
        }
        continue
      }
      do {
        try await removeKeys(besides: keys, config: config, masterKey: masterKey, token: token)
      } catch {
        failure = error
        retained.append(keys)
      }
    }
    try storeAbandonedKeys(retained)
    if let failure {
      throw failure
    }
    return retained.count < abandoned.count
  }

  private func removeKeys(
    besides keys: AbandonedKeys, config: AppConfig, masterKey: String, token: String?
  ) async throws {
    try await withSession(
      config: config, destination: keys.destination, repositoryId: keys.repositoryId, masterKey: masterKey,
      token: token
    ) { context in
      for key in try await listKeys(context) where !key.current && !keys.keptKeyIds.contains(key.id) {
        try await runChecked(ResticCommand.keyRemove(context, id: key.id))
      }
    }
  }

  private func withSession<Result: Sendable>(
    config: AppConfig, destination: Destination, repositoryId: String, masterKey: String, token: String?,
    _ body: (ResticContext) async throws -> Result
  ) async throws -> Result {
    let session = try await startSession(
      config: config, destination: destination, repositoryId: repositoryId, masterKey: masterKey, token: token)
    do {
      let result = try await body(session.context)
      await session.stop()
      return result
    } catch {
      await session.stop()
      throw error
    }
  }

  private func loadAbandonedKeys() throws -> [AbandonedKeys]? {
    guard let stored = try environment.secrets.get(.abandonedKeys) else {
      return nil
    }
    do {
      return try JSONDecoder().decode([AbandonedKeys].self, from: Data(stored.utf8))
    } catch {
      throw KeyRotationError.pendingRotationUnreadable
    }
  }

  private func storeAbandonedKeys(_ abandoned: [AbandonedKeys]) throws {
    guard !abandoned.isEmpty else {
      try environment.secrets.delete(.abandonedKeys)
      return
    }
    try environment.secrets.set(
      String(decoding: try JSONEncoder().encode(abandoned), as: UTF8.self), for: .abandonedKeys)
  }

  private func loadPendingKeyRotation() throws -> PendingKeyRotation? {
    guard let stored = try environment.secrets.get(.pendingKeyRotation) else {
      return nil
    }
    do {
      return try JSONDecoder().decode(PendingKeyRotation.self, from: Data(stored.utf8))
    } catch {
      throw KeyRotationError.pendingRotationUnreadable
    }
  }

  private func commit(_ pending: PendingKeyRotation) throws {
    let encoded = String(decoding: try JSONEncoder().encode(pending), as: UTF8.self)
    try environment.secrets.set(encoded, for: .pendingKeyRotation)
    do {
      try environment.secrets.set(pending.newMasterKey, for: .masterKey)
    } catch {
      try? environment.secrets.delete(.pendingKeyRotation)
      throw error
    }
  }

  private func currentKeyId(_ context: ResticContext) async throws -> String {
    guard let current = try await listKeys(context).first(where: \.current) else {
      throw KeyRotationError.currentKeyNotFound
    }
    return current.id
  }

  private func listKeys(_ context: ResticContext) async throws -> [ResticKey] {
    try ResticOutput.parseKeys(try await runChecked(ResticCommand.keyList(context)).stdout)
  }

  private func removeKey(_ id: String, context: ResticContext) async throws {
    guard try await listKeys(context).contains(where: { $0.id == id }) else {
      return
    }
    try await runChecked(ResticCommand.keyRemove(context, id: id))
  }

  private func verifyOpens(_ context: ResticContext) async throws {
    let result = try await environment.restic.run(ResticCommand.catConfig(context), onLine: { _ in })
    if result.exitCode == ResticExitCode.wrongPassword {
      throw KeyRotationError.newKeyRejected
    }
    try requireSuccess(result)
  }

  private func addKey(_ context: ResticContext, password: String) async throws {
    let directory = environment.temporaryDirectory.appendingPathComponent(
      Self.passwordDirectoryPrefix + UUID().uuidString)
    guard mkdir(directory.path, 0o700) == 0 else {
      throw KeyRotationError.passwordFileFailed
    }
    defer { try? FileManager.default.removeItem(at: directory) }
    let file = directory.appendingPathComponent("password")
    try writePrivately(password, to: file)
    try await runChecked(ResticCommand.keyAdd(context, newPasswordFile: file.path))
  }

  private func writePrivately(_ text: String, to url: URL) throws {
    let descriptor = open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard descriptor >= 0 else {
      throw KeyRotationError.passwordFileFailed
    }
    defer { close(descriptor) }
    let bytes = Array(text.utf8)
    let written = bytes.withUnsafeBytes { write(descriptor, $0.baseAddress, $0.count) }
    guard written == bytes.count else {
      throw KeyRotationError.passwordFileFailed
    }
  }

  private func removeStalePasswordDirectories() {
    let fileManager = FileManager.default
    let root = environment.temporaryDirectory
    guard let names = try? fileManager.contentsOfDirectory(atPath: root.path) else {
      return
    }
    for name in names where name.hasPrefix(Self.passwordDirectoryPrefix) {
      try? fileManager.removeItem(at: root.appendingPathComponent(name))
    }
  }

  @discardableResult
  private func runChecked(_ invocation: ResticInvocation) async throws -> ResticResult {
    let result = try await environment.restic.run(invocation, onLine: { _ in })
    try requireSuccess(result)
    return result
  }

  private func requireSuccess(_ result: ResticResult) throws {
    guard result.exitCode == ResticExitCode.success else {
      throw EngineError.restic(
        code: result.exitCode,
        message: ResticOutput.errorMessage(stderr: result.stderr, exitCode: result.exitCode))
    }
  }

  private func keyRotationErrorCode(_ error: any Error) -> String {
    if case .restic(let code, _) = error as? EngineError {
      return "restic exit \(code)"
    }
    if error is CancellationError {
      return "cancelled"
    }
    if error is EngineError || error is KeyRotationError || error is SecretStoreError
      || error is RepositoryKeysError
    {
      return String(describing: error)
    }
    return String(describing: type(of: error))
  }
}
