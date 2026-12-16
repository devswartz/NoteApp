package com.notivelo.app.edit

/**
 * A top-level picture of the edited box dragged out of it and let go (images phase B, docs/design/images.md). [index]: the
 * picture's top-level block index in the box; [wx], [wy]: the finger in window px; [left], [top]: the picture's dragged top-left
 * in px from the text view's top-left; [width]: the picture's width in px; [dx], [dy]: how far the finger moved, px.
 */
class PictureDrop(
    val index: Int,
    val wx: Float,
    val wy: Float,
    val left: Float,
    val top: Float,
    val width: Float,
    val dx: Float,
    val dy: Float,
)

/** The image bar's phase B items (BoxTextView's floating menu). */
internal const val FLOAT_ITEM = 0x4e0c31
internal const val PUT_BACK_ITEM = 0x4e0c32
