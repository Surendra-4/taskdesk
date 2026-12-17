package dev.taskdesk.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.taskdesk.mobile.tr

// The settings lists with icon columns (the web's less-text pass: web/Logins.tsx, Secrets.tsx, Mac.tsx, Places.tsx,
// PasswordVaults.tsx, TaskPages.tsx; the iPhone's IconCells.swift): the name on the left, and under it only the account's
// email or a red line saying what broke; on the right fixed-width columns of icons and small numbers whose words show on
// a long press (the web's tooltip) and are the cell's accessibility label, so every row lines up.

/** The web's line icons (web/icons.tsx: lucide-style, stroke 1.8, round ends), drawn from the same paths. */
object LineIcons {
    private fun line(name: String, vararg parts: Pair<Boolean, String>): ImageVector = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
        parts.forEach { (filled, d) ->
            if (filled) addPath(addPathNodes(d), fill = SolidColor(Color.Black))
            else addPath(addPathNodes(d), fill = null, stroke = SolidColor(Color.Black), strokeLineWidth = 1.8f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }
    }.build()
    @Suppress("FunctionName") private fun S(d: String) = false to d
    @Suppress("FunctionName") private fun F(d: String) = true to d

    val Zap: ImageVector by lazy { line("Zap", S("M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z")) }
    val Fingerprint: ImageVector by lazy { line("Fingerprint", S("M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4M14 13.12c0 2.38 0 6.38-1 8.88M17.29 21.02c.12-.6.43-2.3.5-3.02M2 12a10 10 0 0 1 18-6M2 16h.01M21.8 16c.2-2 .131-5.354 0-6M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2M8.65 22c.21-.66.45-1.32.57-2M9 6.8a6 6 0 0 1 9 5.2v2")) }
    val EyeOff: ImageVector by lazy { line("EyeOff", S("M10.6 5.1A10.4 10.4 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-2.6 3.5M6.6 6.6C3.9 8.4 2.5 12 2.5 12S6 19 12 19a9.8 9.8 0 0 0 5.4-1.6"), S("M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18")) }
    val Globe: ImageVector by lazy { line("Globe", S("M3,12A9,9 0 1 0 21,12A9,9 0 1 0 3,12Z"), S("M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18")) }
    val Key: ImageVector by lazy { line("Key", S("M3,15.5A4.5,4.5 0 1 0 12,15.5A4.5,4.5 0 1 0 3,15.5Z"), S("M10.7 12.3 20 3M16 7l3 3M14 9l2 2")) }
    val Account: ImageVector by lazy { line("Account", S("M8,8A4,4 0 1 0 16,8A4,4 0 1 0 8,8Z"), S("M4 21a8 8 0 0 1 16 0")) }
    val Phone: ImageVector by lazy { line("Phone", S("M8.5,2H15.5A2.5,2.5 0 0 1 18,4.5V19.5A2.5,2.5 0 0 1 15.5,22H8.5A2.5,2.5 0 0 1 6,19.5V4.5A2.5,2.5 0 0 1 8.5,2Z"), S("M11 18h2")) }
    val Server: ImageVector by lazy { line("Server", S("M5,4H19A2,2 0 0 1 21,6V9A2,2 0 0 1 19,11H5A2,2 0 0 1 3,9V6A2,2 0 0 1 5,4Z"), S("M5,13H19A2,2 0 0 1 21,15V18A2,2 0 0 1 19,20H5A2,2 0 0 1 3,18V15A2,2 0 0 1 5,13Z"), S("M7 7.5h.01M7 16.5h.01")) }
    val Refresh: ImageVector by lazy { line("Refresh", S("M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6")) }
    val Check: ImageVector by lazy { line("Check", S("m5 12 5 5 9-10")) }
    val Warn: ImageVector by lazy { line("Warn", S("M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"), S("M12 9v4M12 17h.01")) }
    val Clock: ImageVector by lazy { line("Clock", S("M3,12A9,9 0 1 0 21,12A9,9 0 1 0 3,12Z"), S("M12 7v5l3 2")) }
    val Lock: ImageVector by lazy { line("Lock", S("M7,11H17A2,2 0 0 1 19,13V19A2,2 0 0 1 17,21H7A2,2 0 0 1 5,19V13A2,2 0 0 1 7,11Z"), S("M8 11V7a4 4 0 0 1 8 0v4")) }
    val Calendar: ImageVector by lazy { line("Calendar", S("M5,5H19A2,2 0 0 1 21,7V19A2,2 0 0 1 19,21H5A2,2 0 0 1 3,19V7A2,2 0 0 1 5,5Z"), S("M3 10h18M8 3v4M16 3v4")) }
    val Info: ImageVector by lazy { line("Info", S("M3,12A9,9 0 1 0 21,12A9,9 0 1 0 3,12Z"), S("M12 11v5M12 8h.01")) }
    val Folder: ImageVector by lazy { line("Folder", S("M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z")) }
    val Terminal: ImageVector by lazy { line("Terminal", S("m5 7 5 5-5 5M13 17h6")) }
    val Minus: ImageVector by lazy { line("Minus", S("M5 12h14")) }
    val Close: ImageVector by lazy { line("Close", S("M6 6l12 12M18 6L6 18")) }
    val Pause: ImageVector by lazy { line("Pause", S("M8 5v14M16 5v14")) }
    val Apple: ImageVector by lazy { line("Apple", F("M16.4 12.6c0-2.4 2-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.9-.9-3.1-.8-1.6 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.6 1.3-2.6s-2.4-1-2.4-3.7zM14.2 5.6c.6-.8 1.1-1.9 1-3-.9 0-2.1.6-2.7 1.4-.6.7-1.1 1.8-1 2.8 1 .1 2.1-.5 2.7-1.2z")) } // i18n-ignore: svg path
    val Windows: ImageVector by lazy { line("Windows", S("M3 5.5 10.5 4.4v7.1H3zM13.5 4 21 3v8.5h-7.5zM3 12.5h7.5v7.1L3 18.5zM13.5 12.5H21V21l-7.5-1z")) } // i18n-ignore: svg path
    val Monitor: ImageVector by lazy { line("Monitor", S("M5,4H19A2,2 0 0 1 21,6V14A2,2 0 0 1 19,16H5A2,2 0 0 1 3,14V6A2,2 0 0 1 5,4Z"), S("M8 20h8M12 16v4")) }
    val Star: ImageVector by lazy { line("Star", S("M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z")) }
    val Cpu: ImageVector by lazy { line("Cpu", S("M8,6H16A2,2 0 0 1 18,8V16A2,2 0 0 1 16,18H8A2,2 0 0 1 6,16V8A2,2 0 0 1 8,6Z"), S("M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4")) }
    val Memory: ImageVector by lazy { line("Memory", S("M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.8V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.1a2 2 0 0 0 0-3.8zM2 15h20M6 19v-2M10 19v-2M14 19v-2M18 19v-2M8 11V9M12 11V9M16 11V9")) } // i18n-ignore: svg path
    val Message: ImageVector by lazy { line("Message", S("M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z")) }
    val Plus: ImageVector by lazy { line("Plus", S("M12 5v14M5 12h14")) }
    val Play: ImageVector by lazy { line("Play", S("M7 5v14l11-7z")) }
    val Sparkle: ImageVector by lazy { line("Sparkle", S("M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z")) }
    val Link: ImageVector by lazy { line("Link", S("M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"), S("M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7")) }
    val Unlink: ImageVector by lazy { line("Unlink", S("m18.8 13.4 1.7-1.7a5 5 0 0 0-7-7l-1.7 1.7M5.2 10.6l-1.7 1.7a5 5 0 0 0 7 7l1.7-1.7M8 2v3M2 8h3M16 22v-3M22 16h-3")) }
    val Shield: ImageVector by lazy { line("Shield", S("M12 22c4-2 8-5.5 8-11V6c-3 0-6-2-8-4-2 2-5 4-8 4v5c0 5.5 4 9 8 11Z")) }
    val File: ImageVector by lazy { line("File", S("M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"), S("M14 3v5h5")) }
    val Card: ImageVector by lazy { line("Card", S("M4.5,5H19.5A2,2 0 0 1 21.5,7V17A2,2 0 0 1 19.5,19H4.5A2,2 0 0 1 2.5,17V7A2,2 0 0 1 4.5,5Z"), S("M2.5 10h19")) }
    val Passkey: ImageVector by lazy { line("Passkey", S("M5,7A4,4 0 1 0 13,7A4,4 0 1 0 5,7Z"), S("M3 21v-2a4 4 0 0 1 4-4h4"), S("M15.5,14.5A2.5,2.5 0 1 0 20.5,14.5A2.5,2.5 0 1 0 15.5,14.5Z"), S("M18 17v5M18 20h2")) }
    val Note: ImageVector by lazy { line("Note", S("M4 4h16v11l-5 5H4z"), S("M15 20v-5h5M8 9h8M8 13h4")) }
    val Apps: ImageVector by lazy { line("Apps", S("M4,3H9A1,1 0 0 1 10,4V9A1,1 0 0 1 9,10H4A1,1 0 0 1 3,9V4A1,1 0 0 1 4,3Z"), S("M15,3H20A1,1 0 0 1 21,4V9A1,1 0 0 1 20,10H15A1,1 0 0 1 14,9V4A1,1 0 0 1 15,3Z"), S("M4,14H9A1,1 0 0 1 10,15V20A1,1 0 0 1 9,21H4A1,1 0 0 1 3,20V15A1,1 0 0 1 4,14Z"), S("M15,14H20A1,1 0 0 1 21,15V20A1,1 0 0 1 20,21H15A1,1 0 0 1 14,20V15A1,1 0 0 1 15,14Z")) }
    val Ban: ImageVector by lazy { line("Ban", S("M3,12A9,9 0 1 0 21,12A9,9 0 1 0 3,12Z"), S("m5.6 5.6 12.8 12.8")) }
    val Chevron: ImageVector by lazy { line("Chevron", S("m9 6 6 6-6 6")) }
    val ChevronDown: ImageVector by lazy { line("ChevronDown", S("m6 9 6 6 6-6")) }
    val Pencil: ImageVector by lazy { line("Pencil", S("M17 3l4 4L8 20H4v-4L17 3z")) }
    val Trash: ImageVector by lazy { line("Trash", S("M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3")) }
    val Repeat: ImageVector by lazy { line("Repeat", S("M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3")) }

    /** A level's sign (the same on the web, the iPhone and here): Fills at once a bolt, Asks you a fingerprint, Never for
     *  agents a crossed eye. */
    fun level(l: String?): ImageVector = when (l) { "free" -> Zap; "approval" -> Fingerprint; else -> EyeOff }

    /** A computer's platform: the Apple mark, Windows' panes, a screen for Linux. */
    fun platform(p: String?): ImageVector = when (p) { "windows" -> Windows; "linux" -> Monitor; else -> Apple }

    /** An icon by the name the rules give (ConnectorRules.Cell.icon). */
    fun named(n: String): ImageVector = when (n) {
        "globe" -> Globe; "key" -> Key; "account" -> Account; "phone" -> Phone; "server" -> Server; "refresh" -> Refresh
        "check" -> Check; "warn" -> Warn; "clock" -> Clock; "lock" -> Lock; "calendar" -> Calendar; "folder" -> Folder
        "apps" -> Apps; "ban" -> Ban; "terminal" -> Terminal; "minus" -> Minus; "close" -> Close
        "free" -> Zap; "approval" -> Fingerprint; "never" -> EyeOff
        else -> Info
    }
}

/** A cell's colour: muted by default, red for what broke, green for a passed check, the warning colour. */
enum class CellTone { NONE, OK, BAD, WARN, FAINT }

/** Column sizes: a cell, its icon, a number cell (a count or a percentage with its icon). */
object Cell {
    val SIZE = 28.dp
    val ICON = 16.dp
    val NUM = 46.dp
}

@Composable
internal fun toneColor(t: CellTone): Color {
    val p = LocalPalette.current
    return when (t) { CellTone.OK -> p.live; CellTone.BAD -> p.danger; CellTone.WARN -> p.warn; CellTone.FAINT -> p.inkFaint; CellTone.NONE -> p.inkMuted }
}

/** Its words on a long press (Material's plain tooltip), as the web's tooltip on hover. Nothing to say: just the content. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Tip(tip: String?, content: @Composable () -> Unit) {
    if (tip.isNullOrBlank()) { content(); return }
    TooltipBox(
        positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
        tooltip = { PlainTooltip { Text(tip) } },
        state = rememberTooltipState(),
    ) { content() }
}

/** One fixed-width icon column; no icon keeps the column's room (so the rows line up). */
@Composable
fun IconCell(tip: String?, icon: ImageVector?, tone: CellTone = CellTone.NONE) {
    Tip(tip) {
        Box(Modifier.size(Cell.SIZE).semantics { if (tip != null && icon != null) { contentDescription = tip; role = Role.Image } }, contentAlignment = Alignment.Center) {
            if (icon != null) Icon(icon, null, Modifier.size(Cell.ICON), tint = toneColor(tone))
        }
    }
}

/** A small number with its icon, right-aligned in its column (a vault's logins, free memory, a computer's CPU); nothing:
 *  the column's room stays. */
@Composable
fun NumCell(text: String?, tip: String?, icon: ImageVector?, iconFirst: Boolean = false) {
    Tip(if (text == null) null else tip) {
        Row(Modifier.width(Cell.NUM).height(Cell.SIZE).semantics(mergeDescendants = true) { if (text != null && tip != null) contentDescription = tip },
            horizontalArrangement = Arrangement.spacedBy(2.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
            if (text != null) {
                val c = LocalPalette.current.inkMuted
                if (iconFirst && icon != null) Icon(icon, null, Modifier.size(13.dp), tint = c)
                Text(text, style = MaterialTheme.typography.labelSmall, color = c, maxLines = 1)
                if (!iconFirst && icon != null) Icon(icon, null, Modifier.size(13.dp), tint = c)
            }
        }
    }
}

/**
 * A list row of these pages: an optional lead (a dot, a platform's icon, a logo), the name on one line and under it only
 * `sub` (an email, or what broke in red, `bad`), then the cells on the right.
 */
@Composable
fun CellRow(
    name: String,
    modifier: Modifier = Modifier,
    sub: String? = null,
    bad: Boolean = false,
    mono: Boolean = false,
    lead: (@Composable () -> Unit)? = null,
    cells: @Composable RowScope.() -> Unit,
) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (lead != null) {
            Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) { lead() }
            Spacer(Modifier.width(10.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(name, color = p.ink, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                fontFamily = if (mono) FontFamily.Monospace else null, style = if (mono) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge)
            if (!sub.isNullOrBlank()) Text(sub, style = MaterialTheme.typography.bodySmall, color = if (bad) p.danger else p.inkMuted,
                maxLines = if (bad) 2 else 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically, content = cells)
    }
}

/** The web's three levels with their words (web/Logins.tsx LEVELS): the menu spells them out, the row shows the icon. */
object Levels {
    val ORDER = listOf("free", "approval", "never")
    fun label(l: String): String = when (l) { "free" -> "Fills at once"; "approval" -> "Asks you"; else -> "Never for agents" } // i18n-ignore: translated where shown
    fun tip(l: String): String = when (l) {
        "free" -> "Your agents use it without asking you" // i18n-ignore: translated where shown
        "approval" -> "Each chat asks you first, on your phone (face or fingerprint)" // i18n-ignore: translated where shown
        else -> "Turned off for agents: no chat gets it" // i18n-ignore: translated where shown
    }
}

/**
 * A level you can change in the row: its icon and a small chevron; the menu names each level with its one line, the
 * current one ticked, one it cannot have greyed with the reason (`off`). A long press says the level in words.
 */
@Composable
fun LevelButton(level: String, choices: List<String>, enabled: Boolean, off: (String) -> String, onPick: (String) -> Unit, extra: (@Composable (close: () -> Unit) -> Unit)? = null) {
    val p = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    Box {
        Tip(tr("{level} · Level: who may use it, as for passwords and secrets", "level" to tr(Levels.label(level)))) {
            TextButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.height(Cell.SIZE + 8.dp).widthIn(min = 44.dp),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 4.dp)) {
                Row(Modifier.semantics(mergeDescendants = true) { contentDescription = tr("Level: {level}", "level" to tr(Levels.label(level))) },
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(1.dp)) {
                    Icon(LineIcons.level(level), null, Modifier.size(Cell.ICON), tint = if (level == "never") p.inkFaint else p.inkMuted)
                    Icon(LineIcons.ChevronDown, null, Modifier.size(11.dp), tint = p.inkFaint)
                }
            }
        }
        DropdownMenu(open, { open = false }, modifier = Modifier.widthIn(max = 320.dp)) {
            Levels.ORDER.forEach { l ->
                val can = l in choices
                DropdownMenuItem(
                    leadingIcon = { Icon(LineIcons.level(l), null, Modifier.size(18.dp)) },
                    text = {
                        Column(Modifier.padding(vertical = 4.dp)) {
                            Text(tr(Levels.label(l)), fontWeight = if (l == level) FontWeight.SemiBold else FontWeight.Normal)
                            val why = if (can) tr(Levels.tip(l)) else off(l)
                            if (why.isNotBlank()) Text(why, style = MaterialTheme.typography.bodySmall, color = p.inkMuted)
                        }
                    },
                    trailingIcon = if (l == level) ({ Icon(LineIcons.Check, tr("Current"), Modifier.size(16.dp)) }) else null,
                    enabled = can,
                    onClick = { open = false; if (l != level) onPick(l) },
                )
            }
            extra?.invoke { open = false }
        }
    }
}

/** A level shown, not changed here (a key's, a vault's): its icon, the words on a long press. */
@Composable
fun LevelCell(level: String?, tip: String? = null) {
    if (level == null) { IconCell(null, null); return }
    IconCell(tip ?: "${tr(Levels.label(level))} · ${tr(Levels.tip(level))}", LineIcons.level(level), if (level == "never") CellTone.FAINT else CellTone.NONE)
}
