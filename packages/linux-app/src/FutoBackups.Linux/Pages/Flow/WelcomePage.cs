using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class WelcomePage : IFlowPage
{
    public const int WordmarkHeight = 40;
    public const int WordmarkWidth = 178;
    public const int TaglineWidth = 330;

    private const string Idle = "idle";
    private const string Waiting = "waiting";
    private const string Finishing = "finishing";
    private const string Failed = "failed";

    private readonly FlowContext context;
    private readonly FormPage scaffold;
    private readonly Gtk.Stack login;
    private readonly Gtk.Button signIn;
    private readonly Gtk.Button openBrowser;
    private readonly Gtk.Button tryAgain;
    private readonly Gtk.Button backUpToFuto;
    private readonly Gtk.Button useOwnStorage;
    private readonly Gtk.Label settingUp;
    private readonly Gtk.Label loginError;

    public WelcomePage(FlowContext context)
    {
        this.context = context;
        var flow = context.Flow;
        var picture = Gtk.Picture.New();
        picture.SetContentFit(Gtk.ContentFit.Contain);
        picture.SetCanShrink(true);
        picture.HeightRequest = WordmarkHeight;
        A11y.Label(picture, Text.CommonAppName);
        var wordmark = Adw.Clamp.New();
        wordmark.SetMaximumSize(WordmarkWidth);
        wordmark.SetTighteningThreshold(WordmarkWidth);
        wordmark.SetUnit(Adw.LengthUnit.Px);
        wordmark.SetHalign(Gtk.Align.Center);
        wordmark.SetChild(picture);

        var tagline = Gtk.Label.New(Text.FlowTagline);
        tagline.AddCssClass("dim-label");
        tagline.SetWrap(true);
        tagline.SetJustify(Gtk.Justification.Center);
        var taglineWidth = Adw.Clamp.New();
        taglineWidth.SetMaximumSize(TaglineWidth);
        taglineWidth.SetTighteningThreshold(TaglineWidth);
        taglineWidth.SetUnit(Adw.LengthUnit.Sp);
        taglineWidth.SetMarginTop(8);
        taglineWidth.SetChild(tagline);

        var alphaNotice = Gtk.Label.New(Text.FlowAlphaNotice);
        alphaNotice.AddCssClass("caption");
        alphaNotice.AddCssClass("dim-label");
        alphaNotice.SetWrap(true);
        alphaNotice.SetMaxWidthChars(38);
        var alpha = FormPage.Row(8, AlphaBadge.Create(), alphaNotice);
        alpha.SetHalign(Gtk.Align.Center);
        alpha.SetMarginTop(14);

        signIn = Centered(FormPage.Pill(Text.CommonSignIn, suggested: true));
        openBrowser = Centered(FormPage.Pill(Text.CommonOpenBrowser, suggested: true));
        tryAgain = Centered(FormPage.Pill(Text.CommonTryAgain, suggested: true));
        backUpToFuto = Centered(FormPage.Pill(Text.WelcomeBackUpToFuto, suggested: true));
        useOwnStorage = Centered(FormPage.Wrapping(Gtk.Button.NewWithLabel(Text.S3UseOwn)));
        useOwnStorage.AddCssClass("flat");
        settingUp = Gtk.Label.New(Text.FlowSettingUpBackup);
        loginError = Gtk.Label.New(null);
        login = Gtk.Stack.New();
        login.SetMarginTop(34);
        login.SetTransitionType(Gtk.StackTransitionType.Crossfade);
        login.SetVhomogeneous(false);
        login.SetHhomogeneous(false);

        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        content.Append(wordmark);
        content.Append(taglineWidth);
        content.Append(alpha);
        content.Append(login);
        var status = Adw.StatusPage.New();
        status.SetIconName(LinuxIcons.App);
        status.SetVexpand(true);
        status.SetChild(FormPage.StatusContent(content, 460));
        scaffold = FormPage.Bare(context, FlowView.Welcome, Text.CommonAppName, status);

        if (flow.AllowsServerSelection)
        {
            ServerEditor = new ServerEditorGroup(context.Services.Model);
            ServerEditor.Root.SetMarginTop(16);
            content.Append(ServerEditor.Root);
        }
        else
        {
            login.HeightRequest = 200;
        }

        login.AddNamed(IdleChild(), Idle);
        login.AddNamed(WaitingChild(), Waiting);
        login.AddNamed(FinishingChild(), Finishing);
        login.AddNamed(FailedChild(), Failed);

        var bindings = scaffold.Bindings;
        void Shown(Adw.NavigationPage sender, EventArgs args) => AnnounceLogin();
        scaffold.Page.OnShown += Shown;
        bindings.OnDispose(() => scaffold.Page.OnShown -= Shown);
        bindings.Command(signIn, flow.SignInCommand);
        bindings.Command(openBrowser, flow.OpenBrowserCommand);
        bindings.Command(tryAgain, flow.TryAgainCommand);
        bindings.Command(backUpToFuto, flow.SignInCommand);
        bindings.Command(useOwnStorage, flow.ChooseS3Command);
        bindings.On(flow, [nameof(FlowViewModel.IsLoginWaiting), nameof(FlowViewModel.IsLoginFinishing), nameof(FlowViewModel.IsLoginFailed), nameof(FlowViewModel.IsLoginIdle)], ShowLogin);
        bindings.On(flow, nameof(FlowViewModel.LoginError), () => loginError.SetText(flow.LoginError));

        var styles = Adw.StyleManager.GetDefault();
        void ShowWordmark()
        {
            var scale = Math.Clamp(picture.GetScaleFactor(), 1, 3);
            picture.SetPaintable(Gdk.Texture.NewFromResource(WordmarkPath(styles.GetDark(), scale)));
        }

        ShowWordmark();
        bindings.Notify(styles, "dark", ShowWordmark);
        bindings.Notify(picture, "scale-factor", ShowWordmark);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public ServerEditorGroup? ServerEditor { get; }

    public static string WordmarkPath(bool dark, int scale) => $"/org/futo/Backups/wordmark{(dark ? "-dark" : string.Empty)}@{scale}x.png";

    public void Focus()
    {
        var target = login.GetVisibleChildName() switch
        {
            Idle => signIn.GetVisible() ? signIn : backUpToFuto,
            Waiting => openBrowser,
            Failed => tryAgain,
            _ => null,
        };
        target?.GrabFocus();
    }

    public void Dispose()
    {
        ServerEditor?.Dispose();
        scaffold.Dispose();
    }

    private static Gtk.Button Centered(Gtk.Button button)
    {
        button.SetHalign(Gtk.Align.Center);
        return button;
    }

    private static Gtk.Box Column(int spacing)
    {
        var box = Gtk.Box.New(Gtk.Orientation.Vertical, spacing);
        box.SetValign(Gtk.Align.Start);
        return box;
    }

    private void ShowLogin()
    {
        var flow = context.Flow;
        var child = flow.IsLoginWaiting ? Waiting : flow.IsLoginFinishing ? Finishing : flow.IsLoginFailed ? Failed : Idle;
        ServerEditor?.Root.SetVisible(child is Idle or Failed);
        if (login.GetVisibleChildName() == child) return;
        login.SetVisibleChildName(child);
        AnnounceLogin();
        if (context.IsVisible(scaffold.Page))
        {
            Focus();
        }
    }

    private void AnnounceLogin()
    {
        switch (login.GetVisibleChildName())
        {
            case Finishing:
                A11y.Announce(settingUp, Text.FlowSettingUpBackup, Gtk.AccessibleAnnouncementPriority.Medium);
                break;
            case Failed:
                A11y.Announce(loginError, context.Flow.LoginError, Gtk.AccessibleAnnouncementPriority.High);
                break;
        }
    }

    private static Gtk.Label Caption(string? text)
    {
        var label = Gtk.Label.New(text);
        label.AddCssClass("caption");
        label.AddCssClass("dim-label");
        label.SetJustify(Gtk.Justification.Center);
        label.SetWrap(true);
        return label;
    }

    private Gtk.Box IdleChild()
    {
        var flow = context.Flow;
        var bindings = scaffold.Bindings;
        var backupsOff = Gtk.Label.New(Text.WelcomeBackupsOff);
        backupsOff.AddCssClass("heading");
        backupsOff.SetJustify(Gtk.Justification.Center);
        backupsOff.SetWrap(true);
        bindings.Visible(backupsOff, flow, nameof(FlowViewModel.AreBackupsOff), () => flow.AreBackupsOff);

        var hint = Caption(Text.FlowApproveInBrowser);
        bindings.Visible(signIn, flow, nameof(FlowViewModel.IsSignedOutOnWelcome), () => flow.IsSignedOutOnWelcome);
        bindings.Visible(hint, flow, nameof(FlowViewModel.IsSignedOutOnWelcome), () => flow.IsSignedOutOnWelcome);

        var signedIn = Caption(null);
        bindings.Text(signedIn, flow, nameof(FlowViewModel.WelcomeSignedInText), () => flow.WelcomeSignedInText);
        bindings.Visible(backUpToFuto, flow, nameof(FlowViewModel.IsSignedInWithoutBackups), () => flow.IsSignedInWithoutBackups);
        bindings.Visible(signedIn, flow, nameof(FlowViewModel.IsSignedInWithoutBackups), () => flow.IsSignedInWithoutBackups);

        var idle = Column(14);
        idle.Append(backupsOff);
        idle.Append(signIn);
        idle.Append(hint);
        idle.Append(backUpToFuto);
        idle.Append(signedIn);
        idle.Append(useOwnStorage);
        return idle;
    }

    private Gtk.Box WaitingChild()
    {
        var flow = context.Flow;
        var check = Gtk.Label.New(Text.FlowCheckBrowserCode);
        check.AddCssClass("heading");
        check.AddCssClass("dim-label");
        check.SetJustify(Gtk.Justification.Center);
        check.SetWrap(true);

        var code = Gtk.Label.New(null);
        code.AddCssClass("title-1");
        code.SetAttributes(Pango.Functions.AttrListFromString(Monospace.CodeAttributes));
        code.SetSelectable(true);
        code.SetHalign(Gtk.Align.Center);
        scaffold.Bindings.On(flow, [nameof(FlowViewModel.Code), nameof(FlowViewModel.CodeName)], () =>
        {
            code.SetText(string.Concat(flow.Code.Select(character => character.Character)));
            A11y.Label(code, flow.CodeName);
        });

        var copy = FormPage.Wrapping(Gtk.Button.NewWithLabel(Text.CommonCopyCode));
        copy.AddCssClass("pill");
        scaffold.Bindings.Clicked(copy, () =>
        {
            if (flow.Model.Login is LoginState.Waiting waiting)
            {
                context.Toast(context.Services.Clipboard.Copy(waiting.UserCode) ? Text.CommonCopied : Text.CommonCopyFailed);
            }
        });
        var buttons = FormPage.Row(10, openBrowser, copy);
        buttons.SetHalign(Gtk.Align.Center);

        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        scaffold.Bindings.Visible(spinner, flow, nameof(FlowViewModel.IsLoginWaiting), () => flow.IsLoginWaiting);
        var waitingLabel = Gtk.Label.New(Text.FlowWaitingForApproval);
        waitingLabel.AddCssClass("caption");
        waitingLabel.AddCssClass("dim-label");
        var cancel = Gtk.Button.NewWithLabel(Text.CommonCancel);
        cancel.AddCssClass("flat");
        scaffold.Bindings.Command(cancel, flow.CancelLoginCommand);
        var progress = FormPage.Row(8, spinner, waitingLabel, cancel);
        progress.SetHalign(Gtk.Align.Center);

        var waitingBox = Column(18);
        waitingBox.Append(check);
        waitingBox.Append(code);
        waitingBox.Append(buttons);
        waitingBox.Append(progress);
        return waitingBox;
    }

    private Gtk.Box FinishingChild()
    {
        var spinner = Spinners.Create(32);
        spinner.SetHalign(Gtk.Align.Center);
        settingUp.AddCssClass("dim-label");
        settingUp.SetWrap(true);
        settingUp.SetJustify(Gtk.Justification.Center);
        var finishing = Column(14);
        finishing.Append(spinner);
        finishing.Append(settingUp);
        return finishing;
    }

    private Gtk.Box FailedChild()
    {
        var icon = LinuxIcons.Image(LinuxIcons.Warning);
        icon.AddCssClass("warning");
        icon.SetValign(Gtk.Align.Start);
        A11y.Hidden(icon);
        loginError.SetSelectable(true);
        loginError.SetWrap(true);
        loginError.SetWrapMode(Pango.WrapMode.WordChar);
        loginError.SetMaxWidthChars(50);
        loginError.SetJustify(Gtk.Justification.Center);
        var message = FormPage.Row(8, icon, loginError);
        message.SetHalign(Gtk.Align.Center);
        var changeSettings = Centered(FormPage.Wrapping(Gtk.Button.NewWithLabel(Text.S3ChangeSettings)));
        changeSettings.AddCssClass("flat");
        scaffold.Bindings.Command(changeSettings, context.Flow.ChooseS3Command);
        scaffold.Bindings.Visible(changeSettings, context.Flow, nameof(FlowViewModel.UsesS3), () => context.Flow.UsesS3);
        var chooseAnother = Centered(FormPage.Wrapping(Gtk.Button.NewWithLabel(Text.S3ChooseAnotherStorage)));
        chooseAnother.AddCssClass("flat");
        scaffold.Bindings.Command(chooseAnother, context.Flow.ChooseAnotherStorageCommand);
        scaffold.Bindings.Visible(chooseAnother, context.Flow, nameof(FlowViewModel.ShowsChooseAnotherStorage), () => context.Flow.ShowsChooseAnotherStorage);
        var failed = Column(14);
        failed.Append(message);
        failed.Append(tryAgain);
        failed.Append(changeSettings);
        failed.Append(chooseAnother);
        return failed;
    }
}
