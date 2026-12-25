using Microsoft.UI.Dispatching;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

internal enum SessionPhase { Restoring, SignedOut, SignedIn }

/// <summary>
/// The signed-in session: one core for the chosen server, the refresh token in the Credential Locker, and the
/// <see cref="CoreNotesSource"/> once signed in. Core calls block (HTTP, SQLite), so they run one at a time on the thread pool
/// (<see cref="CallAsync"/>) and continue on the UI thread; after each call the rotating refresh token is stored again.
/// Server: production by default; env NOTIVELO_SERVER overrides it (dev/staging); long-press the version line on the sign-in
/// screen to switch between production and staging.
/// </summary>
internal sealed partial class AppSession
{
    public const string Production = "https://app.notiveloapp.com";
    public const string Staging = "https://staging.notiveloapp.com";

    private readonly DispatcherQueue _ui = DispatcherQueue.GetForCurrentThread();
    private readonly SemaphoreSlim _gate = new(1, 1);
    private N.Core _core;
    private volatile string? _savedToken;

    public string ServerUrl { get; private set; }
    public bool ServerFixedByEnv { get; }
    public SessionPhase Phase { get; private set; } = SessionPhase.SignedOut;
    public string? Error { get; private set; }
    public bool Busy { get; private set; }
    /// <summary>A kept sign-in that could not be resumed (offline, say): the sign-in screen offers to try again.</summary>
    public bool CanRetryRestore { get; private set; }
    /// <summary>The shell was opened from the data stored on this device (<c>ResumeOffline</c>) and the server has not confirmed the session yet: it is checked in the
    /// background (<see cref="KeepTryingAsync"/>).</summary>
    public bool Unconfirmed { get; private set; }
    public N.User? User { get; private set; }
    public CoreNotesSource? Source { get; private set; }
    public event Action? Changed;

    /// <summary>Preview mode (NOTIVELO_SOURCE=signup, for screenshots and UI tests): the sign-in and sign-up screens with no server and no stored sign-in;
    /// sign-up goes to the check-email screen on a fake success.</summary>
    public bool Preview { get; }

    public AppSession(bool preview = false)
    {
        Preview = preview;
        var env = Environment.GetEnvironmentVariable("NOTIVELO_SERVER")?.Trim().TrimEnd('/');
        ServerFixedByEnv = !string.IsNullOrEmpty(env);
        ServerUrl = ServerFixedByEnv ? env! : AppSettings.Staging ? Staging : Production;
        _core = NewCore(ServerUrl);
        if (!preview)
        {
            try { global::Windows.Networking.Connectivity.NetworkInformation.NetworkStatusChanged += _ => Post(OnNetworkChanged); } catch (Exception) { }
        }
    }

    public bool IsProduction => ServerUrl == Production;
    public string Host => Uri.TryCreate(ServerUrl, UriKind.Absolute, out var u) ? u.Authority : ServerUrl;

    /// <summary>One file per server in %LOCALAPPDATA%\Notivelo\Store (the core reads it offline and keeps queued edits). Without a usable folder: no store.</summary>
    private static N.Core MakeCore(string url)
    {
        try
        {
            var dir = Path.Combine(AppSettings.Folder, "Store");
            Directory.CreateDirectory(dir);
            var host = Uri.TryCreate(url, UriKind.Absolute, out var u) ? u.Authority.Replace(':', '-') : "server";
            return N.Core.WithStore(url, Path.Combine(dir, $"notivelo-{host}.sqlite"));
        }
        catch { return new N.Core(url); }
    }

    /// <summary>A core for <paramref name="url"/> that keeps every rotated refresh token in the Credential Locker the moment it rotates (<see cref="TokenKeeper"/>)
    /// and knows whether the device has a network path.</summary>
    private N.Core NewCore(string url)
    {
        var core = MakeCore(url);
        if (Preview) return core;
        var keeper = new TokenKeeper(this, url);
        try { core.SetTokenListener(keeper); keeper.Core = core; _listened = core; } catch (Exception) { }
        try { core.SetNetworkReachable(Reachable()); } catch (Exception) { }
        return core;
    }

    /// <summary>Hears every new refresh token (sign-in, restore, any refresh, also a live page's on its own thread) and writes it to the Credential Locker at once,
    /// so a token the server has rotated is never lost if the app is closed or killed before the next call. Runs on the refreshing thread: only the locker,
    /// never the core. Only for the session's current core (a core left behind by a sign-out or a server switch writes nothing). The core tells it before it uses
    /// the new session, one rotation at a time (under its refresh lock), so the write is synchronous and the newest token is written last. While it listens it is
    /// the only writer (<see cref="Store"/> leaves the locker alone), so a call's late catch-up can never put an older token back.</summary>
    private sealed class TokenKeeper : N.TokenListener
    {
        private readonly AppSession _session;
        private readonly string _server;
        public volatile N.Core? Core;
        public TokenKeeper(AppSession session, string server) { _session = session; _server = server; }

        public void OnTokenRotated(string refreshToken)
        {
            if (Core is not { } core || !ReferenceEquals(core, _session._core) || string.IsNullOrEmpty(refreshToken)) return;
            lock (_session._tokenLock)
            {
                CredentialStore.Write(_server, refreshToken);
                _session._savedToken = refreshToken;
            }
        }
    }

    private readonly object _tokenLock = new();

    /// <summary>The current core has a <see cref="TokenKeeper"/> listening (it writes every rotation itself).</summary>
    private volatile N.Core? _listened;
    private bool KeeperListens => _listened is { } c && ReferenceEquals(c, _core);

    /// <summary>Whether Windows reports a connection that may reach the internet (none or local-only: no). A captive portal counts as reachable (the core's short
    /// timeouts handle it).</summary>
    private static bool Reachable()
    {
        try
        {
            var profile = global::Windows.Networking.Connectivity.NetworkInformation.GetInternetConnectionProfile();
            var level = profile?.GetNetworkConnectivityLevel();
            return level is global::Windows.Networking.Connectivity.NetworkConnectivityLevel.InternetAccess
                or global::Windows.Networking.Connectivity.NetworkConnectivityLevel.ConstrainedInternetAccess;
        }
        catch (Exception) { return true; }
    }

    /// <summary>The device's network changed: tell the core (no path: one short try per request, page opens never wait on the server), and when it is back,
    /// check the session at once.</summary>
    private void OnNetworkChanged()
    {
        var reachable = Reachable();
        var core = _core;
        _ = Task.Run(() => { try { core.SetNetworkReachable(reachable); } catch (Exception) { } });
        if (reachable) RetryRestoreNow();
    }

    private void Raise() => Changed?.Invoke();

    // ---- sign-in ----------------------------------------------------------------------------------------------

    /// <summary>Resume the sign-in kept for this server, if any. Local first: when this device holds the signed-in user (or stored workspaces), the core takes the
    /// kept token and user without the network (<c>ResumeOffline</c>) and the shell opens from the store AT ONCE; the server checks the session in the background
    /// (<see cref="KeepTryingAsync"/>, <c>ResumeSession</c>). The "Signing in…" card shows only when nothing is stored. Only <c>ResumeOutcome.SignedOut</c> (the
    /// server rejected the refresh token) forgets the kept sign-in; offline, a timeout, a 5xx or a proxy's 403 keep it and try again.</summary>
    public async void Restore()
    {
        var token = CredentialStore.Read(ServerUrl);
        if (token is null) { await ImportFromTauriAsync(); return; }
        var core = _core;
        Error = null;
        int cached;
        try { cached = (await Task.Run(() => core.CachedWorkspaces()))?.Length ?? 0; } catch { cached = 0; }
        if (core != _core) return;
        if (OfflineStart.OpenFromStore(cached, OfflineStart.Decode(AppSettings.LastUser(ServerUrl))) is { } user)
        {
            try { await Task.Run(() => core.ResumeOffline(token, user)); } catch (Exception) { }
            if (core != _core) return;
            _savedToken = token;
            User = user; CanRetryRestore = false; Unconfirmed = true;
            Phase = SessionPhase.SignedIn;
            Source = new CoreNotesSource(this, user);
            Raise();
            Source.Start();
            _ = KeepTryingAsync(core);
            return;
        }
        Phase = SessionPhase.Restoring; Raise();
        var outcome = await Task.Run(() => core.ResumeSession(token));
        if (core != _core) return;
        switch (outcome)
        {
            case N.ResumeOutcome.Restored r:
                DidSignIn(r.SignedIn.User, core.RefreshToken() ?? r.SignedIn.RefreshToken);
                break;
            case N.ResumeOutcome.SignedOut:
                Phase = SessionPhase.SignedOut;
                CredentialStore.Delete(ServerUrl); AppSettings.ClearLastUser(ServerUrl); CanRetryRestore = false; Error = "You were signed out. Sign in again.";
                Raise();
                break;
            default:
                Phase = SessionPhase.SignedOut; CanRetryRestore = true; Error = OfflineStart.ResumeProblem(outcome);
                Raise();
                break;
        }
    }

    /// <summary>No native token: on a first launch, take over the old Tauri app's sign-in on this PC (<see cref="SignInImport"/>): the server forks it into a new
    /// sign-in (the token listener keeps the new token), and the Tauri app's own stays in Credential Manager and keeps working. Rejected: the normal sign-in, never
    /// asked again. No network, 429 or anything else: the normal sign-in, and another try on the next launch.</summary>
    private async Task ImportFromTauriAsync()
    {
        var core = _core;
        var server = ServerUrl;
        if (SignInImport.ShouldTry(Preview, Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"), false, AppSettings.ImportSettled(server)))
        {
            Phase = SessionPhase.Restoring; Error = null; Raise();
            var (result, signedIn) = await Task.Run(() => SignInImport.Run(core, server));
            if (core != _core) return;
            if (result == ImportResult.Rejected) AppSettings.SettleImport(server);
            if (result == ImportResult.Imported && signedIn is not null)
            {
                AppSettings.ImportHintPending = true;
                DidSignIn(signedIn.User, core.RefreshToken() ?? signedIn.RefreshToken);
                return;
            }
        }
        Phase = SessionPhase.SignedOut; CanRetryRestore = false; Raise();
    }

    private TaskCompletionSource _wake = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Check the session now (the network came back, the window came to the front, "Sync now"): wakes <see cref="KeepTryingAsync"/> from its wait.</summary>
    public void RetryRestoreNow() { if (Unconfirmed) _wake.TrySetResult(); }

    /// <summary>Opened from the store: check the kept sign-in with the server (<c>ResumeSession</c>, which never throws and uses the newest token the core holds)
    /// until it is restored (the shell goes live) or rejected (<c>SignedOut</c>: back to the sign-in screen). Offline or any other answer: wait (5 s up to a minute,
    /// or until <see cref="RetryRestoreNow"/>) and try again. Runs beside the call queue, so stored pages open while a slow network stalls it.</summary>
    private async Task KeepTryingAsync(N.Core core)
    {
        for (var tries = 0; ; tries++)
        {
            var token = core.RefreshToken() ?? CredentialStore.Read(ServerUrl);
            if (token is null) { EndSession(null); return; }
            _wake = new(TaskCreationOptions.RunContinuationsAsynchronously);
            var outcome = await Task.Run(() => core.ResumeSession(token));
            if (core != _core || Phase != SessionPhase.SignedIn || !Unconfirmed) return;
            if (outcome is N.ResumeOutcome.Restored r)
            {
                Unconfirmed = false;
                DidSignIn(r.SignedIn.User, core.RefreshToken() ?? r.SignedIn.RefreshToken);
                if (Source is not null && r.SignedIn.User.EmailVerified)
                {
                    Source.GoLive();
                    _ = PushRegistration.RegisterAsync(this);
                }
                return;
            }
            if (OfflineStart.GiveUp(outcome is N.ResumeOutcome.SignedOut)) { CredentialStore.Delete(ServerUrl); AppSettings.ClearLastUser(ServerUrl); EndSession("You were signed out. Sign in again."); return; }
            await Task.WhenAny(Task.Delay(OfflineStart.RetryDelay(tries)), _wake.Task);
            if (core != _core || Phase != SessionPhase.SignedIn || !Unconfirmed) return;
        }
    }

    /// <summary>Signed in but the address is not confirmed yet: the "Check your email" screen stands in for the app (the server refuses everything else with 403 email_unverified).</summary>
    public bool NeedsEmailCheck => Phase == SessionPhase.SignedIn && User is { EmailVerified: false };

    public void ClearError() { if (Error is null) return; Error = null; Raise(); }

    /// <summary>Create an account (core <c>register</c>) and sign in to it; the server then wants the address confirmed (<see cref="NeedsEmailCheck"/>).</summary>
    public async void Register(string name, string email, string password)
    {
        name = name.Trim(); email = email.Trim();
        if (PeopleRules.SignUpProblem(name, email, password) is { } problem) { Error = problem; Raise(); return; }
        Busy = true; Error = null; Raise();
        if (Preview)
        {
            await Task.Delay(150);
            Busy = false;
            User = new N.User("preview", email, name, "#6366f1", false);
            Phase = SessionPhase.SignedIn; Raise();
            return;
        }
        var core = _core;
        try
        {
            // From an emailed invite link: its proof goes with the sign-up, and for the invited address the account starts confirmed and has joined.
            var invite = AppSettings.PendingInvite;
            var link = invite is { Proof: { } proof } ? new N.InviteLink(invite.Token, proof) : null;
            var (signedIn, latest) = await RunAsync(core, c => (c.RegisterInvited(name, email, password, link), c.RefreshToken()));
            if (core != _core) return;
            Busy = false;
            if (invite is { Proof: not null } && AppSettings.PendingInvite?.Token == invite.Token) AppSettings.PendingInvite = invite with { Proof = null };   // used (or not for this address)
            DidSignIn(signedIn.User, latest ?? signedIn.RefreshToken);
        }
        catch (Exception e)
        {
            if (core != _core) return;
            Busy = false; Error = ErrorText.Message(e); Raise();
        }
    }

    /// <summary>"I've verified, continue": ask the server again (the kept sign-in carries the user as it is now). Calls <paramref name="done"/> on the UI thread with a
    /// sentence to show, or null when the address is confirmed (the app follows).</summary>
    /// <summary>"Resend email": a new confirmation link (the older one stops working). Calls <paramref name="done"/> on the UI thread; the server allows one a minute and five an hour,
    /// and a 429 starts the same wait as a send. When the address was confirmed meanwhile it asks again, so the app takes over.</summary>
    public async void ResendVerification(Action<Notivelo.Windows.Text.ResendOutcome> done)
    {
        var email = User?.Email ?? "";
        if (Preview) { await Task.Delay(150); done(new(Info: Notivelo.Windows.Text.L10n.CheckEmailResent(email), Cooldown: Notivelo.Windows.Text.ResendRules.CooldownSeconds)); return; }
        var core = _core;
        try
        {
            var already = await RunAsync(core, c => c.ResendVerification());
            if (core != _core) return;
            if (already) { RecheckEmail(message => done(new(Info: message, Verified: message is null))); return; }
            done(new(Info: Notivelo.Windows.Text.L10n.CheckEmailResent(email), Cooldown: Notivelo.Windows.Text.ResendRules.CooldownSeconds));
        }
        catch (Exception e)
        {
            if (core != _core) return;
            var status = e is N.CoreException.Server s ? (int?)s.status : null;
            done(new(Error: e is N.CoreException.Server { message: { Length: > 0 } m } ? m : ErrorText.Message(e), Cooldown: Notivelo.Windows.Text.ResendRules.CooldownAfterError(status)));
        }
    }

    /// <summary>Confirm with the 6-digit code from the email (core <c>VerifyEmailCode</c>), then ask again so the app takes over. Calls <paramref name="done"/> on the UI
    /// thread with a sentence to show (null: confirmed) and whether the code field should be emptied (too many tries, or expired: a new email brings a new code).</summary>
    public async void VerifyCode(string code, Action<string?, bool> done)
    {
        if (Preview) { await Task.Delay(150); done(null, false); return; }
        var core = _core;
        try
        {
            await RunAsync(core, c => { c.VerifyEmailCode(code); return true; });
            if (core != _core) return;
            RecheckEmail(message => done(message, false));
        }
        catch (Exception e)
        {
            if (core != _core) return;
            var server = e as N.CoreException.Server;
            done(server is { message: { Length: > 0 } m } ? m : ErrorText.Message(e), Notivelo.Windows.Text.InviteRules.ClearsCode(server?.code));
        }
    }

    // ---- invite links -----------------------------------------------------------------------------------------

    /// <summary>The invite link waiting to finish (kept across restarts): sign-up opens pre-filled with its address, the check-email screen confirms with its proof,
    /// and the shell opens its workspace once joined.</summary>
    public Notivelo.Windows.Text.PendingInvite? Invite => AppSettings.PendingInvite;

    /// <summary>The check-email screen is confirming with the emailed invite link's proof (POST /auth/verify-invite).</summary>
    public bool JoiningByInvite { get; private set; }

    /// <summary>Raised (UI thread) when the kept invite is ready for the shell: looked up, or confirmed and joined.</summary>
    public event Action? InviteReady;

    /// <summary>An invite link came in (a protocol or app-link activation, a second launch): keep the whole link's token and proof (the <c>#e=</c> part), look it up for
    /// its workspace and address (the lookup needs no sign-in), and, signed in but unconfirmed, confirm with the proof.</summary>
    public async void TakeInviteLink(string link)
    {
        N.InviteLink? parsed;
        try { parsed = N.NvCore.ParseInviteLink(link); } catch (Exception) { parsed = null; }
        if (parsed is null) return;
        var p = Notivelo.Windows.Text.InviteRules.Merge(AppSettings.PendingInvite, parsed.Token, parsed.Proof);
        AppSettings.PendingInvite = p;
        Raise();
        if (Phase == SessionPhase.SignedIn && User is { EmailVerified: false }) TryInviteProof();
        await InviteStatusAsync(p.Token);
        if (Phase == SessionPhase.SignedIn && User is { EmailVerified: true }) InviteReady?.Invoke();
    }

    /// <summary>Look the kept invite up (GET /invites/:token, public): fills in its workspace (workspace invites only) and address. Null when found; else the HTTP
    /// status (404: used, so "already joined"), or -1 without an answer.</summary>
    public async Task<int?> InviteStatusAsync(string token)
    {
        if (Preview) return -1;
        var core = _core;
        try
        {
            var i = await RunAsync(core, c => c.InviteInfo(token));
            if (AppSettings.PendingInvite is { } p && p.Token == token)
            {
                AppSettings.PendingInvite = p with { WorkspaceId = i.Page is null ? i.WorkspaceId : p.WorkspaceId, Email = i.Email };
                Raise();
            }
            return null;
        }
        catch (N.CoreException.Server e) { return e.status; }
        catch (Exception) { return -1; }
    }

    /// <summary>The kept invite has done its work (opened, joined, or no longer valid).</summary>
    public void ClearInvite() { if (AppSettings.PendingInvite is not null) AppSettings.PendingInvite = null; }

    private string? _proofTried;

    /// <summary>Signed in, unconfirmed, holding the emailed invite link's proof: POST /auth/verify-invite confirms the address and joins in one step (once per link).
    /// Refused (not this address, used, expired): the proof is dropped and the code and link in the confirmation email still work. No answer: tried again next time.</summary>
    private async void TryInviteProof()
    {
        if (Preview || Phase != SessionPhase.SignedIn || User is not { EmailVerified: false } || AppSettings.PendingInvite is not { Proof: { } proof } p) return;
        var key = p.Token + " " + proof;
        if (_proofTried == key) return;
        _proofTried = key;
        JoiningByInvite = true; Raise();
        var core = _core;
        try
        {
            var ws = await RunAsync(core, c => c.VerifyInvite(p.Token, proof));
            if (core != _core) return;
            AppSettings.PendingInvite = p with { Proof = null, WorkspaceId = ws ?? p.WorkspaceId };
            RecheckEmail(_ => { JoiningByInvite = false; Raise(); });
        }
        catch (N.CoreException.Server)
        {
            if (core != _core) return;
            if (AppSettings.PendingInvite?.Token == p.Token) AppSettings.PendingInvite = p with { Proof = null };
            JoiningByInvite = false; Raise();
        }
        catch (Exception)
        {
            if (core != _core) return;
            _proofTried = null; JoiningByInvite = false; Raise();
        }
    }

    public async void RecheckEmail(Action<string?> done)
    {
        const string NotYet = "Not confirmed yet. Open the link in the email we sent, then try again.";
        if (Preview) { await Task.Delay(150); done(NotYet); return; }
        var token = _savedToken ?? CredentialStore.Read(ServerUrl);
        if (token is null) { done("Sign in again."); return; }
        var core = _core;
        try
        {
            var (signedIn, latest) = await RunAsync(core, c => (c.RestoreSession(token), c.RefreshToken()));
            if (core != _core) return;
            DidSignIn(signedIn.User, latest ?? signedIn.RefreshToken);
            done(signedIn.User.EmailVerified ? null : NotYet);
        }
        catch (Exception e)
        {
            if (core != _core) return;
            done(ErrorText.Message(e));
        }
    }

    public async void SignIn(string email, string password)
    {
        if (Preview) { Error = "Sign-in is not available in this preview."; Raise(); return; }
        email = email.Trim();
        if (email.Length == 0 || password.Length == 0) { Error = "Enter your email and password."; Raise(); return; }
        Busy = true; Error = null; Raise();
        var core = _core;
        try
        {
            var (signedIn, latest) = await RunAsync(core, c => (c.SignIn(email, password), c.RefreshToken()));
            if (core != _core) return;
            Busy = false;
            DidSignIn(signedIn.User, latest ?? signedIn.RefreshToken);
        }
        catch (Exception e)
        {
            if (core != _core) return;
            Busy = false; Error = ErrorText.Message(e, signingIn: true); Raise();
        }
    }

    /// <summary>Before <see cref="SignOut"/>: send what is waiting (a few seconds at most) and answer what is still unsent; null when the session ended meanwhile.
    /// The open page stays open meanwhile: it sends its own edits, and the core waits for it.</summary>
    public async Task<Unsent?> PrepareSignOut()
    {
        if (Preview) return new Unsent(0);
        var core = _core;
        var left = await Task.Run(() =>
        {
            var p = core.PrepareSignOut(SignOutFlow.SyncMs);
            return new Unsent((int)p.Total, p.UnkeptPages.Any());
        });
        return core == _core ? left : null;
    }

    /// <summary>Sign out now, without asking. The core keeps changes the server doesn't have for this account and sends them when it signs in again.</summary>
    public void SignOut()
    {
        var core = _core;
        if (!Preview) { _ = Task.Run(() => { PushRegistration.Unregister(core); try { core.SignOut(); } catch { } }); CredentialStore.Delete(ServerUrl); AppSettings.ClearLastUser(ServerUrl); }
        EndSession(null);
    }

    /// <summary>The hidden staging switch (not offered when NOTIVELO_SERVER sets the server).</summary>
    public void ToggleStaging()
    {
        if (Phase == SessionPhase.SignedIn || ServerFixedByEnv) return;
        var staging = IsProduction;
        AppSettings.Staging = staging;
        ServerUrl = staging ? Staging : Production;
        _core = NewCore(ServerUrl);
        Error = null;
        Restore();
        Raise();
    }

    private void DidSignIn(N.User user, string token)
    {
        Store(token);
        if (!Preview) AppSettings.SettleImport(ServerUrl);   // signed in here: never import the Tauri sign-in over it later (after a sign-out, say)
        if (!Preview) AppSettings.SetLastUser(ServerUrl, OfflineStart.Encode(user));
        User = user; Error = null; CanRetryRestore = false; Unconfirmed = false;
        Phase = SessionPhase.SignedIn;
        Source?.ConfirmUser(user);
        if (!user.EmailVerified) { Source?.Dispose(); Source = null; Raise(); TryInviteProof(); return; }   // the check-email screen; no data calls until confirmed
        if (Source is not null) { Raise(); return; }
        Source = new CoreNotesSource(this, user);
        Raise();
        Source.Start();
        _ = PushRegistration.RegisterAsync(this);   // WNS channel, every launch (no-op without the Entra object id)
    }

    private void EndSession(string? message)
    {
        Source?.Dispose();
        Source = null; User = null; _savedToken = null; Busy = false; CanRetryRestore = false; Unconfirmed = false;
        _core = NewCore(ServerUrl);
        Error = message; Phase = SessionPhase.SignedOut;
        Raise();
    }

    /// <summary>Keep a refresh token the core handed back outside a plain call (a password change makes the old one useless).</summary>
    public void KeepToken(string token) => Store(token);

    /// <summary>Catch-up for a core without a <see cref="TokenKeeper"/>: with one listening, it has written every rotation already (newest last), and a token
    /// read after a call may be older than one a live page rotated meanwhile.</summary>
    private void Store(string? token)
    {
        if (token is null || KeeperListens) return;
        lock (_tokenLock)
        {
            if (token == _savedToken) return;
            CredentialStore.Write(ServerUrl, token);
            _savedToken = token;
        }
    }

    // ---- core calls -------------------------------------------------------------------------------------------

    internal N.Core Core => _core;

    private async Task<T> RunAsync<T>(N.Core core, Func<N.Core, T> work)
    {
        await _gate.WaitAsync();
        try { return await Task.Run(() => work(core)); }
        finally { _gate.Release(); }
    }

    /// <summary>Run <paramref name="work"/> on the pool, one call at a time, and continue on the UI thread. A call that finds the
    /// session gone ends it here (back to the sign-in screen).</summary>
    public async Task<T> CallAsync<T>(Func<N.Core, T> work)
    {
        var core = _core;
        if (Phase != SessionPhase.SignedIn) throw new OperationCanceledException();
        try
        {
            var (result, latest) = await RunAsync(core, c => { var r = work(c); return (r, c.RefreshToken()); });
            if (core != _core || Phase != SessionPhase.SignedIn) throw new OperationCanceledException();
            Store(latest);
            return result;
        }
        catch (N.CoreException.SignedOut e)
        {
            // opened from the stored data and not signed in yet: the server saying so means nothing; the background restore decides
            if (core == _core && Phase == SessionPhase.SignedIn && !Unconfirmed)
            {
                CredentialStore.Delete(ServerUrl); AppSettings.ClearLastUser(ServerUrl);
                EndSession(ErrorText.Message(e));
            }
            throw;
        }
    }

    /// <summary>A local-first call that never waits on the network (opening a live page: it connects by itself on its own thread): on the pool beside the call
    /// queue, so a sync or a slow request on a bad network never holds it up. The core is safe to call from several threads.</summary>
    public async Task<T> CallBesideAsync<T>(Func<N.Core, T> work)
    {
        var core = _core;
        if (Phase != SessionPhase.SignedIn) throw new OperationCanceledException();
        var result = await Task.Run(() => work(core));
        if (core != _core || Phase != SessionPhase.SignedIn) throw new OperationCanceledException();
        return result;
    }

    internal void Post(Action a) { if (!_ui.TryEnqueue(() => a())) { } }
}
