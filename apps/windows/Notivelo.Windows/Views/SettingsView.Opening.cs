using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>Settings › Opening (per device): "When opening a notebook": Last page I had open (default), Notebook overview or First page. The app also reopens the
/// last main area, Tasks view and page on its own (OpeningRules); this page says so.</summary>
internal sealed partial class SettingsView
{
    private FrameworkElement Opening()
    {
        var p = Page("Opening", "Where Notivelo opens. Kept on this device.");
        var sp = new StackPanel { Spacing = 4 };
        sp.Children.Add(Ui.Text("When opening a notebook", 15, B("Text"), 700, lineHeight: 22));
        sp.Children.Add(Ui.Text("Which page shows when you pick a notebook from the notebook list.", 13, B("TextMuted"), lineHeight: 18)
            .With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, 0, 0, 8); }));
        var now = OpeningRules.Parse(AppSettings.NotebookOpening);
        var list = new StackPanel { Spacing = 2 };
        AutomationProperties.SetAutomationId(list, "settings-opening-notebook");
        AutomationProperties.SetName(list, "When opening a notebook");
        foreach (var o in new[] { NotebookOpening.LastPage, NotebookOpening.Overview, NotebookOpening.FirstPage })
        {
            var choice = o;
            var label = OpeningRules.Label(o) + (o == NotebookOpening.LastPage ? " (default)" : "");
            var r = new RadioButton { Content = Ui.Text(label, 14, B("Text")), GroupName = "nb-opening", IsChecked = o == now, MinWidth = 0 };
            AutomationProperties.SetAutomationId(r, "settings-opening-" + OpeningRules.Key(o));
            AutomationProperties.SetName(r, OpeningRules.Label(o));
            r.Checked += (_, _) => AppSettings.NotebookOpening = OpeningRules.Key(choice);
            list.Children.Add(r);
        }
        sp.Children.Add(list);
        p.Children.Add(Card(sp));
        var note = Ui.Text("Notivelo reopens where you left off: the last of Notes, Tasks or Calendar, the Tasks view with its filters, and the notebook and page you had open.",
            13, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, 14, 0, 0); });
        p.Children.Add(note);
        return p;
    }
}
