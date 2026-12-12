# NOTES: durable project knowledge

Notivelo (repo name NoteApp): OneNote-style notes and tasks (workspaces, notebooks, sections, pages, tasks). Product overview in `README.md`. Current state and next steps are in the newest `docs/handoff-*.md`.

## Two tracks
- `main`: today's shipping app (React/Vite web + Node server; Tauri desktop; Capacitor mobile). Architecture: `ARCHITECTURE.md` (root). Rewrite work must not change its behaviour.
- `rewrite/native`: the native rewrite on a Rust core (`docs/ARCHITECTURE.md`, `docs/rewrite/PLAN.md`).
- The AI connector (MCP, `server/mcp`), Claude plugin (`plugins/notivelo/`) and directory material (`docs/store/`) ship on `main`.

## Where things live
- `src/`, `server/`, `shared/`: today's web client, API server, shared code. `apps/desktop`, `apps/mobile`: today's shells.
- `crates/`: Rust core (nv-model, nv-editor, nv-api, nv-sync, nv-store, nv-core, nv-ink).
- `apps/apple`, `apps/windows`, `apps/android-native`: native apps. `tests/corpus`, `tests/editor`: page-format and editor suites run against both TipTap and Rust.
- `docs/rewrite/`: PLAN, PARITY (feature table per platform), LOOK (visual rules), EDITOR, and `status/<stream>.md` (live status per stream; newest entry first).
- `docs/AGENT_GUIDE.md`, `docs/RELEASING.md`, `docs/DESKTOP.md`, `docs/MOBILE.md`, `docs/QA.md`: process and release docs.
- No `CLAUDE.md` in the repo.

## Rules that do not change
- `rewrite/native` is never merged to `main`, tagged or released without Devon's OK. Nothing goes to App Review without Devon.
- Prototype native builds go to TestFlight as 1.99.x only.
- One branch per workstream round. Since the 2.0 merge into main: cut from `main` as `native/<stream>-<topic>` (`git checkout --no-track -b native/<stream>-<topic> origin/main`, then `git push -u origin <branch>`) and merge through a pull request to main. Native CI (apple-native, windows, android-native, licences, rewrite) runs on pushes to `native/**` and `rewrite/**` and on pull requests to main with path filters; `rewrite/native` is frozen as history. Streams stay in their own paths and request Core API changes through status files.
- After the merge to main: clear the repository variables `NATIVE_REF` / `NATIVE_*_REF` (release-plan.mjs already builds natives from the release commit).
- Native screens must match the web look (`docs/rewrite/LOOK.md`).
- Keep Swift, Kotlin and C# bindings building: no defaults on non-trailing parameters; add new calls rather than new fields on records Kotlin constructs.
- The GitHub repo is public: never commit secrets, signing material, internal hosts or personal data. Secrets live in CI settings and local untracked config; ask Devon.

## Build, test, run
- Web: Node 22. `npm ci`; `npm run dev` (API :3001, Vite :5173; `SEED_DEMO=1` with a demo password for a demo account); `npm run typecheck`; `npm test`; `npm run test:e2e`; `npm run build`.
- Rust: `cargo test --workspace`, `cargo fmt --check`, `cargo clippy --workspace -D warnings`. Editor suite: `cargo test -p nv-editor` and `node --import tsx tests/editor/run-tiptap.ts`.
- Native apps build in CI only (`.github/workflows/apple-native.yml`, `windows.yml`, `android-native.yml`). Commit-message tags: `[checks]` runs look shots and UI tests, `[testflight]` uploads an Apple build, `[skip ci]` skips CI.

## Conventions
- Status goes in `docs/rewrite/status/<stream>.md`, not the shared STATUS.md (parallel edits conflict). Parity ticks in `docs/rewrite/PARITY.md` only for what is built and reachable.
- Building is done by the "Notivelo CMD Line" agent on its own cap, up to 9 parallel sessions. Batches: 8 to 12 rows, one commit each; build-only CI until one final `[checks] [testflight]` run; a review per half batch; a row is pulled after 2 failed runs; the build is the only gate; Devon's bug reports come first.
- Android work only when iPhone, iPad, Mac and Windows have no buildable rows left.
- CI capacity: run one Apple run at a time (macOS concurrency limits drop jobs).
- Keep sessions short, one step per turn; subagents do the bulk work, the owner verifies CI and merges.
- Never bare `git stash`; never force-push shared branches.

## Environment notes
- Many sibling `NoteApp-*` worktree folders and `.claude/worktrees/*` are used by agents. Check `git worktree list` before cleaning; worktrees store absolute paths (`git worktree repair` after moving).
- Claude Code memory is keyed by project path (the repo folder path), so moving the folder starts with empty memory unless it is copied.
- `.claude/launch.json` (dev-server config) is untracked.
