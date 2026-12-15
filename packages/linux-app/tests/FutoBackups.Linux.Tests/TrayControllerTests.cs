using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform.Tray;

namespace FutoBackups.Linux.Tests;

public sealed class TrayControllerTests
{
    public static TheoryData<string, TrayInput, string[]> States => new()
    {
        {
            "idle",
            new TrayInput(Text.StatusProtected, false, "0%", "2 hours ago", "in 58 minutes", false, string.Empty, true, false, StatusTint.Success),
            [
                "Active org.futo.Backups-symbolic 'FUTO Backups' 'Your files are protected'",
                "1 'Your files are protected' off",
                "2 'Last backup: 2 hours ago' off",
                "3 'Next backup: in 58 minutes' off",
                "4 separator",
                "5 'Back Up Now' on",
                "6 'Open FUTO Backups' on",
                "7 'FUTO Backups Help' on",
                "8 separator",
                "9 'Quit FUTO Backups' on",
            ]
        },
        {
            "backing up with progress",
            new TrayInput(Text.StatusBackingUp, true, "42%", "2 hours ago", "Now", true, "Cancel Backup", false, false, StatusTint.Accent),
            [
                "Active org.futo.Backups-symbolic 'FUTO Backups' 'Backing up 42%'",
                "1 'Backing up 42%' off",
                "2 'Last backup: 2 hours ago' off",
                "3 'Next backup: Now' off",
                "4 separator",
                "10 'Cancel Backup' on",
                "6 'Open FUTO Backups' on",
                "7 'FUTO Backups Help' on",
                "8 separator",
                "9 'Quit FUTO Backups' on",
            ]
        },
        {
            "cancelling",
            new TrayInput(Text.StatusCancelling, false, "0%", "2 hours ago", "Now", false, "Cancel Backup", false, false, StatusTint.Accent),
            [
                "Active org.futo.Backups-symbolic 'FUTO Backups' 'Cancelling'",
                "1 'Cancelling' off",
                "2 'Last backup: 2 hours ago' off",
                "3 'Next backup: Now' off",
                "4 separator",
                "5 'Back Up Now' off",
                "6 'Open FUTO Backups' on",
                "7 'FUTO Backups Help' on",
                "8 separator",
                "9 'Quit FUTO Backups' on",
            ]
        },
        {
            "signed out",
            new TrayInput(Text.CommonNotSignedIn, false, "0%", Text.StatusNever, Text.ScheduleManual, false, string.Empty, false, true, StatusTint.Caution),
            [
                $"NeedsAttention org.futo.Backups-symbolic 'FUTO Backups' 'Not signed in'",
                "1 'Not signed in' off",
                $"2 'Last backup: {Text.StatusNever}' off",
                $"3 'Next backup: {Text.ScheduleManual}' off",
                "4 separator",
                "5 'Back Up Now' off",
                "6 'Open FUTO Backups' on",
                "7 'FUTO Backups Help' on",
                "8 separator",
                "9 'Quit FUTO Backups' on",
            ]
        },
        {
            "no folders",
            new TrayInput(Text.CommonChooseWhatToBackUp, false, "0%", Text.StatusNever, Text.ScheduleManual, false, string.Empty, false, true, StatusTint.Accent),
            [
                $"NeedsAttention org.futo.Backups-symbolic 'FUTO Backups' '{Text.CommonChooseWhatToBackUp}'",
                $"1 '{Text.CommonChooseWhatToBackUp}' off",
                $"2 'Last backup: {Text.StatusNever}' off",
                $"3 'Next backup: {Text.ScheduleManual}' off",
                "4 separator",
                "5 'Back Up Now' off",
                "6 'Open FUTO Backups' on",
                "7 'FUTO Backups Help' on",
                "8 separator",
                "9 'Quit FUTO Backups' on",
            ]
        },
        {
            "missing key",
            new TrayInput(Text.KeyMissingTitle, false, "0%", "3 days ago", Text.ScheduleManual, false, string.Empty, false, false, StatusTint.Critical),
            [
                "NeedsAttention org.futo.Backups-symbolic 'FUTO Backups' 'This computer's recovery key is missing'",
                "1 'This computer's recovery key is missing' off",
                "2 'Last backup: 3 days ago' off",
                $"3 'Next backup: {Text.ScheduleManual}' off",
                "4 separator",
                "5 'Back Up Now' off",
                "6 'Open FUTO Backups' on",
                "7 'FUTO Backups Help' on",
                "8 separator",
                "9 'Quit FUTO Backups' on",
            ]
        },
    };

    [Theory]
    [MemberData(nameof(States))]
    public void TheTrayShowsTheStatusAndTheActionsThatApply(string state, TrayInput input, string[] expected)
    {
        Assert.NotEmpty(state);
        Assert.Equal(expected, Render(TrayController.Build(input)));
    }

    [Fact]
    public void TheTrayIsNeverPassiveSoItStaysReachable()
    {
        foreach (var tint in Enum.GetValues<StatusTint>())
        {
            var state = TrayController.Build(new TrayInput(Text.StatusProtected, false, "0%", "now", "later", false, string.Empty, true, false, tint));
            Assert.NotEqual(TrayStatus.Passive, state.Status);
        }
    }

    [Theory]
    [InlineData(false, StatusTint.Success, TrayStatus.Active)]
    [InlineData(false, StatusTint.Accent, TrayStatus.Active)]
    [InlineData(false, StatusTint.Neutral, TrayStatus.Active)]
    [InlineData(true, StatusTint.Accent, TrayStatus.NeedsAttention)]
    [InlineData(true, StatusTint.Success, TrayStatus.NeedsAttention)]
    [InlineData(true, StatusTint.Neutral, TrayStatus.NeedsAttention)]
    [InlineData(false, StatusTint.Caution, TrayStatus.NeedsAttention)]
    [InlineData(false, StatusTint.Critical, TrayStatus.NeedsAttention)]
    public void TheTrayAsksForAttentionWhenTheStatusNeedsItOrShowsAWarning(bool needsAttention, StatusTint tint, TrayStatus expected) =>
        Assert.Equal(expected, TrayController.Build(new TrayInput(Text.StatusProtected, false, "0%", "now", "later", false, string.Empty, true, needsAttention, tint)).Status);

    [Theory]
    [InlineData(TrayController.BackUpItem, true, false, TrayAction.BackUp)]
    [InlineData(TrayController.BackUpItem, false, false, TrayAction.None)]
    [InlineData(TrayController.BackUpItem, false, true, TrayAction.None)]
    [InlineData(TrayController.CancelItem, false, true, TrayAction.Cancel)]
    [InlineData(TrayController.CancelItem, true, false, TrayAction.None)]
    [InlineData(TrayController.OpenItem, false, true, TrayAction.Open)]
    [InlineData(TrayController.HelpItem, false, false, TrayAction.Help)]
    [InlineData(TrayController.QuitItem, false, true, TrayAction.Quit)]
    [InlineData(TrayController.StatusItem, true, false, TrayAction.None)]
    public void AClickOnAnItemThatNoLongerAppliesDoesNothing(int id, bool canBackUp, bool showsCancelAction, TrayAction expected) =>
        Assert.Equal(expected, TrayController.ActionFor(id, canBackUp, showsCancelAction));

    private static string[] Render(TrayState state) =>
    [
        $"{state.Status} {state.IconName} '{state.Title}' '{state.ToolTip}'",
        .. state.Menu.Select(item => item.IsSeparator ? $"{item.Id} separator" : $"{item.Id} '{item.Label}' {(item.Enabled ? "on" : "off")}"),
    ];
}
