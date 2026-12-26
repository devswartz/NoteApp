using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>"Request access" to a notebook (the web's RequestAccess.tsx and AccessRequestPage.tsx, v1.5.40): the button with its ask dialog, shown where someone meets
/// a notebook they cannot open (a notebook seen by name only, "Page not found"), and the request itself, opened from its notification: Approve / Decline for
/// someone who manages the notebook, the state and Withdraw for who asked. The web shows the request as a page; here it is a dialog.</summary>
internal static class AccessRequestDialogs
{
    private static TextBlock Wrapped(string text, double size, Brush fg, int weight = 400) => PageDialogs.Wrap(Ui.Text(text, size, fg, weight));

    /// <summary>A row of choices, one picked (the web's Segmented).</summary>
    private static StackPanel Segmented(OverlayHost o, string id, string label, IReadOnlyList<string> options, int selected, Action<int> pick)
    {
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        AutomationProperties.SetAutomationId(row, id);
        AutomationProperties.SetName(row, label);
        void Build(int sel)
        {
            row.Children.Clear();
            for (var i = 0; i < options.Count; i++)
            {
                var index = i;
                var on = i == sel;
                var b = new Button
                {
                    Style = Ui.Style("GhostButtonStyle"), Height = 30, Padding = new Thickness(12, 0, 12, 0), CornerRadius = new CornerRadius(7),
                    Content = Ui.Text(options[i], 13, on ? B("Text") : B("Text2"), on ? 600 : 400),
                    Background = on ? B("BgSubtle") : B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1),
                };
                AutomationProperties.SetAutomationId(b, id + "-" + options[i].ToLowerInvariant());
                AutomationProperties.SetName(b, options[i]);
                AutomationProperties.SetItemStatus(b, on ? "selected" : "");
                b.Click += (_, _) => { Build(index); pick(index); };
                row.Children.Add(b);
            }
        }
        Build(selected);
        return row;
    }

    private static Button IconBtn(OverlayHost o, string icon, string text, bool primary, string id)
    {
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var b = Dialogs.Btn(o, text, primary, id: id);
        var fg = primary ? B("TextOnAccent") : B("Text");
        var c = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        c.Children.Add(new Icon(icon, 14, fg) { VerticalAlignment = VerticalAlignment.Center });
        c.Children.Add(Ui.Text(text, 13.5, fg, 600));
        b.Content = c;
        return b;
    }

    /// <summary>The "Request access" button for a notebook (<paramref name="notebookId"/>) or the notebook of a page that could not be opened
    /// (<paramref name="pageId"/>). Empty until the server says it knows the feature; while my request for the notebook is pending it is the
    /// "Access requested" note with Withdraw instead.</summary>
    public static StackPanel Block(ShellHost h, string? notebookId, string? pageId, string? name, bool primary, HorizontalAlignment align)
    {
        var o = h.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var box = new StackPanel { Spacing = 6, HorizontalAlignment = align };
        AutomationProperties.SetAutomationId(box, "request-access");
        AutomationProperties.SetName(box, L10n.AccessRequestRequest);

        void ShowButton()
        {
            box.Children.Clear();
            var b = IconBtn(o, "key-round", L10n.AccessRequestRequest, primary, "request-access-open");
            b.HorizontalAlignment = align;
            b.Click += (_, _) => Ask(h, notebookId, pageId, name, ShowPending);
            box.Children.Add(b);
        }
        void ShowPending(AccessRequestInfo r)
        {
            box.Children.Clear();
            var note = Wrapped(r.PendingNote, 12.5, B("TextMuted"));
            note.MaxWidth = 360; note.HorizontalAlignment = align;
            if (align == HorizontalAlignment.Center) note.TextAlignment = TextAlignment.Center;
            AutomationProperties.SetAutomationId(note, "request-access-pending");
            AutomationProperties.SetName(note, r.PendingNote);
            box.Children.Add(note);
            var w = Dialogs.Btn(o, L10n.AccessRequestWithdraw, false, id: "request-access-withdraw");
            w.Height = 28; w.HorizontalAlignment = align;
            w.Click += async (_, _) =>
            {
                w.IsEnabled = false;
                var err = await h.Source.WithdrawAccessRequest(r.Id);
                if (err is null) { h.Toast(L10n.AccessRequestWithdrawn); ShowButton(); }
                else { w.IsEnabled = true; h.Toast(err, true); }
            };
            box.Children.Add(w);
        }
        async void Load()
        {
            var l = await h.Source.LoadAccessRequests();
            if (l.Value is not { Supported: true } list) return;   // an older server, or no answer: nothing is offered
            if (AccessRequestRules.PendingFor(list.Outgoing, notebookId) is { } mine) ShowPending(mine); else ShowButton();
        }
        Load();
        return box;
    }

    /// <summary>What an owner or admin sees for a notebook that is not shared with them: the words, and "Request access" under them (nothing more on a
    /// server without the feature).</summary>
    public static void NotebookByName(ShellHost h, string notebookId, string name, string body)
    {
        var o = h.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var panel = PageDialogs.Named("notebook-by-name-dialog", name, 8);
        panel.Children.Add(Wrapped(name, 16, B("Text"), 650));
        panel.Children.Add(Wrapped(body, 13.5, B("Text2")));
        panel.Children.Add(Block(h, notebookId, null, name, false, HorizontalAlignment.Left));
        var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        var ok = Dialogs.Btn(o, L10n.CommonOk, true, id: "confirm-ok");
        row.Children.Add(ok);
        panel.Children.Add(row);
        var layer = o.Show(Dialogs.Card(o, 400, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 140, 0, 0));
        ok.Click += (_, _) => layer.Close();
        ok.Loaded += (_, _) => ok.Focus(FocusState.Programmatic);
    }

    /// <summary>The ask dialog: View / Edit / Either, an optional message, Send request.</summary>
    private static void Ask(ShellHost h, string? notebookId, string? pageId, string? name, Action<AccessRequestInfo> sent)
    {
        var o = h.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var panel = PageDialogs.Named("request-access-dialog", L10n.AccessRequestRequest, 10);
        panel.Children.Add(Ui.Text(L10n.AccessRequestRequest, 16, B("Text"), 650));
        panel.Children.Add(Wrapped(AccessRequestRules.AskDescription(name, notebookId is null), 13.5, B("Text2")));

        var role = AccessRequestRules.AskDefault;
        var roleField = new StackPanel { Spacing = 6 };
        roleField.Children.Add(Ui.Text(L10n.AccessRequestAskTo, 12.5, B("Text2"), 500));
        roleField.Children.Add(Segmented(o, "request-access-role", L10n.AccessRequestAskTo, AccessRequestRules.AskRoles, role, i => role = i));
        panel.Children.Add(roleField);

        var field = new StackPanel { Spacing = 6 };
        field.Children.Add(Ui.Text(L10n.AccessRequestMessage, 12.5, B("Text2"), 500));
        var input = new TextBox
        {
            AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MinHeight = 76, MaxHeight = 160, FontSize = 14, Padding = new Thickness(10, 8, 10, 8),
            CornerRadius = new CornerRadius(8), PlaceholderText = L10n.AccessRequestMessageHint, FontFamily = Ui.Font, MaxLength = AccessRequestRules.MaxMessage,
        };
        ScrollViewer.SetVerticalScrollBarVisibility(input, ScrollBarVisibility.Auto);
        AutomationProperties.SetAutomationId(input, "request-access-message");
        AutomationProperties.SetName(input, L10n.AccessRequestMessage);
        field.Children.Add(input);
        panel.Children.Add(field);

        var error = Wrapped("", 12.5, B("Danger"));
        error.Visibility = Visibility.Collapsed;
        AutomationProperties.SetAutomationId(error, "request-access-error");
        panel.Children.Add(error);

        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };
        var cancel = Dialogs.Btn(o, L10n.CommonCancel, false, id: "request-access-cancel");
        var send = Dialogs.Btn(o, L10n.AccessRequestSend, true, id: "request-access-send");
        row.Children.Add(cancel); row.Children.Add(send);
        panel.Children.Add(row);
        var layer = o.Show(Dialogs.Card(o, 440, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 120, 0, 0));

        send.Click += async (_, _) =>
        {
            send.IsEnabled = false; error.Visibility = Visibility.Collapsed;
            var r = await h.Source.RequestAccess(notebookId, pageId, role, input.Text);
            send.IsEnabled = true;
            if (r.Value is { } made)
            {
                layer.Close();
                h.Toast(made.SentText);
                sent(made);
                return;
            }
            var err = r.Error ?? "Could not send the request.";
            error.Text = err; AutomationProperties.SetName(error, err); error.Visibility = Visibility.Visible;
        };
        cancel.Click += (_, _) => layer.Close();
        input.Loaded += (_, _) => input.Focus(FocusState.Programmatic);
    }

    /// <summary>The request a notification opens: who asked for which notebook, then Approve / Decline (for someone who manages it) or where it stands.</summary>
    public static void Show(ShellHost h, string requestId)
    {
        var o = h.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var panel = PageDialogs.Named("access-request-dialog", L10n.AccessRequestTitle, 10);
        panel.Children.Add(Ui.Text(L10n.AccessRequestLoading, 13.5, B("TextMuted")));
        var layer = o.Show(Dialogs.Card(o, 460, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 120, 0, 0));

        Button Close(string? label = null)
        {
            var b = Dialogs.Btn(o, label ?? L10n.CommonClose, false, id: "access-request-close");
            b.Click += (_, _) => layer.Close();
            return b;
        }
        void Missing(string title, string body)
        {
            panel.Children.Clear();
            panel.Children.Add(Ui.Text(title, 16, B("Text"), 650));
            panel.Children.Add(Wrapped(body, 13.5, B("Text2")));
            var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };
            row.Children.Add(Close());
            panel.Children.Add(row);
        }
        void Render(AccessRequestInfo r)
        {
            panel.Children.Clear();
            var head = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            head.Children.Add(new Icon("key-round", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
            head.Children.Add(Ui.Text(r.Header, 12.5, B("TextMuted")));
            panel.Children.Add(head);
            var title = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            var color = r.R.NotebookColor is { Length: 7 } c && c[0] == '#' ? c : "#8a8f98";
            title.Children.Add(new Border { Width = 12, Height = 12, CornerRadius = new CornerRadius(6), Background = Ui.Hex(color), VerticalAlignment = VerticalAlignment.Center });
            title.Children.Add(Ui.Text(r.NotebookName, 18, B("Text"), 700));
            AutomationProperties.SetAutomationId(title, "access-request-notebook");
            AutomationProperties.SetName(title, r.NotebookName);
            panel.Children.Add(title);

            var who = new Grid { ColumnSpacing = 10, Margin = new Thickness(0, 4, 0, 0) };
            who.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            who.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            who.Children.Add(Ui.Avatar(AccountRules.Initials(r.R.RequesterName, ""), 30, "#8a8f98"));
            var lines = new StackPanel { Spacing = 1 };
            lines.Children.Add(Wrapped(r.Who, 13.5, B("Text")));
            lines.Children.Add(Ui.Text(r.AskedLine, 12.5, B("TextMuted")));
            Grid.SetColumn(lines, 1);
            who.Children.Add(lines);
            AutomationProperties.SetAutomationId(lines, "access-request-who");
            AutomationProperties.SetName(lines, r.Who + ", " + r.AskedLine);
            panel.Children.Add(who);

            if (r.R.Message.Length > 0)
            {
                var quote = new Border
                {
                    BorderBrush = B("Border"), BorderThickness = new Thickness(3, 0, 0, 0), Padding = new Thickness(10, 4, 0, 4),
                    Child = Wrapped(r.R.Message, 13.5, B("Text2")),
                };
                AutomationProperties.SetAutomationId(quote.Child, "access-request-message");
                panel.Children.Add(quote);
            }

            var error = Wrapped("", 12.5, B("Danger"));
            error.Visibility = Visibility.Collapsed;
            AutomationProperties.SetAutomationId(error, "access-request-error");
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };

            if (r.Decide)
            {
                var role = AccessRequestRules.DecideIndex(r.R.Role);
                var help = Wrapped(AccessRequestRules.RoleHelp(role), 12.5, B("TextMuted"));
                panel.Children.Add(Ui.Text(r.GiveLabel, 12.5, B("TextMuted")));
                panel.Children.Add(Segmented(o, "access-request-role", L10n.AccessRequestRoleToGive, AccessRequestRules.DecideRoles, role, i => { role = i; help.Text = AccessRequestRules.RoleHelp(i); }));
                panel.Children.Add(help);
                var decline = Dialogs.Btn(o, L10n.AccessRequestDecline, false, id: "access-request-decline");
                var approve = Dialogs.Btn(o, L10n.AccessRequestApprove, true, id: "access-request-approve");
                async void Decide(bool yes)
                {
                    approve.IsEnabled = decline.IsEnabled = false; error.Visibility = Visibility.Collapsed;
                    var given = role;
                    var d = await h.Source.DecideAccessRequest(r.Id, yes ? given : null);
                    if (d.Value is { } done)
                    {
                        h.Toast(yes ? r.ApprovedText(given) : r.DeclinedText);
                        if (layer.IsOpen) Render(done);
                        return;
                    }
                    // someone else decided meanwhile, or the requester left: say so and show the request as it is now
                    h.Toast(d.Error ?? "Could not save.", true);
                    if (layer.IsOpen) Load();
                }
                approve.Click += (_, _) => Decide(true);
                decline.Click += (_, _) => Decide(false);
                row.Children.Add(Close());
                row.Children.Add(decline);
                row.Children.Add(approve);
            }
            else
            {
                var outcome = Wrapped(r.Outcome, 13.5, B("Text"));
                AutomationProperties.SetAutomationId(outcome, "access-request-outcome");
                AutomationProperties.SetName(outcome, r.Outcome);
                panel.Children.Add(outcome);
                if (r.CanWithdraw)
                {
                    var w = Dialogs.Btn(o, L10n.AccessRequestWithdrawRequest, false, id: "access-request-withdraw");
                    w.Click += async (_, _) =>
                    {
                        w.IsEnabled = false;
                        var err = await h.Source.WithdrawAccessRequest(r.Id);
                        if (err is null) h.Toast(L10n.AccessRequestWithdrawn); else h.Toast(err, true);
                        if (layer.IsOpen) Load();
                    };
                    row.Children.Add(w);
                }
                row.Children.Add(Close());
            }
            panel.Children.Add(error);
            panel.Children.Add(row);
        }
        async void Load()
        {
            var r = await h.Source.LoadAccessRequest(requestId);
            if (!layer.IsOpen) return;
            if (r.Value is { } req) Render(req);
            else if (r.Code == "missing") Missing(L10n.AccessRequestNotFound, L10n.AccessRequestNotFoundText);
            else Missing(L10n.AccessRequestTitle, r.Error ?? "Could not load the request.");
        }
        Load();
    }
}
