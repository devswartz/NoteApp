# Windows Store listing: Notivelo (Partner Center)

Everything to paste into Partner Center for the first submission of **Notivelo**, Store ID `9P4N50QX0D51` (reserved name Notivelo, package identity `DevonSwartzentruber.Notivelo`, publisher `CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C`). Written 2026-12-06 on `rewrite/windows-listing`. Documentation only: nothing here was uploaded or submitted.

Sources: the App Store listing (`docs/store/app-store-listing.md`, `docs/store/whats-new.md`, `docs/app-store-privacy.md`), the Windows column of `docs/rewrite/PARITY.md`, and `docs/audit/windows-store-setup.md` / `windows-store-connection.md` (branches `rewrite/windows-store-identity` and `rewrite/windows-store-api`). The API script `scripts/ms-store.py` can read `## en-us` / `### description` style blocks from this file, but this file is written for pasting by hand; the first submission must be made in the website anyway.

**Things Devon must decide or supply are in "Open questions" at the end.**

## 1. Basics

| Field | Value |
|---|---|
| Product name | Notivelo (the reserved name; do not change it) |
| Publisher display name | Devon Swartzentruber |
| Category | Productivity (subcategory: Personal organizer / Notes if offered; pick "Productivity" top level) |
| Price | Free |
| Copyright and trademark info | `© 2026 Devon Swartzentruber. All rights reserved.` (confirm the holder name, see open questions) |
| Developed by (optional) | Devon Swartzentruber |
| Support URL (Store listing "Support contact info") | https://app.notiveloapp.com/support |
| Privacy policy URL (Properties) | https://app.notiveloapp.com/privacy |
| Website (optional) | https://github.com/devswartz/NoteApp (the App Store "Marketing URL"); or leave empty |
| Store page after publishing | https://apps.microsoft.com/detail/9P4N50QX0D51 |

Support and privacy URLs are the ones the iOS and Mac App Store listings use (`docs/store/app-store-listing.md`, `docs/app-store-privacy.md`).

## 2. Short description (max 100 characters)

```
Notes and tasks together: notebooks, a free-form page canvas, a calendar and sharing.
```
(85 characters.) Partner Center's field is "Short description" in the Store listing; it appears in search results.

## 3. Description (max 10,000 characters; this is about 2,400)

Only features the native Windows app has (PARITY Windows column). No push notification, Windows Hello, widget or Store-update claims.

```
Notivelo is notes and tasks together, organised the way you think: notebooks, sections and pages, with a free-form canvas you can write on anywhere.

WRITE ANYWHERE ON THE PAGE
Click anywhere to start a text box. Move boxes, add tables, images and files, and build Word-style numbered outlines (1, a, i) that renumber themselves. A ribbon with Text, Lists, Insert, Page and View groups keeps formatting close at hand. Pages keep a version history, so you can look back and restore.

TASKS THAT LIVE IN YOUR NOTES
Turn any line into a real task, with an assignee, a due date and time, a priority, tags and repeats. It shows up on your dashboard and stays linked to the page it came from, so a task is never separated from its context.
- Today, My tasks, Upcoming, Team and All tasks views
- Filters and saved views
- A month and week calendar you can drag tasks around in
- Quick add from anywhere with Ctrl+Alt+N

SHARE A PAGE WITH ANYONE
Share a whole notebook with your workspace, or just one page with anyone by email, as view only or can edit. Co-edit live and see where others are on the page. Comment on a line, mention people, and add or tick tasks on shared pages. People you share one page with see only that page.

START FROM A TEMPLATE
Begin a page with Meeting notes, Project or Daily journal, or save your own. Set a default template for a section so every new page starts the way you like.

YOUR WAY: LIGHT, DARK OR HYBRID
Choose Light, Dark, Hybrid (a dark toolbar around a paper-like page) or follow Windows, then pick an accent colour you like.

PRINTING AND EXPORT
Print a page, just the lines you pick, a whole section or notebook, or a single contents sheet. Save as PDF from the same screen, and export your workspace from Settings at any time.

BRING YOUR NOTES WITH YOU
Import Markdown files, and bring in notebooks from Microsoft OneNote (the OneNote import is started from the Notivelo web app).

WORKS WHEN YOU DON'T
Opened pages stay editable offline and sync when you reconnect.

PRIVATE BY DESIGN
No ads and no tracking. Uploaded files open only for people who can see the page they belong to. Lock private pages with a password. Read our Privacy Policy at app.notiveloapp.com/privacy.

You need a Notivelo account to sign in; you can create one in the app. Notivelo also runs on the web, iPhone, iPad, Mac and Android, so your notebooks are with you on every device.

Support: app.notiveloapp.com/support
```

Why these lines: offline editing, spelling and ink are compiled and covered by CI only, never run against a server or with a real pen (PARITY, `docs/rewrite/status/windows.md`). Offline is mentioned (ticked in PARITY); **spellcheck, pen/ink, reminders (toasts) and the share target are deliberately left out** until Devon has seen them work on a real PC. Add them back when verified.

## 4. Features list (Store listing "Product features", up to 20, 200 characters each)

```
Free-form canvas: click anywhere to write
Tasks that live inside your notes
Calendar, filters and saved views
Share a page with anyone, co-edit live
Templates for meetings, projects and journals
Light, Dark and Hybrid themes
Print and Save as PDF
Import Markdown and OneNote notebooks
```

## 5. What's new in this version (1.0)

```
Notivelo for Windows, version 1.0
- Notes and tasks together: notebooks, sections and pages on a free-form canvas.
- Turn any line into a task and see it on Today, Upcoming and the calendar.
- Share a page with anyone and edit it together.
- Templates, version history, printing and Save as PDF.
- Light, Dark or Hybrid, with your choice of accent colour.
```

## 6. Search terms (up to 7, each up to 30 characters)

```
notes
tasks
todo
notebook
planner
onenote alternative
checklist
```
`onenote alternative` mentions another company's name: Microsoft's policy forbids misleading use of other trademarks as keywords. If in doubt replace it with `calendar` or `journal` (safe choice: `notes, tasks, todo, notebook, planner, calendar, journal`).

## 7. Screenshots

Store rule: 4 to 10 PNG screenshots, **1366 x 768 or larger** (up to 3840 x 2160), under 50 MB each, in 16:9 for best fit. Also a store logo (1:1, 300 x 300 or larger) is needed; the MSIX tile images are not uploaded there.

**Result: no CI screenshot meets the size rule.** Recent successful `windows.yml` runs (47701564542 on `rewrite/native`, 2026-12-06) upload two artifacts:

- `windows-look-screenshots`: about 120 PNGs, all **1182 x 852** (the app window only; narrower than 1366 and 4:3, so the Store would reject them as under minimum).
- `uitest-screenshots`: two PNGs at 1920 x 1080 (`ribbon-table-1180.png`, `share-dialog.png`), but they are full-desktop captures of a CI server (Windows Server test-mode watermark, a small window on a desktop, or a share-to-Notivelo dialog over a half-disabled ribbon). **Unsuitable.**

So Devon needs fresh captures. Best way: run the installed app (Store package or the test-signed MSIX) on a real PC in a window at least 1366 x 768 (a 1920 x 1080 maximised window is ideal), sign in to a demo workspace (Jordan, Priya, "Cafe Website", as the Apple screenshots use) and capture with Win+Shift+S or Snipping Tool. Avoid the "Look reference" corpus (it has test pages with overlapping boxes).

Five 1182 x 852 CI shots are kept as **candidates for composition only** (they show what to capture; each is under 100 KB) in `docs/store/windows-screenshots/candidates-1182x852/`. Do not upload them as they are.

| File | Shows | Caption to use in Partner Center (optional, up to 200 chars) |
|---|---|---|
| `01-tasks.png` | Tasks, All tasks view with Overdue, Today, No date and Later groups | Tasks that live in your notes: Today, My tasks, Upcoming and Team views |
| `02-calendar.png` | Month calendar with tasks and a No date column | A month and week calendar: drag a task to a new day |
| `03-share-a-page.png` | Share dialog (name or email, Can view / Can edit, link option) | Share one page with anyone, view or edit |
| `04-templates.png` | New page from template (Meeting notes, Project, Daily journal, saved) | Start from a template or save your own |
| `05-appearance.png` | Settings > Appearance: Light, Dark, Hybrid, System, accent colours | Light, Dark or Hybrid, with your accent colour |

Suggested live set when Devon captures (in this order): a page on the canvas with a few text boxes, a table and an outline; Tasks (Today or All tasks); Calendar; Share dialog; Template picker; Settings > Appearance in Hybrid. Hybrid is the default look.

## 8. Age rating (IARC questionnaire in Partner Center > Age ratings)

Likely answers for a notes and tasks app with accounts, user-generated content and sharing, but no public feed. **Devon: confirm every answer yourself; you answer to Microsoft for them.** The wording of Partner Center's questions changes; match by topic. Category selection: "Utility, Productivity, Collaboration, or Other" (not Game, not Social Networking).

| Topic | Suggested answer | Confirm? |
|---|---|---|
| Violence (any kind, including cartoon, realistic, blood) | No | |
| Sexual content or nudity | No | |
| Profanity or crude humour | No | |
| Controlled substances (drugs, alcohol, tobacco) | No | |
| Fear or horror | No | |
| Gambling, simulated gambling, real-money | No | |
| Online interactivity: users can interact or exchange content | **Yes** (sharing pages by email, comments, mentions, live co-editing) | Yes |
| Does the app share content between users publicly (public feed, public profiles, discoverable content)? | No (only people you share with see a page; the "Anyone with the link can view" option is a private, off-by-default link) | **Yes**, decide how the link option counts |
| Unrestricted web access / browsing | No (links open in the user's browser; there is no in-app browser) | Yes |
| Shares the user's location with others | No | |
| Digital purchases / in-app purchases | No (free; paid plans may come later) | Yes, update if that changes |
| Collects personal information (name, email) | Yes: account name and email, handled per the privacy policy | |
| Allows users to communicate with unknown users (chat) | No (no chat; people are invited by email) | Yes |
| Apps for children | Not directed at children; no Kids category | |

Expected result: a low rating (IARC 3+ or similar, with "Users interact" and "Shares info" notes). Notes from the App Store listing agree: "no objectionable content, answer None throughout; notes are user-generated but only the user and the people they share with see them."

## 9. Pricing and availability

Recommendation (same as the App Store versions):

- **Price: Free**, no subscription, no add-ons. Paid plans may come later: do not promise "free forever".
- **Markets: all markets** offered (default "Select all"). Notivelo uses its own server and accounts and has no market-specific features. If Partner Center lists markets requiring extra paperwork, leave them, they apply to paid apps.
- **Visibility: Public, discoverable on the Store.** (Alternative, only if not ready for the world: "Hide this product in the Microsoft Store, customers with a direct link can install", or a Private audience / package flight for testers.)
- **Schedule: publish as soon as it passes certification**; no preorder.
- **Free trial:** none. **Sale pricing:** none.
- **Device families:** Windows 10 / 11 Desktop only. (Do not tick Xbox, HoloLens, Surface Hub.)
- **Organisational licensing:** leave default ("Show in Microsoft Store for Business / Education" on) unless Devon objects.

## 10. Properties

- Category: **Productivity**.
- Privacy policy URL: `https://app.notiveloapp.com/privacy`.
- Website: optional (see section 1).
- Support contact info: `https://app.notiveloapp.com/support`.
- "This app has the ability to ... " checkboxes (system requirements and features): leave the hardware requirements empty; the app does not need a touch screen, pen, or special hardware. Minimum OS: Windows 10 version 1809 or what the manifest's `MinVersion` says; read `apps/windows/Package.appxmanifest.template` and use its value.
- Game settings: not a game. Accessibility: the "This app is accessible" checkbox is optional; **do not tick it** unless Devon has tested with Narrator.
- Product declarations: "Product uses Microsoft-compatible encryption"? The app uses HTTPS only (standard OS TLS): answer as for the iOS export compliance (`ITSAppUsesNonExemptEncryption`, same answer as App Store Connect), and confirm.

## 11. Restricted capability: `runFullTrust`

The packaged manifest declares `runFullTrust` (restricted capability, needed for a Windows App SDK / WinUI 3 desktop app packaged as MSIX). Partner Center asks for a justification under **Packages** (or in **Submission options** > Notes for certification, depending on the form version) once the package is uploaded. Paste exactly:

```
Notivelo is a desktop app built with WinUI 3 and the Windows App SDK (.NET), packaged as MSIX. A packaged WinUI 3 desktop app runs as a full-trust process and cannot run in the AppContainer sandbox, so the runFullTrust capability is required for the app to start. The app uses it for its normal desktop behaviour only: opening its own window and system tray icon, reading and writing its own local data folder for the offline copy of notes, and printing and saving PDFs through standard Windows dialogs. It does not install software, change system settings, or access files the user has not chosen.
```

Accurate only if those uses are true: the tray icon, offline cache and printing are in PARITY (Windows ✓). Before submitting, compare with the real manifest's capability list (`internetClient`, others?) and trim anything the app does not do.

## 12. Notes for certification (Submission options > Notes for certification, up to 2,000 characters)

Paste, after Devon fills the bracketed lines:

```
Notivelo is a notes and tasks app: notebooks, sections and pages on a free-form canvas, with tasks that live inside notes. It needs an account to use. Sign-in for testing:

Email: [REVIEWER EMAIL, Devon to supply]
Password: [REVIEWER PASSWORD, Devon to supply]

The account already has a "Projects" notebook with sample pages and tasks. If you prefer, you can also create a new account in the app (Create account); a confirmation email is sent.

To try sharing: open Notes, then Projects > Planning > Project brief, click Share at the top of the page and pick a person with Can edit or Can view.

To try tasks: open Tasks in the left rail for Today and Upcoming, or Calendar for the month view.

Account deletion: Settings > Profile > Delete account. It permanently deletes the account and its data.

The app declares runFullTrust because it is a packaged WinUI 3 desktop app. It needs network access to its own service (app.notiveloapp.com) to sign in and sync.

Privacy policy: https://app.notiveloapp.com/privacy
Support: https://app.notiveloapp.com/support
```

**Reviewer account: not created here.** Devon must supply one (or reuse the Apple App Review account on the production server, which is a normal Notivelo account). How to create and seed it is documented in `docs/store/app-store-listing.md`, section "Review account" (script `scripts/seed-review-account.ts`; it never prints the password). Never put the password in this repo; type it into Partner Center only.

## 13. First submission, step by step (Partner Center)

Partner Center: Apps and games > Notivelo > Start your submission. The API cannot make the first submission (`docs/audit/windows-store-connection.md`), so do all of this in the browser.

1. **Pricing and availability**
   - Markets: all. Visibility: Public (section 9). Free. No schedule, no trial. Organisational licensing: default.
2. **Properties**
   - Category Productivity. Privacy policy URL `https://app.notiveloapp.com/privacy`. Support info and website as in section 1. Leave hardware requirements empty. System requirements as in section 10.
3. **Age ratings**
   - Start the questionnaire, answer per section 8, save and apply the certificate. Re-check the "confirm" rows first.
4. **Packages**
   - Get the Store package: run `gh workflow run windows.yml --ref <branch> -f store_package=true -f store_version=1.0.0.0` from the branch that holds the Store job (`rewrite/windows-store-identity`, or `rewrite/native` once merged), then download artifact `notivelo-windows-store-submission-1.0.0.0` (two files: `..._x64.msix`, `..._arm64.msix`). Do not use the test-signed or unsigned-sideload packages: their identity is `Notivelo.Test` and Partner Center rejects them.
   - Drag both `.msix` files into the upload box. Do not sign them; the Store does. Version must be a.b.c.0 (the job checks it).
   - Wait for validation (green ticks). Fix any identity error before continuing.
   - Enter the `runFullTrust` justification from section 11 when asked.
   - Device family: Windows 10/11 Desktop. Leave "Package flights" empty.
5. **Store listings** (language English (United States), then Add/remove languages if wanted)
   - Description: section 3. Short description: section 2. What's new: section 5. Product features: section 4. Search terms: section 6. Copyright and trademark: section 1.
   - Screenshots: 4 to 10 PNGs, 1366 x 768 or larger (section 7: **new captures needed**). Store logo (300 x 300 PNG or larger; export the app icon from `docs/rewrite/look/icons` or `apps/windows` assets). Optional: 1:1 and 2:3 posters, trailer.
   - Website, support contact: section 1.
6. **Submission options**
   - Publishing: "Publish this submission as soon as it passes certification." Release date: default.
   - Notes for certification: section 12, with the reviewer sign-in filled in.
   - "Restricted capabilities" justification: section 11 if asked here.
   - Hardware / "Make this app available to my game's ... ": not applicable.
7. **Submit to the Store.** Last click, **Devon only**. Before it, run through "Open questions" below. Certification usually takes up to a few days. After it publishes, test: install from the Store, open `https://app.notiveloapp.com/w/<id>` (Win+R), check sign-in.

Saving each section as a draft is enough for `microsoft-store.yml` (`action=status`) to see the submission; nothing is sent to certification until the final Submit.

## 14. Open questions for Devon

1. **Screenshots**: nobody has a Windows capture at 1366 x 768 or larger; the CI shots are 1182 x 852. Capture 4 to 6 on a real PC (section 7) or tell a worker to produce them (a CI job with a larger window, or a photo-booth composition like the Apple store slides in `scripts/store-assets/`).
2. **Reviewer account**: supply (or reuse the Apple one) and fill the two bracketed lines in section 12. Do not paste credentials into the repo.
3. **Copyright line**: is `© 2026 Devon Swartzentruber` right, or should it name a company/trade name? What the Apple listing shows for seller name should match.
4. **Age rating**: confirm the "Yes" rows (user interaction, share links), and that purchases are "No" while pricing is free.
5. **Keyword `onenote alternative`**: keep or replace (section 6).
6. **Features left out of the description** until proven on a real PC: reminders as Windows toasts, pen ink, spellcheck, "Add from Share" target, OneNote import (included, but only as "started from the web app"), offline editing (included; compiled and CI-tested, never against a server). Remove the offline line if you do not want to claim it yet.
7. **Push, Windows Hello, Today widget**: not built; nothing in this listing mentions them. If push is wired for the Store build (the Store package carries the Entra push id), the Microsoft mapping email and server secret are still open (`docs/audit/windows-store-setup.md` section 5); that is separate from listing text.
8. **Visibility**: Public from the first publish, or hidden/private audience first? Recommended: Public with the same pricing as the App Store apps, but a hidden first release is safer if Windows is untested end to end.
9. **Minimum OS and capabilities**: check `Package.appxmanifest.template` before the packages step, so the justification and the "system requirements" match the manifest.
10. **Contact inbox**: `support@notiveloapp.com` is the default contact in the legal pages (`legal/privacy.md` checklist asks to confirm it exists and is read).
