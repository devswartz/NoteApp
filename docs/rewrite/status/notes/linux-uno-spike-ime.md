# Linux spike S1: text input and IME for a custom-drawn editor on Uno Skia (X11)

2026-12-16. Spike S1 from `linux-native-uno-estimate.md`. The code is in `apps/linux/spikes/ime` (its own solution, Uno.Sdk 7.0.22, `net10.0-desktop`, X11 host) and CI is `.github/workflows/linux-uno-spike-ime.yml`. That workflow runs on pushes to `rewrite/linux-uno-spike-ime` (ubuntu-latest = 24.04, Xvfb, no window manager). Nothing was built or run locally.

**Answer:** yes. A custom-drawn view on Uno Skia/X11 gets plain typing, all editor keys and shortcuts, IBus and Fcitx5 commits, inline preedit, and the IME candidate window at our own caret. It does this through a **hidden `TextBox` sink**: Uno 7 already speaks IBus and Fcitx over D-Bus, but only to a focused `TextBox`. Two gaps sit in Uno itself and need small workarounds or upstream fixes:
- Fcitx5 preedit is not sent to the client.
- The first key can leak while a Fcitx engine warms up.

Dead keys need an IME daemon. **Editor input + IME on Linux: 6–10 days (expected 8)**, down from 5–12.

## 1. Verdicts

| Area | Verdict | Evidence (run 49801074809 unless noted) |
|---|---|---|
| **Plain typing** | **WORKS**, with one **WORKAROUND** (dead keys) | ASCII, `café naïve` (keysym remap), CJK commits all land in our model. **Dead keys without an IME daemon don't compose**: `dead_acute e` gives `´e`, because Uno's X11 keyboard uses `XLookupString` with no XIM and no xkb compose. **With IBus running** (the GNOME/Ubuntu default) the same keys give `é` (phase B, `plaié`). *Workaround:* rely on the desktop's IBus/Fcitx (both default on mainstream desktops), and optionally add our own compose table in the sink's character filter later (0.5–1 d). An upstream fix would be libxkbcommon compose in `X11KeyboardInputSource`. |
| **Navigation / selection keys, shortcuts** | **WORKS**, with one **WORKAROUND** (sink's own Ctrl chords) | Home/End, Left/Right, Ctrl+Left word jump, Shift+arrows, Shift+Home, Backspace/Delete, Enter, Tab, Shift+Tab, Ctrl+A/C/X/V/Z all reach `OnKey` as `VirtualKey` + modifiers, with and without IBus. Ctrl+C puts text on the X CLIPBOARD (xclip reads it), and Ctrl+V reads text owned by another X client. *Workaround (in the spike):* Uno's `TextBox` runs its own paste even when `OnKeyDown` is handled and `Paste.Handled = true`. Run 49799708357 pasted twice. The sink therefore drops any text that lands while an editor-handled Ctrl chord is held, or right after its `Paste` event (`UnoTextBoxInputSource._chordKey/_dropNextPaste`). Ctrl+Z checked: the sink's own undo inserts nothing. While composing, keys are left to the IME (as on Windows). |
| **Committed IME text** | **WORKS** | IBus anthy (`にほんご`), IBus mozc (`ニホンゴ`), IBus libpinyin (`你好`, digit-pick `中文`), Fcitx5 pinyin (`你好`, `中文`) all commit into our model at the caret, after existing text. Escape cancels a composition without committing. **Fcitx5 first-key leak (WORKAROUND / upstream):** the first key after Fcitx5 pinyin starts took over Uno's fixed 100 ms D-Bus timeout (`D-Bus IME HandleKeyEvent timed out, treating as unhandled`). `n` was typed as text *and* started the composition. This happened once in runs 49799708357 and 49801074809 and not in 49802218710, so it is intermittent. Later keys never timed out, and IBus never timed out. Upstream fix: a longer timeout, or replay the key when the IME later says "not handled". |
| **Preedit display** | **WORKS (IBus)**, **WORKAROUND (Fcitx5)** | IBus: `TextCompositionChanged` gives the preedit and cursor (e.g. `にほんご` → converted `日本語`, IME cursor 0). Our view draws it inline, underlined, at the caret (`shot-c1-preedit`, `shot-c2-converted`, `shot-d1-preedit`, `shot-m3-candidates`). Fcitx5: **no preedit reaches the app**, because Uno's `FcitxInputMethod` subscribes to `UpdateFormattedPreedit` but never calls `SetCapability` (no Preedit flag). Fcitx5 therefore draws the preedit inside its own popup at our caret (`shot-e1-preedit`). That is usable, but it isn't inline. Fix: a one-line upstream PR (`SetCapability` with Preedit) or a patched Uno build. Our side needs no change; the same events would fire. |
| **Candidate-window positioning** | **WORKS** | The popup's top-left sits just under our caret line for every engine: IBus anthy at (105,95) for caret (105,70, h 26); libpinyin at (102,95) (it follows the preedit end); mozc renderer at (79,95), caret 105 (its own inset); Fcitx5 at (72,95), caret 72. This works because the sink sits exactly on our caret, so Uno's `SetCursorLocation`, which uses the focused TextBox's caret rect mapped to root coordinates, uses our geometry. The stock TextBox under the same IME places it the same way (comparison rows). |
| **Focus** | **WORKS** | A click on the view focuses the sink (`FOCUS_REQ ok=True`). Clicking the button blurs it, and typed keys then don't reach the view. Clicking back restores it. GotFocus/LostFocus map to `OnFocusChanged`. Not covered: window activation and deactivation under a real WM (Xvfb had none), and XWayland. |

**CI runs and artifacts** (artifact = `linux-uno-spike-ime-<run id>`: screenshots `shot-*.png`, per-phase event logs `events-<phase>.log`, Uno trace `console-<phase>.log`, X window trees `xtree-*.txt`, `results.md`):

| Run | Commit | Result | Notes |
|---|---|---|---|
| 49799708357 | e7fc0d22 | failure (9 core) | First verdict. Found the double paste, two wrong test expectations, and anthy starting in Latin mode |
| 49801074809 | 61eddec7 | **success** | Sink drops its own Ctrl-chord text. Anthy hiragana via gsettings, mozc phase, second Fcitx composition |
| 49802218710 | b7d8c553 | **success** | Driver only: mozc popups counted, stock-TextBox popup measured against its own box (all candidate checks pass, stock TextBox included). Final evidence run |

The driver is `apps/linux/spikes/ime/ci/drive.sh` plus `spike.py`. Its phases:
- **A:** no IME, `UNO_IM_MODULE=none`.
- **B:** IBus `xkb:us::eng`.
- **c:** IBus anthy.
- **m:** IBus mozc.
- **D:** IBus libpinyin.
- **E:** Fcitx5 pinyin.

Every check is a row in the job summary. Rows marked informational (dead keys without IME, Fcitx preedit) don't fail the job.

## 2. Approach chosen: (a) hidden TextBox sink

Uno 7.0 Skia has no `CoreTextEditContext`: it is a `[NotImplemented]` stub. Its X11 host has IBus and Fcitx D-Bus clients (`src/Uno.UI.Runtime.X11/IME/`), but they are **internal** and talk only to the focused `TextBox`. The three options:

- **(a) Hidden `TextBox` sink: chosen.** A `SinkTextBox : TextBox` sits inside the view's canvas. It is transparent (`Opacity 0`), not hit-testable, the same font and size as the view, and moved to our caret on every render. It is kept **empty between compositions**:
  - plain typing: `TextChanged` while not composing → commit, then clear;
  - composition: `TextCompositionStarted/Changed/Ended` → preedit string and cursor (its text range), then commit + clear on end;
  - keys: an `OnKeyDown` override offers each key to the editor first (handled → never reaches TextBox);
  - an `OnCharacterReceived` override swallows control characters and Ctrl/Alt chords.

  Because the sink holds only the current preedit, it never needs mirroring of our text. That was the reason Windows rejected this design, and it doesn't apply here. All of it is public API, so it survives Uno upgrades.
- (b) Reflection into Uno's internal `IImeSessionHost`/`X11ImeTextBoxExtension`: brittle, and no gain over (a).
- (c) Our own IBus/Fcitx D-Bus client: duplicates Uno's, and fights it. Uno's `X11KeyboardInputSource` already forwards every key to *its* D-Bus context, so a second context would double-process keys.

Costs of (a), all small:
- The sink's own TextBox behaviours must be neutralised: the Ctrl-chord paste/undo shown above, plus `AcceptsReturn=false`, spell check and prediction off.
- The sink must be moved whenever the caret moves (one `Canvas.SetLeft/Top`).
- Detection runs once at startup (`UNO_IM_MODULE` / `GTK_IM_MODULE` / `XMODIFIERS` / D-Bus owners), so starting the IME daemon after the app needs an app restart. That is the same as GTK apps.

## 3. Mapping the Windows `CoreTextEditContext` usage onto a shared interface

The spike's seam is `ImeSpike/TextInput.cs`:
- `ITextInputClient` is implemented once by the shared editor view. It has `OnTextCommitted`, `OnCompositionStarted/Changed/Ended`, `OnKey`, `OnFocusChanged` and `CaretRect`.
- `ITextInputSource` is implemented once per platform. It has `Attach`, `Focus`, `IsComposing`, `NotifyLayoutChanged` and `NotifyEditorChanged`.

Both speak UTF-16 offsets into the session's view string, which is what `EditorSession` and `InputMap` already use.

| Windows today (`BoxTextView.Input.cs`) | Shared (client side, in `BoxTextView` + `EditorSession`) | Windows source (`CoreTextEditContext`) | Linux source (Uno sink) |
|---|---|---|---|
| `TextRequested`, `SelectionRequested` | the view string + selection the client already has | answers TSF from the session | **not needed** (sink holds only the preedit) |
| `TextUpdating` (range, text, new selection) | `OnTextCommitted(text)` / `OnCompositionChanged(preedit, cursor)` → `session.InsertText` / `SetComposition` / `FinishComposition` | turns TSF's range edit into commit vs composition (the `InsideComposition` logic moves here) | `TextChanged` (commit) / `TextCompositionChanged` (preedit = sink text range) |
| `FormatUpdating` (underline styles, converted vs unconverted) | `ImeSpan` underline drawing | gives spans | IBus/Fcitx attributes aren't exposed by Uno: one underline for the whole preedit (what the spike draws). Clause underlines would need upstream work |
| `LayoutRequested` (caret/text bounds in screen px) | `CaretRect` / composition rect from the line layout (`ILineLayout`) | maps to screen + DPI | `NotifyLayoutChanged` moves the sink onto `CaretRect`. Uno maps it to the root window and calls `SetCursorLocation` |
| `CompositionStarted` / `CompositionCompleted` | `OnCompositionStarted` / `OnCompositionEnded` | same events | `TextCompositionStarted` / `TextCompositionEnded` |
| `FocusRemoved`, `NotifyFocusEnter/Leave` | `OnFocusChanged`; finish an open composition on blur | TSF calls | sink `GotFocus`/`LostFocus`. `Focus()` = `sink.Focus(FocusState.Pointer)` |
| `NotifyTextChanged` / `NotifySelectionChanged` (undo, remote edits, rule runs) | `NotifyEditorChanged()` | the Notify* calls | nothing to sync. If a composition is open: commit or cancel it (same rule as Windows' `FinishComposition` on editor-driven change) |
| `NotifyLayoutChanged` (scroll, resize, zoom) | `NotifyLayoutChanged()` | same | move the sink |
| KeyDown left alone while composing, `InputMap` shortcuts | `OnKey(VirtualKey, modifiers)` → `InputMap` (already plain C#) | KeyDown on the view | sink `OnKeyDown` override, not while composing |
| Character fallback when TextUpdating never comes (CI quirk) | — | stays Windows-only | not needed |

So **shared** = the session calls, the commit/composition/key/focus logic, `InputMap`, IME underline drawing, and caret/composition geometry from the layout. **Per platform** = one small source class each:
- Windows wraps the existing `CoreTextEditContext` code: `TextRequested`/`SelectionRequested`/`FormatUpdating`, range→commit translation, DPI mapping.
- Linux is the ~200-line sink (`UnoTextBoxInputSource.cs`).

## 4. Estimate (replaces the "Editor input and IME on Linux" row, 5–12 d)

| Work | Days |
|---|---|
| Pull the `ITextInputSource` seam out of `BoxTextView.Input.cs`; Windows source wraps today's code with no behaviour change (FlaUI input tests must stay green) | 1.5–2.5 |
| Productionise the Uno sink: one sink per focused box; caret/composition rect from `ILineLayout` (multi-line, scrolled, zoomed, HiDPI scale); read-only/locked task lines; menus (slash, `[[`, `@`) while composing; finish composition on blur/editor change | 2–3 |
| Clipboard on X11 for the editor's rich formats (Uno's X11 clipboard is text-first) | 0.5–1 |
| IME gaps: Fcitx5 preedit (upstream PR or patched Uno), first-key timeout, optional dead-key compose without daemon | 1–2 |
| Check under XWayland on GNOME and KDE, with a real panel and window manager (Xvfb had neither) | 0.5–1 |
| Keep this CI driver as the Linux input regression test (move it next to the real app) | 0.5 |
| **Total** | **6–10 (expected 8)** |

Risks left: Uno's text-input internals may change between 7.x releases (we only use public TextBox events, but the sink's own Ctrl-chord behaviour depends on Uno's TextBox), native Wayland (Uno's X11 host runs under XWayland; text-input-v3 not tested), and per-clause IME underlines.
