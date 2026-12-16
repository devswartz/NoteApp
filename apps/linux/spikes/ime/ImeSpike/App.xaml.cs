using Microsoft.Extensions.Logging;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;

namespace ImeSpike;

public partial class App : Application
{
    private Window? _window;

    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) => { EventLog.Write("UNHANDLED", e.Exception.ToString()); e.Handled = true; };
        AppDomain.CurrentDomain.UnhandledException += (_, e) => EventLog.Write("UNHANDLED_DOMAIN", e.ExceptionObject?.ToString() ?? "");
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        _window = new Window { Title = "IME Spike" };
        try { _window.AppWindow.Resize(new Windows.Graphics.SizeInt32(1000, 460)); } catch (Exception e) { EventLog.Write("WINDOW", "resize failed " + e.Message); }

        var view = new SpikeTextView(900, 56);
        var other = new Button { Content = "Other (focus test)" };
        var reference = new TextBox { Width = 900, PlaceholderText = "Reference: a stock Uno TextBox", FontSize = 20 };
        var status = new TextBlock { FontFamily = new FontFamily("DejaVu Sans Mono"), FontSize = 12, TextWrapping = TextWrapping.Wrap, Width = 900 };
        view.StateChanged += s => status.Text = s;

        reference.TextCompositionStarted += (_, a) => EventLog.Write("REF_COMP_START", $"start={a.StartIndex} len={a.Length}");
        reference.TextCompositionChanged += (_, a) => EventLog.Write("REF_COMP_UPDATE", $"start={a.StartIndex} len={a.Length} text={EventLog.Q(reference.Text)}");
        reference.TextCompositionEnded += (_, a) => EventLog.Write("REF_COMP_END", $"start={a.StartIndex} len={a.Length} text={EventLog.Q(reference.Text)}");
        reference.TextChanged += (_, _) => EventLog.Write("REF_TEXT", EventLog.Q(reference.Text));
        other.GotFocus += (_, _) => EventLog.Write("FOCUS", "other button got focus");
        reference.GotFocus += (_, _) => EventLog.Write("FOCUS", "reference TextBox got focus");

        var panel = new StackPanel { Padding = new Thickness(40, 24, 40, 24), Spacing = 16, Background = new SolidColorBrush(ColorHelper.FromArgb(0xFF, 0xF3, 0xF3, 0xF3)) };
        panel.Children.Add(new TextBlock { Text = "Notivelo IME spike: custom-drawn box (top), stock TextBox (bottom)", FontSize = 16 });
        panel.Children.Add(view);
        panel.Children.Add(other);
        panel.Children.Add(reference);
        panel.Children.Add(status);
        _window.Content = panel;

        _window.Activated += (_, e) => EventLog.Write("WINDOW_ACTIVATED", e.WindowActivationState.ToString());
        view.Loaded += (_, _) =>
        {
            // Window-relative DIP rectangles for the CI driver (xdotool clicks).
            _window.DispatcherQueue.TryEnqueue(() =>
            {
                EventLog.WriteJson("LAYOUT", new
                {
                    view = RectOf(view),
                    other = RectOf(other),
                    reference = RectOf(reference),
                    scale = view.XamlRoot?.RasterizationScale ?? 1,
                });
            });
        };

        _window.Activate();
    }

    private static object RectOf(FrameworkElement e)
    {
        var p = e.TransformToVisual(null).TransformPoint(new Point(0, 0));
        return new { x = p.X, y = p.Y, w = e.ActualWidth, h = e.ActualHeight };
    }

    public static void InitializeLogging()
    {
        var factory = LoggerFactory.Create(builder =>
        {
            builder.AddConsole();
            builder.SetMinimumLevel(LogLevel.Information);
            builder.AddFilter("Uno", LogLevel.Warning);
            builder.AddFilter("Windows", LogLevel.Warning);
            builder.AddFilter("Microsoft", LogLevel.Warning);
            // Uno's X11 host: IME detection, D-Bus IME key routing, preedit/commit, SetCursorLocation.
            builder.AddFilter("Uno.UI.Runtime.X11", LogLevel.Trace);
            builder.AddFilter("Uno.WinUI.Runtime.Skia.X11", LogLevel.Trace);
        });
        global::Uno.Extensions.LogExtensionPoint.AmbientLoggerFactory = factory;
        global::Uno.UI.Adapter.Microsoft.Extensions.Logging.LoggingAdapter.Initialize();
    }
}
