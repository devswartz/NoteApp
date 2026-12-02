package com.notivelo.app.edit

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** A heading picked in the page outline: the box to edit and which of its non-empty headings gets the caret. */
object OutlineJump {
    var pending by mutableStateOf<Pair<String, Int>?>(null)
}
