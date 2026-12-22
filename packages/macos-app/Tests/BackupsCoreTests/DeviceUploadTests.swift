import Foundation
import Testing

@testable import BackupsCore

struct DeviceUploadTests {
  @Test func unfinishedCaptureIsNeverOffered() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination)
    _ = try await library.list()
    let upload = try makeUpload(f)
    #expect(try await library.pendingUploads().isEmpty)
    #expect(try await library.pendingUploads(recoverInterrupted: true).isEmpty)
    #expect(!FileManager.default.fileExists(atPath: upload.directory.path))
  }

  private func makeUpload(_ f: DeviceFixture) throws -> DeviceUpload {
    let upload = DeviceUpload(
      directory: f.destination.appending(path: ".upload-" + UUID().uuidString),
      metadata: .init(device: DeviceFixture.device, repository: "test"))
    try FileManager.default.createDirectory(at: upload.directory, withIntermediateDirectories: false)
    try JSONEncoder().encode(upload.metadata).write(to: upload.directory.appending(path: "request.json"))
    return upload
  }

  @Test func preservesDamagedEntriesAlongsideValidUploads() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination)
    _ = try await library.list()
    let damaged = try makeUpload(f)
    let malformed = try makeUpload(f)
    let valid = try makeUpload(f)
    try Data([0]).write(to: damaged.marker)
    try Data([0]).write(to: malformed.directory.appending(path: "request.json"))
    let id = String(repeating: "b", count: 64)
    try Data(#"{"snapshot":"\#(id)","added":100,"bytes":200}"#.utf8).write(to: valid.marker)
    let catalog = try await library.uploadCatalog(recoverInterrupted: true)
    #expect(catalog.unreadable == 2)
    #expect(catalog.uploads.map(\.id) == [valid.id])
    try await library.discardUpload(valid)
    #expect(try await library.pendingUploads().isEmpty)
    #expect(!FileManager.default.fileExists(atPath: valid.directory.path))
    for upload in [damaged, malformed] {
      #expect(FileManager.default.fileExists(atPath: upload.directory.path))
    }
  }

  @Test func onlyMatchingVerifiedReceiptsReleaseSavedData() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let library = DeviceLibrary(root: f.destination)
    _ = try await library.list()
    let upload = try makeUpload(f)
    let id = String(repeating: "a", count: 64)
    try Data("{\"snapshot\":\"\(id)\",\"added\":100,\"bytes\":200}".utf8).write(to: upload.marker)
    try await library.finishUpload(upload, confirmed: nil)
    for receipt in [
      CloudReceipt(repository: "wrong", snapshot: id, added: 100),
      CloudReceipt(repository: "test", snapshot: "wrong", added: 100),
    ] {
      await #expect(throws: DeviceFailure.self) { try await library.finishUpload(upload, confirmed: receipt) }
    }
    #expect(try await library.pendingUploads().count == 1)
    try await library.finishUpload(upload, confirmed: CloudReceipt(repository: "test", snapshot: id, added: 100))
    #expect(try await library.pendingUploads().isEmpty)
  }
}
