import Foundation
import Testing

@testable import BackupsCore

private final class HeldWriteSecretStore: SecretStore, @unchecked Sendable {
  private let lock = NSLock()
  private let inner: InMemorySecretStore
  private let release = DispatchSemaphore(value: 0)
  private var writesStarted = 0

  init(_ values: [SecretKey: String]) {
    inner = InMemorySecretStore(values)
  }

  var hasStartedWriting: Bool { lock.withLock { writesStarted > 0 } }

  func releaseWrite() {
    release.signal()
  }

  func get(_ key: SecretKey) throws -> String? {
    try inner.get(key)
  }

  func set(_ value: String, for key: SecretKey) throws {
    lock.withLock { writesStarted += 1 }
    release.wait()
    try inner.set(value, for: key)
  }

  func delete(_ key: SecretKey) throws {
    try inner.delete(key)
  }
}

private func draft(secret: String = "new-secret") -> S3StorageDraft {
  var draft = S3StorageDraft(testS3Storage)
  draft.endpoint = "https://s3.other.test"
  draft.accessKeyId = "AKIDNEW"
  draft.secretAccessKey = secret
  return draft
}

@MainActor
@Test func aStorageChangeIsReservedWhileItsSecretIsWritten() async throws {
  let store = HeldWriteSecretStore([.s3SecretAccessKey: testS3Secret])
  let change = S3StorageChange(vault: SecretVault(store: store))
  var applied: [S3Storage] = []

  let changing = Task { await change.change(to: draft(), canChange: { true }) { applied.append($0) } }
  while !store.hasStartedWriting { await Task.yield() }

  #expect(change.isChanging)
  #expect(await change.change(to: draft(secret: "other"), canChange: { true }) { applied.append($0) } == .busy)
  store.releaseWrite()

  let expected = try draft().storage()
  #expect(await changing.value == .changed(expected))
  #expect(applied == [expected])
  #expect(!change.isChanging)
  #expect(try store.get(.s3SecretAccessKey) == "new-secret")
}

@MainActor
@Test func aChangeRefusedAfterItsSecretIsWrittenPutsThePreviousSecretBack() async throws {
  let store = InMemorySecretStore([.s3SecretAccessKey: testS3Secret])
  let change = S3StorageChange(vault: SecretVault(store: store))
  var checks = 0
  var applied = false

  let result = await change.change(
    to: draft(),
    canChange: {
      checks += 1
      return checks == 1
    }
  ) { _ in applied = true }

  #expect(result == .busy)
  #expect(!applied)
  #expect(try store.get(.s3SecretAccessKey) == testS3Secret)
  #expect(!change.isChanging)
}

@MainActor
@Test func aRefusedFirstChangeLeavesNoSecretBehind() async throws {
  let store = InMemorySecretStore()
  let change = S3StorageChange(vault: SecretVault(store: store))
  var checks = 0

  let result = await change.change(
    to: draft(),
    canChange: {
      checks += 1
      return checks == 1
    }
  ) { _ in }

  #expect(result == .busy)
  #expect(try store.get(.s3SecretAccessKey) == nil)
}

@MainActor
@Test func aFailedSecretWriteKeepsThePreviousSecretAndConfig() async throws {
  let store = HookedSecretStore([.s3SecretAccessKey: testS3Secret])
  store.failWrites(to: .s3SecretAccessKey)
  let change = S3StorageChange(vault: SecretVault(store: store))
  var applied = false

  let result = await change.change(to: draft(), canChange: { true }) { _ in applied = true }

  guard case .failed = result else {
    Issue.record("Expected a failed change, got \(result)")
    return
  }
  #expect(!applied)
  #expect(store.values[.s3SecretAccessKey] == testS3Secret)
  #expect(!change.isChanging)
}

@MainActor
@Test func aBusyAppRefusesTheChangeBeforeWritingTheSecret() async throws {
  let store = InMemorySecretStore([.s3SecretAccessKey: testS3Secret])
  let change = S3StorageChange(vault: SecretVault(store: store))
  var applied = false

  #expect(await change.change(to: draft(), canChange: { false }) { _ in applied = true } == .busy)
  #expect(!applied)
  #expect(try store.get(.s3SecretAccessKey) == testS3Secret)
}

@MainActor
@Test func anInvalidDraftWritesNoSecret() async throws {
  let store = InMemorySecretStore([.s3SecretAccessKey: testS3Secret])
  let change = S3StorageChange(vault: SecretVault(store: store))
  var invalid = draft()
  invalid.bucket = " "

  #expect(await change.change(to: invalid, canChange: { true }) { _ in } == .invalid(.missingBucket))
  #expect(try store.get(.s3SecretAccessKey) == testS3Secret)
}
