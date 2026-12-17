using FutoBackups.Core.Licences;

namespace FutoBackups.Core.Tests.Licences;

public sealed class LicenceListTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-licences-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public void TheAppsOwnLicenceComesBeforeEveryComponentInTheGeneratedNotices()
    {
        var separator = new string('=', 80);
        File.WriteAllText(Path.Combine(directory, "LICENSE.txt"), "Source First License 1.1\n\nAcceptance\n");
        File.WriteAllText(Path.Combine(directory, "THIRD-PARTY-NOTICES.txt"), $"""
            Preamble

            {separator}
            Cronos
            0.13.0
            https://www.nuget.org/packages/Cronos/0.13.0

            MIT License

            Copyright (c) Hangfire OÜ

            {separator}
            github.com/restic/restic
            0.19.2
            https://pkg.go.dev/github.com/restic/restic

            BSD 2-Clause License


            All rights reserved.
            """);

        Assert.Equal(
            [
                new("FUTO Backups", "Source First License 1.1", "https://github.com/futo-org/backups", "Source First License 1.1\n\nAcceptance"),
                new("Cronos", "0.13.0", "https://www.nuget.org/packages/Cronos/0.13.0", "MIT License\n\nCopyright (c) Hangfire OÜ"),
                new("github.com/restic/restic", "0.19.2", "https://pkg.go.dev/github.com/restic/restic", "BSD 2-Clause License\n\n\nAll rights reserved."),
            ],
            LicenceList.Load(directory));
    }

    [Fact]
    public void AnInstallWithoutTheLicenceFilesListsNothing() => Assert.Empty(LicenceList.Load(directory));
}
