using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class LinuxUpdaterTests : IAsyncDisposable
{
    private static readonly Uri Feed = UpdateFeed.For(Architecture.X64);

    private readonly string directory = Directory.CreateTempSubdirectory("futo-updater-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");
    private readonly List<Alert> alerts = [];
    private string answer = LinuxUpdater.Later;
    private int opened;

    public LinuxUpdaterTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    [Fact]
    public void TheFeedIsTheAptIndexOfThisArchitecture()
    {
        Assert.Equal("https://packages.futo.cloud/apt/dists/stable/main/binary-amd64/Packages", UpdateFeed.For(Architecture.X64).AbsoluteUri);
        Assert.Equal("https://packages.futo.cloud/apt/dists/stable/main/binary-arm64/Packages", UpdateFeed.For(Architecture.Arm64).AbsoluteUri);
        Assert.Equal(Path.Combine(directory, UpdateFeed.MockFileName), UpdateFeed.Configured(true, directory)!.LocalPath);
    }

    [Fact]
    public void TheNewestFutoBackupsPackageInTheIndexIsTheListedVersion()
    {
        var index = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "updates", "Packages"));

        Assert.Equal("1.36.0", UpdateFeed.NewestVersion(index, Feed).Upstream);
        Assert.Equal("1.36.0", UpdateFeed.NewestVersion(index.ReplaceLineEndings("\r\n"), Feed).Upstream);
        Assert.Equal("1.36.0", UpdateFeed.NewestVersion("Package: futo-backups\nVersion: 1.35.1-1\n\nPackage: futo-backups\nVersion: 1.36.0-1\n", Feed).Upstream);
    }

    [Theory]
    [InlineData("Package: futo-backups-helper\nVersion: 1.0.0-1\n", "does not list futo-backups")]
    [InlineData("", "does not list futo-backups")]
    [InlineData("Package: futo-backups\nVersion: one-1\n", "which is not a version")]
    public void AnIndexWithoutAUsableFutoBackupsPackageFails(string index, string reason)
    {
        var error = Assert.Throws<UpdateFeedException>(() => UpdateFeed.NewestVersion(index, Feed));

        Assert.Contains(reason, error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("1.36.0-1", "1.35.1", true)]
    [InlineData("1.35.1-1", "1.35.1", false)]
    [InlineData("1.35.0-1", "1.35.1", false)]
    [InlineData("1.35.10-1", "1.35.9", true)]
    [InlineData("1:1.0.0-1", "2.0.0", true)]
    [InlineData("1.36.0~rc.2-1", "1.36.0-rc.1", true)]
    [InlineData("1.36.0~rc.10-1", "1.36.0-rc.9", true)]
    [InlineData("1.36.0~rc.1-1", "1.36.0", false)]
    [InlineData("1.36.0-1", "1.36.0-rc.1", true)]
    [InlineData("1.36-1", "1.36.0", false)]
    [InlineData("1.36.0-1", "1.36.0+build.7", false)]
    public void APackageVersionIsNewerOnlyWhenItSortsAfterTheRunningApp(string listed, string running, bool newer)
    {
        Assert.True(PackageVersion.TryParsePackage(listed, out var package));
        Assert.True(PackageVersion.TryParseApp(running, out var app));

        Assert.Equal(newer, package > app);
    }

    [Fact]
    public async Task TheReaderFetchesTheIndexAndReportsAnHttpFailure()
    {
        var index = "Package: futo-backups\nVersion: 2.0.0-1\n";
        using var ok = new HttpClient(new Answer(HttpStatusCode.OK, index));
        using var missing = new HttpClient(new Answer(HttpStatusCode.NotFound, string.Empty));
        var file = Path.Combine(directory, "Packages");
        await File.WriteAllTextAsync(file, index, TestContext.Current.CancellationToken);

        Assert.Equal("2.0.0", (await UpdateFeed.Reader(ok, Feed)(CancellationToken.None)).Upstream);
        Assert.Equal("2.0.0", (await UpdateFeed.Reader(missing, new Uri(file))(CancellationToken.None)).Upstream);
        var error = await Assert.ThrowsAsync<UpdateFeedException>(() => UpdateFeed.Reader(missing, Feed)(CancellationToken.None));
        Assert.Equal($"{Feed} returned HTTP 404", error.Message);
    }

    [Fact]
    public async Task AnUpToDateCheckSaysSoWithTheRunningVersion()
    {
        var model = await ModelAsync();
        var updater = Updater(model, _ => Task.FromResult(Package("0.0.0-1")));

        await updater.CheckNowAsync();

        var alert = Assert.Single(alerts);
        Assert.Equal(new Alert(Text.UpdatesUpToDateTitle, string.Format(CultureInfo.CurrentCulture, Text.UpdatesUpToDateBody, model.AppVersion), [(Alerts.Close, Text.CommonDone, Adw.ResponseAppearance.Default)], Alerts.Close, Alerts.Close), alert);
        Assert.Null(updater.ReadyVersion);
        Assert.False(updater.IsChecking);
    }

    [Theory]
    [InlineData("1:0.0.0-1", null)]
    [InlineData("1:0.0.0~rc.1-1", null)]
    [InlineData("1:1.37.0-1", "1.37.0")]
    public async Task AnUpdateOfferComparesTheUpstreamVersionWithoutThePackageEpoch(string listed, string? newer)
    {
        var model = await ModelAsync();
        var updater = Updater(model, _ => Task.FromResult(Package(listed)));

        await updater.CheckNowAsync();

        Assert.Equal(newer, updater.ReadyVersion);
        Assert.Equal(newer is null ? Text.UpdatesUpToDateTitle : Text.UpdatesReadyTitle, Assert.Single(alerts).Heading);
    }

    [Fact]
    public async Task AFailedCheckShowsTheReason()
    {
        var model = await ModelAsync();
        var updater = Updater(model, _ => Task.FromException<PackageVersion>(new HttpRequestException("Name or service not known (packages.futo.cloud:443).")));

        await updater.CheckNowAsync();

        var alert = Assert.Single(alerts);
        Assert.Equal(Text.UpdatesFailedTitle, alert.Heading);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.UpdatesFailedBody, "Name or service not known (packages.futo.cloud:443)"), alert.Body);
        Assert.Equal([(Alerts.Close, Text.CommonDone, Adw.ResponseAppearance.Default)], alert.Responses);
        Assert.Null(updater.ReadyVersion);
        Assert.Equal(0, opened);
    }

    [Theory]
    [InlineData(LinuxUpdater.Open, 1)]
    [InlineData(LinuxUpdater.Later, 0)]
    public async Task ANewerVersionIsOfferedAndOpenSoftwareOpensTheSoftwareCentre(string response, int opens)
    {
        var model = await ModelAsync();
        var checking = new List<bool>();
        LinuxUpdater? updater = null;
        updater = Updater(model, _ =>
        {
            checking.Add(updater!.IsChecking);
            return Task.FromResult(Package("1.37.0-1"));
        });
        answer = response;

        await updater.CheckNowAsync();

        var alert = Assert.Single(alerts);
        Assert.Equal(Text.UpdatesReadyTitle, alert.Heading);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.UpdatesReadyBody, "1.37.0"), alert.Body);
        Assert.Equal([(LinuxUpdater.Later, Text.UpdatesLater, Adw.ResponseAppearance.Default), (LinuxUpdater.Open, Text.UpdatesRestartNow, Adw.ResponseAppearance.Suggested)], alert.Responses);
        Assert.Equal((LinuxUpdater.Open, LinuxUpdater.Later), (alert.Default, alert.Close));
        Assert.Equal("1.37.0", updater.ReadyVersion);
        Assert.Equal([true], checking);
        Assert.False(updater.IsChecking);
        Assert.Equal(opens, opened);
    }

    [Fact]
    public async Task ACheckThatFinishesAfterTheWindowClosedShowsNoAlertButKeepsTheNewerVersion()
    {
        var model = await ModelAsync();
        var read = new TaskCompletionSource<PackageVersion>(TaskCreationOptions.RunContinuationsAsynchronously);
        var shown = true;
        var updater = Updater(model, _ => read.Task, windowShown: () => shown);

        var checking = updater.CheckNowAsync();
        Assert.False(checking.IsCompleted);
        shown = false;
        read.SetResult(Package("1.37.0-1"));
        await checking;

        Assert.Empty(alerts);
        Assert.Equal("1.37.0", updater.ReadyVersion);
        Assert.Equal(0, opened);
        Assert.False(updater.IsChecking);
    }

    [Fact]
    public async Task AFailedCheckThatFinishesAfterTheWindowClosedShowsNoAlert()
    {
        var model = await ModelAsync();
        var read = new TaskCompletionSource<PackageVersion>(TaskCreationOptions.RunContinuationsAsynchronously);
        var shown = true;
        var updater = Updater(model, _ => read.Task, windowShown: () => shown);

        var checking = updater.CheckNowAsync();
        Assert.False(checking.IsCompleted);
        shown = false;
        read.SetException(new HttpRequestException("offline"));
        await checking;

        Assert.Empty(alerts);
        Assert.Null(updater.ReadyVersion);
        Assert.False(updater.IsChecking);
    }

    [Fact]
    public async Task BackgroundChecksRunOnlyWhenTurnedOnAndAtMostDaily()
    {
        var model = await ModelAsync();
        var reads = 0;
        var updater = Updater(model, _ =>
        {
            reads++;
            return Task.FromResult(Package("1.37.0-1"));
        });
        var now = DateTimeOffset.Now;

        model.SetAutomaticUpdateChecks(true);
        updater.MaybeCheckInBackground(now);
        model.SetAutomaticUpdateChecks(false);
        model.UpdateConfig(config => config with { OnboardingCompletedAt = now });
        updater.MaybeCheckInBackground(now);
        Assert.Equal(0, reads);

        model.SetAutomaticUpdateChecks(true);
        updater.MaybeCheckInBackground(now);
        updater.MaybeCheckInBackground(now.AddHours(23));
        updater.MaybeCheckInBackground(now.AddHours(24));

        Assert.Equal(2, reads);
        Assert.Empty(alerts);
        Assert.Equal("1.37.0", updater.ReadyVersion);
    }

    [Fact]
    public async Task WithoutAFeedTheUpdaterIsUnavailableAndOffByDefault()
    {
        var updater = new LinuxUpdater(await ModelAsync());

        await updater.CheckNowAsync();

        Assert.False(updater.IsAvailable);
        Assert.False(updater.AutomaticChecksByDefault);
        Assert.Empty(alerts);
    }

    private static PackageVersion Package(string version) => PackageVersion.TryParsePackage(version, out var parsed) ? parsed : throw new FormatException(version);

    private LinuxUpdater Updater(AppModel model, Func<CancellationToken, Task<PackageVersion>> newest, Func<bool>? windowShown = null) =>
        new(model, newest, (heading, body, responses, defaultResponse, closeResponse) =>
        {
            alerts.Add(new Alert(heading, body, [.. responses.Select(response => (response.Id, response.Label, response.Appearance))], defaultResponse, closeResponse));
            return Task.FromResult(answer);
        }, () => opened++, windowShown);

    private async Task<AppModel> ModelAsync()
    {
        var model = MockServices.Model(new StubPlatform(directory));
        models.Add(model);
        await model.StartAsync();
        return model;
    }

    private sealed record Alert(string Heading, string Body, (string Id, string Label, Adw.ResponseAppearance Appearance)[] Responses, string Default, string Close)
    {
        public bool Equals(Alert? other) =>
            other is not null && (Heading, Body, Default, Close) == (other.Heading, other.Body, other.Default, other.Close) && Responses.SequenceEqual(other.Responses);

        public override int GetHashCode() => HashCode.Combine(Heading, Body, Default, Close);
    }

    private sealed class Answer(HttpStatusCode status, string body) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body) });
    }
}
