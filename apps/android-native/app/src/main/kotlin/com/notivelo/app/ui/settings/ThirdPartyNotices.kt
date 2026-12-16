package com.notivelo.app.ui.settings

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notivelo.app.R
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/*
 * Settings > About > Third-party notices (the web's components/ThirdPartyNotices.tsx): the licences and attributions of
 * the open-source packages the app ships with. assets/third-party-notices.json is generated at build time by
 * scripts/notices.mjs (the Rust core and the release runtime dependencies, ./gradlew :app:listRuntimeDependencies) and is
 * not committed: a local build without it shows "couldn't be loaded".
 */

private const val NOTICES_ASSET = "third-party-notices.json"

/** One package of the notices file; [text] indexes [Notices.texts]. */
@Immutable
internal data class NoticePackage(
    val name: String,
    val version: String,
    val licence: String,
    val author: String?,
    val url: String?,
    val text: Int?,
)

@Immutable
internal class Notices(val packages: List<NoticePackage>, val texts: List<String>)

/** The notices file (`{ format, packages: [{ name, version, licence, author?, url?, text? }], texts: [] }`). */
internal fun parseNotices(json: String): Notices {
    val root = JSONObject(json)
    val texts = root.optJSONArray("texts")?.let { a -> List(a.length()) { a.optString(it) } } ?: emptyList()
    val packages = root.optJSONArray("packages")?.let { a ->
        List(a.length()) { i ->
            val o = a.getJSONObject(i)
            fun str(k: String): String? = if (o.has(k) && !o.isNull(k)) o.optString(k).takeIf { it.isNotBlank() } else null
            NoticePackage(
                name = str("name") ?: "",
                version = str("version") ?: "",
                licence = str("licence") ?: "UNKNOWN",
                author = str("author"),
                url = str("url"),
                text = if (o.has("text") && !o.isNull("text")) o.optInt("text", -1).takeIf { it in texts.indices } else null,
            )
        }
    } ?: emptyList()
    return Notices(packages, texts)
}

private sealed interface NoticesLoad {
    data object Loading : NoticesLoad
    data object Failed : NoticesLoad
    class Ready(val notices: Notices) : NoticesLoad
}

/** Read once per process (the file is part of the APK). */
@Volatile
private var loaded: Notices? = null

private fun readNotices(context: Context): Notices? = loaded ?: runCatching {
    parseNotices(context.assets.open(NOTICES_ASSET).bufferedReader().use { it.readText() })
}.getOrNull()?.also { loaded = it }

/** About's card: title, what it is, and "Show notices" (opens [ThirdPartyNoticesScreen] over the section). */
@Composable
internal fun ThirdPartyNoticesCard(actions: ShellActions) {
    SettingsCard {
        SettingRow(
            stringResource(R.string.about_thirdParty),
            stringResource(R.string.about_thirdPartyDescription, stringResource(R.string.app_name)),
        ) {
            SettingsButton(stringResource(R.string.about_thirdPartyShow), { actions.showThirdPartyNotices(true) })
        }
    }
}

/**
 * The notices screen, in place of the About section ("‹ About" and the system back close it): the filter with the count,
 * then the packages, each opening to its author, home page and licence text. Its caller gives it the height (no outer scroll).
 */
@Composable
internal fun ColumnScope.ThirdPartyNoticesScreen(actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    val context = LocalContext.current
    // The look shots have no activity to back out of.
    if (LocalOnBackPressedDispatcherOwner.current != null) {
        BackHandler { actions.showThirdPartyNotices(false) }
    }
    val load by produceState<NoticesLoad>(initialValue = loaded?.let { NoticesLoad.Ready(it) } ?: NoticesLoad.Loading) {
        if (value is NoticesLoad.Ready) return@produceState
        value = withContext(Dispatchers.IO) { readNotices(context) }?.let { NoticesLoad.Ready(it) } ?: NoticesLoad.Failed
    }

    Row(
        Modifier.heightIn(min = 36.dp).tappable { actions.showThirdPartyNotices(false) }.padding(end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LIcon(Ic.chevronLeft, 18.dp, p.accent)
        WText(SettingsSection.About.title, 15f * k, p.accent, weight = 500, lineHeight = 1.2f)
    }
    Box(Modifier.height(12.dp))
    WText(stringResource(R.string.about_thirdParty), 20f, p.text, weight = 700, tracking = -0.02f, lineHeight = 1.25f)
    WText(
        stringResource(R.string.about_thirdPartyDescription, stringResource(R.string.app_name)),
        13f * k, p.textMuted, Modifier.padding(top = 4.dp), lineHeight = 1.45f, maxLines = 4,
    )
    Box(Modifier.height(20.dp))

    // The web's `.card` around the list; it takes the rest of the height and the list scrolls inside it.
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().weight(1f, fill = false).background(p.bgElevated, shape).border(1.dp, p.border, shape).clip(shape).padding(20.dp)) {
        when (val l = load) {
            NoticesLoad.Loading -> WText(stringResource(R.string.about_thirdPartyLoading), 13f * k, p.textMuted, lineHeight = 1.4f)
            NoticesLoad.Failed -> WText(stringResource(R.string.about_thirdPartyUnavailable), 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 3)
            is NoticesLoad.Ready -> NoticesList(l.notices)
        }
    }
}

@Composable
private fun ColumnScope.NoticesList(notices: Notices) {
    val p = pal()
    val k = bodyScale()
    var filter by rememberSaveable { mutableStateOf("") }
    var open by remember { mutableStateOf(setOf<Int>()) }
    val shown = remember(notices, filter) {
        val q = filter.trim().lowercase()
        notices.packages.withIndex().filter { (_, pkg) -> q.isEmpty() || pkg.name.lowercase().contains(q) || pkg.licence.lowercase().contains(q) }
    }
    // `.notices-filter`: the input, the count beside it at the bottom.
    Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        SettingsField(stringResource(R.string.about_thirdPartyFilter), filter, { filter = it }, Modifier.weight(1f), ime = ImeAction.Done)
        WText(stringResource(R.string.about_thirdPartyCount, shown.size.toString()), 13f * k, p.textMuted, Modifier.padding(bottom = 8.dp))
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
    LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
        items(shown) { (index, pkg) ->
            val expanded = index in open
            NoticeRow(notices, pkg, expanded) { open = if (expanded) open - index else open + index }
        }
    }
}

/** A `<details>` row: the name and the muted "version · licence"; open, the author, the home page and the licence text. */
@Composable
private fun NoticeRow(notices: Notices, pkg: NoticePackage, expanded: Boolean, onToggle: () -> Unit) {
    val p = pal()
    val k = bodyScale()
    val uri = LocalUriHandler.current
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 36.dp).tappable(onToggle).padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            LIcon(if (expanded) Ic.chevronDown else Ic.chevronRight, 14.dp, p.textMuted)
            val summary = buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight(500))) { append(pkg.name) }
                append(" ")
                withStyle(SpanStyle(color = p.textMuted, fontSize = (12f * k).sp)) {
                    append(if (pkg.version.isNotEmpty()) "${pkg.version} · ${pkg.licence}" else pkg.licence)
                }
            }
            BasicText(summary, Modifier.weight(1f), style = WebType.style(13f * k, 400, 1.4f).copy(color = p.text))
        }
        if (expanded) {
            Column(Modifier.fillMaxWidth().padding(start = 20.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val link = pkg.url?.takeIf { it.startsWith("https://") }
                val by = pkg.author?.let { stringResource(R.string.about_thirdPartyBy, it) }
                if (by != null || link != null) {
                    val line = buildAnnotatedString {
                        if (by != null) append(by)
                        if (by != null && link != null) append(" · ")
                        if (link != null) {
                            withLink(LinkAnnotation.Clickable("url", TextLinkStyles(SpanStyle(color = p.accent))) { runCatching { uri.openUri(link) } }) {
                                append(link)
                            }
                        }
                    }
                    BasicText(line, style = WebType.style(13f * k, 400, 1.4f).copy(color = p.text))
                }
                val text = pkg.text?.let { notices.texts.getOrNull(it) }
                if (text != null) {
                    // `.notices-text`: monospace 11 / 1.5, muted, at most 320 high and scrolling; selectable to copy.
                    SelectionContainer {
                        BasicText(
                            text,
                            Modifier.fillMaxWidth().heightIn(max = 320.dp).verticalScroll(rememberScrollState()),
                            style = TextStyle(fontFamily = WebType.mono, fontSize = 11.sp, lineHeight = 16.5.sp, color = p.textMuted),
                        )
                    }
                } else {
                    WText(stringResource(R.string.about_thirdPartyNoText, pkg.licence), 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 4)
                }
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
    }
}
