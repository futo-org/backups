import Foundation
import Testing

@testable import BackupsCore

@Test(arguments: [
  ("https://s3.eu-central-003.backblazeb2.com", "https://s3.eu-central-003.backblazeb2.com"),
  ("  https://S3.Example.com/  ", "https://s3.example.com"),
  ("s3.example.com", "https://s3.example.com"),
  ("https://minio.example.com:9000", "https://minio.example.com:9000"),
  ("http://localhost:9000", "http://localhost:9000"),
  ("http://127.0.0.1:9000/", "http://127.0.0.1:9000"),
  ("http://s3.example.com", "http://s3.example.com"),
  ("http://192.168.1.10:9000", "http://192.168.1.10:9000"),
  ("HTTP://NAS.local:9000", "http://nas.local:9000"),
  ("192.168.1.10:9000", "https://192.168.1.10:9000"),
])
func endpointIsNormalised(input: String, expected: String) throws {
  #expect(try S3StorageDraft.normalizedEndpoint(input).absoluteString == expected)
}

@Test(arguments: [
  ("", S3SettingsError.invalidEndpoint),
  ("ftp://s3.example.com", .invalidEndpoint),
  ("https://s3.example.com/bucket", .invalidEndpoint),
  ("https://s3.example.com?x=1", .invalidEndpoint),
  ("https://key:secret@s3.example.com", .invalidEndpoint),
  ("http://s3.example.com/bucket", .invalidEndpoint),
])
func endpointIsRejected(input: String, error: S3SettingsError) {
  #expect(throws: error) { try S3StorageDraft.normalizedEndpoint(input) }
}

@Test func draftTrimsFieldsAndPrefixSlashes() throws {
  var draft = S3StorageDraft()
  draft.endpoint = "https://s3.example.com/"
  draft.region = "  "
  draft.bucket = " photos "
  draft.prefix = " /macs/office/ "
  draft.accessKeyId = " AKID "
  let storage = try draft.storage()
  #expect(
    storage
      == S3Storage(
        endpoint: URL(string: "https://s3.example.com")!, region: "", bucket: "photos", prefix: "macs/office",
        accessKeyId: "AKID"))
  #expect(storage.signingRegion == "us-east-1")
  #expect(try S3StorageDraft(storage).storage() == storage)
}

@Test(arguments: [
  ("a//b", "a/b"),
  ("//a///b//", "a/b"),
  ("photos.2026", "photos.2026"),
  ("a/.b/..c", "a/.b/..c"),
])
func draftCollapsesRepeatedSlashesInThePrefix(input: String, expected: String) throws {
  var draft = S3StorageDraft(testS3Storage)
  draft.prefix = input
  #expect(try draft.storage().prefix == expected)
}

@Test(arguments: ["a/./b", "a/../b", ".", "..", "a/.."])
func draftRejectsDotSegmentsInThePrefix(input: String) {
  var draft = S3StorageDraft(testS3Storage)
  draft.prefix = input
  #expect(throws: S3SettingsError.relativePrefix) { try draft.storage() }
  #expect(S3SettingsError.relativePrefix.message == "The folder cannot contain . or .. as a part of its path.")
}

@Test(arguments: ["a\rb", "a/\nb", "a\tb", "a\u{7}b", "a\u{0}/b"])
func draftRejectsControlCharactersInThePrefix(input: String) {
  var draft = S3StorageDraft(testS3Storage)
  draft.prefix = input
  #expect(throws: S3SettingsError.controlCharacterInPrefix) { try draft.storage() }
  #expect(S3SettingsError.controlCharacterInPrefix.message == "The folder cannot contain control characters.")
}

@Test func draftKeepsSkippingCertificateVerificationThroughARoundTrip() throws {
  var draft = S3StorageDraft(testS3Storage)
  #expect(!draft.insecureTls)
  draft.insecureTls = true
  let storage = try draft.storage()
  #expect(storage.insecureTls)
  #expect(S3StorageDraft(storage).insecureTls)
  #expect(try S3StorageDraft(storage).storage() == storage)
  #expect(storage.destinationKey == testS3Storage.destinationKey)
}

@Test func plainHttpStorageNeverSkipsCertificateVerification() throws {
  var draft = S3StorageDraft(testS3Storage)
  draft.insecureTls = true
  draft.endpoint = "http://192.168.1.10:9000"
  #expect(try !draft.storage().insecureTls)
}

@Test(arguments: [
  ("http://192.168.1.10:9000", true),
  ("  HTTP://nas.local", true),
  ("https://nas.local", false),
  ("nas.local", false),
  ("", false),
])
func draftKnowsWhenTheEndpointIsUnencrypted(endpoint: String, unencrypted: Bool) {
  var draft = S3StorageDraft()
  draft.endpoint = endpoint
  #expect(draft.usesPlainHttp == unencrypted)
}

@Test func storageSavedBeforeCertificateSkippingStillLoads() throws {
  let saved = Data(
    #"{"endpoint":"https://s3.test","region":"eu-test-1","bucket":"bucket","prefix":"backups","accessKeyId":"AKIDTEST"}"#
      .utf8)
  let storage = try JSONDecoder().decode(S3Storage.self, from: saved)
  #expect(storage == testS3Storage)
  #expect(!storage.insecureTls)
}

@Test(arguments: [false, true])
func storageKeepsCertificateSkippingWhenSaved(insecureTls: Bool) throws {
  var storage = testS3Storage
  storage.insecureTls = insecureTls
  let encoded = try JSONEncoder().encode(storage)
  let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
  #expect(object["insecureTls"] as? Bool == insecureTls)
  #expect(try JSONDecoder().decode(S3Storage.self, from: encoded) == storage)
}

@Test func draftRequiresBucketAndAccessKeyId() {
  var draft = S3StorageDraft()
  draft.endpoint = "https://s3.example.com"
  #expect(throws: S3SettingsError.missingBucket) { try draft.storage() }
  draft.bucket = "bucket"
  #expect(throws: S3SettingsError.missingAccessKeyId) { try draft.storage() }
}

@Test func secretFallsBackToTheStoredOne() throws {
  var draft = S3StorageDraft()
  #expect(throws: S3SettingsError.missingSecretAccessKey) { try draft.secret(stored: nil) }
  #expect(try draft.secret(stored: "kept") == "kept")
  draft.secretAccessKey = " typed "
  #expect(try draft.secret(stored: "kept") == "typed")
}

@Test(arguments: ["a#b", "what?now", "a%2Fb", "with space/and#more"])
func resticDecodesTheRepositoryPathToTheKeysTheClientWrites(prefix: String) throws {
  var storage = testS3Storage
  storage.prefix = prefix
  let repository = storage.resticRepository("repo-1")
  #expect(repository.hasPrefix("s3:https://s3.test/bucket/"))
  let url = try #require(URLComponents(string: String(repository.dropFirst("s3:".count))))
  #expect(url.query == nil)
  #expect(url.fragment == nil)
  #expect(url.path == "/bucket/" + storage.repositoryPrefix("repo-1").dropLast())
}

@Test func repositoryLocationsFollowThePrefix() {
  #expect(testS3Storage.resticRepository("abc") == "s3:https://s3.test/bucket/backups/abc")
  #expect(testS3Storage.listPrefix == "backups/")
  #expect(testS3Storage.repositoryPrefix("abc") == "backups/abc/")
  #expect(testS3Storage.metadataKey("abc") == "backups/abc/futo-backups.json")
  #expect(testS3Storage.destinationKey == "s3:https://s3.test/bucket/backups")
  #expect(testS3Storage.location == "bucket/backups")
  #expect(testS3Storage.signingRegion == "eu-test-1")

  var root = testS3Storage
  root.prefix = ""
  root.endpoint = URL(string: "http://localhost:9000")!
  #expect(root.resticRepository("abc") == "s3:http://localhost:9000/bucket/abc")
  #expect(root.listPrefix == "")
  #expect(root.metadataKey("abc") == "abc/futo-backups.json")
  #expect(root.location == "bucket")
  #expect(root.hostDisplayName == "localhost:9000")
}
