# Images that feel smooth (design; phases A and B approved by Devon 2026-12-14, C later, no wrap-around)

## How images work today
- An image is a **block inside a text box**, never on the canvas itself. On the web it is TipTap's Image node (`src/editor/blocks.tsx:259`, resize handles at `:283`). In the Rust editor it is a leaf `image` block (`crates/nv-editor/src/media.rs:3`, `insert_image` at `:22`, `set_image_size` at `:69`). Apple draws it as a U+FFFC attachment on a line as tall as the picture (`apps/apple/Sources/Shared/Editor/BoxRender.swift:715`).
- A page's main box is **wide**: it covers the page's full width (`shared/pageDoc.ts:26-30`, `FIRST_BOX` at `:100`).
- A click on empty canvas makes a new box (`src/editor/CanvasEditor.tsx:951`). It only fires when the click lands on the surface itself (`e.target === e.currentTarget`).
- **Root cause.** The empty space beside a picture still belongs to the wide box, so it never counts as canvas. The best you get there is the caret after the picture: `imageClick.ts:17,38` on the web, and `at_leaf_gap`/`gap_to_line` in `nv-editor/src/editor.rs:296-320` for the native apps (Windows `BoxTextView.Input.cs:591`, Android `BoxTextView.kt:1276`). Enter there (`editor.rs:578`) only adds a line **below**, so nothing can ever sit beside the picture.
- Floating page objects already exist: PDF printouts are a root `printouts` map with x/y/w/h (`crates/nv-model/src/printout.rs:1-30`).

## How OneNote does it
Like OneNote: a picture is either part of a note container (it flows with the text) or a free object on the page. You can drag it between those two states. Clicking anywhere blank starts a new container. OneNote has **no text wrap**: no square or tight wrap, and no in front of text. "Set Picture as Background" is how a picture goes behind. We copy that model.

## Recommendation

**1. Beside an image (Phase A).** A click or tap in the blank band to the right of a picture, more than 48 px past its right edge, starts a **new box at that spot**: its first line is where the click was, exactly as a click on empty canvas (Mac/iPad since 2026-12-15; before that the box snapped to the picture's top, so it could only start along the top of the gap). It is 360 px wide, or narrower if there is less room (at least 160 px; below that, fall back to today's caret). It is created through the same path as a click on empty canvas (`boxAtClick`, `src/editor/canvasGeom.ts:48`), so an empty box still vanishes when you leave it. Within 48 px of the picture, the click keeps today's caret-after-picture. This keeps `edit.click_after_image` passing. Below a picture nothing changes: the box ends at the picture, so a click there already makes a box.

**2. Wrap options.** We support only **inline** (in a box, as today) and **floating** (on the canvas). "Behind" (set as background) comes later. We don't build wrap-around or in-front-of-text:
- wrap-around would need exclusion-path text layout in four text engines, and WinUI and Android have none;
- OneNote has neither option;
- a floating picture with a box beside it gives the same result.

**3. Floating = a "picture box".** A floating picture is a normal box whose only content is one image block (and that is not `wide`). It is drawn without a frame, its width follows the picture, and dragging the picture moves the box.
- This reuses everything boxes already have: geometry, z-order, undo, clipboard, reading order, export, server text and the AI connector.
- **No schema change and no migration.** Old clients show a picture box as a box holding a picture.

**4. Moving.** Press on the picture and drag more than 4 px. A press without a drag still selects it, and the handles still resize it. Where you drop it decides what happens:
- **between lines of a box:** the picture moves there, with the insertion line from `docs/design/drag-drop-rules.md`;
- **on empty canvas:** it becomes a picture box at the drop point;
- **a picture box dropped into a box:** it joins that box's text and the empty picture box is removed.

Each move is **one undo step** across fragments. For keyboard and touch users, the image bar gets **Float on page** and **Put back in text**.

**5. Resize.** Keep the handles as they are (80 px minimum). In a picture box, the box's `w` follows the picture's width.

**6. Keyboard.** Keep today's rules: Enter or typing at the caret beside a picture makes a line after it, and Backspace there behaves as `editor.rs:1994` defines. Add:
- Escape on a selected picture selects its box;
- arrows nudge a selected picture box, as they already nudge any selected box;
- Ctrl/Cmd+X then V moves a picture between boxes (this already works);
- Delete removes the picture.

**7. Touch (iPad/iPhone).**
- **iPad:** a tap beside a picture works like a click. Long-press and drag a selected picture to move it, using the system drag lift. The image bar's Float and Put back are the no-drag route.
- **iPhone and phone layouts:** boxes are stacked and nothing is placed by position, so a picture box shows as just a picture in reading order. Only the reorder-drag and image-bar actions apply.

**8. Data model.**
- **Phases A and B:** no change to the CRDT or to nv-editor's schema.
- **New in nv-core:** one call, `move_image(from_box, pos, to: InBox{box,pos} | Canvas{x,y})`, done as one Yjs transaction and one undo step, so Apple, Windows and Android share it. The web writes the same thing in TS.
- **New in nv-editor:** a helper to tell whether a box is a picture box.
- **Phase C:** an optional `bg: true` on a box in the `boxes` map, added to `BoxGeom` in TS and Rust. Old clients ignore it.
- **No migration** of existing images: they stay inline.

## Phases (effort in agent-days)
| Phase | What | Effort |
|---|---|---|
| **A: quick win** | Click or tap beside a picture opens a box there (web, Mac, iPad, Windows, Android tablet) + one BDD scenario | ~2–3 |
| **B: floating** | Picture boxes: frameless drawing, drag picture = move box, drag in/out/between boxes, `move_image` in core, image-bar Float/Put back | ~8–10 |
| **C: behind** | Set as background (`bg`, lowest z, clicks pass through to canvas), Bring to front/Send to back | ~3 |
| Not planned | Text wrap-around, in front of text | none |

Known trade-off with A: if text above a picture in the main box grows, the picture moves down but the box beside it does not. OneNote behaves the same way. Phase B (floating the picture) is the real fix for layouts that need to stay put.

## Phase B, as built (the same rules on every app)
- **Picture box:** a box that is not `wide` whose top-level blocks are one `image` and otherwise only empty paragraphs. nv-core: `LivePage::picture_box_ids()` and `nv_core::picture_of(blocks)`; web: `pictureOf` in `src/editor/pictureBox.ts`.
- **Drawing:** no frame, border, background or text inset while it is not selected; it is as wide as its picture (the stored `w` is only for older apps). A selected picture box shows the normal box selection. Empty lines in it are not drawn.
- **Dragging the picture** (press on the picture, move more than 4 px; a press without a move still selects it, the resize handles still resize):
  - picture in a picture box: the box moves with the pointer; released over another box's text, the picture joins that text at the drop line and the picture box goes;
  - picture in a box's text: an insertion line follows the pointer between the lines of any box (`docs/design/drag-drop-rules.md` look); released there it moves there; released over empty canvas it becomes a picture box with its top-left at the picture's dragged top-left; released where it started, nothing changes.
  - **Blank space beside a box's text is canvas:** released more than 48 px right of the drawn text on the rows at and around the pointer (e.g. the right side of the page's wide box), the picture floats there as a picture box instead of going into that box's text (Mac/iPad `overBlankOfText`). Before this a picture dropped anywhere over the wide box went into its text at the left margin, so it could not be moved away from the left.
  - Every drop is `move_image` (web: `moveImage`): one undo step. Esc during the drag cancels it.
- **Image bar:** "Float on page" on a picture in a box's text (a picture box at the picture's current place, so nothing jumps); "Put back in text" on a picture in a picture box: the picture goes into the topmost other box whose rectangle holds the picture's top-left (else the page's wide box, else the nearest box), before the first top-level block whose top is below the picture's top (else at the end).
- **Handles and hover (Mac):** a picture box has the same move bar as any box (no width handles: its width follows the picture). A picture's resize handles show while the pointer is over it (in any box, edited or not) and while it is selected; pressing one starts the resize straight away. The row handle follows the line under the pointer in the edited box. Cursors: I-beam over text, pointing hand over links and task circles, open hand over the move bar, resize arrows over the box and picture handles, arrow over controls; set through cursor rects and the box's tracking area (`mouseMoved`/`cursorUpdate` both use `MacBoxView.ownCursor`), so they switch on every move. Not covered by BDD: XCUITest can't read the pointer's cursor, and the Mac driver's pointer events don't reach the canvas yet (see the `@pending-mac` reasons in `features/images.feature`).
- **Keyboard:** Escape on a selected picture selects its box (in a picture box: the picture box, so arrows nudge it and Delete deletes it). Delete/Backspace on a selected picture removes it; a picture box left empty goes with it.
- **Phones (stacked layout):** a picture box is just a picture in reading order; only the image-bar actions apply.
