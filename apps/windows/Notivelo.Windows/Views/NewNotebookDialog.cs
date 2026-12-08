using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>"New notebook" (the web's NewNotebookDialog): a name plus a starting structure (<see cref="Left11Rules.NotebookTemplates"/>). The name follows the template's until it is typed over.
/// Create makes the notebook, its sections and empty pages through <see cref="INotesSource.CreateNotebookFromTemplate"/> and opens the first page. The ids of the name box and the buttons
/// (<c>prompt-input</c>, <c>prompt-ok</c>, <c>prompt-cancel</c>) are the plain name prompt's, which this replaces.</summary>
internal static class NewNotebookDialog
{
    public static void Show(ShellHost h, string? workspaceId = null)
    {
        var ws = workspaceId ?? h.Source.CurrentWorkspaceId;
        var wsName = h.Source.Workspaces.FirstOrDefault(w => w.Id == ws)?.Name;
        var host = h.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var template = Left11Rules.NotebookTemplate("blank");
        var touched = false;
        var panel = new StackPanel { Spacing = 12 };
        panel.Children.Add(Ui.Text("New notebook", 16, B("Text"), 650));
        if (wsName is not null)
            panel.Children.Add(Ui.Text($"In {wsName}. Only you can open it until you share it.", 13, B("TextMuted")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, -6, 0, 0); }));

        var nameCol = new StackPanel { Spacing = 6 };
        nameCol.Children.Add(Ui.Text("Name", 13, B("Text2"), 500));
        var input = new TextBox { Text = "", PlaceholderText = "e.g. Projects", Height = 36, FontSize = 14, Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(8) };
        AutomationProperties.SetAutomationId(input, "prompt-input");
        AutomationProperties.SetName(input, "Name");
        nameCol.Children.Add(input);
        panel.Children.Add(nameCol);

        var startCol = new StackPanel { Spacing = 6 };
        startCol.Children.Add(Ui.Text("Start with", 13, B("Text2"), 500));
        var grid = new Grid { ColumnSpacing = 8, RowSpacing = 8 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var hint = Ui.Text("", 12, B("TextMuted"));
        hint.TextWrapping = TextWrapping.Wrap; hint.TextTrimming = TextTrimming.None;
        var cards = new List<(NotebookTemplate T, Button Card)>();
        void Mark()
        {
            foreach (var (t, card) in cards)
            {
                var on = t.Id == template.Id;
                card.BorderBrush = on ? B("Accent") : B("Border");
                card.BorderThickness = new Thickness(on ? 2 : 1);
                card.Padding = new Thickness(on ? 11 : 12);
                card.Background = on ? B("AccentSoft") : B("Bg");
                AutomationProperties.SetName(card, t.Name + (on ? " (selected)" : ""));
                AutomationProperties.SetItemStatus(card, on ? "selected=1" : "selected=0");
            }
            var text = Left11Rules.TemplateHint(template);
            hint.Text = text ?? "";
            hint.Visibility = text is null ? Visibility.Collapsed : Visibility.Visible;
        }
        var i = 0;
        foreach (var t in Left11Rules.NotebookTemplates)
        {
            var tpl = t;
            var inner = new Grid { ColumnSpacing = 10 };
            inner.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            inner.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var icon = Ui.Text(t.Icon, 22, B("Text")); icon.VerticalAlignment = VerticalAlignment.Center;
            inner.Children.Add(icon);
            var txt = new StackPanel { Spacing = 1 };
            txt.Children.Add(Ui.Text(t.Name, 14, B("Text"), 600));
            txt.Children.Add(Ui.Text(t.Description, 12, B("TextMuted")).With(d => { d.TextWrapping = TextWrapping.Wrap; d.TextTrimming = TextTrimming.None; }));
            Grid.SetColumn(txt, 1); inner.Children.Add(txt);
            var card = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Stretch,
                CornerRadius = new CornerRadius(12), Content = inner, MinHeight = 66,
            };
            AutomationProperties.SetAutomationId(card, "nb-template-" + t.Id);
            card.Click += (_, _) =>
            {
                template = tpl;
                if (!touched) input.Text = tpl.NotebookName;          // suggest the template's name until the person types their own
                Mark();
            };
            Grid.SetRow(card, i / 2); Grid.SetColumn(card, i % 2);
            if (i / 2 >= grid.RowDefinitions.Count) grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            grid.Children.Add(card);
            cards.Add((t, card));
            i++;
        }
        startCol.Children.Add(grid);
        startCol.Children.Add(hint);
        panel.Children.Add(startCol);

        var error = Ui.Text("", 12.5, B("Danger"));
        error.TextWrapping = TextWrapping.Wrap; error.TextTrimming = TextTrimming.None; error.Visibility = Visibility.Collapsed;
        panel.Children.Add(error);
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
        var cancel = Dialogs.Btn(host, "Cancel", false, id: "prompt-cancel");
        var ok = Dialogs.Btn(host, "Create", true, id: "prompt-ok");
        row.Children.Add(cancel); row.Children.Add(ok);
        panel.Children.Add(row);
        Mark();

        var layer = host.Show(Dialogs.Card(host, 520, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 80, 0, 0));
        var busy = false;
        async void Go()
        {
            var name = input.Text.Trim();
            if (busy || name.Length == 0) return;
            busy = true; ok.IsEnabled = false;
            if (ws is not null && ws != h.Source.CurrentWorkspaceId) h.Source.SelectWorkspace(ws);   // the workspace whose "New notebook" was clicked
            var before = h.Source.Notebooks.Select(n => n.Id).ToHashSet();
            var r = await h.Source.CreateNotebookFromTemplate(name, template);
            busy = false; ok.IsEnabled = true;
            if (!r.Ok) { error.Text = r.Error ?? "Couldn't make the notebook."; error.Visibility = Visibility.Visible; return; }
            layer.Close();
            if (r.Id is { } page) h.OpenPage(page);                // the first page
            // new notebooks are private to their creator: the Share dialog opens right away
            Notebook? Made() => h.Source.Notebooks.FirstOrDefault(n => !before.Contains(n.Id) && n.Name == name) ?? h.Source.Notebooks.FirstOrDefault(n => !before.Contains(n.Id));
            var made = Made() ?? h.Source.Notebooks.FirstOrDefault(n => n.Id == h.Source.CurrentNotebookId);
            // the queued create has a local id until the sync sends it: send now and wait (a few tries) for the server's id, which the grants need
            for (var i = 0; made is not null && h.Source.IsLocalId(made.Id) && i < 8; i++)
            {
                await h.Source.SyncNow(false);
                if (i > 0) await Task.Delay(750);
                made = Made() ?? made;
            }
            if (made is not null && h.Source.IsLocalId(made.Id)) h.Toast("Only you can open “" + made.Name + "”. Share it from its menu once you’re online.");
            else if (made is not null && h.Source.CanEditTree) NotebookShareDialog.Show(h, made.Id, made.Name, justCreated: true);
        }
        ok.Click += (_, _) => Go();
        cancel.Click += (_, _) => layer.Close();
        input.TextChanged += (_, _) => { if (input.FocusState != FocusState.Unfocused) touched = true; };
        input.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) { e.Handled = true; Go(); } };
        input.Loaded += (_, _) => input.Focus(FocusState.Programmatic);
    }
}
