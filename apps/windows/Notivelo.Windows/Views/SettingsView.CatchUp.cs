using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Settings > Notifications: the Catch up group (the web's CatchUpRows, plan §3.5). Shown only when the server has Catch up (CatchUpSettings().Supported);
// against today's server the page is exactly as before.
internal sealed partial class SettingsView
{
    /// <summary>A card, hidden until the server says it has Catch up: Catch up on/off, the return summary, the two push switches, and each followed notebook's level.</summary>
    private FrameworkElement CatchUpCard()
    {
        var body = new StackPanel { Spacing = 14 };
        var card = Card(body);
        card.Visibility = Visibility.Collapsed;
        card.Margin = new Thickness(0, 17, 0, 0);
        // on the panel (a Border has no UI Automation peer; a panel needs a name to show up)
        AutomationProperties.SetAutomationId(body, "settings-catchup-card");
        AutomationProperties.SetName(body, "Catch up");
        _ = Fill();
        async Task Fill()
        {
            var r = await _source.CatchUpSettings();
            if (r is not { Ok: true, Value: { Supported: true } loaded }) return;
            var settled = loaded;
            var status = Note("settings-catchup-status");
            var quiet = true;
            ToggleSwitch Switch(string id, string name)
            {
                var t = new ToggleSwitch { OnContent = "On", OffContent = "Off" };
                AutomationProperties.SetAutomationId(t, id); AutomationProperties.SetName(t, name);
                return t;
            }
            var on = Switch("settings-catchup", "Catch up");
            var toast = Switch("settings-catchup-toast", "Show a summary when I come back");
            var mentions = Switch("settings-push-mentions", "Notify me about @mentions");
            var followed = Switch("settings-push-followed", "Notify me for notebooks set to All activity");
            var follow = new StackPanel { Spacing = 6 };
            var followRow = NsRow("Followed notebooks", "How much each shared notebook tells you", null, follow);
            AutomationProperties.SetAutomationId(followRow, "settings-followed");
            AutomationProperties.SetName(followRow, "Followed notebooks");
            void Show(CatchUpPrefs p)
            {
                quiet = true;
                on.IsOn = p.CatchUp; toast.IsOn = p.CatchUp && p.Toast; toast.IsEnabled = p.CatchUp; mentions.IsOn = p.PushMentions; followed.IsOn = p.PushFollowed;
                quiet = false;
                DrawFollow(p.CatchUp);
            }
            async Task Apply(CatchUpPrefsChange ch)
            {
                Say(status, "Saving...", B("TextMuted"));
                var res = await _source.UpdateCatchUpSettings(ch);
                if (res is { Ok: true, Value: { } v }) { settled = v; Show(v); Say(status, "Saved.", B("TextMuted")); Host?.CatchUp.SettingsChanged(v); }
                else { Show(settled); Say(status, res.Error ?? "Something went wrong.", B("Danger")); }
            }
            void DrawFollow(bool catchUpOn)
            {
                follow.Children.Clear();
                var items = CatchUpRules.FollowedNotebooks(Host?.CatchUp.Follow);
                followRow.Visibility = catchUpOn && items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
                foreach (var f in items)
                {
                    var g = new Grid { ColumnSpacing = 12 };
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    g.Children.Add(Ui.Text(f.Name, 13.5, B("Text")).With(t => t.VerticalAlignment = VerticalAlignment.Center));
                    var pick = new ComboBox { MinWidth = 160, Height = 32 };
                    foreach (var (_, label, _) in CatchUpRules.Levels) pick.Items.Add(label);
                    pick.SelectedItem = CatchUpRules.LevelLabel(f.Level);
                    AutomationProperties.SetAutomationId(pick, "settings-follow-" + f.Id);
                    AutomationProperties.SetName(pick, f.Name);
                    var id = f.Id; var was = f.Level;
                    pick.SelectionChanged += async (_, _) =>
                    {
                        var level = CatchUpRules.Levels.FirstOrDefault(l => l.Label == pick.SelectedItem as string).Level;
                        if (level == was || Host is null) return;
                        Say(status, "Saving...", B("TextMuted"));
                        var err = await Host.CatchUp.SetLevel(id, level);
                        if (err is null) { was = level; Say(status, "Saved.", B("TextMuted")); }
                        else { pick.SelectedItem = CatchUpRules.LevelLabel(was); Say(status, err, B("Danger")); }
                    };
                    Grid.SetColumn(pick, 1);
                    g.Children.Add(pick);
                    follow.Children.Add(g);
                }
            }
            on.Toggled += async (_, _) => { if (!quiet) await Apply(new CatchUpPrefsChange(CatchUp: on.IsOn)); };
            toast.Toggled += async (_, _) => { if (!quiet) await Apply(new CatchUpPrefsChange(Toast: toast.IsOn)); };
            mentions.Toggled += async (_, _) => { if (!quiet) await Apply(new CatchUpPrefsChange(PushMentions: mentions.IsOn)); };
            followed.Toggled += async (_, _) => { if (!quiet) await Apply(new CatchUpPrefsChange(PushFollowed: followed.IsOn)); };

            body.Children.Add(Ui.Text("Catch up", 15, B("Text"), 700, lineHeight: 22));
            body.Children.Add(NsRow("Catch up", "Collect others’ changes in notebooks you share, in the bell’s Catch up tab", null, on));
            body.Children.Add(NsRow("Show a summary when I come back", "After 8 hours away: “2 mentions · 14 changes in 3 notebooks”", null, toast));
            body.Children.Add(NsRow("Notify me about @mentions", "A push when someone mentions you. The bell always shows it", null, mentions));
            body.Children.Add(NsRow("Notify me for notebooks set to All activity", "Pushes for edits in notebooks you follow with All activity", null, followed));
            body.Children.Add(followRow);
            body.Children.Add(status);
            if (Host is { } h && h.CatchUp.Follow is null) await h.CatchUp.LoadFollow();
            Show(settled);
            card.Visibility = Visibility.Visible;
        }
        return card;
    }
}
