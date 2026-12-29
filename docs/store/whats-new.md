# What's New (App Store release notes)

Hand-written "What's New" text for a store release, for the App Store (iOS and macOS) and the Microsoft Store. **Since 2026-12-08 a section here no longer decides whether a release goes to the stores**: a release is a store release when it is run with `--store` (`docs/STORE_RELEASES.md`). Without a section, What's New is made from every CHANGELOG.md section since that store's last submission. With a section for the release's version, this text is used instead (on both stores; at most 1500 characters if the Microsoft Store gets it too).

Format:

- One section per version, headed `## v0.5.4` (the tag). Everything up to the next `##` heading is the text.
- Write for people using the app: what's new and what's fixed, in plain words. No PR numbers, file names, server or CI notes.
- Plain text. `- ` bullets become `•`; bold, italics, links and code marks are removed (the App Store shows no formatting).
- At most 4000 characters; a longer section fails the run. HTML comments (`<!-- -->`) are ignored, so a commented-out section doesn't count.
- Check it with `node scripts/store-whats-new.mjs v0.5.4 --section-only`.

Only a manual **Store submit** run (an older tag) falls back, when a section is missing, to that version's `CHANGELOG.md` entry (user-facing bullets only) or a generic line, with a warning.

Newest version first.

## v1.5.126

- New here? The first screen now has a clear Create account button next to Sign in.
- Delete account now opens your Notivelo account page, where the whole account is deleted. You have 30 days to change your mind.
- Updated Terms and Privacy Policy.
- Find text in a page.
- iPhone: favourites on the Notes screen, and tapping a notebook or section shows its contents, with a Continue row back to your last page.
- Back and Forward through the places you visited.
- Drag notebooks to reorder them, give a workspace its own icon and colour, and move several selected pages at once.
- Ask for access to a notebook you can't open yet.
- Locked pages lock again after 5 minutes without activity.
- Changes made offline are kept, and signing out asks first if some are not sent yet.
- Changing several tasks at once is a single Undo step.
- Other fixes and polish since 1.5.102.

## v1.5.117

- Fixed: Notivelo could seem not to open on Windows when it was already running in the tray. Opening it again now brings its window back.
- Sharing to Notivelo tells you when the item could not be handed over.
- After moving a page to another section, the page list stays where you were.
- Other fixes and polish.

## v1.5.102

- Tags: manage your tags in Settings (rename, recolour, delete, with task counts), pick tags on tasks, and see them on tasks in your pages.
- Move a notebook to another workspace from its menu, or drag it onto a workspace group.
- Spell check in page text on iPhone and iPad, with suggestions, Ignore and Learn Spelling.
- Pictures: click beside a picture to start a new text box; moving and resizing pictures on Mac is smoother.
- Tasks: one click puts the cursor in a task title, and a click anywhere on the row opens its details. Links open when you click or tap them.
- Other fixes and polish since 1.5.88.

## v1.5.101

- New in the Windows app: edit your tags in Settings (rename, recolour, delete, with task counts).
- Move a notebook to another workspace from its menu, or drag it onto a workspace group.
- Tasks: click anywhere on a task row to open its details, and tags now show on tasks in your pages.
- Other fixes and polish since 1.5.88.

## v1.5.88

A new, faster Notivelo app, built natively for iPhone, iPad, Mac and Windows.

- Pages open quicker and writing feels smoother.
- Works offline: pages and tasks you have opened stay editable without a connection and sync when you're back.
- Everything you know is still here: notebooks, pages, tasks inside your notes, sharing and templates.
- Updating keeps you signed in, and your notes stay in your account.

## v1.5.13

- Undo and Redo on iPhone: the buttons are now in the top bar of every note you can edit.
- Fixed: tasks on a note in the Trash can be completed and deleted again.

## v1.5.9

- Deleting task lines from a note now deletes the tasks: select as many as you like and press Delete, just like bullets. Undo brings them back.

## v1.5.8

- Fixed: task lines no longer overlap on iPhone and iPad.
- The save checkmark no longer clutters the toolbar on iPhone.

## v1.5.7

- Hybrid is now the default look: a dark toolbar around a light, paper-like page. You can switch to Light, Dark or System any time in Settings › Appearance.
- Fixed on iPad: the toolbar now sits below the status bar instead of underneath it.

<!--
## v0.5.4

- Example: Pages open faster on iPhone.
- Fixed: …
-->
