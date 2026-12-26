using Notivelo.Windows.Text;
namespace Notivelo.Windows.Data;

/// <summary>
/// The shell's only door to data. <see cref="CoreNotesSource"/> implements it over the Rust core; <see cref="SampleNotesSource"/>
/// fakes it for offline screenshots. Reads are synchronous and served from what the source has loaded; a source loads in the
/// background and raises <see cref="Changed"/> (always on the UI thread) when anything the views show has changed.
/// </summary>
public interface INotesSource
{
    Workspace Workspace { get; }
    IReadOnlyList<WorkspaceInfo> Workspaces { get; }
    string? CurrentWorkspaceId { get; }
    void SelectWorkspace(string id);

    IReadOnlyList<Notebook> Notebooks { get; }
    string? CurrentNotebookId { get; }
    void SelectNotebook(string id);

    /// <summary>The first load is under way (nothing to show yet).</summary>
    bool Loading { get; }
    /// <summary>Why the last load failed, or null.</summary>
    string? LoadError { get; }

    /// <summary>The page to show first (null: the Notes overview).</summary>
    string? InitialPageId { get; }
    /// <summary>The page the shell now shows (null: none). A live source opens it and closes the previous one.</summary>
    void OpenPage(string? pageId);
    NotePage? GetPage(string pageId);
    /// <summary>Newest first, for the Notes overview.</summary>
    IReadOnlyList<(PageSummary Page, string Where, string Edited)> RecentPages(int count);

    /// <summary>The open page's live connection once it has synced (null for a source with none, or while connecting). The box views open editor sessions on it.</summary>
    Notivelo.Native.LivePage? LivePageOf(string pageId);
    /// <summary>Undo (or redo) the page's newest change through the core's page undo. Null: the page isn't live (the box's own undo applies);
    /// otherwise whether something changed. Nothing is notified by the core: the page info is read again here and <c>Changed</c> is raised.</summary>
    bool? PageUndo(string pageId, bool undo);
    /// <summary>Whether <see cref="PageUndo"/> would change something; null when the page isn't live.</summary>
    bool? CanPageUndo(string pageId, bool undo);
    /// <summary>A task by id for task lines in a box (null: missing or not visible).</summary>
    TaskItem? FindTask(string taskId);
    /// <summary>The title of a page by id, or null when it isn't in the tree (a missing page link).</summary>
    string? PageTitleOf(string pageId);
    string? EmojiOfPage(string pageId);
    /// <summary>The signed-in user's id, so a mention of yourself can be drawn yellow.</summary>
    string? UserId { get; }
    /// <summary>A task made from a box line (Ctrl+Enter, the Task button, the slash menu): the editor chose its id and wants it created in the workspace, on this page.</summary>
    void CreateTask(string id, string title, bool done, string? pageId);
    /// <summary>Enter on a task line made task <paramref name="to"/>: it takes the settings of the task above it, <paramref name="from"/> (assignee, tags, team, priority,
    /// due date and time; the core's rule, as on the web). Called after <see cref="CreateTask"/> for <paramref name="to"/>.</summary>
    void CopyTaskSettings(string from, string to) { }
    /// <summary>The task line was removed from the box for good.</summary>
    void DeleteTask(string id);
    /// <summary>The core's own task store for the task lines of a live page (<c>Core.PageTasks</c>, what Apple and Android give their editor sessions): it makes,
    /// renames, deletes and restores the tasks itself, copies the settings on Enter and sends the parent on Tab. Null when the source has none (sample
    /// data, a trashed page): the page then goes through <see cref="CreateTask"/>, <see cref="CopyTaskSettings"/> and <see cref="DeleteTask"/>.</summary>
    Notivelo.Native.TaskCallbacks? CorePageTasks(string pageId) => null;
    /// <summary>The page's task store (<see cref="CorePageTasks"/>) changed a task: the task list is read again. Called on the UI thread.</summary>
    void PageTasksChanged(string pageId) { }
    /// <summary>Pages whose title contains the query, for the [[ menu (at most <paramref name="max"/>).</summary>
    IReadOnlyList<(string Id, string Title, string Crumb)> SearchPages(string query, int max, bool locked = false);
    /// <summary>People that can be mentioned with @ (the signed-in user until the workspace member list is exposed).</summary>
    IReadOnlyList<(string Id, string Label, string Detail, string? ColorHex)> People(string query);

    /// <summary>Offline test mode (NOTIVELO_SOURCE=offline): the source opens the boxes' editor sessions over local documents, with no live page.</summary>
    bool OffersOfflineBoxes => false;
    Notivelo.Native.EditorSession? OpenOfflineBox(string pageId, string field, Notivelo.Native.TaskCallbacks tasks) => null;
    /// <summary>An offline box's view is closing (BDD mode keeps its document for the next open; docs/testing/bdd.md section 6).</summary>
    void KeepOfflineBox(string pageId, string boxId, Notivelo.Native.EditorSession session) { }

    // ---- canvas boxes and ink (the core's box and ink calls on the open page; Apple's BoxGeometryStore / MacInkView) ----
    /// <summary>Boxes can be made, moved, resized and removed on this page.</summary>
    bool CanEditBoxes(string pageId) => false;
    /// <summary>A new empty box (x, y from the surface origin, w wide, z in front); returns its id, or null when refused.</summary>
    string? CreateBox(string pageId, double x, double y, double w, double z) => null;
    void MoveBox(string pageId, string boxId, double x, double y) { }
    void ResizeBox(string pageId, string boxId, double w) { }
    void BringBoxToFront(string pageId, string boxId) { }
    /// <summary>Remove a box that holds nothing (the core refuses one that does); true when it is gone.</summary>
    bool DeleteBox(string pageId, string boxId) => false;
    /// <summary>The page's ink in drawing order (empty for a source without a live page).</summary>
    IReadOnlyList<InkStroke> InkOf(string pageId) => Array.Empty<InkStroke>();
    /// <summary>The page's PDF printouts, top to bottom (the open live page's; none while it isn't live, as its ink).</summary>
    IReadOnlyList<PrintoutPage> PrintoutsOf(string pageId) => Array.Empty<PrintoutPage>();
    /// <summary>How many of a PDF's pages Import PDF… puts on a page (the core's max_printout_pages).</summary>
    int MaxPrintoutPages => 50;
    /// <summary>Whether the page is open and in sync, so <see cref="InsertPrintout"/> can put a printout on it now.</summary>
    bool CanInsertPrintout(string pageId) => false;
    /// <summary>Put an imported PDF on the open page as one printout set (the core's LivePage.insert_printout): <paramref name="file"/> the uploaded original, the
    /// sheets the uploaded page images with their sizes in PDF points, <paramref name="below"/> the canvas y to start at. Null, or an error for a toast.</summary>
    Task<string?> InsertPrintout(string pageId, string file, string name, IReadOnlyList<PrintoutSheetIn> sheets, double below) => Task.FromResult<string?>("Not available.");
    /// <summary>Ink can be drawn on this page (a live page; the offline sample page keeps its strokes in memory). The writes below go through the core's ink
    /// calls (Apple's InkSession) and join page undo; they raise no Changed, so the caller reads <see cref="InkOf"/> again.</summary>
    bool CanInk(string pageId) => false;
    /// <summary>The finished stroke of a builder (core <c>AddInkStroke</c>).</summary>
    bool AddInkStroke(string pageId, Notivelo.Native.InkStrokeBuilder builder, byte tool, uint color) => false;
    /// <summary>Core <c>EraseInk(track, radius, partial)</c>: a flat x,y track.</summary>
    bool EraseInk(string pageId, float[] track, float radius, bool partial) => false;
    /// <summary>Core <c>InkHitLasso(polygon, 0.5)</c>.</summary>
    IReadOnlyList<string> InkHitLasso(string pageId, float[] polygon) => Array.Empty<string>();
    /// <summary>Core <c>InkHitPoint(x, y, radius)</c>.</summary>
    IReadOnlyList<string> InkHitPoint(string pageId, float x, float y, float radius) => Array.Empty<string>();
    /// <summary>Core <c>MoveInkStrokes</c>: the moved strokes get new ids. Null when it failed.</summary>
    IReadOnlyList<(string OldId, string NewId)>? MoveInkStrokes(string pageId, IReadOnlyList<string> ids, float dx, float dy) => null;
    /// <summary>Core <c>DeleteInkStrokes</c>.</summary>
    bool DeleteInkStrokes(string pageId, IReadOnlyList<string> ids) => false;
    /// <summary>Selection edits through the core's ink model (<c>transform</c>, <c>restyle</c>, <c>duplicate</c>, <c>bring_to_front</c>, <c>send_to_back</c>), each written
    /// with <c>CommitInkEdit</c> (one undo step). They return the new ids of the strokes the edit made (strokes are immutable), or null when it failed.
    /// <paramref name="matrix"/> is a b c d e f (x' = a x + c y + e).</summary>
    IReadOnlyList<string>? TransformInk(string pageId, IReadOnlyList<string> ids, float[] matrix) => null;
    /// <summary>Colour as 0xRRGGBBAA.</summary>
    IReadOnlyList<string>? RestyleInk(string pageId, IReadOnlyList<string> ids, uint color) => null;
    IReadOnlyList<string>? DuplicateInk(string pageId, IReadOnlyList<string> ids, float dx, float dy) => null;
    IReadOnlyList<string>? InkToFront(string pageId, IReadOnlyList<string> ids) => null;
    IReadOnlyList<string>? InkToBack(string pageId, IReadOnlyList<string> ids) => null;


    // ---- parity B: tree actions (the core's create/rename/move/delete/trash calls; each refreshes the tree), search, task detail ----
    /// <summary>The tree can be changed (a signed-in core source, or the sample).</summary>
    bool CanEditTree => false;
    /// <summary>Whether this person may edit the page: its notebook's role, or its share when it is only shared with them (the web's canEdit).</summary>
    bool CanEditPage(string pageId) => CanEditTree;
    Task<TreeResult> CreateNotebook(string name) => Task.FromResult(new TreeResult(Error: "Not available."));
    Task<TreeResult> CreateSection(string notebookId, string? parentId, string name) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>A notebook from a starting structure (the web's createNotebookFromTemplate), made with the calls above: the notebook and its colour, the first section (the "General" one every
    /// notebook starts with, or one made here when there is none) renamed and coloured, the other sections, and the pages with their icons. Answers the first page's id (the Blank template has one
    /// empty page), or the first error, stopping there.</summary>
    async Task<TreeResult> CreateNotebookFromTemplate(string name, Notivelo.Windows.Text.NotebookTemplate t)
    {
        var nb = await CreateNotebook(name);
        if (!nb.Ok || nb.Id is not { } nbId) return nb;
        if (!t.Id.Equals("blank")) { var c = await SetColor(TreeKind.Notebook, nbId, t.Color); if (!c.Ok) return c; }
        var first = Notebooks.FirstOrDefault(n => n.Id == nbId)?.Sections.FirstOrDefault();
        string? firstPage = null;
        for (var i = 0; i < t.Sections.Count; i++)
        {
            var sec = t.Sections[i];
            string sectionId;
            if (i == 0 && first is not null)
            {
                sectionId = first.Id;
                if (sec.Name != first.Name) { var r = await Rename(TreeKind.Section, sectionId, sec.Name); if (!r.Ok) return r; }
            }
            else
            {
                var made = await CreateSection(nbId, null, sec.Name);
                if (!made.Ok || made.Id is null) return made.Ok ? new TreeResult(Error: "Couldn't make the section.") : made;
                sectionId = made.Id;
            }
            if (sec.Color is not null) { var r = await SetColor(TreeKind.Section, sectionId, sec.Color); if (!r.Ok) return r; }
            foreach (var pg in sec.Pages)
            {
                var page = await CreatePage(sectionId, pg.Title);
                if (!page.Ok || page.Id is null) return page.Ok ? new TreeResult(Error: "Couldn't make the page.") : page;
                if (pg.Icon is not null && await SetPageIcon(page.Id, pg.Icon) is { } iconError) return new TreeResult(Error: iconError);
                firstPage ??= page.Id;
            }
        }
        return new TreeResult(firstPage ?? nbId);
    }
    Task<TreeResult> CreatePage(string sectionId, string title) => Task.FromResult(new TreeResult(Error: "Not available."));
    Task<TreeResult> Rename(TreeKind kind, string id, string name) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Copy a page or section next to the original (Apple's Duplicate).</summary>
    Task<TreeResult> Duplicate(TreeKind kind, string id) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Move a page (to <paramref name="sectionId"/>) or a section (to a notebook, optionally under a section).</summary>
    Task<TreeResult> Move(TreeKind kind, string id, string notebookId, string? sectionId) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Copy a page into a section (the page menu's "Copy to"); the result's id is the copy.</summary>
    Task<TreeResult> CopyPageTo(string pageId, string sectionId) => Task.FromResult(new TreeResult(Error: "Not available."));
    // ---- parity batch 4: colours, reordering and notebook sharing (the core's set_*_color, move_* with an index, notebook_shares ...) ----
    /// <summary>A notebook's or a section's colour (#rrggbb).</summary>
    Task<TreeResult> SetColor(TreeKind kind, string id, string hex) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Move with a place: a page into <paramref name="parentId"/> (a section), a section under <paramref name="parentId"/> (null: top level of <paramref name="notebookId"/>),
    /// a notebook among the notebooks, at <paramref name="index"/> among its new siblings without itself (null: last).</summary>
    Task<TreeResult> MoveTo(TreeKind kind, string id, string notebookId, string? parentId, int? index) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Move several pages into a section, one after the other (PageSelectRules.Steps): each index is among the section's other pages at that moment.</summary>
    Task<TreeResult> MovePages(string sectionId, IReadOnlyList<(string Id, int Index)> steps) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Who a notebook is shared with.</summary>
    Task<PageToolResult<NotebookSharesInfo>> LoadNotebookShares(string notebookId) => Task.FromResult(PageToolResult<NotebookSharesInfo>.Fail("Not available."));
    /// <summary>Make a notebook private (only its creator and the people picked) or shared with the workspace.</summary>
    Task<PageToolResult<NotebookSharesInfo>> SetNotebookPrivate(string notebookId, bool isPrivate) => Task.FromResult(PageToolResult<NotebookSharesInfo>.Fail("Not available."));
    /// <summary>Replace the members a private notebook is shared with (its creator only).</summary>
    Task<PageToolResult<NotebookSharesInfo>> SetNotebookShares(string notebookId, IReadOnlyList<string> userIds) => Task.FromResult(PageToolResult<NotebookSharesInfo>.Fail("Not available."));
    /// <summary>The connection is down (a page that cannot connect, a failed load): the page's top bar says "Offline" and, after 30 s, the offline pill shows.</summary>
    bool IsOffline => false;
    /// <summary>M7: changes made on this device the server doesn't have yet (tree, tasks, page edits); the offline pill and the save status say how many.</summary>
    int PendingChanges => 0;
    /// <summary>Before signing out: try to send what is waiting, for a few seconds at most, and answer what is still unsent (null: signed out meanwhile).</summary>
    Task<Unsent?> PrepareSignOut() => Task.FromResult<Unsent?>(new Unsent(PendingChanges));
    /// <summary>M7: send what is queued and pull the change feed now (<paramref name="everything"/>: a full refetch). A sentence for a toast, or null.</summary>
    Task<string?> SyncNow(bool everything) => Task.FromResult<string?>(null);
    /// <summary>M7: the open page was made offline and the sync gave it the server's id <c>(local, server)</c>: the shell's selection follows.</summary>
    event Action<string, string>? PageIdRemapped { add { } remove { } }

    /// <summary>Delete moves to the Trash (kept 60 days). <paramref name="keepOpenTasks"/> (a page): its open tasks stay in the task list without a page
    /// (the web's "Keep the N open tasks") instead of going to the Trash with it.</summary>
    Task<TreeResult> Delete(TreeKind kind, string id, bool keepOpenTasks = false) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>How many open top-level tasks sit on the page: above none, deleting it asks what happens to them (the web's moveToTrash).</summary>
    Task<int> OpenTasksOnPage(string pageId) => Task.FromResult(0);
    Task<TrashList> LoadTrash() => Task.FromResult(new TrashList(Array.Empty<TrashItem>(), "Not available."));
    Task<TreeResult> Restore(TrashItem item) => Task.FromResult(new TreeResult(Error: "Not available."));
    Task<TreeResult> DeleteForever(TrashItem item) => Task.FromResult(new TreeResult(Error: "Not available."));
    Task<TreeResult> EmptyTrash() => Task.FromResult(new TreeResult(Error: "Not available."));

    /// <summary>The core's content search (page text, task titles and descriptions); null when it can't be asked (offline): the caller keeps the title matches.</summary>
    Task<SearchOutcome?> SearchAsync(string query) => Task.FromResult<SearchOutcome?>(null);

    /// <summary>Raised at each change to the task list, so views that draw task lines draw them again.</summary>
    long TasksVersion => 0;
    TaskDetailItem? GetTaskDetail(string taskId) => null;
    /// <summary>Change a task (shown at once, then sent to the core). A tick is <c>new TaskPatch(Done: true)</c>.</summary>
    void UpdateTask(string taskId, TaskPatch patch) { }
    /// <summary>"From the note": what is written under the task in its page, as markdown (bullets, checklists; subtasks left out; "" when none or offline). Core <c>TaskNotes</c>.</summary>
    Task<string> LoadTaskNotes(string taskId) => Task.FromResult("");

    /// <summary>Quick add: make a task (shown at once on success). Returns an error sentence, or null.</summary>
    Task<string?> AddTask(NewTask task) => Task.FromResult<string?>("Not available.");
    /// <summary>The open tasks assigned to you (with their due day, null when none) for the Calendar.</summary>
    IReadOnlyList<CalendarTask> CalendarTasks() => Array.Empty<CalendarTask>();
    /// <summary>Your tasks and, with <paramref name="everyone"/>, everyone's, open and done, by due date (the Calendar applies its status filter).</summary>
    IReadOnlyList<CalendarTask> CalendarTasks(bool everyone) => everyone ? Array.Empty<CalendarTask>() : CalendarTasks();

    // ---- task sheet extras (Apple's TaskDetail / TaskPickers: team, tags, time, repeat, reminders, subtasks) and "Tasks on this page" ----
    IReadOnlyList<TeamInfo> Teams() => Array.Empty<TeamInfo>();
    IReadOnlyList<TagInfo> Tags() => Array.Empty<TagInfo>();
    /// <summary>A tag by name, made when it doesn't exist (core <c>create_tag</c>); null when it can't be.</summary>
    Task<TagInfo?> CreateTag(string name) => Task.FromResult<TagInfo?>(null);
    IReadOnlyList<ReminderInfo> Reminders(string taskId) => Array.Empty<ReminderInfo>();
    /// <summary>Load what the pickers and the sheet show beyond the task list (full task, reminders, teams, tags; null task: the lists only). Raises Changed when it has them.</summary>
    void LoadTaskExtras(string? taskId) { }
    Task<string?> AddReminder(string taskId, ReminderInput reminder) => Task.FromResult<string?>("Not available.");
    Task<string?> DeleteReminder(string taskId, string reminderId) => Task.FromResult<string?>("Not available.");
    /// <summary>A subtask of a task (it lives on the parent's page). Returns an error sentence, or null.</summary>
    Task<string?> AddSubtask(string parentId, string title) => Task.FromResult<string?>("Not available.");
    /// <summary>The tasks written on a page, open ones by due date first (done ones included: the panel hides them behind "Show n completed").</summary>
    IReadOnlyList<TaskItem> PageTasks(string pageId) => Array.Empty<TaskItem>();


    // ---- account (the core's account calls; online only: offline each answers Offline and changes nothing) ----
    Task<AccountResult<AccountProfile>> LoadProfile() => Task.FromResult(AccountResult<AccountProfile>.Off());
    Task<AccountResult<AccountProfile>> UpdateProfile(string? name, string? color) => Task.FromResult(AccountResult<AccountProfile>.Off());
    /// <summary>Change the password. A wrong current password answers Code "wrong_password". The core's new refresh token is stored by the source.</summary>
    Task<AccountResult<bool>> ChangePassword(string current, string next) => Task.FromResult(AccountResult<bool>.Off());
    Task<AccountResult<NotificationPrefs>> LoadNotifications() => Task.FromResult(AccountResult<NotificationPrefs>.Off());
    Task<AccountResult<NotificationPrefs>> UpdateNotifications(NotificationChange change) => Task.FromResult(AccountResult<NotificationPrefs>.Off());
    Task<AccountResult<IReadOnlyList<ConnectedAppInfo>>> LoadConnectedApps() => Task.FromResult(AccountResult<IReadOnlyList<ConnectedAppInfo>>.Off());
    Task<AccountResult<bool>> DisconnectApp(string clientId) => Task.FromResult(AccountResult<bool>.Off());
    // left14: quiet hours, the calendar feed and a test notification (Settings > Notifications); the locked-notes password reset (Settings > Security)
    Task<AccountResult<IReadOnlyList<QuietWindow>>> LoadQuietHours() => Task.FromResult(AccountResult<IReadOnlyList<QuietWindow>>.Off());
    Task<AccountResult<QuietWindow>> SetQuietHours(string workspaceId, string start, string end) => Task.FromResult(AccountResult<QuietWindow>.Off());
    Task<AccountResult<bool>> ClearQuietHours(string workspaceId) => Task.FromResult(AccountResult<bool>.Off());
    Task<AccountResult<bool>> LoadCalendarFeed() => Task.FromResult(AccountResult<bool>.Off());
    /// <summary>A new feed link (turns the feed on; the old link stops working). The full address, shown once.</summary>
    Task<AccountResult<string>> ResetCalendarFeed() => Task.FromResult(AccountResult<string>.Off());
    Task<AccountResult<bool>> DisableCalendarFeed() => Task.FromResult(AccountResult<bool>.Off());
    /// <summary>Send a test notification; the value is how many destinations it reached.</summary>
    Task<AccountResult<uint>> SendTestNotification() => Task.FromResult(AccountResult<uint>.Off());
    /// <summary>Forgot the locked-notes password: email a code (needs the sign-in password). An error sentence, or null.</summary>
    Task<string?> StartLockedReset(string accountPassword) => Task.FromResult<string?>("Not available.");
    /// <summary>Set a new locked-notes password with the emailed code. An error sentence, or null.</summary>
    Task<string?> FinishLockedReset(string code, string newPassword) => Task.FromResult<string?>("Not available.");

    // ---- images and attachments (core upload_file / file_url / download_file; online only. The offline sample keeps uploads in memory) ----
    /// <summary>Files can be added to this page (a live page, or the offline test page).</summary>
    bool CanUpload(string pageId) => false;
    /// <summary>Upload a file to the page (off the UI thread). The answer's Url is what the document keeps; an error is one sentence for a toast.</summary>
    Task<MediaResult<UploadedMedia>> UploadFile(string pageId, string name, byte[] data) => Task.FromResult(MediaResult<UploadedMedia>.Fail("Not available."));
    /// <summary>An absolute link for a stored path to draw an image from (signed; ask again later rather than keep it). A link that isn't an upload comes back as it is. Null when it can't be made (offline).</summary>
    Task<string?> FileUrl(string stored) => Task.FromResult<string?>(null);
    /// <summary>The bytes of a stored file (to open or save it).</summary>
    Task<MediaResult<MediaBytes>> DownloadFile(string stored) => Task.FromResult(MediaResult<MediaBytes>.Fail("Not available."));

    // ---- page tools (PARITY batch 2): comments, version history, sharing, locked pages, export, icons. Online sources use the core's calls (each off the UI thread,
    // an error is one sentence); the offline sample keeps everything in memory. ----
    /// <summary>The signed-in user can comment on / edit this page (not a viewer).</summary>
    bool CanComment(string pageId) => false;
    Task<PageToolResult<IReadOnlyList<CommentThreadInfo>>> LoadComments(string pageId) => Task.FromResult(PageToolResult<IReadOnlyList<CommentThreadInfo>>.Fail("Not available."));
    /// <summary>Start a thread with its first comment (the id is the one the page's comment mark carries).</summary>
    Task<PageToolResult<CommentThreadInfo>> AddCommentThread(string pageId, string threadId, string quote, string body) => Task.FromResult(PageToolResult<CommentThreadInfo>.Fail("Not available."));
    Task<PageToolResult<CommentThreadInfo>> ReplyToThread(string threadId, string body) => Task.FromResult(PageToolResult<CommentThreadInfo>.Fail("Not available."));
    Task<PageToolResult<CommentThreadInfo>> SetThreadResolved(string threadId, bool resolved) => Task.FromResult(PageToolResult<CommentThreadInfo>.Fail("Not available."));
    Task<PageToolResult<CommentThreadInfo>> EditComment(string commentId, string body) => Task.FromResult(PageToolResult<CommentThreadInfo>.Fail("Not available."));
    /// <summary>Delete a comment; the value says whether its thread went with it (the last comment).</summary>
    Task<PageToolResult<bool>> DeleteComment(string commentId) => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    Task<PageToolResult<bool>> DeleteThread(string threadId) => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    /// <summary>Open (unresolved) comment threads of a page, as last loaded (the top bar's badge).</summary>
    int OpenCommentCount(string pageId) => 0;

    Task<PageToolResult<IReadOnlyList<VersionInfo>>> LoadVersions(string pageId) => Task.FromResult(PageToolResult<IReadOnlyList<VersionInfo>>.Fail("Not available."));
    /// <summary>A version as Markdown text.</summary>
    Task<PageToolResult<string>> VersionPreview(string pageId, string versionId) => Task.FromResult(PageToolResult<string>.Fail("Not available."));
    /// <summary>Restore a version into the open page. The value is the id of the "before restore" version (null for an empty page).</summary>
    Task<PageToolResult<string?>> RestoreVersion(string pageId, string versionId) => Task.FromResult(PageToolResult<string?>.Fail("Not available."));
    bool CanRestoreVersion(string pageId) => false;

    IReadOnlyList<MemberInfo> Members() => Array.Empty<MemberInfo>();
    /// <summary>owner, admin, member or viewer (null when unknown).</summary>
    string? WorkspaceRole => null;
    Task<PageToolResult<PageSharesInfo>> LoadShares(string pageId) => Task.FromResult(PageToolResult<PageSharesInfo>.Fail("Not available."));
    /// <summary>Share with a member (<paramref name="userId"/>) or by email.</summary>
    Task<PageToolResult<ShareOutcome>> SharePage(string pageId, string? userId, string? email, bool canEdit) => Task.FromResult(PageToolResult<ShareOutcome>.Fail("Not available."));
    Task<PageToolResult<PageSharesInfo>> SetShareEdit(string pageId, string userId, bool canEdit) => Task.FromResult(PageToolResult<PageSharesInfo>.Fail("Not available."));
    Task<PageToolResult<PageSharesInfo>> RemoveShare(string pageId, string userId) => Task.FromResult(PageToolResult<PageSharesInfo>.Fail("Not available."));
    Task<PageToolResult<PageSharesInfo>> RevokeInvite(string pageId, string email) => Task.FromResult(PageToolResult<PageSharesInfo>.Fail("Not available."));
    /// <summary>Pages shared with you one by one, newest first (the sidebar's "Shared with me"); loaded with the tree.</summary>
    IReadOnlyList<SharedPageInfo> SharedWithMe => Array.Empty<SharedPageInfo>();
    /// <summary>"Remove from Shared with me" (the core's remove_page_share with your own id).</summary>
    Task<string?> LeaveShare(string pageId) => Task.FromResult<string?>("Not available.");

    LockInfo LockState => new(true, true);
    /// <summary>Set the locked-pages password (or change it: <paramref name="current"/> is then required).</summary>
    Task<string?> SetLockPassword(string password, string? current) => Task.FromResult<string?>("Not available.");
    /// <summary>Stop a registered device (biometrics on the web, iPhone or Mac) unlocking the locked pages.</summary>
    Task<string?> RemoveLockDevice(string deviceId) => Task.FromResult<string?>("Not available.");
    Task<string?> UnlockLocked(string password) => Task.FromResult<string?>("Not available.");
    Task<string?> LockPage(string pageId) => Task.FromResult<string?>("Not available.");
    Task<string?> RemovePageLock(string pageId, string password) => Task.FromResult<string?>("Not available.");
    /// <summary>"Lock now": the locked pages lock again for this sign-in.</summary>
    Task<string?> LockNow() => Task.FromResult<string?>("Not available.");
    /// <summary>A key, click or wheel turn in the window. Only this keeps unlocked pages unlocked: after the idle time without any they lock (as on the web).</summary>
    void NoteActivity() { }
    /// <summary>The PC locks or sleeps, or the window goes to the tray: unlocked pages lock at once.</summary>
    void LockForAbsence() { }

    /// <summary>The page as Markdown (the core's page_markdown over the open page; the sample writes it from its blocks).</summary>
    Task<PageToolResult<string>> ExportMarkdown(string pageId) => Task.FromResult(PageToolResult<string>.Fail("Not available."));

    /// <summary>left19: import one Markdown file into the open canvas page as a new box (core <c>importMarkdownFile</c>; one undo step). <paramref name="namePage"/> lets the file's "# Title" name an untitled page (the page is then renamed). <paramref name="y"/> is the box top in page px.</summary>
    Task<PageToolResult<Notivelo.Windows.Text.MarkdownImportResult>> ImportMarkdown(string pageId, string markdown, bool namePage, double y) => Task.FromResult(PageToolResult<Notivelo.Windows.Text.MarkdownImportResult>.Fail("Not available."));
    /// <summary>The page as a print document (title block, boxes, task lines, ink) for Print and Save as PDF: the open page's live document or the stored copy; null when it can't be read.</summary>
    Task<PrintPageDoc?> BuildPrintDoc(string pageId) => Task.FromResult<PrintPageDoc?>(null);
    /// <summary>Set (or with null remove) the page's icon emoji.</summary>
    Task<string?> SetPageIcon(string pageId, string? icon) => Task.FromResult<string?>("Not available.");

    // ---- people (PARITY batch 3): workspace members, roles, email invites and invite links (core workspace_people, invite_member, resend_invite, revoke_invite,
    // set_member_role, remove_member, leave_workspace, invite_info, accept_invite; online only). The offline sample keeps them in memory. ----
    Task<PageToolResult<PeopleInfo>> LoadPeople() => Task.FromResult(PageToolResult<PeopleInfo>.Fail("Not available."));
    Task<PageToolResult<InviteOutcome>> InviteToWorkspace(string email, string role) => Task.FromResult(PageToolResult<InviteOutcome>.Fail("Not available."));
    /// <summary>What an invite can carry besides the role (parity gap 53; core invite_extras): the workspace's Teams and the notebooks you manage. Both empty, or a failure: no pickers.</summary>
    Task<PageToolResult<Notivelo.Windows.Text.InviteExtrasInfo>> LoadInviteExtras() => Task.FromResult(PageToolResult<Notivelo.Windows.Text.InviteExtrasInfo>.Fail("Not available."));
    /// <summary>The invite, also naming Teams to add the person to and notebooks to give them on joining (core invite_member_with). With neither it is the plain invite.</summary>
    Task<PageToolResult<InviteOutcome>> InviteToWorkspace(string email, string role, IReadOnlyList<string> teamIds, IReadOnlyList<Notivelo.Windows.Text.InviteNotebookPick> notebooks) =>
        teamIds.Count == 0 && notebooks.Count == 0 ? InviteToWorkspace(email, role) : Task.FromResult(PageToolResult<InviteOutcome>.Fail("Not available."));
    Task<PageToolResult<InviteOutcome>> ResendWorkspaceInvite(string email) => Task.FromResult(PageToolResult<InviteOutcome>.Fail("Not available."));
    Task<PageToolResult<bool>> RevokeWorkspaceInvite(string email) => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    Task<PageToolResult<bool>> SetMemberRole(string userId, string role) => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    Task<PageToolResult<bool>> RemoveMember(string userId) => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    /// <summary>Leave the open workspace; the source then shows another one.</summary>
    Task<PageToolResult<bool>> LeaveWorkspace() => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    /// <summary>What the members screen may offer for the workspace in question (core membership_policy; online). Without the core: worked out from your role.</summary>
    Task<PageToolResult<MembershipPolicyInfo>> LoadMembershipPolicy() => Task.FromResult(new PageToolResult<MembershipPolicyInfo>(PeopleRules.LocalPolicy(WorkspaceRole)));
    /// <summary>"Sign in again" with the identity core (the browser flow) when a change was refused with <see cref="PeopleRules.ReauthCode"/>; keeps the session's
    /// user. Null when it worked, else one sentence (empty when there is nothing to say, e.g. cancelled in the browser).</summary>
    Task<string?> SignInAgainWithCore() => Task.FromResult<string?>("Not available.");
    /// <summary>What an invite link (or its token) is for.</summary>
    Task<PageToolResult<InviteLinkInfo>> LookUpInvite(string token) => Task.FromResult(PageToolResult<InviteLinkInfo>.Fail("Not available."));
    /// <summary>Accept it as the signed-in user; a workspace invite makes that workspace the open one.</summary>
    Task<PageToolResult<JoinedInfo>> AcceptInvite(string token) => Task.FromResult(PageToolResult<JoinedInfo>.Fail("Not available."));

    // ---- audit batch: task filters (every visible task with what the filters read), the notification inbox, the save state, the public share link, delete account ----
    /// <summary>Every task this person can see (top-level, open and recently done), with the fields the task view's filters, sort and groups read.</summary>
    IReadOnlyList<TaskFact> TaskFacts() => Array.Empty<TaskFact>();
    /// <summary>Read the teams, tags and the full tasks (a task's team) again; raises Changed when they arrive.</summary>
    void LoadTaskTeams() { }
    /// <summary>The inbox (newest first); <paramref name="before"/> asks for older ones. Online only.</summary>
    Task<PageToolResult<InboxPage>> LoadInbox(string? before) => Task.FromResult(PageToolResult<InboxPage>.Fail("Not available."));
    /// <summary>The bell's count; null when it can't be asked.</summary>
    Task<int?> UnreadCount() => Task.FromResult<int?>(null);
    Task MarkNotificationRead(string id) => Task.CompletedTask;
    /// <summary>Unread @mentions newer than <paramref name="seenAfter"/> (the missed-mention notice), or null when there are none or it can't be asked. Online only.</summary>
    Task<Notivelo.Windows.Text.MentionNotice?> MentionCatchUp(string? seenAfter) => Task.FromResult<Notivelo.Windows.Text.MentionNotice?>(null);
    /// <summary>The server and account the missed-mention marker is kept under; null when there is no signed-in account.</summary>
    string? MentionMarkerKey => null;
    Task MarkAllNotificationsRead() => Task.CompletedTask;

    // ---- Catch up (the core's catch_up_feed.rs): the bell's second tab, follow levels, the merged return toast, the settings. A source or server without it
    // answers "not supported" and the app looks as before (no tab, no Follow menu, no settings rows, today's mention toast). Never counts toward the badge. ----
    /// <summary>The Catch up tab's quiet count; <see cref="Notivelo.Windows.Text.CatchUpTab.Unsupported"/> without Catch up; null when it can't be asked (offline).</summary>
    Task<Notivelo.Windows.Text.CatchUpTab?> CatchUpCount() => Task.FromResult<Notivelo.Windows.Text.CatchUpTab?>(Notivelo.Windows.Text.CatchUpTab.Unsupported);
    /// <summary>The Catch up list (<paramref name="cursor"/>: the last answer's NextCursor; <paramref name="scope"/>: a notebook id). Offline: the kept list with Offline set.</summary>
    Task<PageToolResult<Notivelo.Windows.Text.CatchUpList>> CatchUpFeed(string? cursor, string? scope) =>
        Task.FromResult(new PageToolResult<Notivelo.Windows.Text.CatchUpList>(new Notivelo.Windows.Text.CatchUpList(false, false, false, "", Array.Empty<Notivelo.Windows.Text.CatchUpGroupInfo>(), 0, null)));
    /// <summary>The row's expanded edits line ("edited 4 paragraphs: “…”"). Online only.</summary>
    Task<PageToolResult<string>> CatchUpPageEdits(string pageId) => Task.FromResult(PageToolResult<string>.Fail("Not available."));
    /// <summary>Mark read: "all", a notebook id or a page id, up to the list's GeneratedAt (queued offline by the core).</summary>
    Task CatchUpMarkRead(string scope, string upTo) => Task.CompletedTask;
    /// <summary>The page was in the foreground for 3 s: it leaves Catch up (queued; never fails).</summary>
    Task CatchUpPageSeen(string pageId) => Task.CompletedTask;
    /// <summary>Every notebook (and page shared on its own) you share with someone, with its level; null when it can't be asked.</summary>
    Task<Notivelo.Windows.Text.FollowList?> FollowLevels() => Task.FromResult<Notivelo.Windows.Text.FollowList?>(Notivelo.Windows.Text.FollowList.Unsupported);
    /// <summary>Set a level (Follow ▸). Online only.</summary>
    Task<PageToolResult<Notivelo.Windows.Text.FollowItem>> SetFollowLevel(string id, Notivelo.Windows.Text.FollowLevelKind level) => Task.FromResult(PageToolResult<Notivelo.Windows.Text.FollowItem>.Fail("Not available."));
    /// <summary>The Catch up and push switches of Settings → Notifications.</summary>
    Task<PageToolResult<Notivelo.Windows.Text.CatchUpPrefs>> CatchUpSettings() => Task.FromResult(new PageToolResult<Notivelo.Windows.Text.CatchUpPrefs>(new Notivelo.Windows.Text.CatchUpPrefs(false, false, true, true, true)));
    Task<PageToolResult<Notivelo.Windows.Text.CatchUpPrefs>> UpdateCatchUpSettings(Notivelo.Windows.Text.CatchUpPrefsChange change) => Task.FromResult(PageToolResult<Notivelo.Windows.Text.CatchUpPrefs>.Fail("Not available."));
    /// <summary>The one return toast after <paramref name="awaySecs"/> away: mentions newer than <paramref name="mentionsSeenAfter"/> (as today) and, after 8 h, Catch up. Null: nothing to show.
    /// The default falls back to today's mention notice.</summary>
    async Task<Notivelo.Windows.Text.ReturnSummaryInfo?> CatchUpReturnSummary(ulong awaySecs, string? mentionsSeenAfter)
    {
        var m = await MentionCatchUp(mentionsSeenAfter);
        return m is null ? null : new Notivelo.Windows.Text.ReturnSummaryInfo(Notivelo.Windows.Text.MentionCatchUpRules.Text(m), m, 0, 0, 0, Notivelo.Windows.Text.BellTabKind.ForYou);
    }
    /// <summary>Take one out of the inbox on every device.</summary>
    Task DismissNotification(string id) => Task.CompletedTask;
    /// <summary>Take every read one out of the inbox ("Clear read").</summary>
    Task ClearReadNotifications() => Task.CompletedTask;
    /// <summary>The page bar's save state as last read; <see cref="RefreshSaveState"/> reads it again (a cheap call).</summary>
    SaveState SaveState => SaveState.Saved;
    Task RefreshSaveState() => Task.CompletedTask;
    /// <summary>Change the page's colour (kind "colour": none, yellow, green, blue, purple, pink, grey) or rule lines (kind "rules": none, lines, grid). Null: done; else a sentence.</summary>
    Task<string?> SetPageSetting(string pageId, string kind, string value) => Task.FromResult<string?>("Changing the page colour and rule lines isn't available here yet.");
    /// <summary>Everyone else who has the page open now (polled every 3 s while it is live); empty for a source with no presence.</summary>
    IReadOnlyList<PagePerson> PagePeople(string pageId) => Array.Empty<PagePerson>();

    /// <summary>The page's public link (null in the value: it is off).</summary>
    Task<PageToolResult<string?>> LoadShareLink(string pageId) => Task.FromResult(PageToolResult<string?>.Fail("Not available."));
    Task<PageToolResult<string>> CreateShareLink(string pageId) => Task.FromResult(PageToolResult<string>.Fail("Not available."));
    Task<PageToolResult<bool>> DeleteShareLink(string pageId) => Task.FromResult(PageToolResult<bool>.Fail("Not available."));
    Task<AccountResult<DeletionPreviewInfo>> LoadDeletionPreview() => Task.FromResult(AccountResult<DeletionPreviewInfo>.Off());
    /// <summary>Delete the account. A wrong password answers Code "wrong_password". On success the caller returns to the sign-in screen.</summary>
    Task<AccountResult<bool>> DeleteAccount(string password) => Task.FromResult(AccountResult<bool>.Off());

    /// <summary>A sentence for a toast from background work (a template filling its page).</summary>
    event Action<string>? Notice { add { } remove { } }

    // ---- left batch: box clipboard, templates, reminder toasts. Box calls are local edits of the open page (one undo step each); the rest go through the core. ----
    /// <summary>The clip (the core's <c>BoxesJson</c>) of boxes of the open page.</summary>
    PageToolResult<string> BoxClip(string pageId, IReadOnlyList<string> boxIds) => PageToolResult<string>.Fail("Not available.");
    /// <summary>Paste a clip: at (<paramref name="x"/>, <paramref name="y"/>) when both are given, else where it came from nudged down and right. The new box ids in clip order.</summary>
    PageToolResult<IReadOnlyList<string>> PasteBoxes(string pageId, string clipJson, double? x, double? y) => PageToolResult<IReadOnlyList<string>>.Fail("Not available.");
    PageToolResult<IReadOnlyList<string>> DuplicateBoxes(string pageId, IReadOnlyList<string> boxIds) => PageToolResult<IReadOnlyList<string>>.Fail("Not available.");
    /// <summary>Remove boxes with what they hold (the core's <c>DeleteBoxWithContent</c>).</summary>
    PageToolResult<bool> DeleteBoxesWithContent(string pageId, IReadOnlyList<string> boxIds) => PageToolResult<bool>.Fail("Not available.");
    /// <summary>Images phase B: the ids of the open page's picture boxes (the core's <c>PictureBoxIds</c>): drawn without a frame, as wide as their picture.</summary>
    IReadOnlyList<string> PictureBoxIds(string pageId) => Array.Empty<string>();
    /// <summary>Images phase B: move the picture that is top-level block <paramref name="index"/> of <paramref name="fromBox"/> into a box or onto the canvas
    /// (the core's <c>MoveImage</c>), one undo step. The id of the box the picture ends in.</summary>
    PageToolResult<string> MoveImage(string pageId, string fromBox, uint index, Notivelo.Native.ImageTarget to) => PageToolResult<string>.Fail("Not available.");
    /// <summary>Paste a clip with its tasks renamed (<paramref name="taskMap"/>: old id to new id, from <see cref="CloneClipTasks"/>).</summary>
    PageToolResult<IReadOnlyList<string>> PasteBoxes(string pageId, string clipJson, double? x, double? y, IReadOnlyDictionary<string, string> taskMap) => PasteBoxes(pageId, clipJson, x, y);
    /// <summary>New tasks like the clip's (the web's cloneTask) for pasting it onto <paramref name="pageId"/>: old id to new id; empty when there are none.</summary>
    Task<IReadOnlyDictionary<string, string>> CloneClipTasks(string pageId, string clipJson) => Task.FromResult<IReadOnlyDictionary<string, string>>(new Dictionary<string, string>());
    /// <summary>The tasks of deleted boxes go to the Trash (the web's deleteTasksRemovedFromPage).</summary>
    void TrashBoxTasks(IReadOnlyList<string> taskIds) { }
    /// <summary>A box delete undone: its tasks come back from the Trash without placing their lines again.</summary>
    void RestoreBoxTasks(IReadOnlyList<string> taskIds) { }
    /// <summary>The page tells an offline source how to read a box's text (the sample has no document to ask).</summary>
    void SetBoxTextProbe(Func<string, string>? probe) { }

    /// <summary>The templates offered in a section: the built-in three, then the workspace's saved ones (online).</summary>
    Task<PageToolResult<IReadOnlyList<Notivelo.Windows.Text.TemplateItem>>> LoadTemplates(string sectionId) => Task.FromResult(PageToolResult<IReadOnlyList<Notivelo.Windows.Text.TemplateItem>>.Fail("Not available."));
    /// <summary>A new page in the section started from a template (the id is the new page's).</summary>
    Task<TreeResult> CreatePageFromTemplate(string sectionId, Notivelo.Windows.Text.TemplateItem template) => Task.FromResult(new TreeResult(Error: "Not available."));
    /// <summary>Save the open page as a workspace template. Null: done; else a sentence.</summary>
    Task<string?> SaveAsTemplate(string pageId, string name) => Task.FromResult<string?>("Not available.");

    // ---- left2 batch: templates on an open page, rename / delete / scope, a default per section ----
    /// <summary>Every saved template of the workspace (the manager's list; built-ins aren't stored).</summary>
    Task<PageToolResult<IReadOnlyList<Notivelo.Windows.Text.TemplateItem>>> LoadSavedTemplates() => Task.FromResult(PageToolResult<IReadOnlyList<Notivelo.Windows.Text.TemplateItem>>.Fail("Not available."));
    Task<string?> RenameTemplate(string templateId, string name) => Task.FromResult<string?>("Not available.");
    Task<string?> DeleteTemplate(string templateId) => Task.FromResult<string?>("Not available.");
    /// <summary>Where a template is offered: the sections (with whether their subsections too); empty: everywhere.</summary>
    Task<string?> SetTemplateScope(string templateId, IReadOnlyList<(string SectionId, bool IncludeSub)> sections) => Task.FromResult<string?>("Not available.");
    Task<PageToolResult<Notivelo.Windows.Text.SectionDefault>> LoadSectionDefault(string sectionId) => Task.FromResult(PageToolResult<Notivelo.Windows.Text.SectionDefault>.Fail("Not available."));
    /// <summary>The section's own choice: inherit its parent's, no default, or a saved template (the core takes only workspace-visible saved ones).</summary>
    Task<string?> SetSectionDefault(string sectionId, Notivelo.Windows.Text.DefaultChoice choice, string? templateId) => Task.FromResult<string?>("Not available.");
    /// <summary>Put a template's boxes on the open page (one undo step), set its title and icon when the page has none, and say how to start blank again.</summary>
    Task<Notivelo.Windows.Text.TemplateApplied> ApplyTemplate(string pageId, Notivelo.Windows.Text.TemplateItem template) => Task.FromResult(new Notivelo.Windows.Text.TemplateApplied("Not available."));

    /// <summary>This source has reminders worth scheduling as local toasts.</summary>
    bool SchedulesReminders => false;
    /// <summary>The reminders of this person's open tasks that fire in the future.</summary>
    Task<IReadOnlyList<Notivelo.Windows.Text.ReminderEntry>> UpcomingReminders() => Task.FromResult<IReadOnlyList<Notivelo.Windows.Text.ReminderEntry>>(Array.Empty<Notivelo.Windows.Text.ReminderEntry>());
    /// <summary>Snooze with a push's token (the core's <c>SnoozeReminder</c>; no session needed). Null: done; else a sentence.</summary>
    Task<string?> SnoozeReminder(string snoozeToken, string option) => Task.FromResult<string?>("Not available.");

    // ---- left3: workspaces, teams, tags, activity and other people's carets (the core's apple-left3 calls; online only: offline the core calls answer a sentence and change nothing) ----
    Task<string?> CreateWorkspace(string name) => Task.FromResult<string?>("Not available.");
    // ---- workspace icon, colour and order (the core's workspace_look; parity gap 54) ----
    /// <summary>Icon and colour by workspace id; a workspace without an entry is drawn as the plain folder.</summary>
    IReadOnlyDictionary<string, WsLook> WorkspaceLooks => WorkspaceLookRules.None;
    /// <summary>The icons, colours and order again from the server (at start and when Settings › Workspaces opens); a failure keeps what is shown.</summary>
    Task RefreshWorkspaceLooks() => Task.CompletedTask;
    /// <summary>A new workspace with an icon and colour (null: the folder, no colour).</summary>
    Task<string?> CreateWorkspace(string name, string? icon, string? color) => CreateWorkspace(name);
    /// <summary>Set a workspace's icon and colour (owners and admins; null resets). A sentence on failure.</summary>
    Task<string?> SetWorkspaceLook(string workspaceId, string? icon, string? color) => Task.FromResult<string?>("Not available.");
    /// <summary>Move a workspace one step up (-1) or down (+1) in your own order, kept on this device and with your account.</summary>
    Task<string?> MoveWorkspace(string workspaceId, int delta) => Task.FromResult<string?>("Not available.");
    /// <summary>What is typed as an icon: "emoji:…" for one emoji, else null.</summary>
    string? WorkspaceEmojiIcon(string typed) => WorkspaceLookRules.EmojiIcon(typed);
    /// <summary>Rename the open workspace (owners and admins).</summary>
    Task<string?> RenameWorkspace(string name) => Task.FromResult<string?>("Not available.");
    /// <summary>Delete the open workspace and everything in it (owners only); the source then shows another one.</summary>
    Task<string?> DeleteWorkspace() => Task.FromResult<string?>("Not available.");
    Task<PageToolResult<IReadOnlyList<TeamDetail>>> LoadTeams() => Task.FromResult(PageToolResult<IReadOnlyList<TeamDetail>>.Fail("Not available."));
    Task<string?> CreateTeam(string name, string? parentId) => Task.FromResult<string?>("Not available.");
    Task<string?> RenameTeam(string teamId, string name) => Task.FromResult<string?>("Not available.");
    Task<string?> DeleteTeam(string teamId) => Task.FromResult<string?>("Not available.");
    Task<string?> RecolorTeam(string teamId, string color) => Task.FromResult<string?>("Not available.");
    Task<string?> SetTeamMembers(string teamId, IReadOnlyList<string> userIds) => Task.FromResult<string?>("Not available.");
    Task<PageToolResult<IReadOnlyList<TagInfo>>> LoadTags() => Task.FromResult(PageToolResult<IReadOnlyList<TagInfo>>.Fail("Not available."));
    Task<string?> RenameTag(string tagId, string name) => Task.FromResult<string?>("Not available.");
    Task<string?> RecolorTag(string tagId, string color) => Task.FromResult<string?>("Not available.");
    Task<string?> DeleteTag(string tagId) => Task.FromResult<string?>("Not available.");
    /// <summary>Live tasks per tag of the open workspace, fresh from the server (tag id → count); null when it can't say (offline, an older server).</summary>
    Task<IReadOnlyDictionary<string, int>?> LoadTagUsage() => Task.FromResult<IReadOnlyDictionary<string, int>?>(null);
    /// <summary>A tag by name with a starting colour (#rrggbb); the name that exists in any case answers that tag.</summary>
    Task<TagInfo?> CreateTag(string name, string? color) => CreateTag(name);
    /// <summary>The open workspace's activity, newest first; <paramref name="before"/> is the id of the oldest entry you have (the next older page); empty: the end.</summary>
    Task<PageToolResult<IReadOnlyList<ActivityItem>>> LoadActivity(long? before) => Task.FromResult(PageToolResult<IReadOnlyList<ActivityItem>>.Fail("Not available."));

    /// <summary>Other people's carets and selections on the open page (polled with the presence).</summary>
    IReadOnlyList<RemoteCaret> RemoteCarets(string pageId) => Array.Empty<RemoteCaret>();
    /// <summary>Raised on any thread when <see cref="RemoteCarets"/> changed.</summary>
    event Action? CaretsChanged { add { } remove { } }
    /// <summary>Our caret in a box for the others' screens (view offsets); sent off the UI thread, at most every 100 ms.</summary>
    void SetLocalCaret(string pageId, string boxId, int anchor, int head) { }
    void ClearLocalCaret(string pageId) { }

    // ---- left4: saved task views and backlinks (the core's apple-left4 calls; online only) and bulk task edits (the server has no bulk route: these loop over the single calls) ----
    /// <summary>The open workspace's saved task views as last read (the person's own and shared ones).</summary>
    IReadOnlyList<SavedView> SavedViews => Array.Empty<SavedView>();
    /// <summary>The source can keep saved views (a live account with the left4 core, or the sample).</summary>
    bool CanSaveViews => false;
    /// <summary>Read the saved views again (once per workspace unless <paramref name="force"/>); raises Changed when they arrive.</summary>
    void LoadSavedViews(bool force = false) { }
    Task<PageToolResult<SavedView>> CreateSavedView(string name, string queryJson, bool shared) => Task.FromResult(PageToolResult<SavedView>.Fail("Saved views aren't available here."));
    /// <summary>Change a view's name, query or sharing (null: keep). Null result: done; else a sentence.</summary>
    Task<string?> UpdateSavedView(string id, string? name = null, string? queryJson = null, bool? shared = null) => Task.FromResult<string?>("Saved views aren't available here.");
    Task<string?> DeleteSavedView(string id) => Task.FromResult<string?>("Saved views aren't available here.");
    /// <summary>Pages with a [[link]] to this page, newest edit first.</summary>
    Task<PageToolResult<IReadOnlyList<BacklinkItem>>> LoadBacklinks(string pageId) => Task.FromResult(PageToolResult<IReadOnlyList<BacklinkItem>>.Fail("Backlinks aren't available here."));
    /// <summary>The same change on several tasks (each shown at once, then sent). Returns the tasks as they were, for an Undo.</summary>
    IReadOnlyList<(string Id, TaskPatch Undo)> BulkUpdateTasks(IReadOnlyList<string> ids, TaskPatch patch)
    {
        var was = new List<(string, TaskPatch)>();
        foreach (var id in ids)
        {
            if (GetTaskDetail(id) is { } d) was.Add((id, TaskPatches.Undo(patch, d)));
            UpdateTask(id, patch);
        }
        return was;
    }
    void BulkDeleteTasks(IReadOnlyList<string> ids) { foreach (var id in ids) DeleteTask(id); }

    // ---- task model (docs/rewrite/status/notes/task-model-native.md; Data/TaskModel.cs): where tasks are, the task clipboard, one delete to Trash ----
    /// <summary>Ask once whether the server has the task model (<c>Core.TaskModelSupported</c>); sets <see cref="NoteTasks.Supported"/>.</summary>
    void CheckTaskModel() { }
    /// <summary>Put tasks on the task clipboard (<c>Core.TaskClipboard</c>): the payload, HTML and text to write. A cut sets the pending cut.</summary>
    Notivelo.Native.TaskClipData? ClipTasks(Notivelo.Native.TaskClipOp op, IReadOnlyList<string> ids, string? fromPageId, string? fragmentJson) => null;
    /// <summary>Esc, or another app took the clipboard: the cut is off.</summary>
    void CancelTaskCut() { }
    /// <summary>Paste a task clipboard at a spot (a page, a task's notes) or nowhere (the Tasks view).</summary>
    Task<TaskOutcome> PasteTasks(Notivelo.Native.TaskClip clip, Notivelo.Native.TaskPlace? to) => Task.FromResult(TaskOutcome.Fail("Not available."));
    Task<TaskOutcome> MoveTasks(IReadOnlyList<string> ids, Notivelo.Native.TaskPlace to) => Task.FromResult(TaskOutcome.Fail("Not available."));
    /// <summary>The bulk bar's "Move to workspace": the tasks go to another workspace, off any page (a subtask picked with its parent goes with it; tasks already
    /// there stay). <see cref="TaskOutcome.Ids"/>: the tasks that moved (none: nothing was to move).</summary>
    Task<TaskOutcome> MoveTasksToWorkspace(IReadOnlyList<string> ids, string workspaceId) => Task.FromResult(TaskOutcome.Fail("Not available."));
    /// <summary>"Break free from page".</summary>
    Task<TaskOutcome> DetachTasks(IReadOnlyList<string> ids) => Task.FromResult(TaskOutcome.Fail("Not available."));
    /// <summary>The bulk bar's Complete or Reopen: one request, one Undo.</summary>
    Task<TaskOutcome> BulkTasks(IReadOnlyList<string> ids, Notivelo.Native.TaskBulkAction action) => Task.FromResult(TaskOutcome.Fail("Not available."));
    /// <summary>The one delete: to Trash, with Undo.</summary>
    Task<TaskOutcome> TrashTasks(IReadOnlyList<string> ids) => Task.FromResult(TaskOutcome.Fail("Not available."));
    /// <summary>The toast's Undo of a task change. Null: done; else a sentence.</summary>
    Task<string?> UndoTasks(Notivelo.Native.TaskUndo undo) => Task.FromResult<string?>("Not available.");
    /// <summary>A task's subtasks, finished ones last (the task list's "▸ N subtasks"; finished ones are listed too, as on the web, despite the name).</summary>
    IReadOnlyList<TaskItem> OpenSubtasks(string parentId) => Array.Empty<TaskItem>();

    // ---- left8: feedback, export my data and a page in the Trash (apple-left6's core calls; online only) ----
    /// <summary>"Send feedback" (1 to 4000 characters, five an hour): <paramref name="page"/> is the in-app path the person is on. Null: sent; else a sentence.</summary>
    Task<string?> SendFeedback(string message, string? page) => Task.FromResult<string?>("Sending feedback isn't available here.");
    /// <summary>"Export my data": the zip of everything the person owns, with the name the server suggests.</summary>
    Task<AccountResult<ExportedData>> ExportMyData() => Task.FromResult(AccountResult<ExportedData>.Off());
    // ---- left16: export and import a workspace (apple-left14's core calls: the web's WorkspaceData) ----
    /// <summary>"Export workspace": the zip of the open workspace (owners and admins), with the name the server suggests.</summary>
    Task<AccountResult<ExportedData>> ExportWorkspace() => Task.FromResult(AccountResult<ExportedData>.Off());
    /// <summary>"Import from export": a new workspace from an export zip, opened afterwards. The value is its name.</summary>
    Task<AccountResult<string>> ImportWorkspace(byte[] zip) => Task.FromResult(AccountResult<string>.Off());
    /// <summary>The page is one of the workspace's pages in the Trash (it opens read-only; its tasks stay usable).</summary>
    bool IsTrashedPage(string pageId) => false;
    /// <summary>Put a trashed page back (its notebook may be in the Trash too: the server says so). On success the page opens editable; <c>Note</c> says where it went when its old place was gone.</summary>
    Task<TreeResult> RestoreTrashedPage(string pageId) => Task.FromResult(new TreeResult(Error: "Not available."));
    // ---- admin stats: the server's health and usage numbers (the core's is_server_admin / server_admin_stats; online only, nothing stored) ----
    /// <summary>The signed-in person runs this server (GET /admin/me). False offline, on a refusal or on any error: Settings then hides "Admin stats".</summary>
    Task<bool> IsServerAdmin() => Task.FromResult(false);
    /// <summary>One read of the server's numbers (admins only); a sentence on failure.</summary>
    Task<PageToolResult<Notivelo.Native.AdminStats>> LoadServerStats() => Task.FromResult(PageToolResult<Notivelo.Native.AdminStats>.Fail("Not available."));

    // ---- unified workspaces (phase 5): no switching. CurrentWorkspaceId is now the workspace of what is in hand (the open notebook), never picked by the user. ----
    /// <summary>The notebook dropdown: one group per workspace (in workspace order) with its notebooks.</summary>
    IReadOnlyList<WorkspaceGroup> NotebookGroups => Workspaces.Select(w => new WorkspaceGroup(w.Id, w.Name, w.Role, w.Id == DefaultWorkspaceId,
        w.Id == CurrentWorkspaceId ? Notebooks : Array.Empty<Notebook>(), Array.Empty<OtherNotebookInfo>())).ToList();
    /// <summary>Show a notebook of any workspace (the workspace in hand follows it).</summary>
    void OpenNotebook(string workspaceId, string notebookId) { if (workspaceId != CurrentWorkspaceId) SelectWorkspace(workspaceId); SelectNotebook(notebookId); }
    /// <summary>A page of a workspace other than the one in hand, as a row shows it (the Favourites list every workspace's pages); null when no loaded tree has it.</summary>
    PageSummary? PageElsewhere(string pageId) => null;
    /// <summary>The workspace a page belongs to (null: not in any loaded tree).</summary>
    string? WorkspaceOfPage(string pageId) => CurrentWorkspaceId;
    /// <summary>Make the page's workspace the one in hand (opening a page from search, a task or a link).</summary>
    void FollowPage(string pageId) { if (WorkspaceOfPage(pageId) is { } ws && ws != CurrentWorkspaceId) SelectWorkspace(ws); }
    /// <summary>Where new standalone tasks land when no single workspace chip is on (Settings › Workspaces "Default").</summary>
    string? DefaultWorkspaceId => Workspaces.FirstOrDefault()?.Id;
    Task<string?> SetDefaultWorkspace(string workspaceId) => Task.FromResult<string?>("Not available.");
    /// <summary>The account-wide calls are used (the server has "unified").</summary>
    bool UnifiedServer => false;
    /// <summary>Settings › Workspaces › one workspace: the workspace its People, Teams, Tags, Notebooks, General, Activity and Trash panels act on (null: the one in hand).</summary>
    void FocusWorkspace(string? workspaceId) { }
    string? FocusedWorkspaceId => CurrentWorkspaceId;
    /// <summary>The task list's workspace chips (empty: all workspaces).</summary>
    IReadOnlyList<string> TaskWorkspaceFilter => Array.Empty<string>();
    void SetTaskWorkspaceFilter(IReadOnlyList<string> workspaceIds) { }
    /// <summary>A new notebook in a workspace, private to its creator (the Share dialog opens next).</summary>
    async Task<TreeResult> CreateNotebookIn(string workspaceId, string name)
    {
        if (workspaceId != CurrentWorkspaceId) SelectWorkspace(workspaceId);
        return await CreateNotebook(name);
    }
    /// <summary>Search across workspaces (<paramref name="workspaceIds"/> empty: all).</summary>
    Task<SearchOutcome?> SearchAllAsync(string query, IReadOnlyList<string> workspaceIds) => SearchAsync(query);
    Task<PageToolResult<NotebookGrantsInfo>> LoadGrants(string notebookId) => Task.FromResult(PageToolResult<NotebookGrantsInfo>.Fail("Not available."));
    Task<PageToolResult<NotebookGrantsInfo>> AddGrant(string notebookId, GrantKind kind, string principalId, GrantLevel role) => Task.FromResult(PageToolResult<NotebookGrantsInfo>.Fail("Not available."));
    Task<PageToolResult<NotebookGrantsInfo>> RemoveGrant(string notebookId, GrantKind kind, string principalId) => Task.FromResult(PageToolResult<NotebookGrantsInfo>.Fail("Not available."));
    Task<PageToolResult<ShareCandidatesInfo>> LoadShareCandidates(string workspaceId) => Task.FromResult(PageToolResult<ShareCandidatesInfo>.Fail("Not available."));
    Task<PageToolResult<IReadOnlyList<AdminNotebookInfo>>> LoadAdminNotebooks(string workspaceId) => Task.FromResult(PageToolResult<IReadOnlyList<AdminNotebookInfo>>.Fail("This needs a newer server."));
    /// <summary>Moves a notebook to another workspace (POST /notebooks/:id/move-workspace). A dry run answers what the move would change and moves nothing; the real call
    /// then refreshes the trees. Notebook menu "Move to workspace…" and a drop on a workspace group in the notebook dropdown.</summary>
    Task<PageToolResult<NotebookMovePlan>> MoveNotebookToWorkspace(string notebookId, string workspaceId, bool dryRun) => Task.FromResult(PageToolResult<NotebookMovePlan>.Fail("Not available."));
    Task<string?> TakeOverNotebook(string notebookId) => Task.FromResult<string?>("This needs a newer server.");
    // ---- request access to a notebook (the web's v1.5.40; Data/AccessRequests.cs) ----
    /// <summary>My pending requests, both ways; not Supported on a server without the feature (and in the sample).</summary>
    Task<PageToolResult<AccessRequestsInfo>> LoadAccessRequests() => Task.FromResult(new PageToolResult<AccessRequestsInfo>(AccessRequestsInfo.None));
    /// <summary>One request, for who asked or who can decide it; Code "missing" when there is none to see.</summary>
    Task<PageToolResult<AccessRequestInfo>> LoadAccessRequest(string id) => Task.FromResult(PageToolResult<AccessRequestInfo>.Fail("Not available."));
    /// <summary>Ask for a notebook by its id, or by a page in it; <paramref name="askRole"/> is an index of AccessRequestRules.AskRoles.</summary>
    Task<PageToolResult<AccessRequestInfo>> RequestAccess(string? notebookId, string? pageId, int askRole, string message) => Task.FromResult(PageToolResult<AccessRequestInfo>.Fail("Not available."));
    /// <summary>Approve with a role (an index of AccessRequestRules.DecideRoles), or decline (null).</summary>
    Task<PageToolResult<AccessRequestInfo>> DecideAccessRequest(string id, int? role) => Task.FromResult(PageToolResult<AccessRequestInfo>.Fail("Not available."));
    Task<string?> WithdrawAccessRequest(string id) => Task.FromResult<string?>("Not available.");
    /// <summary>The id was made on this device and the server doesn't know it yet (a notebook made offline can't be shared until the sync remaps it).</summary>
    bool IsLocalId(string id) => false;
    /// <summary>The workspace a notebook belongs to.</summary>
    string? WorkspaceOfNotebook(string notebookId) => NotebookGroups.FirstOrDefault(g => g.Notebooks.Any(n => n.Id == notebookId))?.Id;
    // ---- batch task changes on Undo/Redo ----
    /// <summary>Put a batch task change on Undo (on <paramref name="pageId"/>'s history, ordered with its typing and boxes; null: the Tasks views').
    /// The result is the toast's Undo.</summary>
    Action KeepTaskStep(string? pageId, Func<Task<string?>> back, Func<Task<string?>> again, Action<string> failed) => () => _ = back();
    /// <summary>Undo (or redo) the last batch task change made off a page. False: there was none.</summary>
    bool StepTasks(bool undo) => false;
    // ---- tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md; the core's rewrite/tasks-ws-core calls) ----
    /// <summary>Make a personal view above workspaces: <paramref name="workspaceIds"/> empty = all; <paramref name="calendar"/>: it shows as a calendar
    /// (<paramref name="calendarMode"/> "week" or "month").</summary>
    Task<PageToolResult<SavedView>> CreateSavedViewIn(string name, string queryJson, IReadOnlyList<string> workspaceIds, bool calendar, string? calendarMode) =>
        CreateSavedView(name, queryJson, false);
    /// <summary>Change a saved view (see <see cref="SavedViewChange"/>). Null: done; else a sentence.</summary>
    Task<string?> ChangeSavedView(string id, SavedViewChange change) =>
        UpdateSavedView(id, change.Name, change.QueryJson, change.ShareIn is not null ? true : change.Unshare ? false : null);
    /// <summary>The tags of the selected workspaces (one per id; pickers merge them by name).</summary>
    IReadOnlyList<TagInfo> TaskTags() => Tags();
    /// <summary>The teams of the selected workspaces (one per id, with their parents; pickers merge them by name).</summary>
    IReadOnlyList<TeamInfo> TaskTeams() => Teams();
    /// <summary>The people of the selected workspaces, once each (ids are global).</summary>
    IReadOnlyList<MemberInfo> TaskMembers() => Members();
    /// <summary>Read the filter lists (people, tags, teams) of the selected workspaces again; raises Changed when they arrive.</summary>
    void LoadTaskFacets() { }
    /// <summary>The user's role in a workspace (null: the one in hand).</summary>
    string? RoleIn(string? workspaceId) => workspaceId is null ? WorkspaceRole : Workspaces.FirstOrDefault(w => w.Id == workspaceId)?.Role;
    /// <summary>Where quick add may put a task given the Tasks filter, and the workspace it starts on.</summary>
    QuickAddTargetsInfo QuickAddTargets() => TasksAcrossRules.QuickAddTargets(Workspaces, TaskWorkspaceFilter, null, DefaultWorkspaceId);
    /// <summary>The same field change on picked tasks of any workspace; the ones the user can't change are left alone and counted.</summary>
    Task<BulkReport> BulkPatchAcross(IReadOnlyList<string> ids, TaskPatch patch)
    {
        var (ok, viewOnly) = TasksAcrossRules.Partition(ids, id => FindTask(id)?.Editable);
        var was = ok.Count == 0 ? Array.Empty<(string Id, TaskPatch Undo)>() : BulkUpdateTasks(ok, patch);
        Func<Task<string?>>? undo = was.Count == 0 ? null : () => { foreach (var (id, u) in was) UpdateTask(id, u); return Task.FromResult<string?>(null); };
        return Task.FromResult(new BulkReport(null, ok.Count, viewOnly, Undo: undo, Again: () => BulkPatchAcross(ids, patch)));
    }
    /// <summary>Complete or reopen picked tasks of any workspace (view-only ones are counted, not changed).</summary>
    Task<BulkReport> BulkCompleteAcross(IReadOnlyList<string> ids, bool done) => BulkPatchAcross(ids, new TaskPatch(Done: done));
    /// <summary>Add or remove the tag called <paramref name="tagName"/> on picked tasks: each gets its own workspace's tag of that name; existing tags only
    /// (a workspace without one is counted as missing).</summary>
    Task<BulkReport> BulkTagAcross(IReadOnlyList<string> ids, string tagName, bool add)
    {
        var (ok, viewOnly) = TasksAcrossRules.Partition(ids, id => FindTask(id)?.Editable);
        var key = TasksAcrossRules.NameKey(tagName);
        var tag = TaskTags().FirstOrDefault(t => TasksAcrossRules.NameKey(t.Name) == key);
        if (tag is null) return Task.FromResult(new BulkReport(null, 0, viewOnly, Missing: ok.Count));
        var changed = 0;
        foreach (var id in ok)
        {
            var own = GetTaskDetail(id)?.TagIds ?? Array.Empty<string>();
            var next = add ? BulkRules.ChangeTags(own, new[] { tag.Id }, Array.Empty<string>()) : BulkRules.ChangeTags(own, Array.Empty<string>(), new[] { tag.Id });
            if (next.SequenceEqual(own)) continue;
            UpdateTask(id, new TaskPatch(TagIds: next));
            changed++;
        }
        return Task.FromResult(new BulkReport(null, changed, viewOnly));
    }
    /// <summary>Bulk Assign's people: everyone in the picked tasks' workspaces, with the workspaces each is not in (shown disabled).</summary>
    Task<IReadOnlyList<AssignCandidateInfo>> AssignCandidates(IReadOnlyList<string> ids) =>
        Task.FromResult<IReadOnlyList<AssignCandidateInfo>>(TaskMembers().Where(m => m.Role != "viewer").Select(m => new AssignCandidateInfo(m.Id, m.Name, m.Email, m.Color, Array.Empty<string>())).ToList());

    /// <summary>Teams of any workspace (the New task audience picker).</summary>
    Task<IReadOnlyList<TeamInfo>> TeamsOf(string workspaceId) => Task.FromResult(workspaceId == CurrentWorkspaceId ? Teams() : (IReadOnlyList<TeamInfo>)Array.Empty<TeamInfo>());

    TaskCounts GetTaskCounts();
    TodayStats GetTodayStats();
    string TasksSubtitle(TaskViewKind view);
    IReadOnlyList<TaskGroup> GetTaskGroups(TaskViewKind view);
    event EventHandler? Changed;
}
