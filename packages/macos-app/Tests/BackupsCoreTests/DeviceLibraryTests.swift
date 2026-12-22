import Foundation
import Testing

@testable import BackupsCore

struct DeviceFixture {
  static let device = ConnectedDevice(id: "00000000-0000000000000001", name: "Test iPhone", wireless: false)
  static let file = "ab/" + String(repeating: "ab", count: 20)
  let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  var source: URL { root.appending(path: "source") }
  var destination: URL { root.appending(path: "library") }

  init() throws {
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
    try Self.write(source)
  }

  func clean() { try? FileManager.default.removeItem(at: root) }

  static func write(_ folder: URL, version: Int = 1, encrypted: Any = true, state: String = "finished") throws {
    try FileManager.default.createDirectory(at: folder.appending(path: "ab"), withIntermediateDirectories: true)
    let plists: [String: [String: Any]] = [
      "Info": ["Target Identifier": device.id, "Unique Identifier": device.id, "Device Name": device.name],
      "Status": ["SnapshotState": state, "UUID": String(version)],
      "Manifest": ["IsEncrypted": encrypted, "ManifestKey": Data([1]), "BackupKeyBag": Data([2])],
    ]
    for (name, values) in plists {
      try PropertyListSerialization.data(fromPropertyList: values, format: .binary, options: 0)
        .write(to: folder.appending(path: name + ".plist"))
    }
    try Data([1]).write(to: folder.appending(path: "Manifest.db"))
    try Data("Opaque payload \(version)".utf8).write(to: folder.appending(path: file))
  }

  static func fake(_ capture: @escaping @Sendable (URL) throws -> Void) -> DeviceTools {
    DeviceTools { name, args in
      if name == "ideviceinfo" {
        return try PropertyListSerialization.data(fromPropertyList: true, format: .xml, options: 0)
      }
      if name == "idevicebackup2", let path = args.last {
        try capture(URL(fileURLWithPath: path).appending(path: device.id))
      }
      return Data()
    }
  }
}

struct DeviceLibraryTests {
  @Test func importExportAndDetectCorruption() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination)
    let copy = try await library.importFinder(f.source)
    #expect(copy.inventory.files == 5)
    #expect(try await library.list() == [copy])
    let output = try await library.export(copy, into: f.root)
    #expect(try DeviceArchive.inventory(output) == DeviceArchive.inventory(f.source))
    await #expect(throws: (any Error).self) { try await library.export(copy, into: f.root) }
    let ready = try await library.verified(copy)
    let payload = try DeviceArchive.deviceFolder(ready).appending(path: DeviceFixture.file)
    try Data([1, 2]).write(to: payload)
    await #expect(throws: DeviceFailure.self) { try await library.verified(copy) }
    #expect(try DeviceArchive.inventory(output) == DeviceArchive.inventory(f.source))
  }

  @Test(arguments: ["clear", "integer", "incomplete", "link", "manifest", "empty", "overlap"])
  func refuseInvalidInput(_ problem: String) async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: problem == "overlap" ? f.source.appending(path: "nested") : f.destination)
    switch problem {
    case "clear": try DeviceFixture.write(f.source, encrypted: false)
    case "integer": try DeviceFixture.write(f.source, encrypted: 1)
    case "incomplete": try DeviceFixture.write(f.source, state: "running")
    case "link":
      try FileManager.default.createSymbolicLink(at: f.source.appending(path: "alias"), withDestinationURL: f.root)
    case "manifest": try Data("SQLite format 3\0".utf8).write(to: f.source.appending(path: "Manifest.db"))
    case "empty": try Data().write(to: f.source.appending(path: DeviceFixture.file))
    default: break
    }
    await #expect(throws: DeviceFailure.self) { try await library.importFinder(f.source) }
    #expect(!FileManager.default.fileExists(atPath: f.destination.path))
  }

  @Test func incrementalAndFailedCapturesPreserveTheOriginal() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let device = DeviceFixture.device
    let first = DeviceLibrary(root: f.destination, tools: DeviceFixture.fake { try DeviceFixture.write($0) })
    let old = try await first.capture(device)
    let second = DeviceLibrary(
      root: f.destination,
      tools: DeviceFixture.fake { target in
        #expect(try Data(contentsOf: target.appending(path: DeviceFixture.file)) == Data("Opaque payload 1".utf8))
        try DeviceFixture.write(target, version: 2)
      })
    let new = try await second.capture(device)
    #expect(old.inventory != new.inventory)
    let stale = DeviceLibrary(root: f.destination, tools: DeviceFixture.fake { _ in })
    await #expect(throws: DeviceFailure.self) { try await stale.capture(device) }
    let broken = DeviceLibrary(
      root: f.destination,
      tools: DeviceFixture.fake { target in
        try DeviceFixture.write(target, version: 3, state: "partial")
      })
    await #expect(throws: DeviceFailure.self) { try await broken.capture(device) }
    _ = try await first.verified(old)
    _ = try await first.verified(new)
    #expect(try FileManager.default.contentsOfDirectory(atPath: f.destination.path).count == 2)
  }

  @Test func unreadableRecordDoesNotHideOtherBackups() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination)
    let good = try await library.importFinder(f.source)
    let bad = f.destination.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: bad, withIntermediateDirectories: false)
    let catalog = try await library.catalog()
    #expect(catalog.copies == [good])
    #expect(catalog.unreadable == 1)
    #expect(FileManager.default.fileExists(atPath: bad.path))
    _ = try await library.verified(good)
  }

  @Test func cancelledCaptureRemovesStagingOnly() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination, tools: DeviceFixture.fake { _ in throw CancellationError() })
    let old = try await library.importFinder(f.source)
    await #expect(throws: CancellationError.self) { try await library.capture(DeviceFixture.device) }
    #expect(try await library.list() == [old])
    #expect(try FileManager.default.contentsOfDirectory(atPath: f.destination.path).count == 1)
  }

  @Test func corruptCloudCopyNeverBecomesVisible() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination)
    let old = try await library.importFinder(f.source)
    let ready = try await library.verified(old)
    let receipt = CloudReceipt(repository: "test", snapshot: "one", added: 0)
    await #expect(throws: DeviceFailure.self) {
      try await library.recover(receipt) { staging in
        let destination = staging.appending(path: "ready")
        try FileManager.default.copyItem(at: ready, to: destination)
        try Data([1]).write(to: destination.appending(path: "extra"))
        return destination
      }
    }
    #expect(try await library.list() == [old])
  }
}
