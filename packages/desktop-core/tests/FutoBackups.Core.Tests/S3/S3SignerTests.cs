using FutoBackups.Core.S3;

namespace FutoBackups.Core.Tests.S3;

public class S3SignerTests
{
    private static readonly S3Credentials AwsExample = new("AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
    private static readonly DateTimeOffset ExampleDate = new(2013, 5, 24, 0, 0, 0, TimeSpan.Zero);

    private static Dictionary<string, string> ExampleHeaders(params (string Name, string Value)[] extra)
    {
        var headers = new Dictionary<string, string>
        {
            ["Host"] = "examplebucket.s3.amazonaws.com",
            ["x-amz-content-sha256"] = S3Signer.EmptyPayloadHash,
            ["x-amz-date"] = "20130524T000000Z",
        };
        foreach (var (name, value) in extra)
        {
            headers[name] = value;
        }

        return headers;
    }

    [Fact]
    public void SignsTheAwsGetObjectExample()
    {
        var request = new S3SigningRequest("GET", "/test.txt", [], ExampleHeaders(("Range", "bytes=0-9")), S3Signer.EmptyPayloadHash);

        Assert.Equal(
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
            S3Signer.Authorization(request, AwsExample, "us-east-1", ExampleDate));
    }

    [Fact]
    public void SignsTheAwsListObjectsExample()
    {
        var request = new S3SigningRequest("GET", "/", [new("prefix", "J"), new("max-keys", "2")], ExampleHeaders(), S3Signer.EmptyPayloadHash);

        Assert.EndsWith("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7", S3Signer.Authorization(request, AwsExample, "us-east-1", ExampleDate));
    }

    [Fact]
    public void SignsTheAwsExampleWithAQueryParameterThatHasNoValue()
    {
        var request = new S3SigningRequest("GET", "/", [new("lifecycle", string.Empty)], ExampleHeaders(), S3Signer.EmptyPayloadHash);

        Assert.EndsWith("Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543", S3Signer.Authorization(request, AwsExample, "us-east-1", ExampleDate));
    }

    [Theory]
    [InlineData("backups/a b/é~.json", true, "backups/a%20b/%C3%A9~.json")]
    [InlineData("backups/", false, "backups%2F")]
    [InlineData("tok+en=/", false, "tok%2Ben%3D%2F")]
    public void EncodesTheWayS3Expects(string value, bool keepSlashes, string expected) => Assert.Equal(expected, S3Signer.Encode(value, keepSlashes));

    [Fact]
    public void TheCanonicalQueryIsSortedAndEncoded() =>
        Assert.Equal("delimiter=%2F&list-type=2&prefix=backups%2F", S3Signer.CanonicalQuery([new("prefix", "backups/"), new("list-type", "2"), new("delimiter", "/")]));
}
