# User guide

A short tour of Notivelo for the team. Shortcuts use ⌘ (Mac). On Windows and Linux, use Ctrl instead.

## The basics: workspaces, notebooks, sections, pages

- A **workspace** is a team or a context (yours, "Demo Team", …). Switch workspaces from the name at the top of the sidebar.
- A workspace holds **notebooks**, a notebook holds **sections**, and a section holds **pages**. Pages are where you write.
- Create one with **+** next to *Notebooks* in the sidebar, or press **N** for a new page.
- Drag things in the sidebar to reorder them or move them between sections and notebooks. Right-click (or use ⋯) to rename, move, copy, add to favourites or delete.
- **Favourites** and **Recent** at the top of the sidebar get you back to pages quickly. Drag the sidebar's edge to resize it; ⌘\ hides it.

## Writing

- Just type. Everything saves automatically ("Saved" at the top right), and other people's edits and cursors show up live.
- Press **/** for the block menu: text, headings 1–3, bulleted, numbered and checklist lists, task, table, callout, toggle, quote, code block, divider, image, file attachment and link.
- Markdown shortcuts work: `#`, `##`, `###` for headings, `-` or `*` for bullets, `1.` for numbers, `>` for quotes, ``` for code.
- A new, empty page offers **Start with a template**: meeting notes, project, or daily journal, followed by **Your templates**, the ones saved in this workspace.
- **Save your own template:** open the page's ⋯ menu and choose **Save as template…**. Everyone in the workspace can then use it (a page in a *private* notebook makes a template only you can see). Tasks on the page become **new tasks** each time the template is used (title, priority, notes and subtasks only, open, assigned to you, no due date), and attachments are copied. The original page and tasks are never touched. In the picker, the pencil renames a template and the bin deletes it; only its creator or a workspace admin sees those buttons. Pages already made from it keep their content.
- Type **`[[`** to link to another page: pick one, or type a new title to create that page. Each page's **Linked from** panel lists the pages that link to it.
- **⌘K** while text is selected makes a web link. Drag the handle at the left of a block to move it. Drag an image's corner to resize it.
- **Version history:** the page's ⋯ menu → *Version history* lists automatic snapshots. Preview any of them and **Restore** it; restoring is one edit that everyone sees, and it can be undone.
- The app opens offline, even from a cold start. Pages you've opened stay editable offline and sync when you reconnect; tasks are read-only offline. A banner tells you when you're offline, and a prompt offers to reload when a new version of the app is available.

## Comments and mentions

- Select text and click **Comment** in the formatting bubble to start a thread on it. The comments panel shows every thread on the page; reply there, **resolve** a thread when it's done, or reopen it.
- Type **@** and a name in a comment to mention someone. A notification inbox to collect mentions and replies is on its way.

## Tasks inside notes

- Type **`/task`** and press Enter to insert a task, or put the cursor on any line and press **⌘↵** to turn it into one.
- A task in a note is **the real task**. Its due date, assignee, priority and done state are the same wherever it appears: in the note, on Today, on the calendar. Check it off anywhere and it's done everywhere.
- Click a task's chips (date, flag, avatar) to change them, or open it for details: description, reminders and recurrence.
- The **Tasks on this page** panel (the icon at the top right of a page) lists the page's tasks.
- Deleting a task line from a note deletes the task: select any number of lines and press Backspace or Delete, as with bullets. Deleting a text box deletes its tasks too. Undo (Ctrl+Z / ⌘Z) brings them back. Cutting a task line keeps the task, so you can paste it into another note. Deleting a page doesn't delete its tasks: they become standalone tasks.

## Quick add

Press **Q** anywhere (or use *Add task* in the sidebar) and type naturally. The recognised parts are highlighted and removed from the title.

| You type | Meaning |
|---|---|
| `today`, `tomorrow`, `fri`, `next week`, `in 3 days`, `jan 15` | due date |
| `3pm`, `at 14:30` | due time |
| `p1` … `p4` | priority (p1 = urgent) |
| `every day`, `every weekday`, `every 2 weeks`, `monthly`, `every 2 weeks on mon,thu`, `every month on the 15th`, `every 2nd tuesday`, `every last friday` | repeat |
| `until 2026-12-31`, `for 10 times`, `after completion` | how the repeat ends, or "count from when I finished it" |
| `@sam`, `@me` | assignee |

Example: `Send invoice tomorrow 3pm p1 @sam every month`.

The desktop app also has a **global quick capture**: ⌥⌘N (Ctrl+Alt+N on Windows) works even when the app is in the background. Tab switches between adding a task and a note.

## The dashboard

| View | Shows |
|---|---|
| **Today** | Your tasks due today, plus anything overdue |
| **My Tasks** | Everything assigned to you (or unassigned tasks you created) |
| **Upcoming** | The next two weeks, day by day, then later |
| **Team** | Everyone's tasks, grouped by person |
| **All Tasks** | Every task you can see, with filters, sorting and grouping |
| **Completed** | What's been done, newest first |

The sidebar counts show how many tasks are in Today, My Tasks and Upcoming, across the workspaces you're showing.

- **List or Calendar:** every view can be shown as a list or as a calendar (the **List | Calendar** switch next to the view's title, the ribbon, or **G C**; on phones, the calendar button in the top bar). The calendar shows the same tasks as the list, with the same filters: dated tasks on a month or week grid, undated ones in the *No date* tray. Drag a task to another day to reschedule it, or onto *No date* to clear the date. Double-click a day to add a task. Phones show a week at a time. (Old Calendar links open My Tasks as a calendar.)
- **Several workspaces:** the workspace chips (or the ribbon's workspace menu) pick which workspaces' tasks you see: all of them, or a few. Filters, grouping and counts cover what you pick. People are listed once; tags and teams with the same name in different workspaces count as one. New tasks go to the one workspace you're showing; with several, quick add asks which (it remembers your last choice). Tasks in a workspace where you're a viewer stay read-only, and bulk actions skip them and say how many.
- **Today** opens with a small progress strip: what you've finished today, what's left, your streak, and the last 7 days.
- **Work from the keyboard:** J/K move between tasks, X completes, D/A/1–4 set date, assignee and priority, and R renames (see *Keyboard shortcuts*).
- **Bulk actions:** select several tasks (S, ⌘-click or Shift-click) and use the bar that appears to complete, reschedule, assign, reprioritise or delete them all at once. One Undo reverts the whole batch.
- **Saved views:** set up any view (filters, search, sorting, grouping, list or calendar, and the workspaces shown), then save it as a named view (ribbon → *Save*, or the view menu on phones). Your views are listed under **My views** in the Tasks panel on every device, whichever workspace you're in. Owners and admins can share a view with everyone in one of their workspaces; it's always listed under **Shared in** that workspace for every member, whichever workspaces are ticked, and sharing a view that covers several workspaces narrows it to that one. If every workspace a view picked is deleted, the view stays and asks you to pick workspaces again.
- **Bulk assign and tags across workspaces:** people who aren't in every selected task's workspace are shown greyed out (*Not in …*). Tagging gives each task the tag of that name in its own workspace; tasks whose workspace has no such tag are skipped.
- **Subtasks:** open a task and add subtasks in its *Subtasks* section (quick-add syntax works there too). The parent shows progress, e.g. `2/5`. Subtasks are one level deep and live in their parent's note.

## Recurring tasks and reminders

- Set a repeat in quick add (above) or in the task's details. Completing a recurring task moves the **same task** to its next date. Its note link and reminders come along, and the finished occurrence is kept in Completed.
- **Reminders:** in a task's details, add one at a fixed time, or "N minutes before" the due time. Tasks with a date but no time use your default reminder time.
- Reminders arrive as browser notifications (allow them when asked), mobile push in the app, and/or email. Notifications can be snoozed for 10 minutes, 1 hour or until tomorrow.
- **Settings → Notifications:**
  - your time zone and default reminder time;
  - email reminders on or off;
  - a **daily digest** email of what's due;
  - **quiet hours** per workspace (reminders wait until they end);
  - a private **calendar feed** link to subscribe to from Apple or Google Calendar.

## Your account

- **Settings → Profile:** your name, avatar colour and password (*Change password*).
- **Delete your account:** Settings → Profile → **Delete account** (at the bottom). It lists what will happen, then asks for your password. Deleted: your sign-in, the private notebooks only you can open with their pages, tasks, comments and files, your private tasks, reminders, notifications and devices. A private notebook you shared with people or a group stays for them (the people you gave edit access by name can manage it from then on; if there are none, an owner or admin of the workspace can take it over. Someone who is only a viewer in the workspace can't edit whatever you gave them, and doesn't become a manager; the same goes for people who can edit only through a group); a page you shared on its own, in a notebook only you can open, is deleted with that notebook. Stays: what you shared with others, such as notes, tasks, comments and files in workspaces that continue; they show "Deleted user" as the author, and tasks assigned to you become unassigned. Workspaces you own: if another owner exists they carry on; otherwise the longest-standing admin becomes the owner, or, without an admin, the member who has been in it longest. A workspace other people are in is never deleted with your account: if only viewers are left, it stays for them without an owner (make someone an owner first if you want it looked after). A workspace nobody else is in is deleted with your account. You are signed out everywhere, and deleting can't be undone. No email is sent. **If you sign in with your Notivelo account** (the shared sign-in): the button takes you to your Notivelo account page, because deleting it deletes the whole account, in every app that uses it, not only Notivelo. There you sign in again and type DELETE; when you confirm, you are signed out everywhere, and the account is deleted 30 days later; until then you can cancel with the link in the email you get. It is refused while you are the only owner of an organisation that other people still use.
- **Forgot your password?** Use the link on the sign-in screen. You'll get an email with a reset link.
- **Privacy and Terms:** the **Privacy** and **Terms** links on the sign-in screen and in Settings → About open the Privacy Policy and Terms of Service. They are public pages (`/privacy`, `/terms`) that anyone can read without an account. Creating an account means you agree to them.
- **Confirm your email:** when you create an account on a server with open sign-up, we email you a link ("Confirm your email for Notivelo"). Until you open it you only see a **Check your email** screen: tap **Resend email** if it hasn't arrived (you can ask once a minute; the newest link is the only one that works), **I've verified, continue** after opening the link (on any device), or **Sign out** if you typed the wrong address. The link works once, for 24 hours. If you were invited to a workspace, you join it as soon as your email is confirmed. If you forget your password and use the reset link from your email, that also confirms your address. **Accounts that are still unconfirmed after 7 days are deleted automatically** (with anything in them), so sign up again if that happens. Accounts made by invitation-only sign-up, and accounts that existed before this feature, don't need this step.

## Backup and import

- **Export a workspace** (owners and admins): Settings → General → **Backup and import** → **Export workspace**. You get a `.zip` with every page as a Markdown file, all tasks, attachments, templates and a full backup of the pages. Only what you can see is included: private notebooks are in only if they are yours or shared with you.
- **Import** (anyone): **Import from export…** picks such a `.zip` and creates a **new** workspace from it, owned by you; nothing existing is changed. Tasks assigned to you (same email) stay assigned to you; other people's assignments are dropped, and you invite people again from Settings → Members. Unsafe links and images in the file are removed.
- **Limits:** a file can be up to **100 MB**. You can export 6 times an hour and import 3 times an hour, and the server runs one import at a time; if you hit a limit you'll see when to try again.

### Import from OneNote

If your server has it switched on, Settings → General shows **Import from OneNote** (members, admins and owners; not viewers).

1. Click **Import from OneNote…**. A Microsoft sign-in opens in your browser; sign in with your personal or work/school account and allow Notivelo to **read your notebooks** (it can't change them).
2. You come back to Settings with a list of your notebooks and the Microsoft account you signed in with. Check that it's **your** account (tick the box), tick the notebooks you want, and click **Import**.
3. A progress line shows notebooks, pages, images, attachments and tasks as they're imported. You can keep working meanwhile, or **Cancel import**. When it's done you get links to your notes and tasks. An import stops after 30 minutes; whatever was imported stays, and a notebook that wasn't finished gets "(incomplete)" after its name.

What you get: each OneNote notebook becomes a **private** notebook in the current workspace (share it afterwards if you like). Sections stay sections; sections inside a section group are named "Group / Section". Pages keep their titles and order (subpages become normal pages). Headings, bold/italic/underline/strikethrough, links, bulleted and numbered lists, tables, images and attached files come across. OneNote **to-dos become real tasks**, open or done, that show up on the Tasks dashboard and in the note. Unsafe content (scripts, unsafe links) is removed, and attachments follow the usual 25 MB limit and file-type rules.

Limitations:
- OneNote's free-form page layout becomes a normal top-to-bottom flow.
- Ink and drawings come through as images when OneNote provides them, otherwise they're skipped.
- Password-protected sections can't be read and are skipped (the import lists what was skipped).
- Very large notebooks can take a while, because Microsoft limits how fast notebooks can be read.
- Start it from the web app: the sign-in finishes in your browser. Notivelo only keeps the Microsoft sign-in in memory for up to an hour and for the import itself; nothing is stored, so sign in again for the next import. The server runs one OneNote import at a time, and they count toward the same hourly limit as workspace imports (3 an hour). An import brings in at most 300 MB of images and attachments, and you can import up to 1 GB of them a day; anything over that is skipped and listed.

### Import from Evernote

In Evernote, export a notebook (or some notes) as an **.enex** file: in Evernote, select the notes or right-click a notebook and choose **Export…**, format **ENEX**. Then in Notivelo either use **Import → Evernote (.enex)…** in the Notes ribbon, or go to Settings → General → **Import from Evernote** (members, admins and owners; not viewers) and click **Choose .enex files…**. You can pick several files at once (up to 20, 1 GB together).

The files upload in pieces and are imported as they arrive; a progress line shows the upload, then the notes, images, attachments and tasks. You can keep working meanwhile, or **Cancel**. When it's done you get links to your notes and tasks, and a list of anything that was skipped.

What you get:
- Each .enex file becomes a **private** notebook in the current workspace, with one section, "Notes". An export doesn't say which Evernote notebook it came from, so the notebook is **named after the file** (`Recipes.enex` → "Recipes"); rename it afterwards if you like.
- Each note becomes a page with the note's **title**, and its **created and updated dates**.
- Paragraphs, headings, bold/italic/underline/strikethrough, links, bulleted and numbered lists, tables, code blocks and horizontal lines come across.
- Pictures in a note become pictures; other attached files (PDFs, documents…) become attachments. Files that a note has but doesn't show are added at the end of the page.
- Evernote **checkboxes become real tasks**, open or done, that show up on the Tasks dashboard and in the note.
- A note's **tags** become a first line "Tags: a, b" (pages don't have tags).
- **Encrypted** text can't be read: it's replaced with "[Encrypted Evernote content not imported]".

Limitations:
- Not imported: note authors, source URLs, locations and reminders; text recognised in images; the notebook's stack.
- Images on the web (not stored in the note) are not downloaded.
- A note whose text is larger than 8 MB, or a file larger than 25 MB, is skipped and listed. Attachments follow the usual file-type rules; an import brings in at most 300 MB of images and attachments (1 GB a day), and at most 5,000 notes.
- A file that isn't a complete export (cut short) keeps the notes before the break, and its notebook gets "(incomplete)" after its name. Files that declare XML entities aren't imported, for safety.
- The server runs one Evernote import at a time, and it counts toward the same hourly limit as other imports (3 an hour). An import stops after 60 minutes, or if the upload stops for 10 minutes; whatever was imported stays.

## Sharing and roles

- Invite people from **Settings → Members** by email. They get a link and join with that email address. Pending invites can be copied, resent or revoked there.

| Role | Can |
|---|---|
| **Owner** | Everything, including deleting the workspace |
| **Admin** | Manage members and invites, and everything a member can do |
| **Member** | Create and edit notebooks, pages and tasks |
| **Viewer** | Read shared notebooks and tasks |

- **Notebooks are shared or private.** A shared notebook is visible to everyone in the workspace. A private one is visible only to you and the people you choose: right-click the notebook → **Share with people…**. *Make private* / *Share with workspace* switch between the two.
- If someone's access changes, it takes effect immediately, even on pages they have open.
- A task's assignee can always see it, even when it lives in a private notebook.

## Search and commands

- **⌘K** opens the palette. Type to search page titles, page text and tasks (best matches first), or run any command (*New page*, *Show Tasks as a calendar or a list*, *Switch theme*, …).
- **?** shows every keyboard shortcut.

## Send feedback

Found a bug, or have an idea? Press **⌘K**, run **Send feedback** (or use the *Send feedback* link at the bottom of the **?** overlay or Settings → Keyboard shortcuts), write your message (up to 4000 characters) and press **Send**. It goes to people who run your Notivelo along with your name and email, the page you are on (no search text), your app version and device type, and they can reply to your email. If sending fails, your text stays in the box so you can try again. You can send up to 5 messages an hour.

## Keyboard shortcuts

Generated from the app's command registry (the `?` overlay). ⌘ = Ctrl on Windows and Linux.

![The ? overlay listing every shortcut](images/shortcuts.png)

| General | |
|---|---|
| Search or run a command | ⌘K |
| Keyboard shortcuts | ? |
| Toggle sidebar | ⌘\ |

| Create | |
|---|---|
| New task (quick add) | Q |
| New page | N |

| Navigation (press G, then the letter) | |
|---|---|
| Today | G T |
| My Tasks | G M |
| Upcoming | G U |
| Team | G E |
| All Tasks | G A |
| List / Calendar | G C |
| Notes | G N |
| Settings | G S |

| Task lists (on any dashboard view) | |
|---|---|
| Next / previous task | J / K (or ↓ / ↑) |
| Complete the focused task | X (or Space) |
| Set due date / assign | D / A |
| Set priority | 1–4 |
| Rename | R (or F2, or double-click the title) |
| Open details | ↵ |
| Select for bulk actions | S, ⌘-click, Shift-click; ⌘A selects all; Esc clears |

| In a note | |
|---|---|
| Insert block menu | / |
| New task | /task |
| Turn line into task | ⌘↵ |
| Bold / italic / underline | ⌘B / ⌘I / ⌘U |
| Heading 1–3 | #, ##, ### then Space |
| Link | ⌘K (with text selected) |
| Undo / redo | ⌘Z / ⌘⇧Z |

The **desktop app** adds menu shortcuts:
- ⌘N new page, ⇧⌘T new task, ⌘1–8 to jump between views and Notes, ⌘, for Settings;
- ⌥⌘N quick capture, from anywhere.

## Desktop app (macOS, Windows)

- The same app in its own window. It starts instantly and opens offline. It uses Notivelo's server at `https://app.notiveloapp.com`.
- **Menu bar / tray icon:** shows how many tasks are due today, with quick actions. On a Mac the same number is on the Dock icon.
- **Quick capture:** ⌥⌘N, from anywhere (see Quick add).
- Your sign-in is kept in the system keychain. `notivelo://` links open pages directly. The app updates itself (it asks before restarting).
- Closing the window keeps the app running in the menu bar/tray. Quit from the menu.

Downloads are on the GitHub Releases page. The first time you open an unsigned build on a Mac, right-click it and choose Open.

## Mobile app (iPhone, Android)

- A layout made for phones: a bottom tab bar (Notes, Today, +, My Tasks, Search) and a full-screen editor.
- **Push reminders** with snooze actions. The app icon badge shows what's due today.
- **Share to Notivelo** from any app: *Add as task* or *Save as note* (notes go to a section called *Inbox* if you have one).
- **Today widget** for your home screen.
- Optional **Face ID / fingerprint lock**: ⌘K → *Lock app with Face ID*.

The web app also works on phones, and you can install it to the home screen from the browser's share menu.

## Tips

- **⌘K, then type** is the fastest way to go anywhere.
- Put action items straight into meeting notes as tasks. They'll show up on everyone's Today without copying.
- Use **Team** in your weekly check-in, and **Calendar** to spread work out.
- The theme (light, dark or system) is in **Settings → Appearance**, or ⌘K → *Switch theme*.
