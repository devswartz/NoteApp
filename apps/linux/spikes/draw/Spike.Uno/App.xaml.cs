using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Spike.UnoHead;

// Code-only application (the real app builds its UI in C# as well; no App.xaml needed for the spike).
public sealed class App : Application
{
    Window? _window;

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        _window = new Window { Title = "Notivelo draw spike" };
        var grid = new Grid();
        grid.Children.Add(new SpikeCanvas());
        _window.Content = grid;
        _window.Activate();
    }
}
