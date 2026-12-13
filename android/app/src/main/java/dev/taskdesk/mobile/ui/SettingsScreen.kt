package dev.taskdesk.mobile.ui

import dev.taskdesk.mobile.tr
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.taskdesk.mobile.BugReports
import dev.taskdesk.mobile.LinkOpening
import dev.taskdesk.mobile.LiveText
import dev.taskdesk.mobile.Pairing
import dev.taskdesk.mobile.ServerInfo
import dev.taskdesk.mobile.SettingsRules
import dev.taskdesk.mobile.SettingsTree
import dev.taskdesk.mobile.TaskdeskApp
import dev.taskdesk.mobile.api.AccountUsage
import dev.taskdesk.mobile.api.BugReportsPage
import dev.taskdesk.mobile.api.Me
import dev.taskdesk.mobile.api.ProviderUsage
import dev.taskdesk.mobile.push.Push

class SettingsActions(
    val autoNext: (Boolean) -> Unit,
    val workingChip: (Boolean) -> Unit,
    val voice: (Boolean) -> Unit,
    val refreshUsage: () -> Unit,
    val unpair: () -> Unit,
    val reportBug: () -> Unit = {},
    val bugOffers: (Boolean) -> Unit = {},
    /** A report taken to GitHub: its task opens. */
    val openTask: (String) -> Unit = {},
    /** Settings › Access › Passwords and keys (ProtectedScreen); null in the demo. */
    val passwords: (() -> Unit)? = null,
    val computer: (() -> Unit)? = null,
    /** Settings › Taskdesk › Usage and costs: what the work cost (UsageReportScreen). */
    val usageReport: (() -> Unit)? = null,
    /** Add a Claude account or a provider key (AddAccountScreen); a shared server or a single computer (Me.addsAccounts). */
    val addAccount: (() -> Unit)? = null,
    /** Settings › Environments (DevicesScreen). */
    val devices: (() -> Unit)? = null,
    /** Loads the AI models page's numbers (Store.loadUsage without a check). */
    val loadUsage: () -> Unit = {},
    /** Settings › Access › Connectors (ConnectorsScreen), with how many logins or keys need the person. */
    val connectors: (() -> Unit)? = null,
    val brokenLogins: Int = 0,
    /** The account switcher (AccountSwitchScreen): put another Claude account first. */
    val switchAccount: (() -> Unit)? = null,
    /** Settings › Taskdesk › Updates and system (ServerPage): updates, the server, help; in the demo Leave the demo. */
    val server: (() -> Unit)? = null,
    /** Loads the General row's short state (ServerInfo.summary). */
    val loadServer: (suspend () -> ServerState?)? = null,
    /** Settings › Maintenance (CarePage): its status and the person's own care settings; null: the demo (only Bug reports). */
    val loadCare: (suspend () -> dev.taskdesk.mobile.api.CareStatus)? = null,
    val setCare: (suspend (Map<String, Any?>) -> dev.taskdesk.mobile.api.CareStatus)? = null,
    /** Opens a link (a failure's upstream report). */
    val openUrl: (String) -> Unit = {},
    /** Settings › Profile › Your name: saves it, the saved name back (throws with the server's words). */
    val saveName: (suspend (String) -> String)? = null,
    /** Settings › Profile › Task names in the app's language. */
    val namesInAppLanguage: (Boolean) -> Unit = {},
    /** Settings › Tasks and replies: the person's own switches and default folder (GET/POST /api/settings/personal, one key at a time). */
    val loadPersonal: (suspend () -> kotlinx.serialization.json.JsonObject)? = null,
    val savePersonal: (suspend (String, Any?) -> kotlinx.serialization.json.JsonObject)? = null,
    val folders: (suspend () -> List<dev.taskdesk.mobile.api.Folder>)? = null,
    /** Settings › Profile › Profile picture (a shared server only). */
    val loadPicture: (suspend () -> dev.taskdesk.mobile.api.ProfilePicture)? = null,
    val savePicture: (suspend (Map<String, Any?>) -> dev.taskdesk.mobile.api.ProfilePicture)? = null,
    /** Settings › Dictation: languages, dictionary and snippets (GET/POST /api/speech/prefs), and a test recording's text. */
    val loadSpeech: (suspend () -> dev.taskdesk.mobile.api.SpeechState)? = null,
    val saveSpeech: (suspend (Map<String, Any?>) -> dev.taskdesk.mobile.api.SpeechPrefs)? = null,
    val testDictation: (suspend (ByteArray) -> String)? = null,
    /** A raw call to the phone listener (Api.call): the pages' rows that read and save as the web does. null: the demo. */
    val call: (suspend (String, String, Map<String, Any?>?) -> String)? = null,
    /** Every provider's models (GET /api/models): Settings › AI models › Preferred AI model. */
    val models: (suspend () -> List<dev.taskdesk.mobile.api.Model>)? = null,
    /** Settings › Agent browser › Live view: the server browser's live view (the Browser tab). */
    val openBrowser: (() -> Unit)? = null,
)

/** Which page of Settings is open (Profile, Behavior, Voice, AI models, Care, its reported bugs); it stays while another
 *  tab is open. The other pages (Connectors, Passwords, General, …) are MainActivity's. */
object SettingsNav {
    var page by mutableStateOf<String?>(null)
}

/**
 * Settings, the same tree on web, iPhone and Android (web/settings.cases.json, SettingsTree.kt): the profile card, then
 * the groups Preferences, AI, Access, Devices and Taskdesk with their sections in the spec's order. A section the app cannot
 * show right now (the demo, no computer paired) is left out, never moved.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    me: Me?,
    autoNext: Boolean,
    accounts: List<AccountUsage>,
    providers: List<ProviderUsage>,
    server: String,
    offline: Boolean,
    usageRefreshing: Boolean,
    actions: SettingsActions,
    bugReports: BugReportsPage? = null,
    pairing: Pairing? = null,
    /** Your computer's connection (the row's hint); null: not known. */
    computerOnline: Boolean? = null,
) {
    val demo = pairing?.isDemo ?: server.contains(dev.taskdesk.mobile.Demo.HOST)
    var serverState by remember { mutableStateOf<ServerState?>(null) }
    androidx.compose.runtime.LaunchedEffect(actions.loadServer != null) { serverState = actions.loadServer?.invoke() }
    // Chat apps lists the messengers the server offers while the personal assistant is on (loadChatApps); none: no row.
    var chatApps by remember { mutableStateOf<List<ChatApp>>(emptyList()) }
    var chatAppsSeq by remember { mutableStateOf(0) }
    androidx.compose.runtime.LaunchedEffect(actions.call != null, chatAppsSeq) { chatApps = actions.call?.let { loadChatApps(it) }.orEmpty() }
    val isServer = serverState?.isServer ?: (me?.multiplayer == true)
    // The web's amAdmin(): everyone on a single-person install, else the server's admins.
    val admin = me?.multiplayer != true || me.admin == true
    val page = SettingsNav.page
    if (page != null) {
        val close = { SettingsNav.page = null }
        BackHandler { close() }
        when (page) {
            "profile" -> ProfilePage(me, offline, demo, actions, close)
            "behavior" -> BehaviorPage(me, autoNext, offline, actions, close)
            "voice" -> VoicePage(me, serverState?.isServer ?: (me?.multiplayer == true), offline, actions, close)
            "accounts" -> AiModelsPage(me, accounts, providers, offline, usageRefreshing, actions, close)
            "care" -> CarePage(
                actions.loadCare, actions.setCare, offline, bugReports, actions.reportBug,
                showBugs = { SettingsNav.page = "care/bugs" },
                openTask = { id -> close(); actions.openTask(id) },
                openServer = actions.server,
                openUrl = actions.openUrl,
                bugOffers = actions.bugOffers,
                onBack = close,
            )
            "care/bugs" -> BugReportsListPage(bugReports?.reports.orEmpty(), actions.openTask) { SettingsNav.page = "care" }
            "features" -> actions.call?.let { FeaturesPage(it, isServer, offline) { chatAppsSeq++; close() } } ?: close()
            "memory" -> actions.call?.let { MemoryPage(it, offline, close) } ?: close()
            "chats" -> ChatAppsPage(chatApps, onOpen = { SettingsNav.page = "chats/$it" }, onBack = close)
            "chats/whatsapp" -> actions.call?.let { WhatsAppPage(it, me, offline, onChanged = { chatAppsSeq++ }) { SettingsNav.page = "chats" } } ?: close()
            "chats/telegram", "chats/slack", "chats/discord", "chats/email" -> actions.call?.let { MessengerPage(it, page.removePrefix("chats/"), offline, actions.openUrl, onChanged = { chatAppsSeq++ }) { SettingsNav.page = "chats" } } ?: close()
            "secrets" -> actions.call?.let { SecretsPage(it, offline, close) } ?: close()
            "webhooks" -> actions.call?.let { WebhooksPage(it, offline, close) } ?: close()
            "browser" -> actions.call?.let { AgentBrowserPage(it, admin, offline, actions.openBrowser?.let { o -> { close(); o() } }, close) } ?: close()
            "people" -> actions.call?.let { PeoplePage(it, offline, close) } ?: close()
            else -> close()
        }
        return
    }
    val p = LocalPalette.current
    val linksInApp by LinkOpening.inApp.collectAsState()
    val chatFullWidth by dev.taskdesk.mobile.Wide.fullWidth(androidx.compose.ui.platform.LocalContext.current).collectAsState()
    val liveLang by LiveText.language.collectAsState()
    // A section's row: its value on the right and what a tap opens; null: not shown here now.
    fun row(id: String): Pair<String?, () -> Unit>? = when (id) {
        "behavior" -> SettingsRules.behaviorSummary(autoNext, me?.workingChip == true, me?.voice == false, linksInApp, chatFullWidth) to { SettingsNav.page = "behavior" }
        "voice" -> (if (me?.voice == false) tr("Off") else LiveText.name(liveLang)) to { SettingsNav.page = "voice" }
        "accounts" -> null to { SettingsNav.page = "accounts" }
        "connectors" -> actions.connectors?.let { c -> actions.brokenLogins.takeIf { it > 0 }?.let { if (it == 1) tr("1 needs you") else tr("{n} need you", "n" to it) } to c }
        "passwords" -> actions.passwords?.let { null to it }
        "mac" -> actions.computer?.let { c -> computerOnline?.let { if (it) tr("Connected") else tr("Offline") } to c }
        "places" -> actions.devices?.let { null to it }
        "general" -> actions.server?.let { s ->
            val st = serverState
            (if (demo) null else if (st?.track?.mismatch == true) tr("Not on the server's channel") else ServerInfo.summary(offline, st?.update, st?.behind)) to s
        }
        "usage" -> actions.usageReport?.let { null to it }
        "care" -> null to { SettingsNav.page = "care" }
        // The sections that read and save through the phone listener (SettingsSections.kt): not in the demo (no `call`).
        "features", "memory", "secrets", "webhooks" -> actions.call?.let { null to { SettingsNav.page = id } }
        // Chat apps: while the personal assistant is on and the server offers a messenger (the web's `chatApps`).
        "chats" -> if (actions.call != null && chatApps.isNotEmpty()) chatApps.count { it.state == tr("Linked") }.takeIf { it > 0 }?.let { tr("{n} linked", "n" to it) } to { SettingsNav.page = "chats" } else null
        // Agent browser: the server's browser (a single computer's Taskdesk Chrome is set up on that computer).
        "browser" -> if (actions.call != null && isServer) null to { SettingsNav.page = "browser" } else null
        // Team: admins of a shared server only, as on the web.
        "people" -> if (actions.call != null && me?.multiplayer == true && me.admin == true) null to { SettingsNav.page = "people" } else null
        else -> null
    }
    Scaffold(
        containerColor = p.bg,
        topBar = { TopAppBar(title = { Text(tr("Settings"), fontWeight = FontWeight.SemiBold) }, colors = TopAppBarDefaults.topAppBarColors(containerColor = p.bg)) },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            item { ProfileCard(me?.name) { SettingsNav.page = SettingsTree.profile.id } }
            SettingsTree.groups.forEach { g ->
                val shown = SettingsTree.sectionsIn(g).mapNotNull { s -> row(s.id)?.let { s to it } }
                if (shown.isNotEmpty()) {
                    item(key = "g-$g") { Head(tr(g)) }
                    shown.forEach { (s, r) -> item(key = "s-" + s.id) { SettingsRow(tr(s.key), value = r.first, onClick = r.second) } }
                }
            }
            if (demo) item { SetFoot(tr("The demo: sample tasks, nothing runs. Leave it in Updates and system.")) }
            item { Spacer8() }
        }
    }
}

/** The card at the top of Settings: the initial in a circle, the name (or "Add your name") and what the page holds. */
@Composable
private fun ProfileCard(name: String?, onClick: () -> Unit) {
    val p = LocalPalette.current
    val n = name?.trim().orEmpty()
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(44.dp).background(p.surfaceStrong, androidx.compose.foundation.shape.CircleShape), contentAlignment = Alignment.Center) {
            Text(n.firstOrNull()?.uppercase() ?: "?", fontWeight = FontWeight.SemiBold, color = p.ink) // i18n-ignore: an initial
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(n.ifEmpty { tr("Add your name") }, fontWeight = FontWeight.SemiBold, color = if (n.isEmpty()) p.inkFaint else p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(tr(SettingsTree.PROFILE_SUB), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = p.inkFaint, modifier = Modifier.size(20.dp))
    }
}

/** Live text's language: a row that opens the three choices. */
@Composable
internal fun LanguageRow(current: String, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        SettingsRow(tr(SettingsTree.Voice.LIVE_TEXT), value = LiveText.name(current), onClick = { open = true }, chevron = false)
        DropdownMenu(open, onDismissRequest = { open = false }, modifier = Modifier.align(Alignment.TopEnd)) {
            LiveText.languages.forEach { (id, name) ->
                DropdownMenuItem(
                    text = { Text(name, fontWeight = if (id == current) FontWeight.SemiBold else null) },
                    onClick = { open = false; onPick(id) },
                )
            }
        }
    }
}

// Rows shared by Settings and its pages (SettingsPages.kt): one look, like the iPhone's grouped Form.

/** A group: its rows, then the footer's help text. */
internal fun LazyListScope.group(footer: String? = null, rows: LazyListScope.() -> Unit) {
    item { Spacer8() }
    rows()
    if (footer != null) item { SetFoot(footer) }
}

@Composable
internal fun Spacer8() = Box(Modifier.size(8.dp))

@Composable
internal fun Head(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.labelLarge, color = LocalPalette.current.inkFaint, modifier = modifier.padding(start = 16.dp, top = 24.dp, bottom = 6.dp))
}

/** The help under a group. */
@Composable
internal fun SetFoot(text: String) {
    HelpText(text, Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 4.dp))
}

@Composable
internal fun Plain(text: String) {
    Text(text, color = LocalPalette.current.ink, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp))
}

/** A row that opens something: its title, a short state on the right (`value`) and a chevron. */
@Composable
internal fun SettingsRow(title: String, value: String? = null, danger: Boolean = false, chevron: Boolean = true, enabled: Boolean = true, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onClick).padding(start = 16.dp, end = 12.dp, top = 14.dp, bottom = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, color = if (danger) p.danger else if (enabled) p.ink else p.inkFaint, modifier = if (value == null) Modifier.weight(1f) else Modifier)
        if (value != null) Text(
            value, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End,
            modifier = Modifier.weight(1f).padding(start = 12.dp),
        )
        if (chevron) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = p.inkFaint, modifier = Modifier.padding(start = 4.dp).size(20.dp))
    }
}

@Composable
internal fun SwitchRow(title: String, sub: String?, on: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, color = p.ink)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
        Switch(checked = on, onCheckedChange = onChange, enabled = enabled, colors = tdSwitchColors())
    }
}

/** A line that only says how something is (no action). */
@Composable
internal fun InfoRow(title: String, value: String) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, color = p.ink, modifier = Modifier.padding(end = 12.dp))
        Text(value, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.weight(1f), textAlign = TextAlign.End)
    }
}


@Composable
internal fun Divider() = HorizontalDivider(color = LocalPalette.current.line, modifier = Modifier.padding(start = 16.dp))

/** A page of Settings: the back arrow, its title, and its content at a readable width on a wide screen. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsPage(title: String, onBack: () -> Unit, actions: @Composable () -> Unit = {}, content: @Composable (androidx.compose.foundation.layout.PaddingValues) -> Unit) {
    val p = LocalPalette.current
    Scaffold(
        containerColor = p.bg,
        topBar = {
            TopAppBar(
                title = { Text(title, fontWeight = FontWeight.SemiBold) },
                navigationIcon = { androidx.compose.material3.IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, tr("Back")) } },
                actions = { actions() },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.bg),
            )
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().background(p.bg), contentAlignment = Alignment.TopCenter) {
            Box(Modifier.widthIn(max = 720.dp).fillMaxWidth()) { content(pad) }
        }
    }
}

// Words of the tested rule files (NotifyKinds, BugReports), which stay English, shown in the app's
// language. The numbers are read back out of the English, so the rules need no change.

/** NotifyKinds.summary: "Off", "All", "3 of 7", … */
internal fun notifySummaryText(s: String): String =
    Regex("""^(\d+) of (\d+)$""").find(s)?.let { m -> tr("{n} of {total}", "n" to m.groupValues[1], "total" to m.groupValues[2]) } ?: tr(s)

/** BugReports.githubLine: "Signed in as <login>" or not signed in. */
internal fun githubLineText(github: String?): String =
    github?.takeIf { it.isNotBlank() }?.let { tr("Signed in as {name}", "name" to it) } ?: tr("Not signed in (the agent asks when needed)")
