package com.notivelo.app.edit

/**
 * Syntax colours for code blocks: a small tokenizer for the languages the web's block menu offers
 * (src/editor/blocks.tsx CODE_LANGUAGES, highlighted there by lowlight), coloured as the web's `.hljs-*`
 * rules (src/styles/editor.css; docs/rewrite/LOOK.md 1.6). Port of the Apple app's CodeHighlight.swift.
 * Offsets are UTF-16 indices (Kotlin String indices), end exclusive, sorted and non-overlapping.
 */
object CodeHighlight {
    enum class Kind { Comment, Keyword, Str, Number, Title, Attr, Type, Meta, Deletion, Addition }

    data class Span(val start: Int, val end: Int, val kind: Kind)

    /** ARGB colour (opaque) for a token kind. */
    fun color(kind: Kind, dark: Boolean): Int {
        val pair: Pair<Long, Long> = when (kind) {
            Kind.Comment -> Pair(0x8B8B94L, 0x8B8B94L)
            Kind.Keyword -> Pair(0x7C3AEDL, 0xC4B5FDL)
            Kind.Str, Kind.Addition -> Pair(0x15803DL, 0x86EFACL)
            Kind.Number -> Pair(0xC2410CL, 0xFDBA74L)
            Kind.Title -> Pair(0x2563EBL, 0x93C5FDL)
            Kind.Attr -> Pair(0x0E7490L, 0x67E8F9L)
            Kind.Type -> Pair(0xB45309L, 0xFCD34DL)
            Kind.Meta -> Pair(0xBE185DL, 0xF9A8D4L)
            Kind.Deletion -> Pair(0xDC2626L, 0xFCA5A5L)
        }
        return (0xFF000000L or (if (dark) pair.second else pair.first)).toInt()
    }

    /** Comments (and quotes) are italic on the web. */
    fun italic(kind: Kind): Boolean = kind == Kind.Comment

    // Languages

    private class Lang {
        var line: List<String> = emptyList()
        var block: Pair<String, String>? = null
        var quotes: Set<Int> = setOf(34, 39)
        var keywords: Set<String> = emptySet()
        var literals: Set<String> = emptySet()
        var types: Set<String> = emptySet()
        var ignoreCase = false
        var calls = true
        var dollarVars = false
        var capitalisedTypes = false
    }

    private fun words(s: String): Set<String> = s.split(' ').filter { it.isNotEmpty() }.toSet()

    private val clike = words("if else for while do switch case break continue return default goto sizeof static const extern volatile struct union enum typedef new delete this class public private protected virtual override final namespace using template typename try catch throw throws import package interface extends implements abstract void in is as async await yield function var let get set from export fun val when object companion data sealed inline lateinit suspend internal operator readonly declare type module")
    private val typeWords = words("int long short char float double bool boolean byte unsigned signed string String Int Long Double Float Bool Boolean Char Byte any number object unknown never u8 u16 u32 u64 usize i8 i16 i32 i64 isize f32 f64 str Self")
    private val lits = words("true false null nil None True False undefined NaN Infinity")

    private fun config(name: String): Lang? {
        val l = Lang()
        when (name) {
            "c", "cpp", "csharp", "java", "kotlin", "go", "javascript", "typescript", "swift", "rust", "php", "graphql" -> {
                l.line = listOf("//")
                l.block = Pair("/*", "*/")
                l.keywords = clike
                l.literals = lits
                l.types = typeWords
                l.capitalisedTypes = true
                if (name in setOf("javascript", "typescript", "kotlin", "swift", "go")) l.quotes = setOf(34, 39, 96)
                if (name == "php") {
                    l.line = listOf("//", "#")
                    l.dollarVars = true
                }
                if (name == "graphql") {
                    l.line = listOf("#")
                    l.block = null
                    l.keywords = words("query mutation subscription fragment on type input enum interface union scalar schema extend directive implements")
                }
                if (name == "rust") l.keywords = l.keywords + words("fn let mut pub impl trait mod use crate match loop where move ref dyn unsafe")
                if (name == "go") l.keywords = l.keywords + words("func package chan map range defer go select fallthrough")
                if (name == "swift") l.keywords = l.keywords + words("func let var guard init deinit extension protocol subscript where some any weak lazy mutating")
                if (name == "csharp" || name == "java") l.keywords = l.keywords + words("decimal sealed lock out ref params foreach")
                return l
            }
            "python" -> {
                l.line = listOf("#")
                l.keywords = words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case")
                l.literals = lits
                l.types = words("int str float bool list dict set tuple bytes object self cls print len range")
                return l
            }
            "ruby" -> {
                l.line = listOf("#")
                l.keywords = words("alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require include attr_accessor")
                l.literals = lits
                return l
            }
            "bash" -> {
                l.line = listOf("#")
                l.quotes = setOf(34, 39, 96)
                l.keywords = words("if then else elif fi for while until do done case esac in function select return exit local export readonly source alias unset set shift break continue")
                l.types = words("echo cd ls cat grep sed awk curl rm cp mv mkdir chmod chown sudo git npm pip printf test read")
                l.dollarVars = true
                l.calls = false
                return l
            }
            "sql" -> {
                l.line = listOf("--")
                l.block = Pair("/*", "*/")
                l.ignoreCase = true
                l.keywords = words("select from where and or not insert into values update set delete create table alter drop index view join inner left right outer full cross on as group by order having limit offset union all distinct case when then else end is in like between exists primary key foreign references default unique constraint with returning asc desc begin commit rollback")
                l.literals = words("true false null")
                l.types = words("int integer bigint smallint text varchar char boolean bool date time timestamp timestamptz numeric decimal float double real json jsonb uuid serial")
                return l
            }
            "yaml" -> {
                l.line = listOf("#")
                l.literals = words("true false null yes no on off")
                l.calls = false
                return l
            }
            "json" -> {
                l.literals = words("true false null")
                l.quotes = setOf(34)
                l.calls = false
                return l
            }
            "css" -> {
                l.block = Pair("/*", "*/")
                return l
            }
            else -> return null
        }
    }

    // Scanner

    fun spans(text: String, language: String): List<Span> {
        when (language) {
            "plaintext" -> return emptyList()
            "diff" -> return diff(text)
            "markdown" -> return markdown(text)
            "xml" -> return xml(text)
        }
        val lang = config(language) ?: return emptyList()
        val n = text.length
        val out = ArrayList<Span>()
        val isJSON = language == "json"
        val isYAML = language == "yaml"
        val isCSS = language == "css"

        fun at(s: String, pos: Int): Boolean = text.startsWith(s, pos)
        fun isIdentStart(c: Int): Boolean = (c in 65..90) || (c in 97..122) || c == 95 || c == 36 || c > 127
        fun isDigit(c: Int): Boolean = c in 48..57
        fun isIdent(c: Int): Boolean = isIdentStart(c) || isDigit(c) || (isCSS && c == 45)
        fun u(k: Int): Int = text[k].code
        fun nextNonSpace(from: Int): Int? {
            var j = from
            while (j < n && (u(j) == 32 || u(j) == 9)) j++
            return if (j < n) u(j) else null
        }

        var i = 0
        while (i < n) {
            val c = u(i)
            // Comments.
            val b = lang.block
            if (b != null && at(b.first, i)) {
                var j = i + b.first.length
                while (j < n && !at(b.second, j)) j++
                j = minOf(n, j + b.second.length)
                out.add(Span(i, j, Kind.Comment))
                i = j
                continue
            }
            val p = lang.line.firstOrNull { at(it, i) }
            if (p != null) {
                // A # inside a word isn't a comment.
                if (p == "#" && i > 0 && isIdent(u(i - 1))) {
                    i++
                    continue
                }
                var j = i
                while (j < n && u(j) != 10) j++
                out.add(Span(i, j, Kind.Comment))
                i = j
                continue
            }
            // Strings.
            if (c in lang.quotes) {
                var j = i + 1
                while (j < n && u(j) != c && (c == 96 || u(j) != 10)) {
                    if (u(j) == 92 && j + 1 < n) j++
                    j++
                }
                j = minOf(n, j + 1)
                val key = (isJSON || isYAML) && nextNonSpace(j) == 58
                out.add(Span(i, j, if (key) Kind.Attr else Kind.Str))
                i = j
                continue
            }
            // Numbers (and CSS hex colours).
            val startsNumber = isDigit(c) && (i == 0 || !isIdent(u(i - 1)))
            val cssColor = isCSS && c == 35 && cssHex(text, i)
            if (startsNumber || cssColor) {
                var j = i + 1
                while (j < n && (isIdent(u(j)) || u(j) == 46 || (isCSS && u(j) == 37))) j++
                out.add(Span(i, j, Kind.Number))
                i = j
                continue
            }
            // $variables.
            if (lang.dollarVars && c == 36 && i + 1 < n && (isIdentStart(u(i + 1)) || u(i + 1) == 123)) {
                var j = i + 1
                if (u(j) == 123) {
                    while (j < n && u(j) != 125) j++
                    j = minOf(n, j + 1)
                } else {
                    while (j < n && isIdent(u(j))) j++
                }
                out.add(Span(i, j, Kind.Attr))
                i = j
                continue
            }
            // CSS at-rules.
            if (isCSS && c == 64) {
                var j = i + 1
                while (j < n && isIdent(u(j))) j++
                out.add(Span(i, j, Kind.Keyword))
                i = j
                continue
            }
            // Words.
            if (isIdentStart(c)) {
                var j = i + 1
                while (j < n && isIdent(u(j))) j++
                val word = text.substring(i, j)
                val key = if (lang.ignoreCase) word.lowercase() else word
                val after = nextNonSpace(j)
                var kind: Kind? = null
                if (isCSS) {
                    if (after == 58) {
                        kind = Kind.Attr
                    } else if (i > 0 && (u(i - 1) == 46 || u(i - 1) == 35)) {
                        kind = Kind.Title
                    }
                } else if (isYAML) {
                    if (after == 58) {
                        kind = Kind.Attr
                    } else if (key in lang.literals) {
                        kind = Kind.Keyword
                    }
                } else if (key in lang.keywords || key in lang.literals) {
                    kind = Kind.Keyword
                } else if (key in lang.types) {
                    kind = Kind.Type
                } else if (lang.capitalisedTypes && Character.isUpperCase(word.codePointAt(0)) &&
                    word.codePointCount(0, word.length) > 1 && word != word.uppercase()
                ) {
                    kind = Kind.Type
                } else if (lang.calls && after == 40) {
                    kind = Kind.Title
                }
                if (kind != null) out.add(Span(i, j, kind))
                i = j
                continue
            }
            i++
        }
        return out
    }

    private fun cssHex(text: String, i: Int): Boolean {
        var j = i + 1
        var count = 0
        while (j < text.length) {
            val c = text[j].code
            if (!((c in 48..57) || (c in 97..102) || (c in 65..70))) break
            j++
            count++
        }
        return count == 3 || count == 4 || count == 6 || count == 8
    }

    /** (start offset, line text) for each `\n`-separated line. */
    private fun lines(text: String): List<Pair<Int, String>> {
        val out = ArrayList<Pair<Int, String>>()
        var loc = 0
        for (line in text.split('\n')) {
            out.add(Pair(loc, line))
            loc += line.length + 1
        }
        return out
    }

    private fun diff(text: String): List<Span> {
        val out = ArrayList<Span>()
        for ((loc, line) in lines(text)) {
            if (line.isEmpty()) continue
            val end = loc + line.length
            if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) {
                out.add(Span(loc, end, Kind.Meta))
            } else if (line.startsWith("+")) {
                out.add(Span(loc, end, Kind.Addition))
            } else if (line.startsWith("-")) {
                out.add(Span(loc, end, Kind.Deletion))
            }
        }
        return out
    }

    private fun markdown(text: String): List<Span> {
        val out = ArrayList<Span>()
        for ((loc, line) in lines(text)) {
            if (line.isEmpty()) continue
            // `code` spans (line-relative).
            val code = ArrayList<Span>()
            var from = 0
            while (from < line.length) {
                val a = line.indexOf('`', from)
                if (a < 0) break
                val b = line.indexOf('`', a + 1)
                if (b < 0) break
                code.add(Span(loc + a, loc + b + 1, Kind.Str))
                from = b + 1
            }
            val whole: Kind? = when {
                line.startsWith("#") -> Kind.Title
                line.startsWith(">") -> Kind.Comment
                line.startsWith("```") -> Kind.Meta
                else -> null
            }
            if (whole != null) {
                // The Swift overlays code spans on the line colour; split the line span around them instead.
                var pos = loc
                for (s in code) {
                    if (s.start > pos) out.add(Span(pos, s.start, whole))
                    out.add(s)
                    pos = s.end
                }
                if (loc + line.length > pos) out.add(Span(pos, loc + line.length, whole))
            } else {
                if (line.startsWith("- ") || line.startsWith("* ")) out.add(Span(loc, loc + 1, Kind.Number))
                out.addAll(code)
            }
        }
        return out
    }

    private fun xml(text: String): List<Span> {
        val out = ArrayList<Span>()
        val n = text.length
        fun u(k: Int): Int = text[k].code
        fun name(from: Int): Int {
            var j = from
            while (j < n) {
                val c = u(j)
                if (!((c in 65..90) || (c in 97..122) || (c in 48..58) || c == 45 || c == 95 || c == 46)) break
                j++
            }
            return j
        }
        var i = 0
        while (i < n) {
            if (u(i) != 60) {
                i++
                continue
            }
            if (i + 3 < n && u(i + 1) == 33 && u(i + 2) == 45 && u(i + 3) == 45) {
                var j = i + 4
                while (j + 2 < n && !(u(j) == 45 && u(j + 1) == 45 && u(j + 2) == 62)) j++
                j = minOf(n, j + 3)
                out.add(Span(i, j, Kind.Comment))
                i = j
                continue
            }
            var j = i + 1
            if (j < n && (u(j) == 47 || u(j) == 63 || u(j) == 33)) j++
            val s = j
            j = name(j)
            if (j > s) out.add(Span(s, j, Kind.Keyword))
            while (j < n && u(j) != 62) {
                val c = u(j)
                if (c == 34 || c == 39) {
                    var k = j + 1
                    while (k < n && u(k) != c) k++
                    k = minOf(n, k + 1)
                    out.add(Span(j, k, Kind.Str))
                    j = k
                } else if ((c in 65..90) || (c in 97..122)) {
                    val a = j
                    j = name(j)
                    out.add(Span(a, j, Kind.Attr))
                } else {
                    j++
                }
            }
            i = j
        }
        return out
    }
}
