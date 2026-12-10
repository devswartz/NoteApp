using System.Text;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Org.BouncyCastle.Crypto.Digests;
using Org.BouncyCastle.Crypto.Generators;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left18RulesTests
{
    // ---- a test keypair and minisign files made the way minisign / Tauri make them ----

    private sealed record Key(Ed25519PrivateKeyParameters Secret, string PublicText, string PublicBase64);

    private static byte[] Sign(Ed25519PrivateKeyParameters sk, byte[] message)
    {
        var s = new Ed25519Signer();
        s.Init(true, sk);
        s.BlockUpdate(message, 0, message.Length);
        return s.GenerateSignature();
    }

    private static readonly byte[] KeyId = { 1, 2, 3, 4, 5, 6, 7, 8 };

    private static Key NewKey(byte[]? id = null)
    {
        var g = new Ed25519KeyPairGenerator();
        g.Init(new Ed25519KeyGenerationParameters(new SecureRandom()));
        var pair = g.GenerateKeyPair();
        var sk = (Ed25519PrivateKeyParameters)pair.Private;
        var pk = ((Ed25519PublicKeyParameters)pair.Public).GetEncoded();
        var blob = new byte[] { (byte)'E', (byte)'d' }.Concat(id ?? KeyId).Concat(pk).ToArray();
        var text = "untrusted comment: minisign public key: TEST\n" + Convert.ToBase64String(blob) + "\n";
        return new Key(sk, text, Convert.ToBase64String(Encoding.UTF8.GetBytes(text)));
    }

    /// <summary>A .sig file as base64 of its text (latest.json's form). <paramref name="prehashed"/> is minisign's "ED".</summary>
    private static string SigFile(Key k, byte[] data, bool prehashed, string comment = "timestamp:1 file:Notivelo-setup.exe", byte[]? id = null)
    {
        var message = data;
        if (prehashed)
        {
            var h = new Blake2bDigest(512);
            h.BlockUpdate(data, 0, data.Length);
            message = new byte[64];
            h.DoFinal(message, 0);
        }
        var raw = Sign(k.Secret, message);
        var blob = new byte[] { (byte)'E', (byte)(prehashed ? 'D' : 'd') }.Concat(id ?? KeyId).Concat(raw).ToArray();
        var global = Sign(k.Secret, raw.Concat(Encoding.UTF8.GetBytes(comment)).ToArray());
        var text = "untrusted comment: signature from tauri secret key\n" + Convert.ToBase64String(blob) + "\ntrusted comment: " + comment + "\n" + Convert.ToBase64String(global) + "\n";
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(text));
    }

    private static readonly byte[] Payload = Encoding.UTF8.GetBytes("pretend installer bytes");

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_good_signature_verifies_in_both_minisign_forms(bool prehashed)
    {
        var k = NewKey();
        var sig = SigFile(k, Payload, prehashed);
        Assert.True(UpdateRules.Verify(Payload, sig, k.PublicBase64));
        Assert.True(UpdateRules.Verify(Payload, sig, k.PublicText));   // the .pub text works as well as its base64
    }

    [Fact]
    public void A_changed_file_a_foreign_key_or_a_swapped_comment_fails()
    {
        var k = NewKey();
        var sig = SigFile(k, Payload, true);
        Assert.False(UpdateRules.Verify(Encoding.UTF8.GetBytes("pretend installer bytez"), sig, k.PublicBase64));
        var other = NewKey();   // same key id, other key
        Assert.False(UpdateRules.Verify(Payload, sig, other.PublicBase64));
        var otherId = NewKey(new byte[] { 9, 9, 9, 9, 9, 9, 9, 9 });
        Assert.False(UpdateRules.Verify(Payload, sig, otherId.PublicBase64));
        var text = Encoding.UTF8.GetString(Convert.FromBase64String(sig)).Replace("Notivelo-setup.exe", "Evil-setup.exe");
        Assert.False(UpdateRules.Verify(Payload, Convert.ToBase64String(Encoding.UTF8.GetBytes(text)), k.PublicBase64));
    }

    [Fact]
    public void Garbage_never_verifies_and_never_throws()
    {
        var k = NewKey();
        Assert.False(UpdateRules.Verify(Payload, "", k.PublicBase64));
        Assert.False(UpdateRules.Verify(Payload, "!!!not base64", k.PublicBase64));
        Assert.False(UpdateRules.Verify(Payload, SigFile(k, Payload, false), ""));
        Assert.False(UpdateRules.Verify(Payload, Convert.ToBase64String(Encoding.UTF8.GetBytes("untrusted comment: x\nAAAA\n")), k.PublicBase64));
    }

    [Fact]
    public void The_embedded_public_key_is_a_wellformed_minisign_key()
    {
        var text = Encoding.UTF8.GetString(Convert.FromBase64String(UpdateRules.PublicKey)).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var blob = Convert.FromBase64String(text[1]);
        Assert.Equal(42, blob.Length);
        Assert.Equal("Ed", Encoding.ASCII.GetString(blob, 0, 2));
    }

    [Fact]
    public void An_old_signed_installer_cannot_pass_as_a_new_version()
    {
        var k = NewKey();
        var sig = SigFile(k, Payload, true, "timestamp:1 file:Notivelo_1.2.0_x64-setup.exe");
        var lie = new UpdateOffer("9.0.0", "https://x.test/a.exe", sig, InstallerKind.Exe, null);
        Assert.False(UpdateRules.VerifyOffer(Payload, lie, k.PublicBase64, "1.5.0"));
        var honest = new UpdateOffer("1.6.0", "https://x.test/a.exe", SigFile(k, Payload, true, "timestamp:1 file:Notivelo_1.6.0_x64-setup.exe"), InstallerKind.Exe, null);
        Assert.True(UpdateRules.VerifyOffer(Payload, honest, k.PublicBase64, "1.5.0"));
        Assert.False(UpdateRules.VerifyOffer(Payload, honest, k.PublicBase64, "1.6.0"));   // not newer than what runs
    }

    // ---- versions ----

    [Theory]
    [InlineData("1.5.12", "1.5.11", 1)]
    [InlineData("1.5.2", "1.5.12", -1)]
    [InlineData("v1.6.0", "1.6.0", 0)]
    [InlineData("1.6.0.0", "1.6.0", 0)]
    [InlineData("2.0.0", "1.99.271", 1)]
    [InlineData("1.2.3-beta.1", "1.2.3", -1)]
    [InlineData("1.2.3-beta.2", "1.2.3-beta.10", -1)]
    [InlineData("1.2.3+build5", "1.2.3", 0)]
    [InlineData("", "0.0.0", 0)]
    public void Versions_compare_as_semver(string a, string b, int sign) => Assert.Equal(sign, Math.Sign(UpdateRules.Compare(a, b)));

    [Fact]
    public void Dev_and_unset_versions_never_prompt()
    {
        Assert.True(UpdateRules.IsDevVersion("0.0.1"));
        Assert.True(UpdateRules.IsDevVersion("0.0.1.0"));
        Assert.True(UpdateRules.IsDevVersion("1.0.0"));
        Assert.False(UpdateRules.IsDevVersion("1.99.271"));
        Assert.False(UpdateRules.IsDevVersion("1.0.1"));
    }

    // ---- the feed ----

    private const string Feed = """
    {"version":"1.6.0","notes":"See x","pub_date":"2026-12-01T00:00:00Z","platforms":{
      "darwin-aarch64":{"signature":"AAA","url":"https://github.com/o/r/releases/download/v1.6.0/N.app.tar.gz"},
      "windows-x86_64":{"signature":"BBB","url":"https://github.com/o/r/releases/download/v1.6.0/Notivelo_1.6.0_x64-setup.exe"}}}
    """;

    [Fact]
    public void The_tauri_windows_entry_alone_is_not_offered_to_the_native_app()
    {
        Assert.Null(UpdateRules.Pick(Feed, "x86_64", "1.5.0"));
    }

    [Fact]
    public void A_native_entry_is_offered_when_newer()
    {
        var feed = Feed.Replace("\"windows-x86_64\":{", "\"windows-native-x86_64\":{");
        var o = UpdateRules.Pick(feed, "x86_64", "1.5.0");
        Assert.NotNull(o);
        Assert.Equal("1.6.0", o!.Version);
        Assert.Equal("BBB", o.Signature);
        Assert.Equal(InstallerKind.Exe, o.Kind);
        Assert.Null(UpdateRules.Pick(feed, "x86_64", "1.6.0"));
        Assert.Null(UpdateRules.Pick(feed, "x86_64", "1.7.0"));
        Assert.Null(UpdateRules.Pick(feed, "aarch64", "1.5.0"));
    }

    [Fact]
    public void A_plain_key_counts_when_it_says_it_is_native()
    {
        var feed = Feed.Replace("\"signature\":\"BBB\"", "\"app\":\"native\",\"signature\":\"BBB\"");
        Assert.NotNull(UpdateRules.Pick(feed, "x86_64", "1.5.0"));
    }

    [Fact]
    public void Bad_feeds_and_bad_urls_offer_nothing()
    {
        Assert.Null(UpdateRules.Pick("", "x86_64", "1.0.1"));
        Assert.Null(UpdateRules.Pick("[]", "x86_64", "1.0.1"));
        Assert.Null(UpdateRules.Pick("{\"version\":\"9.0.0\"}", "x86_64", "1.0.1"));
        foreach (var url in new[] { "http://x.test/a.exe", "https://x.test/a.zip", "file:///c:/a.exe", "https://u:p@x.test/a.exe", "not a url" })
        {
            var feed = "{\"version\":\"9.0.0\",\"platforms\":{\"windows-native-x86_64\":{\"signature\":\"S\",\"url\":\"" + url + "\"}}}";
            Assert.Null(UpdateRules.Pick(feed, "x86_64", "1.0.1"));
        }
    }

    [Fact]
    public void Installer_kinds_commands_and_file_names()
    {
        Assert.Equal(InstallerKind.Msi, UpdateRules.KindOf("https://x.test/Notivelo.MSI"));
        Assert.Equal(InstallerKind.Msix, UpdateRules.KindOf("https://x.test/Notivelo.msixbundle"));
        Assert.Equal("Notivelo-1.6.0.exe", UpdateRules.FileName("1.6.0", InstallerKind.Exe));
        Assert.Equal("Notivelo-1.6.0..-evil.msi", UpdateRules.FileName("1.6.0/..\\-evil", InstallerKind.Msi));
        Assert.Equal(("C:\\t\\a.exe", "/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /RELAUNCH", false), UpdateRules.InstallCommand("C:\\t\\a.exe", InstallerKind.Exe));
        Assert.EndsWith("msiexec.exe", UpdateRules.InstallCommand("C:\\t\\a.msi", InstallerKind.Msi).File);
        Assert.True(UpdateRules.InstallCommand("C:\\t\\a.msix", InstallerKind.Msix).Shell);
        Assert.Equal("aarch64", UpdateRules.Arch(System.Runtime.InteropServices.Architecture.Arm64));
        Assert.Equal("x86_64", UpdateRules.Arch(System.Runtime.InteropServices.Architecture.X64));
    }
}

public class Left18LinkTests
{
    [Theory]
    [InlineData("notivelo://page/p1", true)]
    [InlineData("https://app.notiveloapp.com/w/ws1/p/p3", true)]
    [InlineData("https://STAGING.notiveloapp.com/w/ws1/tasks/today?task=t9", true)]
    [InlineData("https://app.notiveloapp.com/invite/tok1#e=0123456789abcdef0123456789abcdef", true)]
    [InlineData("https://app.notiveloapp.com/privacy", false)]
    [InlineData("https://evil.example/w/ws1/p/p3", false)]
    [InlineData("http://app.notiveloapp.com/w/ws1/p/p3", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Only_our_hosts_and_paths_are_links_into_the_app(string? link, bool ours) => Assert.Equal(ours, Notivelo.Windows.Text.AppLinkRules.IsOurs(link));

    [Fact]
    public void An_app_link_parses_to_the_page_it_names()
    {
        var l = Notivelo.Windows.Text.Left12Rules.ParseLink("https://app.notiveloapp.com/w/ws1/p/p3");
        Assert.Equal("ws1", l!.WorkspaceId);
        Assert.Equal(Notivelo.Windows.Text.DeepLinkKind.Page, l.Kind);
        Assert.Equal("p3", l.Id);
    }
}

public class Left18PushTests
{
    [Fact]
    public void A_snooze_button_reads_its_token_and_option()
    {
        var t = PushRules.Parse("action=snooze&option=1h&snoozeToken=abc%2Fdef");
        Assert.Equal(PushToastKind.Snooze, t!.Kind);
        Assert.Equal("abc/def", t.SnoozeToken);
        Assert.Equal("1h", t.Option);
        foreach (var o in new[] { "10m", "1h", "tomorrow" }) Assert.NotNull(PushRules.Parse("action=snooze&option=" + o + "&snoozeToken=t"));
    }

    [Theory]
    [InlineData("action=snooze&option=2h&snoozeToken=t")]
    [InlineData("action=snooze&option=10m")]
    [InlineData("action=open")]
    [InlineData("action=open&task=t1&token=x")]   // the app's own local toasts
    [InlineData("")]
    [InlineData(null)]
    public void Anything_else_is_not_a_push_toast(string? args) => Assert.Null(PushRules.Parse(args));

    [Fact]
    public void An_open_toast_carries_a_path_and_or_a_task()
    {
        var t = PushRules.Parse("action=open&url=%2Fw%2Fws1%2Ftasks%2Ftoday%3Ftask%3Dt9&taskId=t9");
        Assert.Equal(PushToastKind.Open, t!.Kind);
        Assert.Equal("/w/ws1/tasks/today?task=t9", t.Url);
        Assert.Equal("t9", t.TaskId);
        Assert.Equal("https://app.notiveloapp.com/w/ws1/p/p3", PushRules.LinkOf("/w/ws1/p/p3"));
        Assert.Null(PushRules.LinkOf("//evil.example/x"));
        Assert.Null(PushRules.LinkOf("https://evil.example/x"));
        Assert.Null(PushRules.LinkOf(null));
    }

    [Theory]
    [InlineData("https://db5p.notify.windows.com/?token=abc", true)]
    [InlineData("https://notify.windows.com/x", false)]
    [InlineData("http://db5p.notify.windows.com/x", false)]
    [InlineData("https://db5p.notify.windows.com:8443/x", false)]
    [InlineData("https://u:p@db5p.notify.windows.com/x", false)]
    [InlineData("https://evil.example/db5p.notify.windows.com", false)]
    [InlineData(null, false)]
    public void Only_a_wns_channel_uri_is_sent(string? uri, bool ok) => Assert.Equal(ok, PushRules.IsChannelUri(uri));

    [Fact]
    public void An_empty_or_bad_object_id_means_push_is_off()
    {
        Assert.Null(PushRules.ObjectId(""));
        Assert.Null(PushRules.ObjectId(null));
        Assert.Null(PushRules.ObjectId("not a guid"));
        Assert.Null(PushRules.ObjectId("00000000-0000-0000-0000-000000000000"));
        Assert.NotNull(PushRules.ObjectId(" 3f2504e0-4f89-11d3-9a0c-0305e82c3301 "));
    }

    [Theory]
    [InlineData("https://app.notiveloapp.com/invite/tok1#e=0123456789abcdef0123456789abcdef", true)]
    [InlineData("https://staging.notiveloapp.com/invite/tok1", true)]
    [InlineData("notivelo://invite/tok1", true)]
    [InlineData("https://app.notiveloapp.com/invite/", false)]
    [InlineData("https://evil.example/invite/tok1", false)]
    [InlineData("notivelo://page/p1", false)]
    [InlineData("https://app.notiveloapp.com/w/ws1", false)]
    public void Invite_links_are_told_apart(string link, bool invite) => Assert.Equal(invite, Notivelo.Windows.Text.AppLinkRules.IsInvite(link));

    [Fact]
    public void A_kept_invite_opens_a_joined_workspace_and_otherwise_is_looked_up()
    {
        var ids = new[] { "w1", "w2" };
        Assert.Equal(InviteStep.None, InviteRules.OnShell(null, ids));
        Assert.Equal(InviteStep.OpenWorkspace, InviteRules.OnShell(new PendingInvite("t", null, "w2", "a@b.c"), ids));
        Assert.Equal(InviteStep.LookUp, InviteRules.OnShell(new PendingInvite("t", null, "w9", "a@b.c"), ids));
        Assert.Equal(InviteStep.LookUp, InviteRules.OnShell(new PendingInvite("t", null, null, null), ids));
        // a used invite (404) after confirming: already joined
        Assert.Equal(InviteStep.OpenWorkspace, InviteRules.AfterLookUp("w1", 404, ids));
        Assert.Equal(InviteStep.Drop, InviteRules.AfterLookUp("w9", 404, ids));
        Assert.Equal(InviteStep.Drop, InviteRules.AfterLookUp(null, 404, ids));
        Assert.Equal(InviteStep.Join, InviteRules.AfterLookUp("w9", null, ids));
        Assert.Equal(InviteStep.Join, InviteRules.AfterLookUp("w9", -1, ids));
    }

    [Fact]
    public void The_same_invite_again_keeps_its_proof_and_what_was_looked_up()
    {
        var kept = new PendingInvite("t", "p", "w1", "a@b.c");
        Assert.Equal(kept, InviteRules.Merge(kept, "t", null));
        Assert.Equal(kept with { Proof = "q" }, InviteRules.Merge(kept, "t", "q"));
        Assert.Equal(new PendingInvite("u", null, null, null), InviteRules.Merge(kept, "u", null));
    }

    [Fact]
    public void The_code_field_keeps_six_digits()
    {
        Assert.Equal("123456", InviteRules.CodeDigits(" 123 456 789"));
        Assert.Equal("", InviteRules.CodeDigits(null));
        Assert.True(InviteRules.CodeReady("012345"));
        Assert.False(InviteRules.CodeReady("12345"));
        Assert.True(InviteRules.ClearsCode("code_too_many"));
        Assert.True(InviteRules.ClearsCode("code_expired"));
        Assert.False(InviteRules.ClearsCode("code_wrong"));
        Assert.False(InviteRules.ClearsCode(null));
    }
}
