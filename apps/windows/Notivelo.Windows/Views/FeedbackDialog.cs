using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>"Send feedback" (the web's FeedbackDialog.tsx, Apple's Feedback.swift): a small dialog that mails the team through the core's <c>send_feedback</c>.
/// 1 to 4000 characters with a live count, a note about what goes along, Ctrl+Enter sends. The draft survives a failed send and closing the dialog;
/// it is cleared only after a send. Opened from the shortcut sheet's Help group, Settings > About and the account menu.</summary>
internal static class FeedbackDialog
{
    /// <summary>What is typed so far, kept when the dialog is closed or the send fails.</summary>
    public static string Draft { get; set; } = "";
    private static WeakReference<INotesSource>? _draftOwner;

    public static void Show(ShellHost h, Func<string?> pagePath)
    {
        var o = h.Overlay;
        // a draft belongs to the person who wrote it: another sign-in starts empty
        if (_draftOwner is null || !_draftOwner.TryGetTarget(out var owner) || !ReferenceEquals(owner, h.Source)) { Draft = ""; _draftOwner = new WeakReference<INotesSource>(h.Source); }
        if (o.IsOpen) o.CloseAll();
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var panel = PageDialogs.Named("feedback-dialog", "Send feedback", 10);
        panel.Children.Add(Ui.Text("Send feedback", 16, B("Text"), 650));

        var field = new StackPanel { Spacing = 6 };
        field.Children.Add(Ui.Text("What’s on your mind?", 12.5, B("Text2"), 500));
        var input = new TextBox
        {
            Text = Draft, AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MinHeight = 120, MaxHeight = 220, FontSize = 14, Padding = new Thickness(10, 8, 10, 8),
            CornerRadius = new CornerRadius(8), PlaceholderText = "A bug, an idea, something confusing…", FontFamily = Ui.Font,
        };
        ScrollViewer.SetVerticalScrollBarVisibility(input, ScrollBarVisibility.Auto);
        AutomationProperties.SetAutomationId(input, "feedback-input");
        AutomationProperties.SetName(input, "What’s on your mind?");
        field.Children.Add(input);
        var count = Ui.Text(FeedbackRules.Counter(Draft), 12.5, B("TextMuted"));
        count.HorizontalAlignment = HorizontalAlignment.Right;
        AutomationProperties.SetAutomationId(count, "feedback-count");
        AutomationProperties.SetName(count, FeedbackRules.Counter(Draft));
        field.Children.Add(count);
        panel.Children.Add(field);
        panel.Children.Add(PageDialogs.Wrap(Ui.Text(FeedbackRules.Note, 12.5, B("TextMuted"), lineHeight: 18)));

        var error = Ui.Text("", 12.5, B("Danger"));
        error.TextWrapping = TextWrapping.Wrap; error.TextTrimming = TextTrimming.None; error.Visibility = Visibility.Collapsed;
        AutomationProperties.SetAutomationId(error, "feedback-error");
        panel.Children.Add(error);

        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };
        var cancel = Dialogs.Btn(o, "Cancel", false, id: "feedback-cancel");
        var send = Dialogs.Btn(o, "Send", true, id: "feedback-send");
        row.Children.Add(cancel); row.Children.Add(send);
        panel.Children.Add(row);
        var layer = o.Show(Dialogs.Card(o, 480, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 100, 0, 0));

        var busy = false;
        void Refresh()
        {
            var text = FeedbackRules.Counter(input.Text);
            count.Text = text; AutomationProperties.SetName(count, text);
            count.Foreground = FeedbackRules.TooLong(input.Text) ? B("Danger") : B("TextMuted");
            send.IsEnabled = FeedbackRules.CanSend(input.Text) && !busy;
        }
        async void Go()
        {
            if (busy || !FeedbackRules.CanSend(input.Text)) return;
            busy = true; Refresh(); error.Visibility = Visibility.Collapsed;
            var err = await h.Source.SendFeedback(input.Text, pagePath());
            busy = false;
            if (err is null) { Draft = ""; layer.Close(); h.Toast(FeedbackRules.Thanks); return; }
            error.Text = err; AutomationProperties.SetName(error, err); error.Visibility = Visibility.Visible;
            Refresh();
        }
        input.TextChanged += (_, _) => { Draft = input.Text; Refresh(); };
        input.KeyDown += (_, e) =>
        {
            if (e.Key == VirtualKey.Enter && Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down)) { e.Handled = true; Go(); }
        };
        send.Click += (_, _) => Go();
        cancel.Click += (_, _) => layer.Close();
        Refresh();
        input.Loaded += (_, _) => { input.Focus(FocusState.Programmatic); input.Select(input.Text.Length, 0); };
    }
}
