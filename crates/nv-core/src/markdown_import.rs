//! Markdown in: the web's "Import Markdown" (`src/editor/exportPage.ts`), for the native apps.
//! The parser is `nv_editor::markdown` (see its docs for what is read); this file is the
//! boundary: pure helpers (`split_markdown_title`, `markdown_to_content_json`) and the record
//! `import_markdown_file` on `LivePage` returns. The page-level call is in `box_clipboard.rs`
//! (it shares the box writer). Contract: docs/rewrite/status/notes/core-engine-left.md.

/// A Markdown file split as the web does: a leading `# Heading` is the page's title.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct MarkdownParts {
    /// The leading `# Title` line's text (trailing `#`s dropped), `None` when there is none.
    pub title: Option<String>,
    /// The rest (everything when there is no title), line endings turned into `\n`.
    pub body: String,
}

/// What `LivePage::import_markdown_file` did.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct MarkdownImported {
    /// Set only when the file's `# Title` was used to name the page (`name_page` was true and
    /// the file has a title): the app then renames the page to it (`Core::rename_page`).
    pub title: Option<String>,
    /// The new box, `None` when the file had no text to put in one.
    pub box_id: Option<String>,
}

/// Split a Markdown file into its `# Title` and the rest (the web's `splitTitle`).
#[uniffi::export]
pub fn split_markdown_title(markdown: String) -> MarkdownParts {
    let (title, body) = nv_editor::markdown::split_title(&markdown);
    MarkdownParts { title, body }
}

/// Markdown as the blocks of a box: a JSON array of ProseMirror nodes, the `content` of a box in
/// a box clip (`LivePage::paste_boxes`, `insert_template_content`). Never empty (a document with
/// no text is one empty paragraph). Unsafe links and images are dropped.
#[uniffi::export]
pub fn markdown_to_content_json(markdown: String) -> String {
    serde_json::Value::Array(nv_editor::markdown::parse_to_json(&markdown)).to_string()
}
