#:project ../../desktop-core/src/FutoBackups.UpdateSigning/FutoBackups.UpdateSigning.csproj

using FutoBackups.UpdateSigning;

const string Usage = "usage: update-key.cs generate <public key path> <private key path> | sign <public key path> <feed>...";

switch (args)
{
    case ["generate", var publicPath, var privatePath]:
        Generate(publicPath, privatePath);
        break;
    case ["sign", var publicPath, .. var feeds] when feeds.Length > 0:
        Sign(publicPath, feeds);
        break;
    default:
        Fail(Usage);
        break;
}

static void Generate(string publicPath, string privatePath)
{
    foreach (var existing in new[] { publicPath, privatePath })
    {
        if (File.Exists(existing))
        {
            Fail($"{existing} already exists; installed apps trust only the existing public key, so replacing it strands them");
        }
    }

    var key = UpdateSignature.Generate();
    var owner = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    using (var file = OperatingSystem.IsWindows() ? File.Create(privatePath) : new FileStream(privatePath, new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, UnixCreateMode = owner }))
    using (var writer = new StreamWriter(file))
    {
        writer.WriteLine(key.PrivateKey);
    }

    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(publicPath))!);
    File.WriteAllText(publicPath, key.PublicKey + "\n");
    Console.WriteLine($"Wrote {publicPath}. Store {privatePath} as WINDOWS_UPDATE_PRIVATE_KEY in Infisical (project yucca, environment global, folder /ci), then delete it.");
}

static void Sign(string publicPath, string[] feeds)
{
    var privateKey = Environment.GetEnvironmentVariable("WINDOWS_UPDATE_PRIVATE_KEY");
    if (string.IsNullOrWhiteSpace(privateKey))
    {
        Fail("WINDOWS_UPDATE_PRIVATE_KEY is required");
    }

    var publicKey = File.ReadAllText(publicPath).Trim();
    if (UpdateSignature.PublicKeyOf(privateKey) != publicKey)
    {
        Fail($"WINDOWS_UPDATE_PRIVATE_KEY does not match {publicPath}");
    }

    foreach (var feed in feeds)
    {
        var contents = File.ReadAllBytes(feed);
        var signature = UpdateSignature.Sign(contents, privateKey);
        if (!UpdateSignature.IsValid(contents, signature, publicKey))
        {
            Fail($"the signature of {feed} does not verify");
        }

        File.WriteAllText(feed + ".sig", signature + "\n");
        Console.WriteLine($"Signed {feed}");
    }
}

[System.Diagnostics.CodeAnalysis.DoesNotReturn]
static void Fail(string message)
{
    Console.Error.WriteLine(message);
    Environment.Exit(1);
}
