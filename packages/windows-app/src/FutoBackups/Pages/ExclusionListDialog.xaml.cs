using FutoBackups.Core.Models;
using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;

namespace FutoBackups.Pages;

public sealed partial class ExclusionListDialog : ContentDialog
{
    private bool restoring;

    public ExclusionListDialog(AppModel model)
    {
        ViewModel = new ExclusionListViewModel(model);
        InitializeComponent();
        ShowRows();
        ViewModel.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(ExclusionListViewModel.Rows))
            {
                ShowRows();
            }
        };
        Closed += (_, _) => ViewModel.Dispose();
    }

    public ExclusionListViewModel ViewModel { get; }

    private void ShowRows()
    {
        var rows = ViewModel.Rows;
        restoring = true;
        try
        {
            List.ItemsSource = rows;
            foreach (var row in rows.Where(ViewModel.IsSelected))
            {
                List.SelectedItems.Add(row);
            }
        }
        finally
        {
            restoring = false;
        }

        ViewModel.Select(List.SelectedItems.OfType<ExclusionRow>());
    }

    private void List_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!restoring)
        {
            ViewModel.Select(List.SelectedItems.OfType<ExclusionRow>());
        }
    }

    private void Delete_Invoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        ViewModel.RemoveSelectedCommand.Execute(null);
    }
}
