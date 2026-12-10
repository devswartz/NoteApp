//! Notivelo's editor engine (docs/rewrite/EDITOR.md): one text box's document, selection and
//! commands, checked against the editor suite in `tests/editor/` (`tests/suite.rs`).

pub mod bind;
pub mod blocks;
pub mod clipboard;
pub mod command;
pub mod compose;
pub mod editor;
pub mod input;
pub mod insert;
pub mod keymap;
pub mod line_drop;
pub mod link;
pub mod markdown;
pub mod media;
pub mod node;
pub mod notation;
pub mod picks;
pub mod pos;
pub mod remote;
pub mod rules;
pub mod schema;
pub mod selection;
pub mod suggest;
pub mod table;
pub mod task_model;
pub mod tasks;

pub use editor::{Editor, Focus};
pub use node::{Mark, Node};
pub use selection::Selection;
pub use tasks::TaskHost;
