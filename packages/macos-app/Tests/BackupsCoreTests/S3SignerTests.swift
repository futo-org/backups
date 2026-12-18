import Foundation
import Testing

@testable import BackupsCore

private let exampleCredentials = S3Credentials(
  accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY")
private let exampleDate = Date(timeIntervalSince1970: 1_369_353_600)
private let emptyPayloadHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

@Test func signsTheAwsGetObjectExample() {
  let request = HTTPRequest(
    method: "GET", url: URL(string: "https://examplebucket.s3.amazonaws.com/test.txt")!,
    headers: ["Range": "bytes=0-9", "x-amz-content-sha256": emptyPayloadHash])
  let signed = S3Signer.signed(request, credentials: exampleCredentials, region: "us-east-1", date: exampleDate)
  #expect(
    signed.headers["Authorization"]
      == "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,"
      + "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,"
      + "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
  #expect(signed.headers["x-amz-date"] == "20130524T000000Z")
  #expect(signed.headers["Range"] == "bytes=0-9")
}

@Test func signsTheAwsListObjectsExample() {
  let request = HTTPRequest(
    method: "GET", url: URL(string: "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J")!)
  let signed = S3Signer.signed(request, credentials: exampleCredentials, region: "us-east-1", date: exampleDate)
  #expect(signed.headers["x-amz-content-sha256"] == emptyPayloadHash)
  #expect(
    signed.headers["Authorization"]?.hasSuffix(
      "SignedHeaders=host;x-amz-content-sha256;x-amz-date,"
        + "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7") == true)
}

@Test func hashesTheBodyAndSortsQueryParameters() {
  let body = Data("hello".utf8)
  let first = S3Signer.signed(
    HTTPRequest(method: "PUT", url: URL(string: "http://localhost:9000/bucket/a%20b?z=1&a=2")!, body: body),
    credentials: exampleCredentials, region: "us-east-1", date: exampleDate)
  let reordered = S3Signer.signed(
    HTTPRequest(method: "PUT", url: URL(string: "http://localhost:9000/bucket/a%20b?a=2&z=1")!, body: body),
    credentials: exampleCredentials, region: "us-east-1", date: exampleDate)
  #expect(first.headers["x-amz-content-sha256"] == S3Signer.sha256Hex(body))
  #expect(first.headers["Authorization"] == reordered.headers["Authorization"])
}

@Test func encodesKeysSegmentBySegment() {
  #expect(S3Signer.encodePath("backups/a b/c+d~e.json") == "backups/a%20b/c%2Bd~e.json")
  #expect(S3Signer.encode("backups/") == "backups%2F")
}
