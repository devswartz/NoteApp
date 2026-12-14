using System.Text.Json;
using System.Text.Json.Nodes;
using Tsk = System.Threading.Tasks.Task;

namespace Notivelo.Windows.Data;

// BDD mode (NOTIVELO_SOURCE=bdd, docs/testing/bdd.md section 6): the offline test source with the shared sample data (features/fixtures/sample-data.json) instead of
// the look-reference corpus. Every box is an editor session over a local document (as in the offline mode), seeded once from the fixture's blocks through the core's
// paste of editor JSON, so its text, task lines and image are the real editor's. A box's document is kept when its view closes (leaving the page) and written to the
// scenario's state folder, so reopening the page or restarting the app with the same folder shows what was typed. Test builds only (BddHooks.On).
public sealed partial class SampleNotesSource
{
    /// <summary>Built from the BDD fixtures (see the file comment).</summary>
    public bool Bdd { get; private set; }

    /// <summary>Editor JSON blocks per "pageId|field", pasted into a fresh box the first time it opens.</summary>
    private readonly Dictionary<string, string> _bddSeed = new();
    /// <summary>The kept documents (a full Yjs update) per "pageId|field".</summary>
    private readonly Dictionary<string, byte[]> _bddDocs = new();
    /// <summary>Printouts made by Import PDF…, per page.</summary>
    private readonly Dictionary<string, List<PrintoutPage>> _bddPrintouts = new();
    private string _bddNotebookName = "", _bddNotebookColor = "#6366f1";

    /// <summary>The BDD source: the offline test source, its sample data replaced by the fixtures in <paramref name="fixtures"/>.</summary>
    public static SampleNotesSource ForBdd(string fixtures)
    {
        var s = new SampleNotesSource(true);
        s.LoadBdd(fixtures);
        return s;
    }

    private static string Key(string pageId, string field) => pageId + "|" + field;

    private void LoadBdd(string dir)
    {
        Bdd = true;
        var root = JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "sample-data.json")))!;
        string S(JsonNode? n, string k, string d = "") => n?[k]?.GetValue<string>() ?? d;

        var user = root["user"];
        var ws = root["workspace"];
        var wsName = S(ws, "name", "Sample Team");
        Workspace = new Workspace(wsName, wsName[..1].ToUpperInvariant(), Initials(S(user, "name", "Sample User")), S(user, "name", "Sample User"), S(user, "email"));
        _wsId = S(ws, "id", "ws-sample");
        Workspaces = new[] { new WorkspaceInfo(_wsId, wsName, "owner") };

        // the sample picture, served like an upload
        var png = Path.Combine(dir, "sample.png");
        if (File.Exists(png)) lock (_uploads) _uploads["/uploads/bdd-sample.png"] = (File.ReadAllBytes(png), "image/png");

        // tasks first (task lines show their task's title and tick)
        var people = (root["people"] as JsonArray ?? new JsonArray()).ToDictionary(p => S(p, "id"), p => S(p, "name"));
        var pageTitles = new Dictionary<string, string>();
        foreach (var nb in root["notebooks"] as JsonArray ?? new JsonArray())
            foreach (var sec in nb?["sections"] as JsonArray ?? new JsonArray())
                foreach (var pg in sec?["pages"] as JsonArray ?? new JsonArray())
                    pageTitles[S(pg, "id")] = S(pg, "title");
        _onPage.Clear();
        foreach (var key in _groups.Keys.ToList()) _groups[key] = Array.Empty<TaskGroup>();
        foreach (var t in root["tasks"] as JsonArray ?? new JsonArray())
        {
            var id = S(t, "id");
            var page = t?["page"]?.GetValue<string>();
            _made[id] = Task(id, S(t, "title"), 0, null, DueTone.None, page is null ? null : pageTitles.GetValueOrDefault(page), null, t?["done"]?.GetValue<bool>() ?? false) with { PageId = page };
            if (page is not null) OnPage(page).Add(id);
        }

        // the tree and the pages
        _pages.Clear();
        var notebooks = new List<Notebook>();
        foreach (var nb in root["notebooks"] as JsonArray ?? new JsonArray())
        {
            var nbName = S(nb, "name");
            const string color = "#6366f1";
            if (_bddNotebookName.Length == 0) { _bddNotebookName = nbName; _bddNotebookColor = color; }
            // A section with "parent" (an earlier section's id) is a subsection of it.
            var flat = new List<(string Id, string? Parent, string Name, List<PageSummary> Pages)>();
            foreach (var sec in nb?["sections"] as JsonArray ?? new JsonArray())
            {
                var secName = S(sec, "name");
                var pages = new List<PageSummary>();
                foreach (var pg in sec?["pages"] as JsonArray ?? new JsonArray())
                {
                    var pid = S(pg, "id");
                    var locked = pg?["locked"]?.GetValue<bool>() ?? false;
                    var boxes = new List<CanvasBox>();
                    var z = 0;
                    foreach (var bx in pg?["boxes"] as JsonArray ?? new JsonArray())
                    {
                        var bid = S(bx, "id");
                        var (json, blocks) = BddBlocks(bx?["blocks"] as JsonArray ?? new JsonArray());
                        _bddSeed[Key(pid, "box:" + bid)] = json;
                        boxes.Add(new CanvasBox(bx?["x"]?.GetValue<double>() ?? 48, bx?["y"]?.GetValue<double>() ?? 48, bx?["width"]?.GetValue<double>() ?? 520, false,
                            blocks, "box:" + bid, bid, z++));
                    }
                    var open = OpenOnPage(pid);
                    _pages[pid] = new NotePage(pid, S(pg, "title"), "Edited just now by you", nbName, color, new[] { secName }, PageColour.None, RuleLines.None, boxes, open, 0);
                    pages.Add(new PageSummary(pid, S(pg, "title"), open, null, locked));
                    if (locked) _lockedPages.Add(pid);
                }
                flat.Add((S(sec, "id"), sec?["parent"]?.GetValue<string>(), secName, pages));
            }
            Section Build((string Id, string? Parent, string Name, List<PageSummary> Pages) s) =>
                new(s.Id, s.Name, color, s.Pages, flat.Where(c => c.Parent == s.Id).Select(Build).ToList());
            var sections = flat.Where(s => s.Parent is null).Select(Build).ToList();
            notebooks.Add(new Notebook(S(nb, "id"), nbName, nbName.Length > 0 ? nbName[..1].ToUpperInvariant() : "N", color, false, sections));
        }
        Notebooks = notebooks;
        _nb = notebooks.FirstOrDefault()?.Id;

        // locked pages: the password is set and the lock is shut
        if (root["lockedNotesPassword"]?.GetValue<string>() is { Length: > 0 } pw) { _lockPassword = pw; _unlocked = false; }

        // the bell
        _inbox = new List<InboxItem>();
        var minutes = 5.0;
        foreach (var n in root["notifications"] as JsonArray ?? new JsonArray())
        {
            var kind = S(n, "kind") switch { "assignment" => "assigned", "reply" => "comment", var k => k };
            var from = S(n, "from");
            _inbox.Add(new InboxItem(S(n, "id"), kind, people.GetValueOrDefault(from), "#14b8a6", S(n, "text"), "", Iso(minutes), n?["read"]?.GetValue<bool>() ?? false,
                null, n?["page"]?.GetValue<string>(), n?["task"]?.GetValue<string>()));
            minutes += 30;
        }

        // documents kept by an earlier run of this scenario (before "I restart the app")
        if (DocsDir is { } docs)
            foreach (var f in Directory.GetFiles(docs, "*.bin"))
                try { _bddDocs[Uri.UnescapeDataString(Path.GetFileNameWithoutExtension(f))] = File.ReadAllBytes(f); } catch (Exception) { }
    }

    private static string Initials(string name) => string.Concat(name.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(w => char.ToUpperInvariant(w[0])));

    /// <summary>The fixture's blocks as editor JSON (to paste) and as the page record's blocks (print, export).</summary>
    private (string Json, IReadOnlyList<BoxBlock> Blocks) BddBlocks(JsonArray src)
    {
        var json = new JsonArray();
        var blocks = new List<BoxBlock>();
        void Add(JsonNode? b, int n)
        {
            switch (b?["type"]?.GetValue<string>())
            {
                case "paragraph":
                {
                    var text = (b["text"]?.GetValue<string>() ?? "").Replace("{n}", n.ToString());
                    json.Add(text.Length == 0 ? new JsonObject { ["type"] = "paragraph" }
                        : new JsonObject { ["type"] = "paragraph", ["content"] = new JsonArray(new JsonObject { ["type"] = "text", ["text"] = text }) });
                    blocks.Add(new BoxBlock(BlockKind.Paragraph, text));
                    break;
                }
                case "task":
                {
                    var id = b["task"]!.GetValue<string>();
                    json.Add(new JsonObject { ["type"] = "taskRef", ["attrs"] = new JsonObject { ["taskId"] = id } });
                    blocks.Add(new BoxBlock(BlockKind.Task, "", _made.GetValueOrDefault(id)));
                    break;
                }
                case "image":
                {
                    var attrs = new JsonObject { ["src"] = "/uploads/bdd-sample.png", ["alt"] = b["file"]?.GetValue<string>() ?? "" };
                    if (b["width"] is { } w) attrs["width"] = w.GetValue<double>();
                    json.Add(new JsonObject { ["type"] = "image", ["attrs"] = attrs });
                    break;
                }
                case "repeat":
                    for (var i = 1; i <= (b["count"]?.GetValue<int>() ?? 0); i++) Add(b["block"], i);
                    break;
            }
        }
        foreach (var b in src) Add(b, 0);
        return (json.ToJsonString(), blocks);
    }

    private int OpenOnPage(string pageId) =>
        _onPage.TryGetValue(pageId, out var ids) ? ids.Count(id => _made.TryGetValue(id, out var t) && !t.Done) : 0;

    /// <summary>The page with its open task count as it is now (the Tasks badge on its top bar).</summary>
    private NotePage? BddCounts(NotePage? p) => !Bdd || p is null ? p : p with { OpenTasks = OpenOnPage(p.Id) };

    /// <summary>A page made in BDD mode: in its section, with no boxes yet (as the core's new page).</summary>
    private void BddBlankPage(string pageId, string title, string sectionId)
    {
        var secName = AllSections().FirstOrDefault(x => x.S.Id == sectionId).S?.Name ?? "";
        _pages[pageId] = new NotePage(pageId, title, "Edited just now by you", _bddNotebookName, _bddNotebookColor, new[] { secName }, PageColour.None, RuleLines.None,
            Array.Empty<CanvasBox>(), 0, 0);
    }

    private static string? DocsDir
    {
        get
        {
            if (BddHooks.StateDir is not { } d) return null;
            var docs = Path.Combine(d, "docs");
            try { Directory.CreateDirectory(docs); } catch (Exception) { return null; }
            return docs;
        }
    }

    /// <summary>A box of a BDD page: its kept document, else a fresh one with the fixture's blocks pasted in.</summary>
    private Notivelo.Native.EditorSession OpenBddBox(string pageId, string field, Notivelo.Native.TaskCallbacks tasks)
    {
        var key = Key(pageId, field);
        if (_bddDocs.TryGetValue(key, out var kept) && kept.Length > 0)
        {
            try { return Notivelo.Native.EditorSession.Open(kept, "default", tasks); }
            catch (Exception) { /* a document that doesn't open: start again from the fixture */ }
        }
        var s = Notivelo.Native.EditorSession.Open(new byte[] { 0, 0 }, "default", tasks);
        if (_bddSeed.TryGetValue(key, out var json)) s.PasteFragmentJson(json);
        return s;
    }

    /// <summary>A box's view is closing (the page was left): its document is kept, in memory and in the state folder.</summary>
    public void KeepOfflineBox(string pageId, string boxId, Notivelo.Native.EditorSession session)
    {
        if (!Bdd) return;
        try
        {
            var key = Key(pageId, "box:" + boxId);
            var bytes = session.EncodeUpdateSince(Array.Empty<byte>());
            _bddDocs[key] = bytes;
            if (DocsDir is { } docs) File.WriteAllBytes(Path.Combine(docs, Uri.EscapeDataString(key) + ".bin"), bytes);
        }
        catch (Exception) { }
    }

    /// <summary>Import PDF… in BDD mode: the printout's sheets go on the page one under the other (the sample's offline printout is only logged).</summary>
    private Task<string?> BddInsertPrintout(string pageId, string file, string name, IReadOnlyList<PrintoutSheetIn> sheets, double below)
    {
        if (!_bddPrintouts.TryGetValue(pageId, out var list)) _bddPrintouts[pageId] = list = new List<PrintoutPage>();
        var set = NewId("po-set");
        var y = Math.Max(below, list.Select(p => p.Y + p.H + 24).DefaultIfEmpty(0).Max());
        for (var i = 0; i < sheets.Count; i++)
        {
            var sh = sheets[i];
            list.Add(new PrintoutPage(NewId("po"), set, file, name, i + 1, sheets.Count, sh.Src, 0, y, sh.Pw, sh.Ph, false));
            y += sh.Ph + 24;
        }
        Log($"printout {name} {sheets.Count}");
        Raise();
        return Tsk.FromResult<string?>(null);
    }
}
