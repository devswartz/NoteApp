using Notivelo.Windows.Text;
using Tsk = System.Threading.Tasks.Task;

namespace Notivelo.Windows.Data;

// left8 on the sample data (in memory, so the UI tests can drive it without a server): feedback with its limits, "Export my data", and a page in the Trash opened read-only.
public sealed partial class SampleNotesSource
{
    // ---- feedback ----

    private readonly List<DateTimeOffset> _feedbackSent = new();
    private readonly List<string> _feedbackLog = new();

    /// <summary>What was "sent" in this run (the tests read the count through the dialog's note).</summary>
    public IReadOnlyList<string> FeedbackSentLog => _feedbackLog;

    public Task<string?> SendFeedback(string message, string? page)
    {
        if (FeedbackRules.Problem(message) is { } bad) return Tsk.FromResult<string?>(bad);
        var now = DateTimeOffset.Now;
        if (FeedbackRules.RateProblem(_feedbackSent, now) is { } limit) return Tsk.FromResult<string?>(limit);
        _feedbackSent.Add(now);
        _feedbackLog.Add($"{message.Trim().Length} chars from {page ?? "nowhere"}");
        Log($"feedback {message.Trim().Length} {page}");
        return Tsk.FromResult<string?>(null);
    }

    // ---- export my data ----

    public Task<AccountResult<ExportedData>> ExportMyData()
    {
        // a tiny but valid zip with one file (the real one is the server's)
        var zip = new byte[] { 0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 };
        return Tsk.FromResult(new AccountResult<ExportedData>(new ExportedData(zip, ExportRules.FileName("Notivelo data - Demo User.zip"))));
    }

    // ---- export and import a workspace (left16) ----

    public Task<AccountResult<ExportedData>> ExportWorkspace() =>
        Tsk.FromResult(new AccountResult<ExportedData>(new ExportedData(new byte[] { 0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }, ExportRules.FileName("Notivelo workspace - Demo.zip"))));

    public async Task<AccountResult<string>> ImportWorkspace(byte[] zip)
    {
        // the sample takes any zip (it starts with PK) and makes a workspace of it
        if (zip.Length < 4 || zip[0] != 0x50 || zip[1] != 0x4B) return new AccountResult<string>(Error: "That file is not a Notivelo export.");
        var err = await CreateWorkspace("Imported workspace");
        return err is null ? new AccountResult<string>("Imported workspace") : new AccountResult<string>(Error: err);
    }

    // ---- a page in the Trash ----

    private readonly Dictionary<string, NotePage> _trashedPages = new();

    public bool IsTrashedPage(string pageId) => _trashedPages.ContainsKey(pageId);

    /// <summary>A page that was just deleted keeps its content for the read-only view.</summary>
    private void StashTrashed(string id, string title)
    {
        var basis = _pages.GetValueOrDefault(id);
        var boxes = basis?.Boxes ?? new CanvasBox[]
        {
            new(20, 20, 560, true, new BoxBlock[]
            {
                new(BlockKind.Heading1, title),
                new(BlockKind.Paragraph, "This page was deleted. Its words stay readable here."),
            }),
        };
        _trashedPages[id] = new NotePage(id, title, "In the Trash", basis?.NotebookName ?? "Trash", basis?.NotebookColorHex ?? "#71717a", Array.Empty<string>(),
            basis?.Colour ?? PageColour.None, basis?.Rules ?? RuleLines.None, boxes, basis?.OpenTasks ?? 0, 0, PageState.Live, null, false, null, false, true);
    }

    public Task<TreeResult> RestoreTrashedPage(string pageId)
    {
        var rec = _trash.FirstOrDefault(t => t.Item.Id == pageId && t.Item.Kind == TreeKind.Page);
        if (rec is null) return Tsk.FromResult(new TreeResult(Error: "That page is already gone."));
        return Restore(rec.Item);
    }
}
