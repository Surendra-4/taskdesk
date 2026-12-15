package dev.taskdesk.mobile.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import dev.taskdesk.mobile.AccountMenu
import dev.taskdesk.mobile.api.AccountUsage
import dev.taskdesk.mobile.api.AddAccountFlow
import dev.taskdesk.mobile.api.Api
import dev.taskdesk.mobile.api.ProviderUsage
import dev.taskdesk.mobile.tr
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val EMAIL = Regex("""^[^\s@]+@[^\s@]+\.[^\s@]{2,}$""")

/**
 * Settings › AI providers › Add: AI accounts and provider keys from the phone, all as equals, as on the web (Team.tsx `AddAccount`, the Models page's
 * keys) and the iPhone (AddAccountView.swift). A Claude account: its email, Claude's sign-in page, the code it shows.
 * Providers with a key (OpenRouter, an API endpoint): the person's own key. On a shared server and on a single computer
 * (`Me.addsAccounts`, `adds`); an older single computer or a single-user server takes both elsewhere.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddAccountScreen(api: Api, shared: Boolean, adds: Boolean = shared, onChanged: () -> Unit, onBack: () -> Unit) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var providers by remember { mutableStateOf<List<ProviderUsage>?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var addingKind by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(adds) { if (adds) providers = runCatching { api.providers() }.getOrElse { error = it.message; emptyList() } }
    fun replace(pr: ProviderUsage) {
        val list = providers.orEmpty()
        providers = if (list.any { it.id == pr.id }) list.map { if (it.id == pr.id) pr else it } else list + pr
    }
    val keyed = providers.orEmpty().filter { it.kind != "claude" && it.key != null && it.signIn == null }
    val signsIn = providers.orEmpty().filter { it.signIn != null && !it.ready }
    // Kinds the phone can add itself: a key and a fixed address (the route's `addsDefault`).
    val missing = if (providers == null) emptyList() else listOf("openrouter" to "OpenRouter").filter { (k, _) -> providers.orEmpty().none { it.kind == k } }

    Scaffold(
        containerColor = p.bg,
        topBar = {
            TopAppBar(
                title = { Text(tr("Add account"), fontWeight = FontWeight.SemiBold) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, tr("Back")) } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.bg),
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkMuted) }
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger) }
            if (!adds) {
                Text(
                    tr("Here accounts and keys are added on the computer (⇧A in the desktop app). Update Taskdesk there to add them from the phone too."),
                    style = MaterialTheme.typography.bodyMedium, color = p.inkMuted,
                )
                return@Column
            }
            // Every kind as an equal, in name order (Claude, OpenRouter, the keys added): no special top place.
            Heading(tr("Accounts and keys"))
            if (providers == null) CircularProgressIndicator(Modifier.size(20.dp).align(Alignment.CenterHorizontally), strokeWidth = 2.dp)
            // One row per thing to add: Claude, a provider's key, or a kind not set up yet; all sorted by name.
            val rows = (listOf(AddRow("Claude")) + keyed.map { AddRow(it.name, key = it) } + missing.map { (kind, name) -> AddRow(name, kind = kind) })
                .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
            rows.forEachIndexed { i, row ->
              // Keyed, so a row keeps its state (a half-typed email) when the list around it changes.
              androidx.compose.runtime.key(row.key?.id ?: row.kind ?: "claude") {
                if (i > 0) HorizontalDivider(color = p.line)
                val pr = row.key
                val kind = row.kind
                when {
                    pr != null -> KeyRow(api, pr, shared) { st ->
                        if (st.ready) { note = tr("{name}: key saved.", "name" to st.name); error = null } else error = "${st.name}: ${st.status}"
                        replace(st)
                        onChanged()
                    }
                    kind != null -> OutlinedButton(onClick = {
                        addingKind = kind
                        scope.launch {
                            runCatching { api.addProvider(kind) }.onSuccess { replace(it); error = null; onChanged() }.onFailure { error = it.message }
                            addingKind = null
                        }
                    }, enabled = addingKind == null) { Text(if (addingKind == kind) tr("Adding {name}…", "name" to row.name) else tr("Add {name}", "name" to row.name)) }
                    else -> AddClaude(api, shared = shared) { email, full ->
                        note = if (full) tr("{email} added. Your tasks now get your claude.ai connectors.", "email" to email)
                            else if (shared) tr("{email} added. Everyone's tasks can use it.", "email" to email) else tr("{email} added. New tasks use it now.", "email" to email)
                        error = null; onChanged()
                    }
                }
              }
            }
            if (signsIn.isNotEmpty()) {
                val one = signsIn.size == 1
                Text(
                    if (one) tr("{names} signs in with an account of its own in a terminal: do that in the desktop app or the browser.", "names" to signsIn.joinToString(", ") { it.name })
                    else tr("{names} sign in with an account of their own in a terminal: do that in the desktop app or the browser.", "names" to signsIn.joinToString(", ") { it.name }),
                    style = MaterialTheme.typography.bodySmall, color = p.inkFaint,
                )
            }
        }
    }
}

/** One thing to add on this page: a Claude account (neither field), a provider's `key`, or a `kind` not set up yet. */
private data class AddRow(val name: String, val key: ProviderUsage? = null, val kind: String? = null)

@Composable
private fun Heading(text: String) {
    Text(text, style = MaterialTheme.typography.labelLarge, color = LocalPalette.current.inkFaint)
}

/** The three steps of the web's AddAccount: email, Claude's sign-in page, the code. `again`: signs that account in again
 *  (starts at once); `upgrade`: a full sign-in that brings my claude.ai connectors to it (AccountMenu.upgradeBody).
 *  `shared`: a shared server, where the email form has "Bring my claude.ai connectors". `onDone` gets the email and
 *  whether it brought the connectors. */
@Composable
internal fun AddClaude(
    api: Api,
    shared: Boolean = false,
    again: AccountUsage? = null,
    upgrade: AccountUsage? = null,
    me: String? = null,
    onCancel: (() -> Unit)? = null,
    onDone: (String, Boolean) -> Unit,
) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    var email by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var connectors by remember { mutableStateOf(upgrade != null) }
    var flow by remember { mutableStateOf<AddAccountFlow?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    // Signing an account here in again or bringing the connectors to it: no email to type, the body says which one.
    val fixed: Map<String, Any?>? = again?.let { mapOf("account" to AccountMenu.idOf(it)) } ?: upgrade?.let { AccountMenu.upgradeBody(it, me) }
    fun start(body: Map<String, Any?>) {
        busy = true; error = null
        scope.launch {
            runCatching { api.addAccount(body) }.onSuccess { flow = it }.onFailure { error = it.message }
            busy = false
        }
    }
    LaunchedEffect(again?.id, upgrade?.id) { fixed?.let { start(it) } }
    // The flow runs on the server: ask for its state until it has the link, then until the code went through.
    val f = flow
    LaunchedEffect(f) {
        if (f == null) return@LaunchedEffect
        if (f.state == "done") {
            val added = (upgrade?.email ?: again?.email ?: email).trim().lowercase()
            val full = connectors
            flow = null; email = ""; code = ""; connectors = false
            onDone(added, full)
            return@LaunchedEffect
        }
        if (f.state == "starting" || f.state == "code-sent" || (f.state == "url" && f.url == null)) {
            delay(800)
            runCatching { api.addAccountStatus(f.id) }.onSuccess { flow = it }.onFailure { error = it.message }
        }
    }
    // Leaving halfway ends the server's sign-in too (as the web's Cancel).
    DisposableEffect(Unit) { onDispose { flow?.takeIf { it.running }?.let { r -> scope.launch { runCatching { api.addAccountCancel(r.id) } } } } }
    fun cancel() {
        flow?.takeIf { it.running }?.let { r -> scope.launch { runCatching { api.addAccountCancel(r.id) } } }
        flow = null; code = ""
        onCancel?.invoke()
    }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        val head = when {
            again != null -> tr("Sign {name} in again", "name" to again.title)
            upgrade != null -> tr("Bring claude.ai connectors to {name}", "name" to upgrade.title)
            else -> tr("Add a Claude account")
        }
        Text(head, color = p.ink, fontWeight = FontWeight.SemiBold)
        when {
            fixed != null && (f == null || f.state == "cancelled") -> if (busy) Busy(tr("Getting the sign-in link from Claude…")) else Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (error != null) OutlinedButton(onClick = { start(fixed) }) { Text(tr("Try again")) }
                OutlinedButton(onClick = { cancel() }) { Text(tr("Cancel")) }
            }
            f == null || f.state == "cancelled" -> {
                OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(tr("Email of the Claude account")) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                // A full login of the person's own account: their tasks then get their claude.ai connectors (a shared server).
                if (shared) Row(Modifier.fillMaxWidth().clickable { connectors = !connectors }, verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(connectors, { connectors = it })
                    Text(tr("Bring my claude.ai connectors"), color = p.ink, style = MaterialTheme.typography.bodyMedium)
                }
                Button(onClick = {
                    val value = email.trim()
                    start(if (connectors) mapOf("email" to value, "connectors" to true) else mapOf("email" to value))
                }, enabled = !busy && EMAIL.matches(email.trim())) { Text(if (busy) tr("Starting…") else tr("Next##step")) }
                onCancel?.let { OutlinedButton(onClick = { cancel() }) { Text(tr("Cancel")) } }
            }
            f.state == "starting" || (f.state == "url" && f.url == null) -> Busy(tr("Getting the sign-in link from Claude…"))
            f.state == "url" -> {
                Text(tr("1. Open Claude's sign-in page and allow access with the account you want to add."), color = p.ink, style = MaterialTheme.typography.bodyMedium)
                Button(onClick = { f.url?.let { runCatching { uri.openUri(it) } } }) { Text(tr("Open sign-in page")) }
                Text(tr("2. Paste the code it shows:"), color = p.ink, style = MaterialTheme.typography.bodyMedium)
                OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(tr("Code from the sign-in page")) })
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = {
                        busy = true; error = null
                        scope.launch {
                            runCatching { api.addAccountCode(f.id, code.trim()) }.onSuccess { flow = it; code = "" }.onFailure { error = it.message }
                            busy = false
                        }
                    }, enabled = !busy && code.isNotBlank()) { Text(if (busy) tr("Checking…") else tr("Finish")) }
                    OutlinedButton(onClick = { cancel() }) { Text(tr("Cancel")) }
                }
            }
            f.state == "code-sent" -> Busy(tr("Checking the code…"))
            f.state == "failed" -> {
                Text(f.message?.takeIf { it.isNotBlank() } ?: tr("The sign-in did not finish."), color = p.danger, style = MaterialTheme.typography.bodySmall)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(onClick = { flow = null; code = ""; fixed?.let { start(it) } }) { Text(tr("Try again")) }
                    onCancel?.let { OutlinedButton(onClick = { cancel() }) { Text(tr("Cancel")) } }
                }
            }
        }
        error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
private fun Busy(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
        Text(text, style = MaterialTheme.typography.bodySmall, color = LocalPalette.current.inkMuted)
    }
}

/** A provider that takes a key: its state and a field for the person's own key. */
@Composable
private fun KeyRow(api: Api, pr: ProviderUsage, shared: Boolean, onSaved: (ProviderUsage) -> Unit) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var value by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(pr.name.ifBlank { pr.id }, color = p.ink, fontWeight = FontWeight.SemiBold)
                Text(if (pr.ready) tr("Key set") else pr.status.ifBlank { tr("No key yet") }, style = MaterialTheme.typography.labelSmall, color = if (pr.ready) p.inkFaint else p.danger)
            }
            if (!open) OutlinedButton(onClick = { open = true }) { Text(if (pr.ready) tr("Replace key") else tr("Add key")) }
        }
        if (open) {
            OutlinedTextField(value, { value = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(tr("Paste the {name} key", "name" to pr.name)) },
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = {
                    busy = true; error = null
                    scope.launch {
                        runCatching { api.setProviderKey(pr.id, value.trim()) }.onSuccess { value = ""; open = false; onSaved(it) }.onFailure { error = it.message }
                        busy = false
                    }
                }, enabled = !busy && value.isNotBlank()) { Text(if (busy) tr("Checking…") else tr("Save")) }
                OutlinedButton(onClick = { open = false; value = "" }) { Text(tr("Cancel")) }
            }
            Text(if (shared) tr("Your own key, kept on the server for your tasks only and never shown again.") else tr("Kept on the computer for your tasks and never shown again."), style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
        }
        error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodySmall) }
    }
}
