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
    public void TheHelperNoticesListTheRustStandardLibraryAndCrates()
    {
        var path = Path.Combine(directory, "futo-backups-helper.THIRD-PARTY-NOTICES.txt");
        var separator = new string('=', 80);
        File.WriteAllText(path, $"""
            futo-backups-helper is built from the Rust standard library and these crates. Their licences follow.

            {separator}
            Rust standard library
            1.100.1
            https://doc.rust-lang.org/std/

            SPDX: MIT OR Apache-2.0

            MIT.txt

            Copyright (c) The Rust Project Contributors

            {separator}
            serde
            1.0.228
            https://crates.io/crates/serde/1.0.228

            SPDX: MIT OR Apache-2.0

            LICENSE-MIT

            Permission is hereby granted
            """);

        Assert.Equal(
            [
                new("Rust standard library", "1.100.1", "https://doc.rust-lang.org/std/", "SPDX: MIT OR Apache-2.0\n\nMIT.txt\n\nCopyright (c) The Rust Project Contributors"),
                new("serde", "1.0.228", "https://crates.io/crates/serde/1.0.228", "SPDX: MIT OR Apache-2.0\n\nLICENSE-MIT\n\nPermission is hereby granted"),
            ],
            LicenceList.LoadNotices(path));
    }

    [Fact]
    public void AnInstallWithoutTheLicenceFilesListsNothing() => Assert.Empty(LicenceList.Load(directory));

    [Fact]
    public void ANoticesFileThatDoesNotExistListsNothing() => Assert.Empty(LicenceList.LoadNotices(Path.Combine(directory, "missing.txt")));
}
