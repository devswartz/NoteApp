using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The workspace icon (the web's WorkspaceIcon.tsx / .css): a rounded tile with a Lucide glyph or one emoji, tinted with the workspace's colour; and the
/// picker of Settings › Workspaces › General and the New workspace dialog (WorkspaceIconPicker). Sizes are the web's: 30 in the workspace list, 44 in a workspace's
/// header, 20 on the notebook dropdown's headers, 16 on the filter chips, 18 in menus.</summary>
internal static class WorkspaceIcons
{
    private static SolidColorBrush Tint(string hex, double share)
    {
        var c = Ui.ColorOf(hex);
        return new SolidColorBrush(global::Windows.UI.Color.FromArgb((byte)Math.Round(255 * share), c.R, c.G, c.B));
    }

    /// <summary>The tile of a workspace (no entry: the plain folder).</summary>
    public static Border Tile(INotesSource src, string? workspaceId, double size, Func<string, Brush> b) =>
        Tile(workspaceId is not null && src.WorkspaceLooks.TryGetValue(workspaceId, out var l) ? l : null, size, b);

    public static Border Tile(WsLook? look, double size, Func<string, Brush> b)
    {
        var color = WorkspaceLookRules.Color(look?.Color);
        var emoji = WorkspaceLookRules.Emoji(look?.Icon);
        var tile = new Border
        {
            Width = size, Height = size, CornerRadius = new CornerRadius(size * WorkspaceLookRules.Corner), BorderThickness = new Thickness(1), VerticalAlignment = VerticalAlignment.Center,
            Background = color is null ? b("BgHover") : Tint(color, emoji is null ? WorkspaceLookRules.Fill : WorkspaceLookRules.EmojiFill),
            BorderBrush = color is null ? b("Border") : Tint(color, WorkspaceLookRules.Edge),
        };
        if (emoji is not null)
            tile.Child = new Viewbox
            {
                Width = size * WorkspaceLookRules.EmojiShare, Height = size * WorkspaceLookRules.EmojiShare, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock { Text = emoji, FontSize = 16, FontFamily = new FontFamily("Segoe UI Emoji"), IsTextScaleFactorEnabled = false },
            };
        else
            tile.Child = new Icon(WorkspaceLookRules.Glyph(look?.Icon), Math.Round(size * WorkspaceLookRules.GlyphShare), color is null ? b("Text2") : Ui.Hex(color))
            {
                StrokeUnits = WorkspaceLookRules.Stroke, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            };
        return tile;
    }

    /// <summary>The picker: the preset icons and "Emoji…" (one typed emoji), then "No colour" and the colours. Every pick is reported at once through
    /// <paramref name="pick"/>; <paramref name="emojiIcon"/> turns what is typed into an icon (null: not one emoji). Disabled: shown, not changeable.</summary>
    public static StackPanel Picker(WsLook? start, bool enabled, Func<string, Brush> b, Func<string, string?> emojiIcon, Action<WsLook> pick)
    {
        var look = start ?? new WsLook(null, null);
        var root = new StackPanel { Spacing = 10 };
        AutomationProperties.SetAutomationId(root, "ws-icon-picker");
        var icons = new VariableSizedWrapGrid { Orientation = Orientation.Horizontal, ItemWidth = 44, ItemHeight = 44 };   // wraps, as the web's grid does
        AutomationProperties.SetName(icons, L10n.WorkspaceIconTitle);
        var entry = new StackPanel { Spacing = 4, Visibility = Visibility.Collapsed };
        var colors = new VariableSizedWrapGrid { Orientation = Orientation.Horizontal, ItemWidth = 34, ItemHeight = 34 };
        AutomationProperties.SetName(colors, "Colour");
        var emojiOpen = false;

        Button Option(UIElement child, bool on, string name, string id, Action click)
        {
            var btn = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Width = 40, Height = 40, Padding = new Thickness(0), CornerRadius = new CornerRadius(9), Content = child, IsEnabled = enabled, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top,
                Background = on ? b("AccentSoft") : null, BorderBrush = on ? b("Accent") : null, BorderThickness = new Thickness(on ? 1.5 : 0),
            };
            AutomationProperties.SetAutomationId(btn, id);
            AutomationProperties.SetName(btn, name + (on ? " (selected)" : ""));
            ToolTipService.SetToolTip(btn, name);
            btn.Click += (_, _) => click();
            return btn;
        }

        void Set(WsLook next) { look = next; Draw(); pick(next); }

        void Draw()
        {
            var emoji = WorkspaceLookRules.Emoji(look.Icon);
            var preset = emoji is null ? WorkspaceLookRules.PresetId(look.Icon) : null;
            AutomationProperties.SetItemStatus(root, "icon=" + (look.Icon ?? "folder") + ";color=" + (look.Color ?? ""));
            icons.Children.Clear();
            foreach (var (id, label, _) in WorkspaceLookRules.Presets)
            {
                var pid = id;
                icons.Children.Add(Option(Tile(new WsLook(pid, look.Color), 28, b), preset == pid, label, "ws-icon-" + pid, () => { emojiOpen = false; Set(look with { Icon = pid == "folder" ? null : pid }); }));
            }
            UIElement emojiChild = emoji is not null
                ? Tile(look, 28, b)
                : new Grid
                {
                    Width = 28, Height = 28,
                    Children =
                    {
                        new Rectangle { RadiusX = 28 * WorkspaceLookRules.Corner, RadiusY = 28 * WorkspaceLookRules.Corner, Stroke = b("Border"), StrokeThickness = 1, StrokeDashArray = new DoubleCollection { 3, 3 } },
                        new Icon("smile-plus", 16, b("TextMuted")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
                    },
                };
            icons.Children.Add(Option(emojiChild, emoji is not null, L10n.WorkspaceIconEmoji, "ws-icon-emoji", () => { emojiOpen = true; Draw(); }));
            entry.Visibility = emojiOpen && enabled ? Visibility.Visible : Visibility.Collapsed;

            colors.Children.Clear();
            colors.Children.Add(Swatch(null, look.Color is null));
            foreach (var c in WorkspaceLookRules.Colors) colors.Children.Add(Swatch(c, look.Color == c));
        }

        Button Swatch(string? hex, bool on)
        {
            var dot = new Grid { Width = 24, Height = 24 };
            dot.Children.Add(new Ellipse { Fill = hex is null ? b("BgHover") : Ui.Hex(hex), Stroke = hex is null ? b("Border") : null, StrokeThickness = hex is null ? 1 : 0 });
            if (on) dot.Children.Add(new Icon("check", 13, hex is null ? b("Text2") : new SolidColorBrush(Microsoft.UI.Colors.White)) { StrokeUnits = 3, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
            var name = hex is null ? L10n.WorkspaceIconNoColour : L10n.WorkspaceIconColour + " " + hex;
            var btn = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Width = 30, Height = 30, Padding = new Thickness(0), CornerRadius = new CornerRadius(15), Content = dot, IsEnabled = enabled, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top,
                BorderBrush = on ? b("Accent") : null, BorderThickness = new Thickness(on ? 2 : 0),
            };
            AutomationProperties.SetAutomationId(btn, "ws-color-" + (hex is null ? "none" : hex[1..]));
            AutomationProperties.SetName(btn, name + (on ? " (selected)" : ""));
            ToolTipService.SetToolTip(btn, name);
            btn.Click += (_, _) => Set(look with { Color = hex });
            return btn;
        }

        var input = new TextBox { Width = 220, Height = 34, FontSize = 14, Padding = new Thickness(10, 6, 10, 6), CornerRadius = new CornerRadius(8), PlaceholderText = L10n.WorkspaceIconEmojiPlaceholder, HorizontalAlignment = HorizontalAlignment.Left, MaxLength = 32 };
        AutomationProperties.SetAutomationId(input, "ws-icon-emoji-input");
        AutomationProperties.SetName(input, "Emoji");
        var note = Ui.Text(L10n.WorkspaceIconEmojiHintWindows, 12, b("TextMuted"));
        AutomationProperties.SetAutomationId(note, "ws-icon-emoji-note");
        input.TextChanged += (_, _) =>
        {
            var typed = input.Text.Trim();
            if (typed.Length == 0) { note.Text = L10n.WorkspaceIconEmojiHintWindows; note.Foreground = b("TextMuted"); return; }
            if (emojiIcon(typed) is not { } icon) { note.Text = L10n.WorkspaceIconEmojiError; note.Foreground = b("Danger"); return; }
            note.Text = L10n.WorkspaceIconEmojiHintWindows; note.Foreground = b("TextMuted");
            if (icon != look.Icon) Set(look with { Icon = icon });
        };
        entry.Children.Add(input);
        entry.Children.Add(note);

        root.Children.Add(icons);
        root.Children.Add(entry);
        root.Children.Add(colors);
        Draw();
        return root;
    }
}
