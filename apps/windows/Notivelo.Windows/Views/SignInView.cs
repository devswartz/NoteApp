using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using L10n = Notivelo.Windows.Text.L10n;
using global::Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>Sign-in (LOOK 4.13, <c>sign-in.png</c>): a 400 pt card on <c>--bg-subtle</c>; below it the version line (press and hold 1.5 s
/// to switch between production and staging). Built once; the text fields keep what was typed across state changes and theme changes.</summary>
internal sealed class SignInView : UserControl
{
    private readonly AppSession _session;
    private readonly TextBox _name = new();
    private bool _register;
    private readonly TextBox _email = new();
    private readonly PasswordBox _password = new();
    private readonly DispatcherTimer _hold = new() { Interval = TimeSpan.FromMilliseconds(1500) };

    public SignInView(AppSession session)
    {
        _session = session;
        HorizontalContentAlignment = HorizontalAlignment.Stretch;
        VerticalContentAlignment = VerticalAlignment.Stretch;
        IsTabStop = false;
        _hold.Tick += (_, _) => { _hold.Stop(); _session.ToggleStaging(); };
        _name.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) _email.Focus(FocusState.Keyboard); };
        _email.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) _password.Focus(FocusState.Keyboard); };
        AutomationProperties.SetAutomationId(_name, "signup-name"); AutomationProperties.SetName(_name, "Name");
        AutomationProperties.SetAutomationId(_email, "signin-email"); AutomationProperties.SetName(_email, "Email");
        AutomationProperties.SetAutomationId(_password, "signin-password"); AutomationProperties.SetName(_password, "Password");
        _password.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) Submit(); };
        Loaded += (_, _) => { Render(); DevAutoSignIn(); _session.LoadSignInOptions(); };
        if (Kept.TwiceHook) Loaded += (_, _) => Render();
        ActualThemeChanged += (_, _) => Render();
        _session.Changed += OnChanged;
        Unloaded += (_, _) => _session.Changed -= OnChanged;
    }

    /// <summary>Dev hook for local runs and screenshots: NOTIVELO_DEV_EMAIL / NOTIVELO_DEV_PASSWORD fill the form and sign in once, but only
    /// against a loopback server (the web app's dev server), so a real account is never typed by a script. Nothing is stored in the repo.</summary>
    private void DevAutoSignIn()
    {
        var email = Environment.GetEnvironmentVariable("NOTIVELO_DEV_EMAIL");
        var pw = Environment.GetEnvironmentVariable("NOTIVELO_DEV_PASSWORD");
        if (string.IsNullOrEmpty(email) || string.IsNullOrEmpty(pw)) return;
        if (!Uri.TryCreate(_session.ServerUrl, UriKind.Absolute, out var u) || !u.IsLoopback) return;
        if (_session.Phase != SessionPhase.SignedOut) return;
        _email.Text = email; _password.Password = pw;
        Submit();
    }

    private void OnChanged() { if (IsLoaded) Render(); }

    private string? _inviteShown;

    /// <summary>Arriving from an invite link (the web's InvitePage "sign in first"): most invitees have no account yet, so sign-up opens with the invited address filled
    /// in, once per invite (they can still switch to sign-in). Signing up with that address through the emailed link needs no confirmation email.</summary>
    private void ApplyInvite()
    {
        if (_session.Phase != SessionPhase.SignedOut || _session.Invite is not { Email: { Length: > 0 } email } inv || _inviteShown == inv.Token) return;
        _inviteShown = inv.Token;
        _register = true;
        _email.Text = email;
    }

    private Brush B(string key) => ThemeBrushes.Get(key, this);

    private void Submit()
    {
        if (_session.Busy) return;
        if (_register) _session.Register(_name.Text, _email.Text, _password.Password);
        else _session.SignIn(_email.Text, _password.Password);
    }

    private void Render()
    {
        ApplyInvite();
        foreach (var f in new FrameworkElement[] { _name, _email, _password }) Kept.Remove(f);
        var root = new Grid { Background = B("BgSubtle") };
        var col = new StackPanel { Spacing = 16, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Padding = new Thickness(16, 24, 16, 24), MaxWidth = 432 };
        col.Children.Add(Card());
        col.Children.Add(Footer());
        root.Children.Add(col);
        Content = root;
    }

    private UIElement Card()
    {
        var restoring = _session.Phase == SessionPhase.Restoring;
        var card = new StackPanel { Spacing = 0 };

        card.Children.Add(AuthParts.Logo(B));
        card.Children.Add(Ui.Text(_register ? "Create your account" : "Welcome back", 22, B("Text"), 700, tracking: -0.02).With(t => t.Margin = new Thickness(0, 20, 0, 0)));
        card.Children.Add(Ui.Text("Notes and tasks, connected — for you and your team.", 13.5, B("TextMuted")).With(t => t.Margin = new Thickness(0, 4, 0, 0)));

        if (restoring)
        {
            card.Children.Add(Ui.Text("Signing in…", 14, B("TextMuted")).With(t => { t.Margin = new Thickness(0, 40, 0, 40); t.HorizontalAlignment = HorizontalAlignment.Center; }));
        }
        else
        {
            // "Sign in with <core>": only when the server advertises the Universal Core (AppSession.CoreSignIn.cs).
            // Accounts are made at the core (AUTH_MODE=oidc): no password form, in either mode.
            var coreOnly = _session.CoreSignInName is not null && !_session.PasswordsAllowed;
            var passwords = !coreOnly;
            if (coreOnly && _register && _session.CoreSignInName is { } createName)
            {
                // "Create your account" (Login.tsx's register mode with the core): what happens next, then the core.
                var direct = _session.CoreSignup == Notivelo.Native.CoreSignup.Direct;
                card.Children.Add(Ui.Text(direct ? L10n.LoginCoreRegisterTextDirect : L10n.LoginCoreRegisterText, 13.5, B("TextMuted")).With(t => { AutomationProperties.SetAutomationId(t, "signin-core-create-text"); t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, 12, 0, 0); }));
                var create = AuthParts.Accent(B, L10n.LoginCoreRegisterButton(createName), !_session.Busy, "signin-core-create-go");
                create.Margin = new Thickness(0, 16, 0, 0);
                create.Click += (_, _) => _session.SignUpWithCore();
                card.Children.Add(create);
            }
            else if (!_register && _session.CoreSignInName is { } coreName)
            {
                var sso = AuthParts.Accent(B, _session.Busy ? "Signing in…" : $"Sign in with {coreName}", !_session.Busy, "signin-core");
                sso.Margin = new Thickness(0, 24, 0, 0);
                sso.Click += (_, _) => _session.SignInWithCore();
                card.Children.Add(sso);
                if (passwords) card.Children.Add(Ui.Text("or use your Notivelo password", 12.5, B("TextMuted")).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.Margin = new Thickness(0, 12, 0, 0); }));
                else if (_session.CoreSignup is Notivelo.Native.CoreSignup.Direct or Notivelo.Native.CoreSignup.Explain)
                {
                    // New here: an obvious "Create account" beside "Sign in" (the password form has its own link).
                    var create = AuthParts.Secondary(B, L10n.LoginCoreCreateAccount, !_session.Busy, "signin-core-create");
                    create.Margin = new Thickness(0, 8, 0, 0);
                    create.Click += (_, _) =>
                    {
                        if (_session.CoreSignup == Notivelo.Native.CoreSignup.Direct) { _session.SignUpWithCore(); return; }
                        _register = true; _session.ClearError(); Render();
                    };
                    card.Children.Add(create);
                }
                else if (_session.CoreSignup == Notivelo.Native.CoreSignup.Invite)
                    card.Children.Add(Ui.Text(L10n.LoginCoreInviteOnlyHint, 12.5, B("TextMuted")).With(t => { AutomationProperties.SetAutomationId(t, "signin-core-invite-hint"); t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.TextAlignment = TextAlignment.Center; t.HorizontalAlignment = HorizontalAlignment.Center; t.Margin = new Thickness(0, 12, 0, 0); }));
            }
            var form = new StackPanel { Spacing = 14, Margin = new Thickness(0, 24, 0, 18), IsHitTestVisible = !_session.Busy, Visibility = passwords ? Visibility.Visible : Visibility.Collapsed };
            Style(_name, ""); Style(_email, "");
            Style(_password, "");
            if (_register) form.Children.Add(Field("Name", _name));
            form.Children.Add(Field("Email", _email));
            form.Children.Add(Field("Password", _password));
            if (!_register) form.Children.Add(Link("Forgot password?", 12.5, "/forgot"));
            card.Children.Add(form);

            if (_session.Error is { } err)
                card.Children.Add(Ui.Text(err, 13, B("Danger")).With(t => { AutomationProperties.SetAutomationId(t, "signin-error"); AutomationProperties.SetName(t, err); t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = passwords ? new Thickness(0, 0, 0, 12) : new Thickness(0, 12, 0, 0); }));

            var go = AuthParts.Accent(B, _register ? (_session.Busy ? "Creating…" : "Create account") : (_session.Busy ? "Signing in…" : "Sign in"), !_session.Busy, "signin-submit");
            go.Click += (_, _) => Submit();
            go.Visibility = passwords ? Visibility.Visible : Visibility.Collapsed;
            card.Children.Add(go);

            if (_session.CanRetryRestore)
            {
                var retry = new Button
                {
                    Content = "Try again", Height = 32, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Center,
                    CornerRadius = new CornerRadius(8), FontSize = 14, FontWeight = new FontWeight(500), FontFamily = Ui.Font, Foreground = B("Text"),
                    Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), Margin = new Thickness(0, 8, 0, 0),
                };
                retry.Click += (_, _) => _session.Restore();
                card.Children.Add(retry);
            }

            if (_register && passwords)
            {
                var terms = new StackPanel { Orientation = Orientation.Vertical, Spacing = 2, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 12, 0, 0) };
                var t1 = Ui.Text("By creating an account you agree to the", 12.5, B("TextMuted")); t1.HorizontalAlignment = HorizontalAlignment.Center;
                terms.Children.Add(t1);
                var t2 = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, HorizontalAlignment = HorizontalAlignment.Center };
                t2.Children.Add(Link("Terms", 12.5, "/terms"));
                t2.Children.Add(Ui.Text("and", 12.5, B("TextMuted")));
                t2.Children.Add(Link("Privacy Policy", 12.5, "/privacy"));
                t2.Children.Add(Ui.Text(".", 12.5, B("TextMuted")));
                terms.Children.Add(t2);
                card.Children.Add(terms);
            }

            var newHere = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 20, 0, 0) };
            newHere.Children.Add(Ui.Text(_register ? "Already have an account?" : "New here?", 12.5, B("TextMuted")));
            var toggle = AuthParts.Link(B, _register ? "Sign in" : "Create an account", 12.5, "signin-toggle-mode");
            toggle.Click += (_, _) => { _register = !_register; _session.ClearError(); Render(); };
            newHere.Children.Add(toggle);
            if (passwords) card.Children.Add(newHere);
            else if (_register)
            {
                var back = AuthParts.Link(B, L10n.LoginCoreBackToSignIn, 12.5, "signin-toggle-mode");
                back.HorizontalAlignment = HorizontalAlignment.Center;
                back.Margin = new Thickness(0, 12, 0, 0);
                back.Click += (_, _) => { _register = false; _session.ClearError(); Render(); };
                card.Children.Add(back);
            }

            var legal = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 14, 0, 0) };
            legal.Children.Add(Link("Privacy", 12.5, "/privacy", true));
            legal.Children.Add(Ui.Text("·", 12.5, B("TextMuted")).With(t => t.Margin = new Thickness(6, 0, 6, 0)));
            legal.Children.Add(Link("Terms", 12.5, "/terms", true));
            legal.Children.Add(Ui.Text("·", 12.5, B("TextMuted")).With(t => t.Margin = new Thickness(6, 0, 6, 0)));
            legal.Children.Add(Link("Support", 12.5, "/support", true));
            card.Children.Add(legal);
        }

        var frame = AuthParts.Frame(B, card);
        AutomationProperties.SetAutomationId(card, _register ? "signup" : "signin");
        AutomationProperties.SetName(card, _register ? "Create your account" : "Sign in");
        return frame;
    }

    private void Style(Control box, string placeholder)
    {
        box.Height = 40; box.Padding = new Thickness(10, 9, 10, 0); box.CornerRadius = new CornerRadius(8); box.FontSize = 14; box.FontFamily = Ui.Font;
        box.Background = B("Bg"); box.BorderBrush = B("Border"); box.BorderThickness = new Thickness(1); box.Foreground = B("Text");
        foreach (var k in new[] { "TextControlBackground", "TextControlBackgroundPointerOver", "TextControlBackgroundFocused" }) box.Resources[k] = B("Bg");
        foreach (var k in new[] { "TextControlForeground", "TextControlForegroundPointerOver", "TextControlForegroundFocused" }) box.Resources[k] = B("Text");
        foreach (var k in new[] { "TextControlBorderBrush", "TextControlBorderBrushPointerOver" }) box.Resources[k] = B("Border");
        box.Resources["TextControlBorderBrushFocused"] = B("Accent");
        box.Resources["TextControlPlaceholderForeground"] = B("TextPlaceholder");
        box.Resources["TextControlPlaceholderForegroundFocused"] = B("TextPlaceholder");
        if (box is TextBox t) t.PlaceholderText = placeholder;
        if (box is PasswordBox p) p.PasswordRevealMode = PasswordRevealMode.Hidden;
    }

    private UIElement Field(string label, FrameworkElement input)
    {
        var sp = new StackPanel { Spacing = 6 };
        sp.Children.Add(Ui.Text(label, 13, B("Text"), 500));
        Kept.Add(sp, input);
        return sp;
    }

    private UIElement Link(string text, double size, string path, bool muted = false)
    {
        var b = new HyperlinkButton
        {
            Content = Ui.Text(text, size, muted ? B("TextMuted") : B("Accent"), muted ? 400 : 500),
            Padding = new Thickness(0), MinHeight = 0, MinWidth = 0, HorizontalAlignment = HorizontalAlignment.Left,
        };
        foreach (var k in new[] { "HyperlinkButtonBackground", "HyperlinkButtonBackgroundPointerOver", "HyperlinkButtonBackgroundPressed" }) b.Resources[k] = new SolidColorBrush(Colors.Transparent);
        b.Click += async (_, _) => { try { await Launcher.LaunchUriAsync(new Uri(_session.ServerUrl + path)); } catch { } };
        return b;
    }

    private UIElement Footer()
    {
        var sp = new StackPanel { Spacing = 6, HorizontalAlignment = HorizontalAlignment.Center };
        if (!_session.IsProduction)
            sp.Children.Add(Ui.Text("Server: " + _session.Host, 12, Ui.Hex("#f59e0b"), 600).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
        string core;
        try { core = "core " + Notivelo.Native.NvCore.CoreVersion(); } catch { core = "core unavailable"; }
        var ver = Ui.Text($"Native preview · {typeof(SignInView).Assembly.GetName().Version?.ToString(3) ?? "0.0.1"} · {core}", 11.5, B("TextMuted"));
        ver.HorizontalAlignment = HorizontalAlignment.Center;
        ver.PointerPressed += (_, _) => { if (!_session.ServerFixedByEnv) _hold.Start(); };
        ver.PointerReleased += (_, _) => _hold.Stop();
        ver.PointerExited += (_, _) => _hold.Stop();
        sp.Children.Add(ver);
        return sp;
    }
}
