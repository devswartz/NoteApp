package com.notivelo.app.data

/** One workspace's icon (a preset id or `emoji:<emoji>`; none: the folder) and colour (`#rrggbb`; none: no colour). */
data class WsLook(val icon: String? = null, val color: String? = null)

/**
 * Every workspace's look and the user's order of their workspaces, as the core keeps them (`workspace_look.rs`).
 * [looks] holds only workspaces that have an icon or a colour; [order] is empty until the user moved one.
 *
 * The rules here are the core's, in plain Kotlin: the screens and the unit tests can't load the native library.
 * The app itself asks the core where the answer is saved (see [Backend.workspaceEmojiIcon], [Backend.movedWorkspaceOrder]).
 */
data class WsLooks(val looks: Map<String, WsLook> = emptyMap(), val order: List<String> = emptyList()) {
    companion object {
        const val DEFAULT_ICON = "folder"
        const val EMOJI_PREFIX = "emoji:"

        /** The icons the picker offers, id to label, in the web's order (the first is the default). */
        val PRESETS: List<Pair<String, String>> = listOf(
            "folder" to "Folder", "home" to "Personal", "briefcase" to "Work", "church" to "Church",
            "school" to "School", "team" to "Team", "heart" to "Heart", "star" to "Star",
        )

        /** The colours the picker offers; "No colour" is none. */
        val COLORS: List<String> = listOf("#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6", "#64748b")

        /** The emoji of an `emoji:<emoji>` icon, or none (a preset, or no icon). */
        fun emoji(icon: String?): String? = icon?.takeIf { it.startsWith(EMOJI_PREFIX) }?.removePrefix(EMOJI_PREFIX)?.takeIf { it.isNotEmpty() }

        /** The preset to draw: the icon's id when it is a known one, else the folder (no icon, an emoji, or a preset a newer server added). */
        fun preset(icon: String?): String = icon?.takeIf { i -> PRESETS.any { it.first == i } } ?: DEFAULT_ICON

        /** A colour the tile can draw (`#rrggbb`), or none. */
        fun color(color: String?): String? = color?.takeIf { c -> c.length == 7 && c[0] == '#' && c.drop(1).all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' } }

        /** [list] in the saved [order]: the listed ids first, in that order; the others after them, as they were. */
        fun <T> inOrder(list: List<T>, order: List<String>, id: (T) -> String): List<T> {
            if (order.isEmpty() || list.size < 2) return list
            val rank = HashMap<String, Int>()
            order.forEachIndexed { i, o -> if (o !in rank) rank[o] = i }
            return list.sortedBy { rank[id(it)] ?: Int.MAX_VALUE }
        }

        /** [ids] with [id] one place up ([delta] below 0) or down; none when it is already at that end or not listed. */
        fun moved(ids: List<String>, id: String, delta: Int): List<String>? {
            val from = ids.indexOf(id)
            if (from < 0 || delta == 0) return null
            val to = if (delta < 0) from - 1 else from + 1
            if (to < 0 || to >= ids.size) return null
            val next = ids.toMutableList()
            next[from] = ids[to]
            next[to] = ids[from]
            return next
        }

        /** [looks] with one workspace's look set; a look with neither icon nor colour is not kept. */
        fun with(looks: Map<String, WsLook>, workspaceId: String, icon: String?, color: String?): Map<String, WsLook> =
            if (icon == null && color == null) looks - workspaceId else looks + (workspaceId to WsLook(icon, color))

        /** The stored value for an emoji the user typed (`emoji:<emoji>`), or none when it is not one emoji. */
        fun emojiIcon(text: String): String? {
            val t = text.trim()
            return if (isSingleEmoji(t)) EMOJI_PREFIX + t else null
        }

        /** Is [text] one emoji (flags, skin tones and joined sequences included)? Nothing else around it, at most 32 UTF-16 units. */
        fun isSingleEmoji(text: String): Boolean {
            if (text.isEmpty() || text.length > 32 || text.any { it.isWhitespace() }) return false
            val cs = ArrayList<Int>()
            var at = 0
            while (at < text.length) {
                val c = Character.codePointAt(text, at)
                cs.add(c)
                at += Character.charCount(c)
            }
            if (cs.size == 2 && cs.all { regional(it) }) return true
            // pictograph extender* (joiner pictograph extender*)*
            var i = 0
            while (true) {
                if (i >= cs.size || !pictographic(cs[i])) return false
                i++
                while (i < cs.size && extender(cs[i])) i++
                if (i == cs.size) return true
                if (cs[i] != 0x200D) return false
                i++
            }
        }

        private fun regional(c: Int) = c in 0x1F1E6..0x1F1FF
        private fun skinTone(c: Int) = c in 0x1F3FB..0x1F3FF

        private fun pictographic(c: Int): Boolean {
            if (regional(c) || skinTone(c)) return false
            return c == 0xA9 || c == 0xAE || c == 0x203C || c == 0x2049 || c == 0x2122 || c == 0x2139 ||
                c in 0x2194..0x21AA || c in 0x231A..0x23FF || c == 0x24C2 || c in 0x25AA..0x25FE || c in 0x2600..0x27BF ||
                c == 0x2934 || c == 0x2935 || c in 0x2B05..0x2B55 || c == 0x3030 || c == 0x303D || c == 0x3297 || c == 0x3299 ||
                c in 0x1F000..0x1FAFF || c in 0x1FC00..0x1FFFD
        }

        /** What may follow a pictograph inside one emoji: a skin tone, the emoji presentation selector, the keycap mark or a tag. */
        private fun extender(c: Int) = skinTone(c) || c == 0xFE0F || c == 0x20E3 || c in 0xE0020..0xE007F
    }
}
