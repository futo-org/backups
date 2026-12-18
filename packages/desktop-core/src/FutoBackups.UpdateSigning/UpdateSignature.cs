using System.Security.Cryptography;

using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace FutoBackups.UpdateSigning;

public sealed record UpdateKeyPair(string PrivateKey, string PublicKey);

public static class UpdateSignature
{
    private const int SeedLength = 32;
    private const int ScalarLength = 48;
    private const int MLDsaPublicKeyLength = 1952;
    private const int MLDsaSignatureLength = 3309;
    private const int EcPointLength = 97;

    private static readonly MLDsaParameters MLDsa65 = MLDsaParameters.ml_dsa_65;
    private static readonly byte[] Prefix = "CompositeAlgorithmSignatures2025"u8.ToArray();
    private static readonly byte[] Label = "COMPSIG-MLDSA65-ECDSA-P384-SHA512"u8.ToArray();

    public static UpdateKeyPair Generate()
    {
        var privateKey = Convert.ToBase64String([.. RandomNumberGenerator.GetBytes(SeedLength), .. NewEcScalar()]);
        return new UpdateKeyPair(privateKey, PublicKeyOf(privateKey));
    }

    public static string PublicKeyOf(string privateKey)
    {
        var (mldsa, ecdsa) = ReadPrivateKey(privateKey);
        using (ecdsa)
        {
            var point = ecdsa.ExportParameters(false).Q;
            return Convert.ToBase64String([.. mldsa.GetPublicKey().GetEncoded(), 0x04, .. point.X!, .. point.Y!]);
        }
    }

    public static string Sign(byte[] message, string privateKey)
    {
        var (mldsa, ecdsa) = ReadPrivateKey(privateKey);
        using (ecdsa)
        {
            var representative = Representative(message);
            var signer = MLDsaSigner(forSigning: true, mldsa);
            signer.BlockUpdate(representative, 0, representative.Length);
            var mldsaSignature = signer.GenerateSignature();
            var ecdsaSignature = ecdsa.SignData(representative, HashAlgorithmName.SHA384, DSASignatureFormat.Rfc3279DerSequence);
            return Convert.ToBase64String([.. mldsaSignature, .. ecdsaSignature]);
        }
    }

    public static bool IsValid(byte[] message, string signature, string publicKey)
    {
        try
        {
            var keyBytes = Convert.FromBase64String(publicKey);
            var signatureBytes = Convert.FromBase64String(signature);
            if (keyBytes.Length != MLDsaPublicKeyLength + EcPointLength || keyBytes[MLDsaPublicKeyLength] != 0x04 || signatureBytes.Length <= MLDsaSignatureLength)
            {
                return false;
            }

            var representative = Representative(message);
            var verifier = MLDsaSigner(forSigning: false, MLDsaPublicKeyParameters.FromEncoding(MLDsa65, keyBytes[..MLDsaPublicKeyLength]));
            verifier.BlockUpdate(representative, 0, representative.Length);
            if (!verifier.VerifySignature(signatureBytes[..MLDsaSignatureLength]))
            {
                return false;
            }

            var point = keyBytes.AsSpan(MLDsaPublicKeyLength + 1);
            using var ecdsa = ECDsa.Create(new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP384,
                Q = new ECPoint { X = point[..ScalarLength].ToArray(), Y = point[ScalarLength..].ToArray() },
            });
            return ecdsa.VerifyData(representative, signatureBytes.AsSpan(MLDsaSignatureLength), HashAlgorithmName.SHA384, DSASignatureFormat.Rfc3279DerSequence);
        }
        catch (Exception error) when (error is ArgumentException or FormatException or CryptographicException or InvalidOperationException)
        {
            return false;
        }
    }

    private static byte[] Representative(byte[] message) => [.. Prefix, .. Label, 0x00, .. SHA512.HashData(message)];

    private static MLDsaSigner MLDsaSigner(bool forSigning, ICipherParameters key)
    {
        var signer = new MLDsaSigner(MLDsa65, deterministic: false);
        signer.Init(forSigning, new ParametersWithContext(key, Label));
        return signer;
    }

    private static (MLDsaPrivateKeyParameters MLDsa, ECDsa ECDsa) ReadPrivateKey(string privateKey)
    {
        var bytes = Convert.FromBase64String(privateKey.Trim());
        if (bytes.Length != SeedLength + ScalarLength)
        {
            throw new FormatException("an update private key is a base64 ML-DSA-65 seed followed by a P-384 scalar");
        }

        var ecdsa = ECDsa.Create(new ECParameters { Curve = ECCurve.NamedCurves.nistP384, D = bytes[SeedLength..] });
        return (MLDsaPrivateKeyParameters.FromSeed(MLDsa65, bytes[..SeedLength]), ecdsa);
    }

    private static byte[] NewEcScalar()
    {
        using var ecdsa = ECDsa.Create(ECCurve.NamedCurves.nistP384);
        return ecdsa.ExportParameters(true).D!;
    }
}
