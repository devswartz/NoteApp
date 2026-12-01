using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Settings > Workspace > General > Workspace data (the web's WorkspaceData in WorkspaceData.tsx, Apple's WorkspaceBackup): "Export workspace (.zip)" saves a zip of the open workspace under the
// name the server suggests (owners and admins), "Import from export..." makes a new workspace from such a zip and opens it. The server's own words answer a refusal.
internal sealed partial class SettingsView
{
    private FrameworkElement WorkspaceDataCard()
    {
        var sp = new StackPanel { Spacing = 10 };
        sp.Children.Add(Ui.Text("Workspace data", 14, B("Text"), 600));
        var status = Note("ws-data-status");
        var busy = false;

        FrameworkElement Row(string title, string words, Button go)
        {
            var row = new Grid { ColumnSpacing = 16 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var w = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
            w.Children.Add(Ui.Text(title, 14, B("Text"), 500));
            w.Children.Add(Ui.Text(words, 13, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
            row.Children.Add(w);
            go.VerticalAlignment = VerticalAlignment.Center;
            Grid.SetColumn(go, 1);
            row.Children.Add(go);
            return row;
        }

        var export = Dialogs.Btn(_h(), "Export workspace (.zip)", false, id: "ws-export");
        var import = Dialogs.Btn(_h(), "Import from export…", false, id: "ws-import");
        void Busy(bool on) { busy = on; export.IsEnabled = !on; import.IsEnabled = !on; }

        export.Click += async (_, _) =>
        {
            if (busy) return;
            Busy(true); Say(status, "Exporting…", B("TextMuted"));
            try
            {
                var r = await _source.ExportWorkspace();
                if (r is { Ok: true, Value: { } file })
                {
                    var saved = await MediaPicker.SaveAsync(file.FileName, file.Bytes);
                    Say(status, saved ? "Saved " + file.FileName + "." : "", B("TextMuted"));
                }
                else SayFail(status, r.Offline, r.Error);
            }
            catch (Exception e) { Say(status, ErrorText.Message(e), B("Danger")); }
            Busy(false);
        };
        import.Click += async (_, _) =>
        {
            if (busy) return;
            Busy(true); Say(status, "", B("TextMuted"));
            try
            {
                var picked = (await MediaPicker.PickAsync(false)).FirstOrDefault();
                if (picked is null) { Busy(false); return; }
                if (WorkspaceDataRules.ImportProblem(picked.Name, picked.Size) is { } problem) { Say(status, problem, B("Danger")); Busy(false); return; }
                Say(status, "Importing…", B("TextMuted"));
                var r = await _source.ImportWorkspace(await picked.Read());
                if (r is { Ok: true, Value: { } name }) { Toast(WorkspaceDataRules.Imported(name)); Rebuild(); return; }
                SayFail(status, r.Offline, r.Error);
            }
            catch (Exception e) { Say(status, ErrorText.Message(e), B("Danger")); }
            Busy(false);
        };

        if (IsAdmin) sp.Children.Add(Row("Export workspace", WorkspaceDataRules.ExportWords, export));
        sp.Children.Add(Row("Import from export", WorkspaceDataRules.ImportWords, import));
        sp.Children.Add(status);
        var card = Card(sp);
        card.Margin = new Thickness(0, 16, 0, 0);
        AutomationProperties.SetAutomationId(card, "ws-data-card");
        AutomationProperties.SetName(card, "Workspace data");
        return card;
    }
}
