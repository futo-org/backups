import Foundation
import Testing

@testable import BackupsCore

struct DeviceCloudTests {
  @Test func sharedSignInIsOwnedByTheMacApp() async throws {
    let session = InMemorySecretStore([.accessToken: "synthetic"])
    let cloud = DeviceCloud(cache: URL(fileURLWithPath: "/tmp"), home: "/test", managed: true, session: session)
    #expect(try cloud.signedIn())
    await #expect(throws: DeviceFailure.self) { try await cloud.signIn { _ in } }
    await #expect(throws: DeviceFailure.self) { try await cloud.signOut() }
    #expect(try session.get(.accessToken) == "synthetic")
    try session.delete(.accessToken)
    #expect(try !cloud.signedIn())
  }

  @Test func repositoriesMatchLinuxByDeviceAndOwner() {
    let owner = AuthInfo(id: "owner", name: "Test", email: "test@example.invalid")
    let pad = DeviceFixture.device.id
    let phone = "00000000-0000000000000002"
    let names = DeviceAccount(user: owner, repositories: [])
    let a = RemoteRepository(id: "a", name: names.repositoryName(for: pad), worm: false)
    let b = RemoteRepository(id: "b", name: names.repositoryName(for: phone), worm: false)
    let legacy = RemoteRepository(id: "old", name: "FUTO Devices 11111111", worm: false)
    let account = DeviceAccount(user: owner, repositories: [legacy, b, a])
    #expect(a.name == "FUTO Devices v1-5781b8d906f5d6fc2080a407d01fef75")
    #expect(account.destination(for: pad)?.id == "a")
    #expect(account.destination(for: phone)?.id == "b")
    #expect(account.destination(for: "unassigned") == nil)
    #expect(DeviceAccount(user: owner, repositories: [a, a]).destination(for: pad) == nil)
    #expect(names.repositoryName(for: "ABC") == names.repositoryName(for: "abc"))
  }

  @Test func usesDedicatedRootsWithoutPruning() throws {
    let tmp = URL(filePath: "/tmp/test")
    let cloud = DeviceCloud(cache: tmp, home: "/fake", session: InMemorySecretStore())
    let config = cloud.config("FUTO Devices Test", repository: "test", folder: tmp)
    #expect(config.telemetryConsentedAt == nil)
    var consenting = cloud
    let consent = Date(timeIntervalSince1970: 1234)
    consenting.telemetryConsentedAt = consent
    #expect(consenting.config("FUTO Devices Test").telemetryConsentedAt == consent)
    #expect(config.folders == [tmp.path])
    #expect(config.snapshotRetention == .keepAll)
    #expect(config.schedule == .manual)
    #expect(!config.usesDiskSnapshots)
    #expect(!config.excludes.contains("*.db"))
    #expect(try !cloud.signedIn())
    #expect(throws: EngineError.noRepository) {
      try cloud.savedKey(RemoteRepository(id: "other", name: "Mac", worm: false))
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FUTO_DEVICES_FIXTURE"] == "1"))
  func loopbackRoundTrip() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let keyStore = InMemorySecretStore()
    let cloud = DeviceCloud(
      cache: f.root.appending(path: "cache"), home: f.root.path,
      endpoint: URL(string: "http://127.0.0.1:9117/meta")!, session: InMemorySecretStore(), keys: { _ in keyStore },
      locate: { HelperLocator.locate($0) })
    _ = try await cloud.signIn { _ in }
    let key = RepositoryKeys.generateMasterKey()
    let interrupted = DeviceCloud(
      cache: f.root.appending(path: "cache"), home: f.root.path,
      endpoint: URL(string: "http://127.0.0.1:9117/meta")!, session: InMemorySecretStore(), keys: { _ in keyStore },
      locate: { $0 == .restic ? URL(fileURLWithPath: "/usr/bin/false") : HelperLocator.locate($0) })
    _ = try await interrupted.signIn { _ in }
    await #expect(throws: EngineError.self) {
      try await interrupted.create(for: DeviceFixture.device.id, key: key, confirmation: key)
    }
    let pending = try #require(try await cloud.refresh().destination(for: DeviceFixture.device.id))
    #expect(try cloud.savedKey(pending) == nil)
    let repository = try await cloud.create(for: DeviceFixture.device.id, key: key, confirmation: key)
    #expect(repository.id == pending.id)
    let otherKey = RepositoryKeys.generateMasterKey()
    await #expect(throws: DeviceFailure.self) {
      try await cloud.create(for: DeviceFixture.device.id, key: otherKey, confirmation: otherKey)
    }
    #expect(try cloud.savedKey(repository) == key)
    await #expect(throws: DeviceFailure.self) {
      try await cloud.create(for: DeviceFixture.device.id, key: key, confirmation: key)
    }
    let other = ConnectedDevice(id: "00000000-0000000000000002", name: "Test iPhone", wireless: false)
    await #expect(throws: DeviceFailure.self) { try await cloud.stream(other, full: false, to: repository) { _ in } }
    let library = DeviceLibrary(root: f.destination)
    let payload = f.source.appending(path: "ab/" + String(repeating: "ab", count: 19) + "01")
    try Data(repeating: 65, count: 2 * 1024 * 1024).write(to: payload)
    try Data("Signature: 8a477f597d28d172789f06886806bc55".utf8)
      .write(to: f.source.appending(path: "ab/CACHEDIR.TAG"))
    let copy = try await library.importFinder(f.source)
    let uploaded = try await cloud.upload(copy, from: library, to: repository) { _ in }
    let snapshots = try await cloud.snapshots(repository)
    let snapshot = try #require(snapshots.first)
    #expect(uploaded.cloud?.snapshot == snapshot.id || uploaded.cloud?.snapshot == snapshot.shortId)
    #expect(snapshot.hostname.contains(DeviceFixture.device.name))
    try DeviceFixture.write(f.source, version: 2)
    let second = try await library.importFinder(f.source)
    let repeated = try await cloud.upload(second, from: library, to: repository) { _ in }
    let initialBytes = try #require(uploaded.cloud?.added)
    let repeatBytes = try #require(repeated.cloud?.added)
    #expect(initialBytes >= 2 * 1024 * 1024)
    #expect(repeatBytes < 64 * 1024)
    #expect(repeated.cloud?.snapshot != uploaded.cloud?.snapshot)
    #expect(try await cloud.snapshots(repository).count == 2)
    print("Repository data added before compression", initialBytes, repeatBytes)
    try keyStore.delete(.masterKey)
    try await cloud.unlock(repository, input: key)
    let restored = try await cloud.recover(snapshot, from: repository, into: library) { _ in }
    #expect(restored.inventory == copy.inventory)
    #expect(restored.device == copy.device)
    try await cloud.signOut()
    #expect(try !cloud.signedIn())
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FUTO_DEVICE_TEST_HELPER"] != nil))
  func streamAndRecoverTwoVersions() async throws {
    let helper = try #require(ProcessInfo.processInfo.environment["FUTO_DEVICE_TEST_HELPER"])
    let f = try DeviceFixture()
    defer { f.clean() }
    let keys = InMemorySecretStore()
    let cloud = DeviceCloud(
      cache: f.root.appending(path: "cache"), home: f.root.path,
      endpoint: URL(string: "http://127.0.0.1:9117/meta")!, streamTool: URL(fileURLWithPath: helper),
      session: InMemorySecretStore([.accessToken: "fixture-owner-streamAndRecoverTwoVersions"]), keys: { _ in keys },
      locate: { HelperLocator.locate($0) })
    let key = RepositoryKeys.generateMasterKey()
    let repo = try await cloud.create(for: DeviceFixture.device.id, key: key, confirmation: key)
    let cacheLibrary = DeviceLibrary(root: f.root.appending(path: "staging"))
    _ = try await cacheLibrary.list()
    let staged = DeviceUpload(
      directory: cacheLibrary.root.appending(path: ".upload-" + UUID().uuidString),
      metadata: .init(device: DeviceFixture.device, repository: repo.id))
    try FileManager.default.createDirectory(
      at: staged.directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    try JSONEncoder().encode(staged.metadata).write(to: staged.directory.appending(path: "request.json"))
    let first = try await cloud.stream(DeviceFixture.device, full: false, to: repo, cache: staged) { _ in }
    try await cacheLibrary.finishUpload(staged, confirmed: nil)
    let reopened = DeviceLibrary(root: cacheLibrary.root)
    let saved = try #require(try await reopened.pendingUploads().first)
    let absent = ConnectedDevice(id: DeviceFixture.device.id, name: "Disconnected", wireless: true)
    let resumed = try await cloud.stream(absent, full: false, to: repo, cache: saved, resume: true) { _ in }
    #expect(first.snapshot == resumed.snapshot)
    try await reopened.finishUpload(saved, confirmed: resumed)
    #expect(try await reopened.pendingUploads().isEmpty)
    let disconnected = ConnectedDevice(id: DeviceFixture.device.id, name: "Interrupted test", wireless: true)
    await #expect(throws: DeviceFailure.self) { try await cloud.stream(disconnected, full: false, to: repo) { _ in } }
    #expect(try await cloud.snapshots(repo).map(\.id) == [first.snapshot])
    let second = try await cloud.stream(DeviceFixture.device, full: false, to: repo) { _ in }
    #expect(first.snapshot != second.snapshot)
    #expect(try #require(second.added) < 64 * 1024)
    #expect(!FileManager.default.fileExists(atPath: f.destination.path))
    let library = DeviceLibrary(root: f.destination)
    let snapshots = try await cloud.snapshots(repo)
    #expect(snapshots.count == 2)
    for (index, receipt) in [first, second].enumerated() {
      let snap = try #require(snapshots.first { $0.id == receipt.snapshot })
      let recovered = try await cloud.recover(snap, from: repo, into: library) { _ in }
      #expect(recovered.inventory.format == "futo-iphone-v2")
      let folder = try await library.export(recovered, into: f.root)
      let bytes = try Data(contentsOf: folder.appending(path: "cd/" + String(repeating: "cd", count: 20)))
      #expect(bytes == Data("revision-\(index+1)".utf8))
      let original = try Data(contentsOf: folder.appending(path: DeviceFixture.file))
      #expect(original == Data(String(repeating: "data", count: 512 * 1024).utf8))
      let stored = try await library.verified(recovered)
      try Data([7]).write(to: stored.appending(path: "futo-iphone.digests"))
      await #expect(throws: DeviceFailure.self) { try await library.verified(recovered) }
    }
    try await cloud.signOut()
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FUTO_DEVICE_NETWORK_DIR"] != nil))
  func routeChangeRecoversStalledStream() async throws {
    let environment = ProcessInfo.processInfo.environment
    let helper = try #require(environment["FUTO_DEVICE_TEST_HELPER"])
    let folder = URL(fileURLWithPath: try #require(environment["FUTO_DEVICE_NETWORK_DIR"]))
    let fixture = try DeviceFixture()
    defer { fixture.clean() }
    let keys = InMemorySecretStore()
    let changes = FakeNetworkChanges()
    let cloud = DeviceCloud(
      cache: fixture.root.appending(path: "cache"), home: fixture.root.path,
      endpoint: URL(string: "http://127.0.0.1:9117/meta")!, streamTool: URL(fileURLWithPath: helper),
      networkChanges: { changes.stream() },
      session: InMemorySecretStore([.accessToken: "fixture-owner-routeChangeRecoversStalledStream"]),
      keys: { _ in keys }, locate: { HelperLocator.locate($0) })
    let key = RepositoryKeys.generateMasterKey()
    let repo = try await cloud.create(for: DeviceFixture.device.id, key: key, confirmation: key)
    let armed = folder.appending(path: repo.id + ".arm")
    let pending = folder.appending(path: repo.id + ".pending")
    let interrupted = folder.appending(path: repo.id + ".interrupted")
    try Data().write(to: armed)
    async let capture = cloud.stream(DeviceFixture.device, full: true, to: repo) { _ in }
    for _ in 0..<400 {
      if FileManager.default.fileExists(atPath: pending.path) { break }
      try await Task.sleep(for: .milliseconds(50))
    }
    try #require(FileManager.default.fileExists(atPath: pending.path))
    changes.change()
    let receipt = try await capture
    #expect(FileManager.default.fileExists(atPath: interrupted.path))
    let snapshots = try await cloud.snapshots(repo)
    #expect(snapshots.map(\.id) == [receipt.snapshot])
    let library = DeviceLibrary(root: fixture.destination)
    let snapshot = try #require(snapshots.first)
    let copy = try await cloud.recover(snapshot, from: repo, into: library) { _ in }
    let restored = try await library.export(copy, into: fixture.root)
    let payload = try Data(contentsOf: restored.appending(path: DeviceFixture.file))
    #expect(payload == Data(String(repeating: "data", count: 512 * 1024).utf8))
    #expect(changes.terminatedCount == 1)
    try await cloud.signOut()
  }
}
