// Linux core spike (S4): loads libnv_core.so through the generated uniffi bindings and exercises the core.
// Steps print PASS/FAIL lines; the exit code is the number of failed steps.
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using Notivelo.Native;

var failed = 0;
void Step(string name, Func<string?> body)
{
    try { Console.WriteLine($"PASS {name}{(body() is { } d ? " :: " + d : "")}"); }
    catch (Exception e) { failed++; Console.WriteLine($"FAIL {name} :: {e.GetType().Name}: {e.Message}"); }
}

Console.WriteLine($"os={RuntimeInformation.OSDescription} arch={RuntimeInformation.OSArchitecture} rid={RuntimeInformation.RuntimeIdentifier} dotnet={Environment.Version}");

// 1. DllImport name resolution: the bindings import "nv_core"; on Linux the runtime probes libnv_core.so (next to the app, or via LD_LIBRARY_PATH).
Step("native-resolution", () =>
{
    var ok = NativeLibrary.TryLoad("nv_core", typeof(Core).Assembly, DllImportSearchPath.AssemblyDirectory, out var h);
    if (ok) NativeLibrary.Free(h);
    var probe = Path.Combine(AppContext.BaseDirectory, "libnv_core.so");
    return $"TryLoad(\"nv_core\")={ok}; libnv_core.so next to the app={File.Exists(probe)}";
});
Step("core-version", () =>
{
    if (string.IsNullOrEmpty(NvCore.CoreVersion())) throw new Exception("empty version");
    return $"core {NvCore.CoreVersion()}, page format {NvCore.PageFormatVersion()}";
});

var corpus = Environment.GetEnvironmentVariable("NV_CORPUS_DIR") ?? throw new Exception("NV_CORPUS_DIR is not set");
byte[] Corpus(string name) => File.ReadAllBytes(Path.Combine(corpus, "cases", name, "page.bin"));

// 2. A stand-in Notivelo server in this process (HttpListener): sign-in, workspaces, tree and one page document.
var port = new Random().Next(20000, 40000);
var listener = new HttpListener();
listener.Prefixes.Add($"http://127.0.0.1:{port}/");
listener.Start();
var pageDoc = Corpus("canvas-boxes");
var seen = new List<string>();
_ = System.Threading.Tasks.Task.Run(async () =>
{
    while (listener.IsListening)
    {
        HttpListenerContext ctx;
        try { ctx = await listener.GetContextAsync(); } catch { return; }
        var path = ctx.Request.Url!.AbsolutePath;
        if (path.StartsWith("/api/")) path = path[4..];
        lock (seen) seen.Add($"{ctx.Request.HttpMethod} {path}");
        JsonNode body; var status = 200;
        if (path == "/auth/login" || path == "/auth/refresh")
            body = JsonNode.Parse("""{"accessToken":"acc","expiresIn":900,"refreshToken":"ref","user":{"id":"u1","email":"a@b.c","name":"Ann","color":"#123456","emailVerified":true}}""")!;
        else if (path == "/workspaces")
            body = JsonNode.Parse("""[{"id":"w1","name":"Ann's Space","role":"owner","createdAt":"2026-01-01"}]""")!;
        else if (path == "/workspaces/w1/tree")
            body = JsonNode.Parse("""{"notebooks":[{"id":"n1","workspaceId":"w1","name":"Notes","color":"#336699","visibility":"shared","createdBy":"u1","position":1.0}],"sections":[{"id":"s1","notebookId":"n1","parentId":null,"name":"General","color":"#996633","position":1.0}],"pages":[{"id":"p1","sectionId":"s1","title":"Page one","icon":null,"kind":"canvas","position":1.0,"updatedAt":"2026-11-01","updatedBy":null,"locked":false}]}""")!;
        else if (path == "/pages/p1/doc")
            body = new JsonObject { ["ydoc"] = Convert.ToBase64String(pageDoc) };
        else { status = 404; body = JsonNode.Parse("""{"error":"not found"}""")!; }
        var bytes = Encoding.UTF8.GetBytes(body.ToJsonString());
        ctx.Response.StatusCode = status; ctx.Response.ContentType = "application/json";
        ctx.Response.OutputStream.Write(bytes); ctx.Response.Close();
    }
});

var dir = Path.Combine(Path.GetTempPath(), "nv-spike-" + Guid.NewGuid());
Directory.CreateDirectory(dir);
var db = Path.Combine(dir, "store.db");

Step("store+signin+list+load", () =>
{
    using var core = Core.WithStore($"http://127.0.0.1:{port}", db);
    if (!core.HasStore()) throw new Exception("no store: " + core.StoreError());
    core.SignIn("a@b.c", "pw");
    var ws = core.Workspaces();
    var tree = core.Tree(ws.First().Id);
    var doc = core.PageDocument("p1");
    var info = NvCore.ReadPage(doc);
    if (core.CachedTree(ws.First().Id) is null) throw new Exception("tree was not stored");
    return $"workspaces={ws.Count()} notebooks={tree.Notebooks.Count()} sections={tree.Sections.Count()} pages={tree.Pages.Count()} page1='{tree.Pages.First().Title}' boxes={info.Boxes.Count()} sqlite store={File.Exists(db)}";
});
Step("store-reopen-offline", () =>
{
    // Server gone: a new Core over the same store reads the cached workspaces/tree (what the app's offline start does).
    listener.Stop();
    using var core = Core.WithStore("http://127.0.0.1:9", db);
    var ws = core.CachedWorkspaces() ?? throw new Exception("no cached workspaces after reopen");
    var tree = core.CachedTree(ws.First().Id) ?? throw new Exception("no cached tree");
    var doc = core.CachedPageDocument("p1") ?? throw new Exception("no cached page");
    return $"cached workspaces={ws.Count()} pages={tree.Pages.Count()} doc={doc.Length} bytes";
});

// 3. Edit: an editor session on a corpus page (no server), type, read back, undo, redo.
Step("edit-apply", () =>
{
    var tasks = new Tasks();
    var s = EditorSession.Open(Corpus("canvas-boxes"), "box:a", tasks);
    var sv = s.StateVector();
    foreach (var c in "Hi ") s.InsertText(c.ToString());
    var upd = s.EncodeUpdateSince(sv);
    var st = s.State();
    if (!st.DocJson.Contains("Hi ")) throw new Exception("typed text missing: " + st.DocJson);
    var text = string.Concat(NvCore.ReadPage(s.EncodeUpdateSince(new byte[0])).Content.First(c => c.BoxId == "a").Nodes.Select(n => string.Concat(n.Runs.Select(r => r.Text))));
    if (!s.Undo()) throw new Exception("undo refused");
    if (s.State().DocJson.Contains("Hi ")) throw new Exception("undo kept the text");
    if (!s.Redo()) throw new Exception("redo refused");
    return $"update={upd.Length} bytes, box a text='{text}', render revision={s.ViewRender().Revision}";
});
Step("shared-rules (OfflineStart.cs from apps/windows)", () => $"RetryDelay(3)={Notivelo.Windows.Data.OfflineStart.RetryDelay(3)}");

// 4. The HTTPS stack: sign in to STAGING with a made-up account. Reaching the server proves TLS + system roots work (a 4xx is the expected answer; no secret is used).
Step("tls-staging (expects a server refusal, not a Network error)", () =>
{
    using var core = new Core("https://staging.notiveloapp.com");
    try { core.SignIn("nobody@example.invalid", "not-a-password"); throw new Exception("sign-in unexpectedly worked"); }
    catch (CoreException.Server e) { return $"server answered {e.status}"; }
    catch (CoreException.Network e) { throw new Exception("network/TLS failure: " + e.Message); }
});

try { Directory.Delete(dir, true); } catch { }
Console.WriteLine($"requests seen by the stand-in server: {string.Join(", ", seen)}");
Console.WriteLine(failed == 0 ? "ALL STEPS PASSED" : $"{failed} STEP(S) FAILED");
return failed;

sealed class Tasks : TaskCallbacks
{
    private readonly List<(string Id, string Title)> _t = new();
    public string NewId() => "task-" + _t.Count;
    public void Create(string id, string title, bool done) => _t.Add((id, title));
    public void Delete(string id) => _t.RemoveAll(t => t.Id == id);
    public bool Restore(string id) => true;
    public string? Title(string id) => _t.Where(t => t.Id == id).Select(t => t.Title).FirstOrDefault();
    public void SetTitle(string id, string title) { }
}
