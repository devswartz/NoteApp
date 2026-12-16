using System.Text;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace Notivelo.Linux;

/// <summary>The Linux stand-in for the UI-automation tree the Windows UI tests read (there is no UIA on Uno Skia/X11).
/// With NOTIVELO_PROBE=path the app writes, every second, one JSON line per visible element that has an AutomationId, an automation Name
/// or text: {id, name, text, type, x, y, w, h; boxes add marked (the IME preedit) and focused; controls add focus} in window pixels (scaled), so the CI driver can find "the sidebar", "a page row", "the page
/// canvas" and click them with xdotool. Off (no cost) without the variable.</summary>
public static class Probe
{
    private static string? _path;
    private static Window? _window;

    public static void Start(Window window)
    {
        _path = Environment.GetEnvironmentVariable("NOTIVELO_PROBE");
        if (string.IsNullOrEmpty(_path)) return;
        _window = window;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        timer.Tick += (_, _) => Dump();
        timer.Start();
    }

    public static void Dump()
    {
        if (_path is null || _window?.Content is not UIElement root) return;
        try
        {
            var scale = root.XamlRoot?.RasterizationScale ?? 1;
            var sb = new StringBuilder();
            Walk(root, root, scale, sb, 0);
            var tmp = _path + ".tmp";
            File.WriteAllText(tmp, sb.ToString());
            File.Move(tmp, _path, true);
        }
        catch (Exception e) { LinuxLog.Write("PROBE", e.Message); }
    }

    private static void Walk(DependencyObject node, UIElement root, double scale, StringBuilder sb, int depth)
    {
        if (depth > 200) return;
        if (node is UIElement { Visibility: Visibility.Collapsed }) return;
        if (node is FrameworkElement fe && fe.ActualWidth > 0 && fe.ActualHeight > 0)
        {
            var id = AutomationProperties.GetAutomationId(fe);
            var name = AutomationProperties.GetName(fe);
            var text = fe switch { TextBlock t => t.Text, TextBox t => t.Text, Notivelo.Windows.Controls.BoxTextView b => b.AutomationText, _ => null };
            var status = AutomationProperties.GetItemStatus(fe);
            var box = fe as Notivelo.Windows.Controls.BoxTextView;
            var focus = fe is Control c ? c.FocusState.ToString() : null;
            if (!string.IsNullOrEmpty(id) || !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(text) || fe.GetType().Namespace?.StartsWith("Notivelo") == true)
            {
                try
                {
                    var p = fe.TransformToVisual(root).TransformPoint(new global::Windows.Foundation.Point(0, 0));
                    sb.AppendLine(JsonSerializer.Serialize(new
                    {
                        id, name, text, status, type = fe.GetType().Name,
                        marked = box?.AutomationMarked, focused = box?.AutomationFocused, focus,
                        x = Math.Round(p.X * scale), y = Math.Round(p.Y * scale),
                        w = Math.Round(fe.ActualWidth * scale), h = Math.Round(fe.ActualHeight * scale),
                    }));
                }
                catch (Exception) { }
            }
        }
        var n = VisualTreeHelper.GetChildrenCount(node);
        for (var i = 0; i < n; i++) Walk(VisualTreeHelper.GetChild(node, i), root, scale, sb, depth + 1);
    }
}
