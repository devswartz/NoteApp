# PDF printouts (Insert → PDF)

Status: web shipped in v1.5.39 (print, Import → PDF…, Page titles and the blank-page insert in v1.5.42); native Apple on branch `rewrite/pdf-printout`; Windows and Android to follow.

Like OneNote's **Insert → File Printout**: a PDF's pages are placed on a canvas page as page-sized
images, so people can sign with ink or fill in a form with text boxes on top, then **Export as PDF**
to send it back. Real form filling (AcroForm fields) is out of scope for now (see "Later").

## What people do

- **Insert:** ribbon Insert → *Insert PDF*, the slash menu (`/PDF printout`), or drop / paste a `.pdf`
  onto a page (onto empty canvas or into a text box). The ribbon's *File attachment* still attaches a
  PDF as a file card.
- The PDF is uploaded once as an attachment (the existing uploads). Each page is rendered to an image,
  uploaded, and placed on the canvas at its real size (US Letter = 816 × 1056 page px), stacked
  vertically under what is already on the page, with a small **header chip** over the first page:
  the file name (opens the original), "Printout · N pages", a lock button, and (unlocked) Remove.
- Printouts are **locked** by default: they ignore the pointer, so a click on a page starts a text
  box there and the pen draws on it. **Unlock** (chip) to drag the printout (all its pages move
  together) or remove it. Insert, move, lock and remove are each one undo step.
- **Ink:** a page with a printout shows the pen toolbar even while the `ink` flag is off, so
  signing works for everyone (desktop and tablet web; the stacked phone layout has no ink, as before).
- **Export as PDF…** (page ⋯ menu) on a page with printouts downloads a PDF of the printed pages at
  their **original size**, with the ink and the text boxes flattened onto them. Pages without
  printouts keep the print dialog.

## Storage (every client)

A root `printouts` Y.Map in the page's Y.Doc (`shared/printout.ts`, mirrored by
`crates/nv-model/src/printout.rs` on the native branch), one entry per printed page:

| key | value |
|---|---|
| `set` | id shared by the pages of one insert (move, lock and remove go by set) |
| `file` | `/uploads/<id>.pdf`, the original |
| `name` | original file name |
| `page`, `pages` | 1-based page number; how many pages the set shows |
| `src` | `/uploads/<id>.png` or `.jpg`, the rendered page |
| `x`, `y`, `w`, `h` | canvas rectangle, page px (1 page px = 1 CSS px = ¾ pt) |
| `pw`, `ph` | page size as displayed (rotation applied), PDF points |
| `locked` | `false` when unlocked; absent or `true` means locked |

- Not a content field: `pageFragments()`, search, Markdown and the AI connector skip it; it is drawn
  **under** every box and stroke (z below all boxes). Ink stays in `ink`, text in boxes: nothing new
  there, so the export, sync and version history work unchanged.
- Only stored upload paths are accepted for `file` and `src` (`isPrintoutValue`): a page can't make
  clients load outside images. The server drops invalid entries when a page loads or is imported
  (`dropInvalidPrintouts`), like invalid ink. Version restore copies printouts (`replacePrintouts`).
- No page-format version bump: older apps don't know the map and leave it alone (Yjs keeps unknown
  roots); they just don't show the pages. No database migration: images and the PDF are ordinary
  uploads tied to the page (`files.page_id`), so the existing file permissions apply.

## Rendering: client-side pdf.js at insert time, images for everyone

Options considered:
1. **pdf.js in the browser, every time a page is viewed.** Sharp at any zoom, but every client
   (and every native app) needs a PDF renderer, and big PDFs cost CPU on every open.
2. **Server renders PNGs at upload.** Native apps get images for free, but the server needs a PDF
   rasteriser (poppler or a canvas binding in the Docker image), takes CPU on the homelab for every
   upload, and a malicious PDF runs inside the server.
3. **The inserting client renders once and uploads the images (chosen).** The same "images for
   free" for every reader as option 2, without server changes, Docker changes or server-side PDF
   parsing. pdf.js (legacy build, lazy-loaded, ~140 kB gz plus its worker) runs only on insert; viewers
   just load images. Native apps insert with their own renderer (PDFKit on Apple) and write the
   same entries, so every app reads every other app's printouts.

Images: 2 image px per page px (a Letter page is 1632 × 2112), longest side capped at 4096 px; PNG,
or JPEG (q 0.88) when the PNG would exceed 1.5 MB (scans, photos). pdf.js data files (standard fonts,
CMaps, JPEG 2000/JBIG2 decoders) are bundled and fetched only when a PDF needs them.

## Size limits and large PDFs

- PDF up to **25 MB** (the upload limit) and up to **50 pages** per insert; a longer PDF prints its
  first 50 pages and says so (the chip links the whole file).
- Insert renders **one page at a time** (a single canvas freed after each page; iPad Safari has a
  small canvas budget) while up to three uploads run; a progress chip shows "n of N pages".
- Viewing is **lazy**: each page is an `<img loading="lazy" decoding="async">` with its size known,
  so the surface lays out at once and only pages near the viewport are fetched and decoded.
- Password-protected PDFs are refused with a message (remove the password first).

## Export

`src/printout/exportPdf.ts` (pure, pdf-lib, unit-tested) builds the PDF; `exportPage.ts` gathers the
inputs in the browser:
- **Pages:** each printed page embedded from the **original PDF** as vector content (text stays sharp
  and selectable), at its displayed size, `/Rotate` undone so overlays line up. If the original can't
  be read (encrypted, damaged), the rendered image is used instead.
- **Ink:** each stroke's outline from the ink engine (`nv-ink`, the same shapes as on screen) as a
  filled path in the stroke's stored colour, highlighters first.
- **Text:** read from the screen, one run per line where the browser drew it (so wrapping, headings
  and spacing match) at the same size and colour. Boxes not on screen (phone layout, not yet mounted)
  fall back to plain lines from the page doc.

### Fonts (non-Latin text)

A run that is all WinAnsi (Latin-1 plus the usual punctuation) is drawn in the standard Helvetica
(regular/bold/italic/bold italic), as before, and fetches nothing. A run with any other character is drawn
character by character in **Noto**, the first of these that has the character (`src/printout/pdfFonts.ts`):

1. **Noto Sans** (Latin extended, Cyrillic, Greek, Vietnamese): all four cuts, so bold and italic still work.
2. **Noto Sans Symbols / Symbols 2 / Math** (✓ ★ → ∑ ≠ …): regular only.
3. **Noto Sans JP** (kana and the CJK ideographs, which also cover Chinese hanzi): regular only (no bold; a bold
   CJK run is drawn regular).
4. **Noto Emoji**: the monochrome outline font (colour emoji fonts are bitmap/COLR and can't be subset into a PDF), so
   😀 prints as a black glyph.

The files are woff slices by code point range, made by `node scripts/pdf-fonts.mjs` from the Fontsource packages
into `public/fonts/pdf/` (committed, ~5.6 MB, 173 files, with `manifest.json` listing each slice's ranges and the OFL
text). They are static files of the app: nothing comes from a CDN, and they are not in the JS bundle or the service
worker precache. Only the slices a text needs are fetched, when the export runs, and pdf-lib/fontkit subsets each
again on embedding: a one-line sample in six scripts is a 22 KB PDF. Offline (slices unreachable) the characters
fall back to `?` as before; the export never fails over fonts.

Details: text is normalised to NFC (fontkit does no mark positioning), variation selectors and zero-width joiners
are dropped (an emoji ZWJ sequence draws as its parts), and the run is drawn as consecutive pieces, one per font.
Known limits: no Korean, Arabic, Hebrew, Thai or Indic scripts (Arabic and Indic need shaping, which pdf-lib
doesn't do); copying text across a font change can pick up a stray space in some viewers (`Ł ód ź`); the files
are woff, not woff2, because fontkit's subsetter can't read woff2's transformed composite glyphs.

**Native apps must match:** draw non-WinAnsi text with Noto Sans (Latin extended/Cyrillic/Greek) and fall back
per character to a CJK font and a symbol/emoji font instead of "?", in the same chain order, with bold and italic
for the Latin/Cyrillic/Greek case. Apple, Windows and Android PDF writers fall back to system fonts by themselves
(CoreText, DirectWrite, Android's font fallback), so these should only need a check that the sample string
`café ñ ł Ω Ж 日本語 😀` exports with no "?" (a monochrome emoji is acceptable; colour is better where the
platform can embed it). `.casa-out/non-latin-export-sample.pdf` is the web reference output.

## Print, Import and page titles (v1.5.42)

- **Insert on a blank page:** a page whose only boxes are empty (and has no ink or default-field text)
  loses those boxes in the same undo step, and the printout goes at the top (`blankBoxes`, insert.ts).
  A page with printouts never shows the "Type '/' for commands…" placeholder (`.has-printouts`).
- **Import → PDF…** (Notes ribbon Import, section menu, page ⋯ menu, command palette): picks a PDF,
  creates a page in the section titled after the file name without its extension, opens it, and the
  canvas inserts the printout at the top when it registers (`src/printout/importPdf.ts`).
- **Print** (and Print section/notebook): a page with text besides its printouts prints the text sheet
  first (boxes lying on a printed page and ink on it are left out there), then one sheet per PDF page:
  the flattened export (`exportPrintoutPdf`) rendered to images, each sheet a named `@page` of its own
  size with no margin (`src/print/printoutSheets.ts`). A page with only a title and printouts prints
  just the PDF pages: no title, no blank sheet, no dialog.
- **Export as PDF** matches Print: a printout-only page downloads the flattened PDF; a page with text
  goes through the print dialog (Save as PDF) with the same sheets.
- **Settings → Printing → Page titles** (per device, `noteapp.printTitles`): Print page titles
  (default) / Don't print page titles / Ask me every time (an "Include page title" checkbox in the
  Print / Export dialog, defaulting to the last answer). The title only ever tops the first text sheet.

### Native parity (for the parity sweep)

Native Apple has printouts (view + chip); it needs: (1) the blank-page insert rule and no placeholder
on printout-only pages, once it inserts; (2) Print/Export with the same sheet rules (text first, then
each PDF page at its own size with ink and text; printout-only pages print only the PDF pages, no
title); (3) Import → PDF… creating a titled page; (4) the per-device Page titles setting with its
"Ask me every time" checkbox. Windows and Android: all four, after printouts themselves.

## Native

- **Apple (iPad, iPhone, Mac):** `nv-model` reads `printouts` (`page_printouts`), exposed through
  nv-core. The canvas view draws each page image (`src`, the same signed upload links as other images)
  under the text boxes and the PencilKit/Metal ink, lazily (only pages near the visible rect), with
  the header chip. Apple Pencil ink and text boxes work on top unchanged. Insert from the app (PDFKit
  render → upload → write entries) and export (PDFKit/CoreGraphics) are the next steps there.
- **Windows (WinUI) and Android:** follow-ups. They need: read `printouts` through nv-core (already
  there), draw the images under boxes and ink with lazy loading (Windows `Image` with
  `DecodePixelWidth`; Android Coil/`BitmapRegionDecoder`), the chip with lock/unlock, and later insert
  via `Windows.Data.Pdf` / `android.graphics.pdf.PdfRenderer` and export.

## Limits and later

- **AcroForm filling (later option):** read the PDF's form fields (pdf-lib `getForm()`), show
  real inputs at their rectangles, write the values into the original's fields on export. Overlay
  text boxes already work for every form, including scans.
- Phone (stacked) layout shows the pages full width under the text boxes, without ink or overlay
  positions; export still places everything correctly.
- Workspace export/import remaps printout `file`/`src` like image links (`rewritePrintoutUrls`).
- Printing a 50-page PDF uploads 51 files; deleting a printout leaves its uploads (as with images).
