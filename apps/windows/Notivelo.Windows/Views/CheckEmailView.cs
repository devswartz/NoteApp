using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>"Check your email" (Apple's CheckEmail.swift, src/pages/CheckEmail.tsx): shown instead of the app to a signed-in person whose address isn't confirmed yet.
/// The email has a 6-digit code (typed here, "Confirm") and a link. "I've verified, continue" asks the server again; "Sign out" is for a wrong address. "Resend email" sends a
/// new code and link and then waits a minute, as the web does (a 429 starts the same wait). Holding the emailed invite link's proof, the session confirms with it on its own
/// (<see cref="AppSession.JoiningByInvite"/>).</summary>
internal sealed class CheckEmailView : UserControl
{
    private readonly AppSession _session;
    private readonly TextBox _code = new() { MaxLength = InviteRules.CodeLength, PlaceholderText = "123456", InputScope = new Microsoft.UI.Xaml.Input.InputScope { Names = { new Microsoft.UI.Xaml.Input.InputScopeName(Microsoft.UI.Xaml.Input.InputScopeNameValue.Number) } } };
    private Button? _confirm;
    /// <summary>The sign-out question, over the card; it stays when the card is drawn again.</summary>
    private readonly OverlayHost _overlay = new();
    private bool _checking, _sending, _confirming;
    private string? _info, _error;
    private int _cooldown;
    private Button? _resend;
    private readonly Microsoft.UI.Xaml.DispatcherTimer _tick = new() { Interval = TimeSpan.FromSeconds(1) };

    public CheckEmailView(AppSession session)
    {
        _session = session;
        HorizontalContentAlignment = HorizontalAlignment.Stretch;
        VerticalContentAlignment = VerticalAlignment.Stretch;
        IsTabStop = false;
        _tick.Tick += (_, _) => { if (--_cooldown <= 0) { _cooldown = 0; _tick.Stop(); } UpdateResend(); };
        Unloaded += (_, _) => _tick.Stop();
        Loaded += (_, _) => { Render(); if (_cooldown > 0) _tick.Start(); _code.Focus(FocusState.Programmatic); };
        if (Kept.TwiceHook) Loaded += (_, _) => Render();
        ActualThemeChanged += (_, _) => Render();
        AutomationProperties.SetAutomationId(_code, "check-email-code");
        AutomationProperties.SetName(_code, L10n.CheckEmailCodeLabel);
        _code.TextChanged += (_, _) =>
        {
            var digits = InviteRules.CodeDigits(_code.Text);
            if (digits != _code.Text) { _code.Text = digits; _code.SelectionStart = digits.Length; }
            UpdateConfirm();
        };
        _code.KeyDown += (_, e) => { if (e.Key == global::Windows.System.VirtualKey.Enter) { e.Handled = true; Confirm(); } };
        _session.Changed += OnChanged;
        Unloaded += (_, _) => _session.Changed -= OnChanged;
    }

    private bool _joiningShown;
    private void OnChanged() { if (IsLoaded && _session.JoiningByInvite != _joiningShown) Render(); }

    private Brush B(string key) => ThemeBrushes.Get(key, this);

    private void Render()
    {
        Kept.Remove(_code);
        Kept.Remove(_overlay);
        _joiningShown = _session.JoiningByInvite;
        var root = new Grid { Background = B("BgSubtle") };
        var col = new StackPanel { Spacing = 16, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Padding = new Thickness(16, 24, 16, 24), MaxWidth = 432 };
        var card = new StackPanel { Spacing = 0 };
        AutomationProperties.SetAutomationId(card, "check-email");
        AutomationProperties.SetName(card, "Check your email");
        card.Children.Add(AuthParts.Logo(B));
        card.Children.Add(Ui.Text("Check your email", 22, B("Text"), 700, tracking: -0.02).With(t => t.Margin = new Thickness(0, 20, 0, 0)));

        var email = _session.User?.Email ?? "";
        var sentence = L10n.CheckEmailSent(email, "Notivelo");
        var body = new TextBlock { TextWrapping = TextWrapping.Wrap, FontSize = 13.5, FontFamily = Ui.Font, Foreground = B("TextMuted"), LineHeight = 20, Margin = new Thickness(0, 4, 0, 0) };
        var at = email.Length > 0 ? sentence.IndexOf(email, StringComparison.Ordinal) : -1;
        if (at < 0) body.Inlines.Add(new Run { Text = sentence });
        else
        {
            body.Inlines.Add(new Run { Text = sentence[..at] });
            body.Inlines.Add(new Run { Text = email, FontWeight = new global::Windows.UI.Text.FontWeight(600) });
            body.Inlines.Add(new Run { Text = sentence[(at + email.Length)..] });
        }
        AutomationProperties.SetAutomationId(body, "check-email-text");
        AutomationProperties.SetName(body, sentence);
        card.Children.Add(body);

        // the code from the email
        StyleCode();
        var codeField = new StackPanel { Spacing = 6, Margin = new Thickness(0, 20, 0, 0) };
        codeField.Children.Add(Ui.Text(L10n.CheckEmailCodeLabel, 13, B("Text"), 500));
        Kept.Add(codeField, _code);
        card.Children.Add(codeField);
        _confirm = AuthParts.Accent(B, _confirming ? L10n.CheckEmailConfirming : L10n.CheckEmailConfirm, CanConfirm, "check-email-confirm");
        _confirm.Margin = new Thickness(0, 12, 0, 0);
        _confirm.Click += (_, _) => Confirm();
        card.Children.Add(_confirm);

        var info = _session.JoiningByInvite ? L10n.CheckEmailJoining : _info;
        if (info is not null)
        {
            var it = Ui.Text(info, 12.5, B("TextMuted"));
            it.TextWrapping = TextWrapping.Wrap; it.TextTrimming = TextTrimming.None; it.Margin = new Thickness(0, 14, 0, 0);
            AutomationProperties.SetAutomationId(it, "check-email-info");
            AutomationProperties.SetName(it, info);
            card.Children.Add(it);
        }
        if (_error is not null)
        {
            var err = Ui.Text(_error, 13, B("Danger"));
            err.TextWrapping = TextWrapping.Wrap; err.TextTrimming = TextTrimming.None; err.Margin = new Thickness(0, 14, 0, 0);
            AutomationProperties.SetAutomationId(err, "check-email-error");
            AutomationProperties.SetName(err, _error);
            card.Children.Add(err);
        }

        var go = AuthParts.Secondary(B, _checking ? "Checking…" : "I’ve verified, continue", !_checking, "check-email-continue");
        go.Margin = new Thickness(0, 20, 0, 0);
        go.Click += (_, _) =>
        {
            if (_checking) return;
            _checking = true; _info = null; _error = null; Render();
            _session.RecheckEmail(message => { _checking = false; _info = message; if (IsLoaded) Render(); });
        };
        card.Children.Add(go);

        _resend = AuthParts.Secondary(B, ResendRules.Label(_cooldown, _sending), ResendRules.Enabled(_cooldown, _sending), "check-email-resend");
        _resend.Margin = new Thickness(0, 10, 0, 0);
        _resend.Click += (_, _) => Resend();
        card.Children.Add(_resend);

        var hint = Ui.Text(L10n.CheckEmailCodeHint, 12.5, B("TextMuted"));
        hint.TextWrapping = TextWrapping.Wrap; hint.TextTrimming = TextTrimming.None; hint.HorizontalAlignment = HorizontalAlignment.Center; hint.TextAlignment = TextAlignment.Center;
        hint.Margin = new Thickness(0, 20, 0, 0);
        card.Children.Add(hint);
        var wrong = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 6, 0, 0) };
        wrong.Children.Add(Ui.Text("Wrong address?", 12.5, B("TextMuted")));
        var so = AuthParts.Link(B, "Sign out", 12.5, "check-email-signout");
        so.Click += (_, _) => SignOutDialog.Start(_overlay, _session.PrepareSignOut, _session.SignOut);
        wrong.Children.Add(so);
        card.Children.Add(wrong);

        col.Children.Add(AuthParts.Frame(B, card));
        root.Children.Add(col);
        Kept.Add(root, _overlay);
        Content = root;
    }

    private bool CanConfirm => !_confirming && InviteRules.CodeReady(_code.Text);

    private void UpdateConfirm()
    {
        if (_confirm is null) return;
        var on = CanConfirm;
        _confirm.IsEnabled = on; _confirm.Opacity = on ? 1 : 0.5;
    }

    /// <summary>The code field in the sign-in form's look (SignInView.Style).</summary>
    private void StyleCode()
    {
        var box = _code;
        box.Height = 40; box.Padding = new Thickness(10, 9, 10, 0); box.CornerRadius = new CornerRadius(8); box.FontSize = 14; box.FontFamily = Ui.Font;
        box.Background = B("Bg"); box.BorderBrush = B("Border"); box.BorderThickness = new Thickness(1); box.Foreground = B("Text");
        foreach (var k in new[] { "TextControlBackground", "TextControlBackgroundPointerOver", "TextControlBackgroundFocused" }) box.Resources[k] = B("Bg");
        foreach (var k in new[] { "TextControlForeground", "TextControlForegroundPointerOver", "TextControlForegroundFocused" }) box.Resources[k] = B("Text");
        foreach (var k in new[] { "TextControlBorderBrush", "TextControlBorderBrushPointerOver" }) box.Resources[k] = B("Border");
        box.Resources["TextControlBorderBrushFocused"] = B("Accent");
        box.Resources["TextControlPlaceholderForeground"] = B("TextPlaceholder");
        box.Resources["TextControlPlaceholderForegroundFocused"] = B("TextPlaceholder");
    }

    /// <summary>"Confirm": the 6-digit code (POST /auth/verify-code); the app takes over when it is right. A used-up or expired code empties the field.</summary>
    private void Confirm()
    {
        if (!CanConfirm) return;
        _confirming = true; _info = null; _error = null; Render();
        _session.VerifyCode(_code.Text, (message, clear) =>
        {
            _confirming = false; _error = message;
            if (clear) _code.Text = "";
            if (IsLoaded) Render();
        });
    }

    private void UpdateResend()
    {
        if (_resend is null) return;
        var text = ResendRules.Label(_cooldown, _sending);
        var on = ResendRules.Enabled(_cooldown, _sending);
        _resend.Content = text; _resend.IsEnabled = on; _resend.Opacity = on ? 1 : 0.5;
        AutomationProperties.SetName(_resend, text);
    }

    private void Resend()
    {
        if (!ResendRules.Enabled(_cooldown, _sending)) return;
        _sending = true; _info = null; _error = null; Render();
        _session.ResendVerification(r =>
        {
            _sending = false; _info = r.Info; _error = r.Error;
            if (r.Error is null && r.Cooldown > 0) _code.Text = "";   // a new code: the old one no longer works
            if (r.Cooldown > 0) { _cooldown = r.Cooldown; if (IsLoaded) _tick.Start(); }
            if (IsLoaded) Render();
        });
    }
}
