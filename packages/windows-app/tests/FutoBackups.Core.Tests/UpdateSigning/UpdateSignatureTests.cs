using FutoBackups.UpdateSigning;

namespace FutoBackups.Core.Tests.UpdateSigning;

public sealed class UpdateSignatureTests
{
    private const int MLDsaSignatureLength = 3309;

    private static readonly byte[] Feed = "releases.win-x64.json"u8.ToArray();

    private static readonly UpdateKeyPair ReleaseKey = UpdateSignature.Generate();

    private static readonly UpdateKeyPair OtherKey = UpdateSignature.Generate();

    private static byte[] SignatureBytes(UpdateKeyPair key) => Convert.FromBase64String(UpdateSignature.Sign(Feed, key.PrivateKey));

    [Fact]
    public void ASignatureVerifiesAgainstThePublicHalfOfItsKey()
    {
        Assert.True(UpdateSignature.IsValid(Feed, UpdateSignature.Sign(Feed, ReleaseKey.PrivateKey), ReleaseKey.PublicKey));
        Assert.Equal(ReleaseKey.PublicKey, UpdateSignature.PublicKeyOf(ReleaseKey.PrivateKey));
    }

    [Fact]
    public void AChangedMessageOrAnotherKeyIsRefused()
    {
        var signature = UpdateSignature.Sign(Feed, ReleaseKey.PrivateKey);

        Assert.False(UpdateSignature.IsValid([.. Feed, 0x20], signature, ReleaseKey.PublicKey));
        Assert.False(UpdateSignature.IsValid(Feed, signature, OtherKey.PublicKey));
    }

    [Fact]
    public void BothTheMLDsaAndTheEcdsaHalvesAreRequired()
    {
        var release = SignatureBytes(ReleaseKey);
        var other = SignatureBytes(OtherKey);

        Assert.False(UpdateSignature.IsValid(Feed, Convert.ToBase64String([.. release[..MLDsaSignatureLength], .. other[MLDsaSignatureLength..]]), ReleaseKey.PublicKey));
        Assert.False(UpdateSignature.IsValid(Feed, Convert.ToBase64String([.. other[..MLDsaSignatureLength], .. release[MLDsaSignatureLength..]]), ReleaseKey.PublicKey));
        Assert.False(UpdateSignature.IsValid(Feed, Convert.ToBase64String(release[..MLDsaSignatureLength]), ReleaseKey.PublicKey));
    }

    [Theory]
    [InlineData("not base64!")]
    [InlineData("")]
    [InlineData("AAAA")]
    public void AMalformedSignatureOrKeyIsRefused(string malformed)
    {
        var signature = UpdateSignature.Sign(Feed, ReleaseKey.PrivateKey);

        Assert.False(UpdateSignature.IsValid(Feed, malformed, ReleaseKey.PublicKey));
        Assert.False(UpdateSignature.IsValid(Feed, signature, malformed));
    }
}
