import Foundation
import Testing

@testable import BackupsCore

private func repositories(_ bucket: FakeS3Bucket) -> S3Repositories {
  S3Repositories(client: S3Client(storage: testS3Storage, secretAccessKey: testS3Secret, transport: bucket))
}

private func jsonObject(_ data: Data) throws -> [String: String] {
  try #require(try JSONSerialization.jsonObject(with: data) as? [String: String])
}

@Test func metadataMergeKeepsUnknownKeys() throws {
  let existing = Data(#"{"name":"old","connectionType":"windows","addedBy":"sdk"}"#.utf8)
  let merged = try S3RepositoryMetadata.merged(existing, name: "Work Mac", connectionType: "macos")
  #expect(try jsonObject(merged) == ["name": "Work Mac", "connectionType": "macos", "addedBy": "sdk"])
}

@Test(arguments: [nil, Data("not json".utf8), Data("[1,2]".utf8)])
func metadataMergeStartsFreshWithoutAnObject(existing: Data?) throws {
  let merged = try S3RepositoryMetadata.merged(existing, name: "Mac", connectionType: "macos")
  #expect(try jsonObject(merged) == ["name": "Mac", "connectionType": "macos"])
}

@Test func metadataParsingToleratesMissingFields() {
  #expect(S3RepositoryMetadata(parsing: nil) == S3RepositoryMetadata())
  #expect(S3RepositoryMetadata(parsing: Data(#"{"name":"Mac"}"#.utf8)) == S3RepositoryMetadata(name: "Mac"))
  #expect(S3RepositoryMetadata(parsing: Data("{".utf8)) == S3RepositoryMetadata())
}

@Test func listsEveryRepositoryUnderThePrefixWithItsMetadata() async throws {
  let bucket = FakeS3Bucket()
  bucket.put("backups/aaa/config", "x")
  bucket.put("backups/aaa/futo-backups.json", #"{"name":"Studio","connectionType":"macos"}"#)
  bucket.put("backups/bbb/config", "x")
  bucket.put("backups/bbb/futo-backups.json", #"{"name":"Desktop","connectionType":"windows"}"#)
  bucket.put("backups/ccc/config", "x")
  bucket.put("elsewhere/ddd/config", "x")
  let listed = try await repositories(bucket).list()
  #expect(
    listed == [
      RemoteRepository(id: "aaa", name: "Studio", worm: false, connectionType: "macos"),
      RemoteRepository(id: "bbb", name: "Desktop", worm: false, connectionType: "windows"),
      RemoteRepository(id: "ccc", name: "ccc", worm: false, connectionType: nil),
    ])
}

@Test func writingMetadataMergesWithTheStoredObject() async throws {
  let bucket = FakeS3Bucket()
  bucket.put("backups/aaa/futo-backups.json", #"{"note":"keep"}"#)
  try await repositories(bucket).writeMetadata(repositoryId: "aaa", name: "Mac", connectionType: "macos")
  let stored = try #require(bucket.object("backups/aaa/futo-backups.json"))
  #expect(try jsonObject(stored) == ["name": "Mac", "connectionType": "macos", "note": "keep"])
  #expect(bucket.requests.last?.headers["content-type"] == "application/json")
}

@Test func deletingARepositoryLeavesItsNeighbours() async throws {
  let bucket = FakeS3Bucket()
  bucket.put("backups/aaa/config", "x")
  bucket.put("backups/aaa/data/00/0011", "x")
  bucket.put("backups/aaab/config", "x")
  try await repositories(bucket).delete(repositoryId: "aaa")
  #expect(bucket.keys == ["backups/aaab/config"])
  await #expect(throws: EngineError.noRepository) { try await repositories(bucket).delete(repositoryId: "") }
}
