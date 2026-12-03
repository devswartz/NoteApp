using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>left9: the search palette's commands, Favourites redraws and F6 region cycling.</summary>
public sealed partial class ShellView
{
    private void WireLeft9()
    {
        _host.RunCommand = RunCommand;
        _host.Place = () => _route switch { AppRoute.Notes => "page", AppRoute.Tasks => "tasks", _ => "other" };
        _host.FavouritesChanged += () => _sidebar.Refresh();
    }

    /// <summary>M7: "Sync now" / "Refresh everything": the result as a toast.</summary>
    private async void SyncFromPalette(bool everything)
    {
        string? text;
        try { text = await _source.SyncNow(everything); } catch (Exception e) { text = e.Message; }
        _host.Toast(text ?? OfflineRules.SyncedText);
    }

    /// <summary>A command picked in the palette (<see cref="Left9Rules.Commands"/>): the shell does what the web's command does.</summary>
    private void RunCommand(string id)
    {
        switch (id)
        {
            case "app.shortcuts": _host.OpenShortcuts(); break;
            case "app.feedback": _host.OpenFeedback(); break;
            case "app.sidebar": _sidebarOpen = !_sidebarOpen; ApplySidebar(); _rail.SetSidebarOpen(_sidebarOpen); break;
            case "app.theme": SetTheme(Left9Rules.NextTheme(_theme)); break;
            case "app.sync": SyncFromPalette(false); break;
            case "app.resync": SyncFromPalette(true); break;
            case "view.print":
                if (_route == AppRoute.Notes) _page.Print();
                else if (_route == AppRoute.Tasks) PrintTasks();
                break;
            case "tasks.new": RunShellKey(ShellKey.NewTask); break;
            case "pages.new": RunShellKey(ShellKey.NewPage); break;
            case "notebooks.new": _host.Tree.NewNotebook(); break;
            case "nav.today": RunShellKey(ShellKey.Today); break;
            case "nav.my": RunShellKey(ShellKey.MyTasks); break;
            case "nav.upcoming": RunShellKey(ShellKey.Upcoming); break;
            case "nav.team": RunShellKey(ShellKey.Team); break;
            case "nav.all": RunShellKey(ShellKey.AllTasks); break;
            case "nav.calendar": RunShellKey(ShellKey.Calendar); break;
            case "nav.notes": RunShellKey(ShellKey.Notes); break;
            case "nav.settings": RunShellKey(ShellKey.Settings); break;
            case "nav.activity": _host.OpenSettingsAt("ws-activity"); break;
            case "nav.workspaceSettings": _host.OpenSettingsAt("ws-general"); break;
            case "nav.trash": _host.OpenTrash(); break;
        }
    }

    /// <summary>The regions F6 cycles through, in screen order (the web's useF6Regions): the ribbon, the rail, the sidebar panel and the main area. Hidden ones are left out.</summary>
    private List<FrameworkElement> Regions()
    {
        FrameworkElement main = _route switch { AppRoute.Tasks => TasksHost, AppRoute.Calendar => CalendarHost, AppRoute.Settings => SettingsHost, _ => PageCard };
        var all = new List<FrameworkElement> { RibbonHost, RailHost, SidebarHost, main };
        return all.Where(r => r.Visibility == Visibility.Visible && (r != SidebarHost || _sidebarOpen)).ToList();
    }

    /// <summary>F6 (Shift+F6 back): the focus moves to the next region. False when there is nothing to move to.</summary>
    private bool CycleRegion(bool back)
    {
        var regions = Regions();
        var focused = FocusManager.GetFocusedElement(XamlRoot) as DependencyObject;
        var current = -1;
        for (var d = focused; d is not null && current < 0; d = VisualTreeHelper.GetParent(d))
            current = regions.FindIndex(r => ReferenceEquals(r, d));
        // a region with nothing to focus (an empty panel) is skipped
        for (var i = 0; i < regions.Count; i++)
        {
            var next = Left9Rules.NextRegion(regions.Count, current, back);
            if (next < 0) return false;
            current = next;
            if (FocusManager.FindFirstFocusableElement(regions[next]) is Control c && c.Focus(FocusState.Keyboard)) return true;
        }
        return false;
    }
}
