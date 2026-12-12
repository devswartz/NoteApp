using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

internal enum ShareChoice { Task, Note }

/// <summary>left21: what the Share target asks when another app shares text or a link (iOS' ShareView, same words): the shared text in a grey card, "Add as task", "Save as note", Cancel.
/// <paramref name="done"/> gets the choice, or null when it was cancelled (Cancel, Escape, a click outside), after the dialog has closed.</summary>
internal static class ShareDialog
{
    public static void Show(ShellHost host, SharedItem item, Action<ShareChoice?> done)
    {
        var o = host.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, o);
        ShareChoice? picked = null;
        var canSave = ShareRules.CanSave(item);
        var panel = new StackPanel { Spacing = 12 };
        AutomationProperties.SetAutomationId(panel, "share-dialog");
        AutomationProperties.SetName(panel, "Share to Notivelo");   // a panel is in the UI Automation tree only with a name (as quick add's card)
        panel.Children.Add(Ui.Text(TrayRules.AppName, 16, B("Text"), 650));
        var preview = Ui.Text(ShareRules.Preview(item), 14, B("Text")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.CharacterEllipsis; t.MaxLines = 8; });
        AutomationProperties.SetAutomationId(preview, "share-preview");
        panel.Children.Add(new Border { Background = B("BgSubtle"), CornerRadius = new CornerRadius(10), Padding = new Thickness(12), Child = preview });
        var task = Dialogs.Btn(o, "Add as task", true, id: "share-task");
        var note = Dialogs.Btn(o, "Save as note", false, id: "share-note");
        var cancel = Dialogs.Btn(o, "Cancel", false, id: "share-cancel");
        task.IsEnabled = note.IsEnabled = canSave;
        task.HorizontalAlignment = note.HorizontalAlignment = HorizontalAlignment.Stretch;
        panel.Children.Add(task);
        panel.Children.Add(note);
        panel.Children.Add(cancel);
        var layer = o.Show(Dialogs.Card(o, 400, panel), HorizontalAlignment.Center, VerticalAlignment.Top,
            new Thickness(0, 140, 0, 0), closed: () => done(picked));
        task.Click += (_, _) => { picked = ShareChoice.Task; layer.Close(); };
        note.Click += (_, _) => { picked = ShareChoice.Note; layer.Close(); };
        cancel.Click += (_, _) => layer.Close();
        task.Loaded += (_, _) => (canSave ? task : cancel).Focus(FocusState.Programmatic);
    }
}
