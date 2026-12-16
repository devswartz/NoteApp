//! Moving a picture on a live page (docs/design/images.md, phase B): between the lines of a box,
//! from one box to another, out onto the canvas as a **picture box**, or from a picture box back
//! into a box's text. A picture box is an ordinary box that is not `wide` and holds one image
//! and nothing else (empty lines aside): the apps draw it without a frame, as wide as its
//! picture, and dragging the picture moves the box. No schema change: older apps show it as a
//! box holding a picture.
//!
//! `move_image` is one transaction with the box-edit origin, so it goes out as one update and
//! is one step of `LivePage::undo` (the boxes' fragments it touches join the page's geometry
//! undo first, as `delete_box_with_content` does). Sessions open on those boxes see it as
//! someone else's change: re-read their `view_render()` afterwards.

use nv_editor::bind::{fragment_blocks, write_blocks_in};
use nv_editor::Node;
use nv_model::boxes as model;
use nv_model::page::{box_field, box_geoms, BOXES_KEY};
use nv_model::yrs::{Map, Transact, WriteTxn, XmlFragment};
use nv_model::BoxGeom;

use crate::boxes::{geom_origin, new_box_id};
use crate::{BoxError, LivePage};

/// Where `move_image` puts the picture.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum ImageTarget {
    /// Into box `box_id`'s text, before its top-level block `index` (the number of blocks: at
    /// the end). `EditorSession::block_index_at` turns a drop line into an index. The same box
    /// as the picture's is fine (a move between its lines).
    InBox { box_id: String, index: u32 },
    /// Onto the canvas as a picture box with its top-left at (`x`, `y`) page px, `w` wide (the
    /// picture's width; clamped to a box's 120..=2400). A picture already in a picture box
    /// just moves its box there.
    Canvas { x: f64, y: f64, w: f64 },
}

/// A top-level block that counts as nothing in a picture box: an empty paragraph.
fn is_blank(n: &Node) -> bool {
    n.is("paragraph") && n.content.is_empty()
}

/// The index of the one image among `blocks` when they are a picture box's content (one image,
/// otherwise only empty paragraphs). `nv_editor`'s reading of a picture box; the box must also
/// not be `wide` (`LivePage::picture_box_ids`).
pub fn picture_of(blocks: &[Node]) -> Option<usize> {
    let mut found = None;
    for (i, n) in blocks.iter().enumerate() {
        if n.is("image") {
            if found.is_some() {
                return None;
            }
            found = Some(i);
        } else if !is_blank(n) {
            return None;
        }
    }
    found
}

fn invalid(m: impl Into<String>) -> BoxError {
    BoxError::Invalid { message: m.into() }
}

impl LivePage {
    fn geom_of(&self, id: &str) -> Result<BoxGeom, BoxError> {
        let txn = self.doc().transact();
        box_geoms(&txn)
            .into_iter()
            .find(|g| g.id == id)
            .ok_or_else(|| BoxError::NoSuchBox { id: id.to_string() })
    }
}

#[uniffi::export]
impl LivePage {
    /// The ids of the page's picture boxes (see the module docs): draw these without a frame,
    /// as wide as their picture, and let a drag on the picture move the box.
    pub fn picture_box_ids(&self) -> Vec<String> {
        let geoms = {
            let txn = self.doc().transact();
            box_geoms(&txn)
        };
        geoms
            .into_iter()
            .filter(|g| !g.wide)
            .filter(|g| picture_of(&fragment_blocks(self.doc(), &box_field(&g.id))).is_some())
            .map(|g| g.id)
            .collect()
    }

    /// Move the picture that is top-level block `index` of box `from_box` (an image block:
    /// `EditorSession::block_index_at` on the picture's line gives it) to `to`, as one undo step
    /// of the page. A picture box left with no picture is removed in the same step. Returns the
    /// id of the box the picture is in afterwards (a new picture box for `Canvas`).
    /// `NoSuchBox` for a box the page doesn't have, `Invalid` when block `index` is not an
    /// image or a number is not finite; nothing is changed then.
    pub fn move_image(
        &self,
        from_box: String,
        index: u32,
        to: ImageTarget,
    ) -> Result<String, BoxError> {
        if self.is_closed() {
            return Err(BoxError::Closed);
        }
        let src = self.geom_of(&from_box)?;
        let from_field = box_field(&from_box);
        let from_blocks = fragment_blocks(self.doc(), &from_field);
        let i = index as usize;
        let image = match from_blocks.get(i) {
            Some(n) if n.is("image") => n.clone(),
            _ => {
                return Err(invalid(format!(
                    "block {index} of box {from_box} is not an image"
                )))
            }
        };
        let was_picture_box = !src.wide && picture_of(&from_blocks) == Some(i);
        // A picture box dropped on the canvas: only the box moves.
        if let ImageTarget::Canvas { x, y, .. } = &to {
            if was_picture_box {
                self.move_box(from_box.clone(), *x, *y)?;
                return Ok(from_box);
            }
        }
        let mut rest = from_blocks.clone();
        rest.remove(i);
        let remove_source = !src.wide && rest.iter().all(is_blank);
        if rest.is_empty() && !remove_source {
            // A box always keeps one line (the web's doc is block+).
            rest.push(Node::el("paragraph", vec![]));
        }

        // What the target looks like before and after, read before the write transaction.
        enum Plan {
            Same(Vec<Node>),
            Other(String, Vec<Node>, Vec<Node>),
            New(BoxGeom),
        }
        let plan = match &to {
            ImageTarget::InBox { box_id, index: at } if *box_id == from_box => {
                let mut at = (*at as usize).min(from_blocks.len());
                if at > i {
                    at -= 1;
                }
                let mut moved = from_blocks.clone();
                moved.remove(i);
                moved.insert(at.min(moved.len()), image.clone());
                Plan::Same(moved)
            }
            ImageTarget::InBox { box_id, index: at } => {
                self.geom_of(box_id)?;
                let old = fragment_blocks(self.doc(), &box_field(box_id));
                let mut new = old.clone();
                let at = (*at as usize).min(new.len());
                new.insert(at, image.clone());
                Plan::Other(box_id.clone(), old, new)
            }
            ImageTarget::Canvas { x, y, w } => {
                for (v, what) in [(x, "x"), (y, "y"), (w, "w")] {
                    if !v.is_finite() {
                        return Err(invalid(format!("{what} is {v}")));
                    }
                }
                let top = {
                    let txn = self.doc().transact();
                    box_geoms(&txn).iter().fold(0.0_f64, |m, g| m.max(g.z))
                };
                Plan::New(BoxGeom {
                    id: new_box_id(),
                    x: model::clamp_pos(*x),
                    y: model::clamp_pos(*y),
                    w: model::clamp_width(*w),
                    z: top + 1.0,
                    wide: false,
                })
            }
        };

        let mut guard = self.ink_undo.lock().unwrap();
        let mgr = guard.get_or_insert_with(|| {
            crate::ink::new_ink_undo(self.doc(), self.page_undo.seq.clone())
        });
        let target_field = match &plan {
            Plan::Same(_) => None,
            Plan::Other(id, ..) => Some(box_field(id)),
            Plan::New(g) => Some(box_field(&g.id)),
        };
        for f in std::iter::once(&from_field).chain(target_field.as_ref()) {
            let frag = self.doc().get_or_insert_xml_fragment(f.as_str());
            mgr.expand_scope(self.doc(), &frag);
        }

        let mut txn = self.doc().transact_mut_with(geom_origin());
        let landed = match plan {
            Plan::Same(moved) => {
                write_blocks_in(&mut txn, &from_field, &from_blocks, &moved);
                return Ok(from_box);
            }
            Plan::Other(id, old, new) => {
                write_blocks_in(&mut txn, &box_field(&id), &old, &new);
                id
            }
            Plan::New(g) => {
                model::insert_box_in(&mut txn, &g)?;
                write_blocks_in(&mut txn, &box_field(&g.id), &[], &[image]);
                g.id
            }
        };
        if remove_source {
            txn.get_or_insert_map(BOXES_KEY).remove(&mut txn, &from_box);
            let frag = txn.get_or_insert_xml_fragment(from_field.as_str());
            let len = frag.len(&txn);
            if len > 0 {
                frag.remove_range(&mut txn, 0, len);
            }
        } else {
            write_blocks_in(&mut txn, &from_field, &from_blocks, &rest);
        }
        Ok(landed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(text: &str) -> Node {
        if text.is_empty() {
            Node::el("paragraph", vec![])
        } else {
            Node::el("paragraph", vec![Node::text(text, vec![])])
        }
    }

    fn img() -> Node {
        Node::new("image", Default::default(), vec![])
    }

    #[test]
    fn a_picture_box_holds_one_image_and_nothing_else() {
        assert_eq!(picture_of(&[img()]), Some(0));
        assert_eq!(picture_of(&[img(), p("")]), Some(0));
        assert_eq!(picture_of(&[p(""), img(), p("")]), Some(1));
        assert_eq!(picture_of(&[img(), p("caption")]), None);
        assert_eq!(picture_of(&[img(), img()]), None);
        assert_eq!(picture_of(&[p("")]), None);
        assert_eq!(picture_of(&[]), None);
    }
}
