import Foundation
import Testing

@testable import BackupsCore

private func makeClient(_ transport: any HTTPTransport, storage: S3Storage = testS3Storage) -> S3Client {
  S3Client(
    storage: storage, secretAccessKey: testS3Secret, transport: transport,
    now: { Date(timeIntervalSince1970: 1_700_000_000) })
}

private func xmlResponse(status: Int = 200, _ xml: String) -> HTTPResponse {
  HTTPResponse(status: status, body: Data(xml.utf8))
}

@Test func parsesAListObjectsPageWithContinuation() throws {
  let page = try S3Client.parseListPage(
    Data(
      """
      <?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
        <Name>bucket</Name>
        <Prefix>backups/</Prefix>
        <KeyCount>3</KeyCount>
        <IsTruncated>true</IsTruncated>
        <NextContinuationToken>1ueGcxLPRx1Tr/XYExHnhbYLgveDs2J/wm36Hy4vbOwM=</NextContinuationToken>
        <Contents><Key>backups/readme &amp; notes.txt</Key><Size>3</Size></Contents>
        <CommonPrefixes><Prefix>backups/aaa/</Prefix></CommonPrefixes>
        <CommonPrefixes><Prefix>backups/bbb/</Prefix></CommonPrefixes>
      </ListBucketResult>
      """.utf8))
  #expect(page.keys == ["backups/readme & notes.txt"])
  #expect(page.commonPrefixes == ["backups/aaa/", "backups/bbb/"])
  #expect(page.isTruncated)
  #expect(page.nextStartAfter(delimiter: "/") == "backups/readme & notes.txt")
}

@Test func lastPageHasNoContinuation() throws {
  let page = try S3Client.parseListPage(
    Data("<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>0</KeyCount></ListBucketResult>".utf8))
  #expect(page == S3ListPage())
}

@Test func unreadableListingIsInvalid() {
  #expect(throws: S3Error.invalidResponse) { try S3Client.parseListPage(Data("not xml".utf8)) }
  #expect(throws: S3Error.invalidResponse) { try S3Client.parseListPage(Data("<Error></Error>".utf8)) }
}

@Test(
  arguments: [
    (S3ListPage(keys: ["a/a"], commonPrefixes: ["a/b/", "a/c/"], isTruncated: true), "/", "a/c0"),
    (S3ListPage(keys: ["a/z"], commonPrefixes: ["a/b/"], isTruncated: true), "/", "a/z"),
    (S3ListPage(keys: ["a/b/1", "a/b/2"], isTruncated: true), nil, "a/b/2"),
    (S3ListPage(commonPrefixes: ["a/Z/", "a/é/"], isTruncated: true), "/", "a/é0"),
    (S3ListPage(keys: ["a/x"], commonPrefixes: ["a/b/"]), "/", nil),
    (S3ListPage(isTruncated: true), "/", nil),
  ] as [(S3ListPage, String?, String?)])
func nextPageStartsAfterTheLastEntry(page: S3ListPage, delimiter: String?, startAfter: String?) {
  #expect(page.nextStartAfter(delimiter: delimiter) == startAfter)
}

@Test func listingReadsBackNamesThatNeedEscapingInXML() async throws {
  let bucket = FakeS3Bucket()
  bucket.put("backups/a&b/config", "x")
  #expect(try await makeClient(bucket).commonPrefixes(under: "backups/") == ["backups/a&b/"])
}

@Test func listingContinuesAfterTheLastFolderOfEachPage() async throws {
  let bucket = FakeS3Bucket(pageSize: 2)
  for id in ["a", "b", "c", "d", "e"] {
    bucket.put("backups/\(id)/config", "x")
  }
  bucket.put("other/z/config", "x")
  let prefixes = try await makeClient(bucket).commonPrefixes(under: "backups/")
  #expect(prefixes == ["backups/a/", "backups/b/", "backups/c/", "backups/d/", "backups/e/"])
  let requests = bucket.requests
  #expect(requests.count == 3)
  let first = try #require(URLComponents(url: requests[0].url, resolvingAgainstBaseURL: false))
  #expect(first.path == "/bucket")
  #expect(first.percentEncodedQuery == "list-type=2&prefix=backups%2F&delimiter=%2F")
  #expect(requests[0].url.query()?.contains("start-after") == false)
  #expect(requests[1].url.query()?.hasSuffix("&start-after=backups%2Fb0") == true)
  #expect(requests[2].url.query()?.hasSuffix("&start-after=backups%2Fd0") == true)
  #expect(requests.allSatisfy { $0.headers["Authorization"]?.contains("/eu-test-1/s3/aws4_request") == true })
}

@Test func listingDropsEntriesOutsideThePrefix() async throws {
  let bucket = FakeS3Bucket()
  bucket.respondWith(
    xmlResponse(
      "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>elsewhere/config</Key></Contents>"
        + "<CommonPrefixes><Prefix>backups/</Prefix></CommonPrefixes>"
        + "<CommonPrefixes><Prefix>backups/a/</Prefix></CommonPrefixes>"
        + "<CommonPrefixes><Prefix>backups-2/b/</Prefix></CommonPrefixes>"
        + "<CommonPrefixes><Prefix>other/</Prefix></CommonPrefixes></ListBucketResult>"))
  #expect(try await makeClient(bucket).commonPrefixes(under: "backups/") == ["backups/a/"])
}

@Test func listingStopsWhenTheStorageRepeatsAPage() async throws {
  let bucket = FakeS3Bucket()
  bucket.respondWith(
    xmlResponse(
      "<ListBucketResult><IsTruncated>true</IsTruncated>"
        + "<CommonPrefixes><Prefix>backups/a/</Prefix></CommonPrefixes></ListBucketResult>"))
  #expect(try await makeClient(bucket).commonPrefixes(under: "backups/") == ["backups/a/", "backups/a/"])
  #expect(bucket.requests.count == 2)
}

@Test func listingUsesTheConfiguredPageSize() async throws {
  let bucket = FakeS3Bucket()
  for id in ["a", "b", "c"] {
    bucket.put("backups/\(id)/config", "x")
  }
  let client = S3Client(storage: testS3Storage, secretAccessKey: testS3Secret, transport: bucket, pageSize: 2)
  #expect(try await client.commonPrefixes(under: "backups/") == ["backups/a/", "backups/b/", "backups/c/"])
  #expect(bucket.requests.count == 2)
  #expect(bucket.requests.allSatisfy { $0.url.query()?.contains("max-keys=2") == true })
}

@Test(arguments: [false, true])
func liveTransportNeverAnswersFromTheCache(insecureTls: Bool) {
  var storage = testS3Storage
  storage.insecureTls = insecureTls
  #expect(S3Client.liveTransport(for: storage).cachePolicy == .reloadIgnoringLocalCacheData)
}

@Test func verifiedStorageUsesTheSharedSession() {
  #expect(S3Client.liveTransport(for: testS3Storage).session === URLSession.shared)
}

@Test func unverifiedStorageGetsItsOwnSessionPerHost() throws {
  var storage = testS3Storage
  storage.insecureTls = true
  storage.endpoint = URL(string: "https://nas.local:9000")!
  let session = S3Client.liveTransport(for: storage).session
  #expect(session !== URLSession.shared)
  #expect(S3Client.liveTransport(for: storage).session === session)
  let trust = try #require(session.delegate as? S3UnverifiedTrust)
  #expect(trust.host == "nas.local")
  #expect(trust.port == 9000)

  var other = storage
  other.endpoint = URL(string: "https://other.local")!
  let otherSession = S3Client.liveTransport(for: other).session
  #expect(otherSession !== session)
  #expect((otherSession.delegate as? S3UnverifiedTrust)?.port == 443)
}

@Test(arguments: [
  ("nas.local", 9000, NSURLAuthenticationMethodServerTrust, true),
  ("NAS.local", 9000, NSURLAuthenticationMethodServerTrust, true),
  ("nas.local", 443, NSURLAuthenticationMethodServerTrust, false),
  ("meta.futo.cloud", 9000, NSURLAuthenticationMethodServerTrust, false),
  ("nas.local", 9000, NSURLAuthenticationMethodHTTPBasic, false),
])
func unverifiedTrustCoversOnlyThatStorage(host: String, port: Int, method: String, trusted: Bool) {
  let trust = S3UnverifiedTrust(endpoint: URL(string: "https://nas.local:9000")!)
  let space = URLProtectionSpace(
    host: host, port: port, protocol: "https", realm: nil, authenticationMethod: method)
  #expect(trust.trusts(space) == trusted)
}

private struct FailingTransport: HTTPTransport {
  let error: any Error

  func send(_ request: HTTPRequest) async throws -> HTTPResponse {
    throw error
  }
}

@Test(arguments: [
  URLError.Code.serverCertificateUntrusted, .serverCertificateHasUnknownRoot, .serverCertificateHasBadDate,
  .serverCertificateNotYetValid, .secureConnectionFailed,
])
func certificateFailureSuggestsSkippingVerification(code: URLError.Code) async {
  await #expect(throws: S3Error.certificateNotVerified) {
    try await makeClient(FailingTransport(error: URLError(code))).checkAccess()
  }
  #expect(
    S3Error.certificateNotVerified.localizedDescription
      == "The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate."
  )
}

@Test func certificateFailureIsUnchangedWhenVerificationIsAlreadySkipped() async {
  var storage = testS3Storage
  storage.insecureTls = true
  await #expect(throws: URLError(.secureConnectionFailed)) {
    try await makeClient(FailingTransport(error: URLError(.secureConnectionFailed)), storage: storage).checkAccess()
  }
}

@Test func otherConnectionFailuresAreUnchanged() async {
  await #expect(throws: URLError(.cannotConnectToHost)) {
    try await makeClient(FailingTransport(error: URLError(.cannotConnectToHost))).checkAccess()
  }
}

@Test func checkAccessListsOneKeyUnderThePrefix() async throws {
  let bucket = FakeS3Bucket()
  try await makeClient(bucket).checkAccess()
  #expect(
    bucket.requests.map(\.url.absoluteString) == ["https://s3.test/bucket?list-type=2&prefix=backups%2F&max-keys=1"])
}

@Test(arguments: [
  (403, "<Error><Code>InvalidAccessKeyId</Code></Error>", S3Error.accessDenied),
  (403, "<Error><Code>SignatureDoesNotMatch</Code></Error>", .accessDenied),
  (404, "<Error><Code>NoSuchBucket</Code></Error>", .bucketNotFound),
  (400, "<Error><Code>AuthorizationHeaderMalformed</Code></Error>", .wrongRegion),
  (301, "<Error><Code>PermanentRedirect</Code></Error>", .wrongRegion),
  (500, "<Error><Code>InternalError</Code></Error>", .http(status: 500, code: "InternalError")),
  (502, "", .http(status: 502, code: nil)),
])
func checkAccessMapsFailures(status: Int, body: String, error: S3Error) async {
  let bucket = FakeS3Bucket()
  bucket.respondWith(xmlResponse(status: status, body))
  await #expect(throws: error) { try await makeClient(bucket).checkAccess() }
}

@Test func checkAccessPassesUnreachableEndpointsThrough() async {
  let transport = StubTransport()
  await #expect(throws: StubTransportError.self) { try await makeClient(transport).checkAccess() }
}

@Test func missingObjectReadsAsNil() async throws {
  let bucket = FakeS3Bucket()
  bucket.put("backups/a b/futo-backups.json", "{}")
  let client = makeClient(bucket)
  #expect(try await client.object("backups/a b/futo-backups.json") == Data("{}".utf8))
  #expect(try await client.object("backups/missing/futo-backups.json") == nil)
  #expect(bucket.requests[0].url.absoluteString == "https://s3.test/bucket/backups/a%20b/futo-backups.json")
}

@Test func missingBucketIsNotAMissingObject() async {
  let bucket = FakeS3Bucket()
  bucket.respondWith(xmlResponse(status: 404, "<Error><Code>NoSuchBucket</Code></Error>"))
  await #expect(throws: S3Error.bucketNotFound) { try await makeClient(bucket).object("backups/x") }
}

@Test func deletesEveryObjectUnderAPrefixInBatches() async throws {
  let bucket = FakeS3Bucket(pageSize: 3)
  for index in 0..<7 {
    bucket.put("backups/repo/data/\(index)", "x")
  }
  bucket.put("backups/repo-2/config", "x")
  bucket.put("backups/other/config", "x")
  try await makeClient(bucket).deleteObjects(under: "backups/repo/")
  #expect(bucket.keys == ["backups/other/config", "backups/repo-2/config"])
  let deletes = bucket.requests.filter { $0.method == "POST" }
  #expect(!deletes.isEmpty)
  #expect(deletes.allSatisfy { $0.url.query() == "delete=" && $0.headers["content-md5"] != nil })
  let listings = bucket.requests.filter { $0.method == "GET" }.compactMap { $0.url.query() }
  #expect(listings.contains { $0.hasSuffix("&start-after=backups%2Frepo%2Fdata%2F2") })
}

@Test func deletesKeysWithXMLSpecialCharacters() async throws {
  let keys = ["backups/repo/a&b", "backups/repo/<c>", "backups/repo/d>e<f&amp;", "backups/repo/\"g'"]
  let bucket = FakeS3Bucket()
  for key in keys {
    bucket.put(key, "x")
  }
  bucket.put("backups/repo-2/a&b", "x")
  try await makeClient(bucket).deleteObjects(under: "backups/repo/")
  #expect(bucket.keys == ["backups/repo-2/a&b"])
}

@Test func deletingUnderACarriageReturnPrefixKeepsTheLineFeedSibling() async throws {
  let bucket = FakeS3Bucket()
  bucket.put("backups/a\r/repo/config", "x")
  bucket.put("backups/a\r/repo/data/1", "x")
  bucket.put("backups/a\n/repo/config", "x")
  bucket.put("backups/a\n/repo/data/1", "x")
  try await makeClient(bucket).deleteObjects(under: "backups/a\r/repo/")
  #expect(bucket.keys.sorted() == ["backups/a\n/repo/config", "backups/a\n/repo/data/1"])
}

@Test func deleteRequestsEscapeLineBreaksAndTabs() async throws {
  let bucket = FakeS3Bucket()
  try await makeClient(bucket).deleteObjects(["backups/a\r\n\tb"])
  let body = String(decoding: try #require(bucket.requests.first?.body), as: UTF8.self)
  #expect(body.contains("<Key>backups/a&#13;&#10;&#9;b</Key>"))
}

@Test func deletingIgnoresListedKeysOutsideThePrefix() async throws {
  let bucket = FakeS3Bucket()
  bucket.respondWith(
    xmlResponse(
      "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>backups/repo-2/config</Key></Contents>"
        + "</ListBucketResult>"))
  try await makeClient(bucket).deleteObjects(under: "backups/repo/")
  #expect(bucket.requests.allSatisfy { $0.method == "GET" })
}

@Test func deleteFailuresInTheResultAreReported() async {
  let bucket = FakeS3Bucket()
  let client = makeClient(bucket)
  bucket.respondWith(
    xmlResponse(
      "<DeleteResult><Error><Key>backups/r/config</Key><Code>AccessDenied</Code></Error></DeleteResult>"))
  await #expect(throws: S3Error.notDeleted(key: "backups/r/config", code: "AccessDenied")) {
    try await client.deleteObjects(["backups/r/config"])
  }
}

@Test func errorsReadPlainly() {
  #expect(
    S3Error.accessDenied.localizedDescription
      == "The storage did not accept the access key. Check the access key ID and secret access key.")
  #expect(S3Error.bucketNotFound.localizedDescription == "The bucket does not exist. Check the bucket name.")
  #expect(
    ErrorMessage.text(for: URLError(.cannotFindHost), server: testS3Storage.hostDisplayName)
      == "Could not connect to s3.test. Make sure that this Mac is connected to the internet.")
}

@Test func deletingStopsWhenTheStorageKeepsListingTheSameObjects() async {
  let bucket = FakeS3Bucket()
  bucket.respondWith(
    xmlResponse(
      "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>backups/r/config</Key></Contents>"
        + "</ListBucketResult>"))
  await #expect(throws: S3Error.notDeleted(key: "backups/r/config", code: "")) {
    try await makeClient(bucket).deleteObjects(under: "backups/r/")
  }
}
