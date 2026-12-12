using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// left8: the banner of a page that is in the Trash (the web's .trash-banner, Apple's TrashedPage.swift): "This page is in the Trash. It is read-only until you restore it." and Restore.
internal sealed partial class PageView
{
    private bool _restoring;

    private UIElement TrashBanner()
    {
        var g = new Grid { ColumnSpacing = 10, Padding = new Thickness(14, 8, 14, 8), MinHeight = 48 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.Children.Add(new Icon("trash", 15, B("Text")) { VerticalAlignment = VerticalAlignment.Center });
        var words = Ui.Text(TrashRules.ReadOnlyWords, 13, B("Text"));
        words.TextWrapping = TextWrapping.Wrap; words.TextTrimming = TextTrimming.None; words.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(words, 1);
        g.Children.Add(words);
        var restore = Dialogs.Btn(Host!.Overlay, _restoring ? "Restoring…" : "Restore", false, id: "trash-banner-restore");
        restore.IsEnabled = !_restoring;
        restore.Click += (_, _) => Restore();
        Grid.SetColumn(restore, 2);
        g.Children.Add(restore);
        AutomationProperties.SetAutomationId(g, "trash-banner");
        AutomationProperties.SetName(g, TrashRules.ReadOnlyWords);
        AutomationProperties.SetItemStatus(g, "trashed=1;readonly=1");
        return new Border
        {
            Child = g, Margin = new Thickness(20, 0, 16, 8), Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8),
        };
    }

    private async void Restore()
    {
        if (_restoring || PageId is not { } id || Host is not { } host) return;
        _restoring = true; Rebuild();
        var r = await _source.RestoreTrashedPage(id);
        _restoring = false;
        // the server's own words explain a refusal (its notebook is in the Trash too: restore that first)
        if (r.Ok) host.Toast(r.Note ?? "Restored"); else host.Toast(r.Error ?? "Couldn't restore the page.", true);
        Rebuild();
    }
}
