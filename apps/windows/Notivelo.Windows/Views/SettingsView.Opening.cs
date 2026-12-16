using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>Settings › Opening (per device; the web's OpeningSettings.tsx): "When opening a notebook": Last page I had open (default), Notebook overview or First page.
/// The app also reopens the last main area, Tasks view and page on its own (OpeningRules); the hint says so.</summary>
internal sealed partial class SettingsView
{
    private static string OpeningLabel(NotebookOpening o) => o switch
    {
        NotebookOpening.Overview => L10n.OpeningOverview,
        NotebookOpening.FirstPage => L10n.OpeningFirstPage,
        _ => L10n.OpeningLastPage,
    };

    private static string OpeningHint(NotebookOpening o) => o switch
    {
        NotebookOpening.Overview => L10n.OpeningOverviewHint,
        NotebookOpening.FirstPage => L10n.OpeningFirstPageHint,
        _ => L10n.OpeningLastPageHint,
    };

    private FrameworkElement Opening()
    {
        var p = Page(L10n.OpeningTitle, L10n.OpeningDeviceNote);
        var sp = new StackPanel { Spacing = 4 };
        sp.Children.Add(Ui.Text(L10n.OpeningNotebookTitle, 15, B("Text"), 700, lineHeight: 22));
        sp.Children.Add(Ui.Text(L10n.OpeningNotebookHint, 13, B("TextMuted"), lineHeight: 18)
            .With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, 0, 0, 8); }));
        var now = OpeningRules.Parse(AppSettings.NotebookOpening);
        var list = new StackPanel { Spacing = 2 };
        AutomationProperties.SetAutomationId(list, "settings-opening-notebook");
        AutomationProperties.SetName(list, L10n.OpeningNotebookTitle);
        foreach (var o in new[] { NotebookOpening.LastPage, NotebookOpening.Overview, NotebookOpening.FirstPage })
        {
            var choice = o;
            var label = OpeningLabel(o) + (o == NotebookOpening.LastPage ? " " + L10n.OpeningDefault : "");
            var words = new TextBlock { TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center };
            words.Inlines.Add(new Microsoft.UI.Xaml.Documents.Run { Text = label, FontSize = 14, Foreground = B("Text") });
            words.Inlines.Add(new Microsoft.UI.Xaml.Documents.Run { Text = " · " + OpeningHint(o), FontSize = 12.5, Foreground = B("TextMuted") });
            var r = new RadioButton { Content = words, GroupName = "nb-opening", IsChecked = o == now, MinWidth = 0 };
            AutomationProperties.SetAutomationId(r, "settings-opening-" + OpeningRules.Key(o));
            AutomationProperties.SetName(r, OpeningLabel(o));
            r.Checked += (_, _) => AppSettings.NotebookOpening = OpeningRules.Key(choice);
            list.Children.Add(r);
        }
        sp.Children.Add(list);
        p.Children.Add(Card(sp));
        return p;
    }
}
