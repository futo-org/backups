using FutoBackups.Core.Licences;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Pages.Settings;

public sealed partial class LicencesDialog : ContentDialog
{
    public LicencesDialog()
    {
        InitializeComponent();
    }

    public IReadOnlyList<LicensedComponent> Components { get; } = LicenceList.Load(AppContext.BaseDirectory);

    public string SelectedLicence(object? selected) => (selected as LicensedComponent)?.LicenceText ?? string.Empty;
}
