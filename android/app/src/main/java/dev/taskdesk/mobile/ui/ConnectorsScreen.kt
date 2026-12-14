package dev.taskdesk.mobile.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.taskdesk.mobile.ConnectorRules
import dev.taskdesk.mobile.ConnectorRules.Action
import dev.taskdesk.mobile.SettingsTree
import dev.taskdesk.mobile.Store
import dev.taskdesk.mobile.api.Api
import dev.taskdesk.mobile.api.LoginCatalogItem
import dev.taskdesk.mobile.api.LoginConnector
import dev.taskdesk.mobile.api.LoginSecret
import dev.taskdesk.mobile.api.LoginsPage
import dev.taskdesk.mobile.api.connectPrompt
import dev.taskdesk.mobile.api.loginAgain
import dev.taskdesk.mobile.api.loginDevice
import dev.taskdesk.mobile.api.loginDeviceState
import dev.taskdesk.mobile.api.logins
import dev.taskdesk.mobile.api.replaceSecret
import dev.taskdesk.mobile.vault.Note
import dev.taskdesk.mobile.tr
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Settings › Connectors (server/logins.ts, the iPhone's LoginsView.swift): everything your agents
 * use on the server, grouped by how it signs in, so whatever broke can be fixed from the phone. "Sign in again" opens
 * the provider's page in an in-app browser tab (a Custom Tab); the server finishes the sign-in and sends the browser to
 * taskdesk://logins, which brings the app back (MainActivity, `Store.loginReturn`). "Replace key" sends a new value
 * straight into the key store on the server. Values never show here. Below: the connectors that ask you (every task
 * needs the person's approval on the phone), also on a single computer where the rest is not per person.
 */
@Composable
fun ConnectorsScreen(
    api: Api,
    loginReturn: Store.LoginReturn?,
    offline: Boolean,
    onBroken: (Int) -> Unit,
    onOpenTask: (String) -> Unit = {},
    /** Connectors that ask you (asksYouSection in Protected.kt); null: the demo. */
    vault: dev.taskdesk.mobile.vault.VaultModel? = null,
    onBack: () -> Unit,
) {
    val p = LocalPalette.current
    val vaultPage = vault?.page?.collectAsState()?.value
    val vaultBusy = vault?.busy?.collectAsState()?.value
    val now = Ticker()
    var removingAccount by remember { mutableStateOf<dev.taskdesk.mobile.vault.VaultAccount?>(null) }
    var earlier by remember { mutableStateOf(false) }
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf<LoginsPage?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<Note?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var replacing by remember { mutableStateOf<Pair<LoginSecret, Boolean>?>(null) }
    var keysOpen by remember { mutableStateOf(false) }
    // A Microsoft account's sign-in with a code (POST /api/logins/device): whose, its id, and the code once it is there.
    var codeSignIn by remember { mutableStateOf<Triple<String, String, dev.taskdesk.mobile.api.CodeSignIn?>?>(null) }
    val ago = { iso: String -> runCatching { ago(java.time.Instant.parse(iso).toEpochMilli()) }.getOrDefault("").replaceFirstChar { it.lowercase() } }

    suspend fun load() {
        runCatching { api.logins() }
            .onSuccess { page = it; error = null; onBroken(it.broken.size) }
            .onFailure { error = it.message }
    }
    LaunchedEffect(Unit) { load() }
    // Back from a sign-in page: how it went, and the new state.
    LaunchedEffect(loginReturn) {
        val r = loginReturn ?: return@LaunchedEffect
        note = Note(r.ok, ConnectorRules.returnNote(r.name, r.ok, r.error))
        load()
    }

    fun signIn(name: String) = scope.launch {
        busy = name
        runCatching { api.loginAgain(name) }
            .onSuccess { start -> if (start.url.isBlank()) note = Note(false, tr("{name}: no sign-in address", "name" to name)) else openInAppTab(ctx, start.url) }
            .onFailure { note = Note(false, "$name: ${it.message}") }
        busy = null
    }

    // A Microsoft account: the server gets a code; it shows on top until the sign-in ends (every 2 s), then the list again.
    fun codeLogin(name: String) = scope.launch {
        if (codeSignIn != null) return@launch
        busy = name
        runCatching { api.loginDevice(name) }
            .onSuccess { codeSignIn = Triple(name, it, null) }
            .onFailure { note = Note(false, "$name: ${it.message}") }
        busy = null
    }
    LaunchedEffect(codeSignIn?.second) {
        val (name, id) = codeSignIn ?: return@LaunchedEffect
        // A failed read is tried again (a moment offline); five in a row (the sign-in is gone) end it.
        var misses = 0
        while (true) {
            val s = runCatching { api.loginDeviceState(id) }.getOrNull()
            misses = if (s == null) misses + 1 else 0
            if (s != null && !s.done) codeSignIn = Triple(name, id, s)
            else if (s != null || misses >= 5) {
                // The list first: clearing the sign-in ends this effect (its key changes).
                note = Note(s?.ok == true, ConnectorRules.returnNote(name, s?.ok == true, s?.error))
                load()
                codeSignIn = null
                return@LaunchedEffect
            }
            delay(2_000)
        }
    }

    // Connect a service: the same task as the web's Connect; it opens at once.
    fun connect(e: LoginCatalogItem) = scope.launch {
        busy = "connect:" + e.id
        runCatching { api.newTask(api.connectPrompt(e.id), "~", null) }
            .onSuccess { onOpenTask(it.id) }
            .onFailure { note = Note(false, "${e.title}: ${it.message}") }
        busy = null
    }

    fun run(a: Action) = when (a) {
        is Action.SignIn -> { signIn(a.name); Unit }
        is Action.CodeSignIn -> { codeLogin(a.name); Unit }
        is Action.Key -> replacing = a.secret to a.add
    }

    if (earlier && vaultPage != null) {
        androidx.activity.compose.BackHandler { earlier = false }
        EarlierAccessScreen(vaultPage) { earlier = false }
        return
    }
    // Connectors › Keys and tokens: every key with its state, Replace key on each (the web's row opens Settings › Passwords and keys › Keys).
    if (keysOpen) {
        androidx.activity.compose.BackHandler { keysOpen = false }
        Page(tr(SettingsTree.Connectors.KEYS), { keysOpen = false }) {
            note?.let { n -> item { NoteRow(n) } }
            val pg = page
            if (pg == null || pg.secrets.isEmpty()) item { Foot(tr("No keys yet.")) }
            else {
                item {
                    Panel {
                        pg.secrets.sortedBy { it.label.lowercase() }.forEachIndexed { i, s ->
                            if (i > 0) HorizontalDivider(color = p.line)
                            SecretRow(s, pg, busy == s.id, offline, ago) { replacing = s to false }
                        }
                    }
                }
                item { Foot(tr("Keys your agents, connectors and models use. Only names show; a new value goes straight into your key store on the server.")) }
            }
        }
    } else Page(tr(SettingsTree.section("connectors").key), onBack) {
        note?.let { n -> item { NoteRow(n) } }
        error?.let { e -> item { Text(e, color = p.danger, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(16.dp)) } }
        codeSignIn?.let { (name, _, s) -> item { CodeSignInPanel(name, s) } }
        val pg = page
        when {
            pg == null -> if (error == null) item { CircularProgressIndicator(Modifier.padding(16.dp).size(20.dp), strokeWidth = 2.dp) }
            !pg.available -> item { Foot(tr("Connectors are per person on a shared server. This Taskdesk uses the computer's own sign-ins.")) }
            else -> {
                // Needs you (the spec's blocks: Needs you, Connected, Connect a service): what does not work now, each with
                // the one button that fixes it. Shown only while something needs you, as on the web.
                if (pg.broken.isNotEmpty()) {
                    item { Head(tr(SettingsTree.Connectors.NEEDS_YOU)) }
                    item {
                        Panel {
                            pg.broken.forEachIndexed { i, b ->
                                if (i > 0) HorizontalDivider(color = p.line)
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(b.name, color = p.ink, fontWeight = FontWeight.SemiBold)
                                        Text(b.reason, style = MaterialTheme.typography.bodySmall, color = p.inkMuted)
                                    }
                                    val fix = ConnectorRules.fix(b, pg)
                                    if (busy == b.name || busy == b.id) Spinner()
                                    else if (fix != null) TextButton(onClick = { run(fix) }, enabled = !offline) { Text(fix.label, fontWeight = FontWeight.SemiBold) }
                                }
                            }
                        }
                    }
                }
                // Connected: every connector that works now, by name; each row says how it gets in.
                item { Head(tr(SettingsTree.Connectors.CONNECTED)) }
                item {
                    Panel {
                        val ok = pg.connectors.filter { !ConnectorRules.isBad(it, pg) }.sortedBy { it.name.lowercase() }
                        if (ok.isEmpty()) Text(tr("None yet"), color = p.inkFaint)
                        ok.forEachIndexed { i, c ->
                            if (i > 0) HorizontalDivider(color = p.line)
                            ConnectorRow(c, pg, busy == c.name, offline, ago, ::run)
                        }
                        if (ok.isNotEmpty()) HorizontalDivider(color = p.line)
                        Row(Modifier.fillMaxWidth().clickable { keysOpen = true }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(tr(SettingsTree.Connectors.KEYS), color = p.ink, fontWeight = FontWeight.Medium)
                                Text(tr("Every key, with its level and what uses it"), style = MaterialTheme.typography.bodySmall, color = p.inkMuted)
                            }
                            Text("›", color = p.inkFaint) // i18n-ignore: a chevron
                        }
                    }
                }
                item { Foot(tr("Every connector that works now, by name; each row says how it gets in")) }
                if (pg.catalog.isNotEmpty()) {
                    item { Head(tr(SettingsTree.Connectors.CONNECT_SERVICE)) }
                    item {
                        Panel {
                            pg.catalog.forEachIndexed { i, e ->
                                if (i > 0) HorizontalDivider(color = p.line)
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(e.title, color = p.ink, fontWeight = FontWeight.SemiBold)
                                        Text(tr(e.about), style = MaterialTheme.typography.bodySmall, color = p.inkMuted)
                                    }
                                    when {
                                        e.connected != null -> Text(tr("Connected"), color = p.live, style = MaterialTheme.typography.bodySmall)
                                        busy == "connect:" + e.id -> Spinner()
                                        else -> TextButton(onClick = { connect(e) }, enabled = !offline && busy == null) { Text(tr("Connect"), fontWeight = FontWeight.SemiBold) }
                                    }
                                }
                            }
                        }
                    }
                    item { Foot(tr("A Taskdesk task connects it with you and opens right away. Every other service: Settings › Connectors on the web or in the desktop app.")) }
                }
            }
        }
        // The phone's own blocks at the page's end (the spec: approvals happen on the phone).
        if (vault != null && vaultPage != null) asksYouSection(vault, vaultPage, vaultBusy, now, onEarlier = { earlier = true }) { removingAccount = it }
    }
    removingAccount?.let { a -> if (vault != null) AsksYouRemoveDialog(vault, a) { removingAccount = null } }

    replacing?.let { (s, add) ->
        var value by remember(s.id) { mutableStateOf("") }
        val close = { replacing = null }
        AlertDialog(
            onDismissRequest = close,
            title = { Text(if (add) tr("Add key") else tr("Replace key")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(s.label, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = p.inkMuted)
                    OutlinedTextField(
                        value, { value = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(tr("New value")) },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                    )
                    Text(tr("Paste the new key from the service. It is stored on the server and checked; it never shows again. Agents use it from their next step."),
                        style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                }
            },
            confirmButton = {
                TextButton(enabled = value.isNotEmpty(), onClick = {
                    val v = value
                    close()
                    busy = s.id
                    scope.launch {
                        runCatching { api.replaceSecret(s.service, s.name, v) }
                            .onSuccess { (r, pg) -> page = pg; onBroken(pg.broken.size); note = Note(r?.ok != false, ConnectorRules.replacedNote(s, r?.ok, r?.detail)) }
                            .onFailure { note = Note(false, "${s.label}: ${it.message}") }
                        busy = null
                    }
                }) { Text(tr("Save")) }
            },
            dismissButton = { TextButton(onClick = close) { Text(tr("Cancel")) } },
        )
    }
}

@Composable
private fun ConnectorRow(c: LoginConnector, page: LoginsPage, busy: Boolean, offline: Boolean, ago: (String) -> String, run: (Action) -> Unit) {
    val p = LocalPalette.current
    val bad = ConnectorRules.isBad(c, page)
    val actions = ConnectorRules.rowActions(c, page)
    Row(verticalAlignment = Alignment.CenterVertically) {
        StatusDot(if (bad) DotTone.bad else DotTone.ok)
        Column(Modifier.weight(1f)) {
            Text(c.name, color = p.ink, fontWeight = FontWeight.Medium)
            Text(ConnectorRules.sub(c, page, ago), style = MaterialTheme.typography.bodySmall, color = if (bad) p.danger else p.inkMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (busy) Spinner()
        else {
            actions.primary?.let { a ->
                TextButton(onClick = { run(a) }, enabled = !offline) { Text(a.label, fontWeight = FontWeight.SemiBold, color = if (bad) p.ink else p.inkMuted) }
            }
            if (actions.menu.isNotEmpty()) {
                var open by remember { mutableStateOf(false) }
                Box {
                    IconButton(onClick = { open = true }, enabled = !offline) { Icon(Icons.Filled.MoreVert, tr("More for {name}", "name" to c.name), tint = p.inkMuted) }
                    DropdownMenu(open, { open = false }) {
                        actions.menu.forEach { a -> DropdownMenuItem(text = { Text(a.label) }, onClick = { open = false; run(a) }) }
                    }
                }
            }
        }
    }
}

/** A Microsoft account's sign-in: the code from the server (a copy line) and Microsoft's page, until it ends. */
@Composable
private fun CodeSignInPanel(name: String, s: dev.taskdesk.mobile.api.CodeSignIn?) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val clip = LocalClipboardManager.current
    var copied by remember(s?.code) { mutableStateOf(false) }
    val url = s?.url.orEmpty()
    Column {
        Head(name)
        Panel {
            val code = s?.code
            if (code == null) Row(verticalAlignment = Alignment.CenterVertically) { Spinner(); Text(tr("Getting a code from Microsoft…"), color = p.inkMuted) }
            else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(tr("Enter this code at Microsoft:"), style = MaterialTheme.typography.bodySmall, color = p.inkMuted)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(code, Modifier.weight(1f), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, color = p.ink)
                    TextButton(onClick = { clip.setText(AnnotatedString(code)); copied = true }) { Text(if (copied) tr("Copied") else tr("Copy")) }
                }
                TextButton(onClick = { dev.taskdesk.mobile.setup.openUrl(ctx, url) }) { Text(tr("Open Microsoft"), fontWeight = FontWeight.SemiBold) }
                Row(verticalAlignment = Alignment.CenterVertically) { Spinner(); Text(tr("Waiting for Microsoft…"), style = MaterialTheme.typography.bodySmall, color = p.inkMuted) }
            }
        }
    }
}

@Composable
private fun SecretRow(s: LoginSecret, page: LoginsPage, busy: Boolean, offline: Boolean, ago: (String) -> String, onReplace: () -> Unit) {
    val p = LocalPalette.current
    val bad = page.broken.any { it.id == "secret:${s.id}" }
    val gateway = ConnectorRules.isGateway(s)
    Row(verticalAlignment = Alignment.CenterVertically) {
        StatusDot(if (bad) DotTone.bad else if (s.check?.ok == true) DotTone.ok else DotTone.muted)
        Column(Modifier.weight(1f)) {
            Text(s.label, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = p.ink)
            Text(if (gateway) tr("Taskdesk's own key to your connectors") else ConnectorRules.sub(s, ago),
                style = MaterialTheme.typography.bodySmall, color = if (bad) p.danger else p.inkMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (busy) Spinner()
        else if (!gateway) TextButton(onClick = onReplace, enabled = !offline) { Text(tr("Replace key"), fontWeight = FontWeight.SemiBold, color = p.inkMuted) }
    }
}

@Composable
private fun StatusDot(tone: DotTone) {
    Dot(tone)
    Spacer(Modifier.width(10.dp))
}

@Composable
private fun Spinner() = CircularProgressIndicator(Modifier.padding(horizontal = 12.dp).size(18.dp), strokeWidth = 2.dp)

/**
 * A page in an in-app browser tab (a Custom Tab, through the browser's own protocol, no extra library): the sign-in
 * keeps the browser's cookies and passkeys, and its end (taskdesk://logins) brings the app back, which closes the tab.
 * A browser without Custom Tabs opens it as a normal page.
 */
internal fun openInAppTab(ctx: Context, url: String) {
    val i = Intent(Intent.ACTION_VIEW, Uri.parse(url))
    i.putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
    runCatching { ctx.startActivity(i) }
}
