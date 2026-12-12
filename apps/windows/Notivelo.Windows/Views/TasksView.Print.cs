using Microsoft.UI.Xaml;

namespace Notivelo.Windows.Views;

internal sealed partial class TasksView
{
    /// <summary>What Print task view (Ctrl+P, the ribbon's Print) draws: the list as laid out (the scrolled content, whole) and the view's name.</summary>
    public (FrameworkElement? Content, string Title) PrintTarget() => (_scrollView?.Content as FrameworkElement, Title(View));
}
