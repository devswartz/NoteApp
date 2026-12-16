using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Spike.UnoHead;

public sealed partial class App : Application
{
    public App() => InitializeComponent();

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
