using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Views;

/// <summary>The workspace filter chips of the task list and the search palette (docs/design/screens/task-filter.png, search-filter.png): "All workspaces" then one
/// chip per workspace; a click on a workspace toggles it, "All workspaces" clears the filter. Shown only with more than one workspace. Also the small grey
/// workspace label on task rows and search hits.</summary>
internal static class WorkspaceChips
{
    public static StackPanel? Row(IReadOnlyList<WorkspaceInfo> all, IReadOnlyList<string> on, Action<IReadOnlyList<string>> set, Func<string, Brush> b, string idPrefix, IReadOnlyDictionary<string, Notivelo.Windows.Text.WsLook>? looks = null)
    {
        if (all.Count < 2) return null;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        AutomationProperties.SetAutomationId(row, idPrefix + "-chips");
        AutomationProperties.SetName(row, "Workspaces");
        AutomationProperties.SetItemStatus(row, "on=" + string.Join(",", on));
        row.Children.Add(Chip("All workspaces", on.Count == 0, () => set(Array.Empty<string>()), b, idPrefix + "-all"));
        foreach (var w in all)
        {
            var id = w.Id;
            var sel = on.Contains(id);
            row.Children.Add(Chip(w.Name, sel, () =>
            {
                var next = on.ToList();
                if (!next.Remove(id)) next.Add(id);
                set(next);
            }, b, idPrefix + "-" + PopupMenu.Slug(w.Name), sel ? null : WorkspaceIcons.Tile(looks is not null && looks.TryGetValue(id, out var l) ? l : null, 16, b)));
        }
        return row;
    }

    private static Button Chip(string text, bool on, Action click, Func<string, Brush> b, string id, UIElement? lead = null)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
        if (on) sp.Children.Add(new Icon("check", 12, b("Accent")) { VerticalAlignment = VerticalAlignment.Center });
        else if (lead is not null) sp.Children.Add(lead);   // the workspace's icon; the check takes its place when the chip is on
        sp.Children.Add(Ui.Text(text, 12.5, on ? b("Accent") : b("Text"), 500));
        var btn = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Content = sp,
            Background = on ? b("AccentSoft") : null, BorderBrush = on ? b("AccentSoft") : b("Border"), BorderThickness = new Thickness(1),
        };
        AutomationProperties.SetAutomationId(btn, id);
        AutomationProperties.SetName(btn, text + (on ? " (on)" : ""));
        btn.Click += (_, _) => click();
        return btn;
    }

    public static UIElement Label(string name, Func<string, Brush> b) => new Border
    {
        Background = b("BgHover"), CornerRadius = new CornerRadius(4), Padding = new Thickness(6, 1, 6, 1), VerticalAlignment = VerticalAlignment.Center,
        Child = Ui.Text(name, 11.5, b("TextMuted"), 500),
    };
}
