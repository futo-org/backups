using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace FutoBackups.Controls;

public static class TextFocus
{
    public static void ReleaseWhenPressedOutside(UIElement root)
    {
        root.AddHandler(
            UIElement.PointerPressedEvent,
            new PointerEventHandler((_, e) =>
            {
                if (FocusManager.GetFocusedElement(root.XamlRoot) is TextBox box && !Contains(box, e.OriginalSource as DependencyObject))
                {
                    Release(box, FocusState.Pointer);
                }
            }),
            true);
    }

    public static bool Release(TextBox box, FocusState state)
    {
        var parent = VisualTreeHelper.GetParent(box);
        while (parent is not null and not Control)
        {
            parent = VisualTreeHelper.GetParent(parent);
        }

        if (parent is not Control host) return false;
        host.UseSystemFocusVisuals = true;
        if (host.IsTabStop) return host.Focus(state);

        void LeaveTabOrder(object sender, RoutedEventArgs e)
        {
            if (host.XamlRoot is { } root && ReferenceEquals(FocusManager.GetFocusedElement(root), host)) return;
            host.LostFocus -= LeaveTabOrder;
            host.IsTabStop = false;
        }

        host.IsTabStop = true;
        if (!host.Focus(state))
        {
            host.IsTabStop = false;
            return false;
        }

        host.LostFocus += LeaveTabOrder;
        return true;
    }

    private static bool Contains(TextBox box, DependencyObject? element)
    {
        while (element is not null && !ReferenceEquals(element, box))
        {
            element = VisualTreeHelper.GetParent(element);
        }

        return element is not null;
    }
}
