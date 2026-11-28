using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Settings > Profile > Your data (the web's ExportMyData in WorkspaceData.tsx, Apple's ExportMyData.swift): "Export my data" saves a .zip of everything the person can see,
// under the name the server suggests, through the save picker. The server's own words answer a refusal (locked notes still locked, too many exports).
internal sealed partial class SettingsView
{
    private FrameworkElement ExportCard()
    {
        var sp = new StackPanel { Spacing = 10 };
        sp.Children.Add(Ui.Text("Your data", 15, B("Text"), 700, lineHeight: 22));
        var row = new Grid { ColumnSpacing = 16 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var words = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        words.Children.Add(Ui.Text("Export my data", 14, B("Text"), 500));
        words.Children.Add(Ui.Text(ExportRules.Detail, 13, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        row.Children.Add(words);
        var go = Dialogs.Btn(_h(), "Export my data", false, id: "settings-export");
        go.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(go, 1);
        row.Children.Add(go);
        sp.Children.Add(row);
        var status = Note("settings-export-status");
        sp.Children.Add(status);
        var busy = false;
        go.Click += async (_, _) =>
        {
            if (busy) return;
            busy = true; go.IsEnabled = false; go.Content = Ui.Text("Exporting…", 13.5, B("Text"), 600);
            Say(status, "", B("TextMuted"));
            try
            {
                var r = await _source.ExportMyData();
                if (r is { Ok: true, Value: { } file })
                {
                    var saved = await MediaPicker.SaveAsync(file.FileName, file.Bytes);
                    Say(status, saved ? "Saved " + file.FileName + "." : "", B("TextMuted"));
                }
                else SayFail(status, r.Offline, r.Error);
            }
            catch (Exception e) { Say(status, ErrorText.Message(e), B("Danger")); }
            busy = false; go.IsEnabled = true; go.Content = Ui.Text("Export my data", 13.5, B("Text"), 600);
        };
        var card = Card(sp);
        card.Margin = new Thickness(0, 17, 0, 0);
        AutomationProperties.SetAutomationId(card, "settings-export-card");
        AutomationProperties.SetName(card, "Your data");
        return card;
    }
}
