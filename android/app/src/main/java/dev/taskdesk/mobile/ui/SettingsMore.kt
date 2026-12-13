package dev.taskdesk.mobile.ui

import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.taskdesk.mobile.SettingsTree
import dev.taskdesk.mobile.api.Api
import dev.taskdesk.mobile.api.json
import dev.taskdesk.mobile.tr
import dev.taskdesk.mobile.vault.Note
import dev.taskdesk.mobile.vault.VaultModel
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// Rows of Settings pages that read and save as the web does (web/settings.cases.json marks them on "android"): Your
// computer's Where tasks run, Your Chrome and Import from your computer; Passwords and keys' New vault, Import, Your
// devices and Copy a connected vault in; Environments' Shared links. Each uses the web's own calls (web/api.ts).

// ---- Your computer › Where tasks run ----

/** The choices of "Use my computer for tasks" (the web's USE_MAC in web/Mac.tsx), English keys. */
private val USE_MAC = listOf("off" to "Off", "busy" to "When the server is busy", "prefer" to "Prefer my computer") // i18n-ignore: translated where shown

/**
 * Use my computer for tasks, Tasks on my computer at once and Retry failed browser steps on my computer: the person's
 * own settings (useMac, macTasks, captchaOnComputer) through /api/settings/personal, as the web saves them.
 * `windowsOnly`: every paired computer is a Windows PC, where placement does not send tasks (the web hides the row too).
 */
@Composable
internal fun ComputerPlacementRows(vm: VaultModel, windowsOnly: Boolean) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    val M = SettingsTree.Mac
    var s by remember { mutableStateOf<JsonObject?>(null) }
    LaunchedEffect(Unit) { s = runCatching { json.parseToJsonElement(vm.raw("/api/settings/personal")).jsonObject }.getOrNull() }
    fun save(key: String, value: Any?) = scope.launch {
        runCatching { json.parseToJsonElement(vm.raw("/api/settings/personal", "POST", mapOf(key to value))).jsonObject }
            .onSuccess { s = it }.onFailure { vm.note.value = Note(false, it.message ?: tr("Failed.")) }
    }
    val o = s ?: return
    val useMac = o["useMac"]?.jsonPrimitive?.contentOrNull ?: "off"
    val tasks = o["macTasks"]?.jsonPrimitive?.intOrNull
    val limitless = o["macTasks"] != null && tasks == null && o["macTasks"].toString() == "null"
    val retry = o["captchaOnComputer"]?.jsonPrimitive?.booleanOrNull ?: true
    if (!windowsOnly) {
        var open by remember { mutableStateOf(false) }
        Box {
            SettingsRow(tr(M.USE_MAC), value = tr(USE_MAC.firstOrNull { it.first == useMac }?.second ?: "Off"), onClick = { open = true }, chevron = false) // i18n-ignore: "Off" is translated by tr()
            DropdownMenu(open, { open = false }, modifier = Modifier.align(Alignment.TopEnd)) {
                USE_MAC.forEach { (id, label) ->
                    DropdownMenuItem(text = { Text(tr(label), fontWeight = if (id == useMac) FontWeight.SemiBold else null) }, onClick = { open = false; if (id != useMac) save("useMac", id) })
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(tr(M.TASKS_AT_ONCE), color = p.ink, modifier = Modifier.weight(1f))
            if (limitless) TextButton(onClick = { save("macTasks", 3) }) { Text(tr("No limit")) }
            else {
                val n = tasks ?: 3
                TextButton(onClick = { save("macTasks", n - 1) }, enabled = n > 1) { Text("−") } // i18n-ignore: a sign
                Text("$n", color = p.ink, fontWeight = FontWeight.SemiBold)
                TextButton(onClick = { save("macTasks", n + 1) }, enabled = n < 999) { Text("+") } // i18n-ignore: a sign
                TextButton(onClick = { save("macTasks", null) }) { Text(tr("No limit")) }
            }
        }
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(tr(M.RETRY_ON_COMPUTER), color = p.ink, modifier = Modifier.weight(1f).padding(end = 12.dp))
        Switch(retry, { save("captchaOnComputer", it) }, colors = tdSwitchColors())
    }
}

// ---- Your computer › Security › Your Chrome ----

/** Your Chrome (server/chromebridge.ts): whether the Taskdesk extension is connected, Reload and Disconnect. Connecting
 *  and installing it happen on the computer. */
@Composable
internal fun ChromeRow(vm: VaultModel) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    suspend fun load() { st = runCatching { json.parseToJsonElement(vm.raw("/api/chromebridge")).jsonObject }.getOrNull() }
    LaunchedEffect(Unit) { load() }
    val o = st ?: return
    val connected = o["connected"]?.jsonPrimitive?.booleanOrNull == true
    val tabs = o["tabCount"]?.jsonPrimitive?.intOrNull
    fun act(path: String) = scope.launch {
        busy = true
        runCatching { vm.raw(path, "POST", emptyMap()) }.onFailure { vm.note.value = Note(false, it.message ?: tr("Failed.")) }
        load(); busy = false
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(tr(SettingsTree.Mac.YOUR_CHROME), color = p.ink, modifier = Modifier.weight(1f))
            val state = if (connected) listOfNotNull(tr("Connected"), tabs?.let { if (it == 1) tr("{n} tab", "n" to it) else tr("{n} tabs", "n" to it) }).joinToString(" · ") else tr("Not connected")
            Text(state, style = MaterialTheme.typography.bodySmall, color = if (connected) p.live else p.inkMuted)
        }
        if (connected) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { act("/api/chromebridge/reload") }, enabled = !busy) { Text(tr("Reload extension")) }
            TextButton(onClick = { act("/api/chromebridge/rotate") }, enabled = !busy) { Text(tr("Disconnect Chrome"), color = p.danger) }
        }
    }
}

// ---- Your computer › Import from your computer ----

@Serializable private data class ImportState(val available: Boolean = false, val computer: Computer? = null, val scan: Scan? = null) {
    @Serializable data class Computer(val id: String = "", val name: String = "", val online: Boolean = false)
    @Serializable data class Scan(val at: Double = 0.0, val parts: List<Part> = emptyList())
    @Serializable data class Part(val id: String = "", val title: String = "", val detail: String = "", val importable: Boolean = false, val tick: Boolean = false, val why: String? = null)
}
@Serializable private data class ImportRun(val results: List<Result> = emptyList()) {
    @Serializable data class Result(val id: String = "", val state: String = "", val detail: String = "")
}

/** Import from your computer (server/computerimport.ts, the web's ImportComputer): what the paired computer has, a tick
 *  each, then one import. A password export file stays on the computer's app (it needs a path there). */
@Composable
internal fun ImportComputerPage(vm: VaultModel, onBack: () -> Unit) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<ImportState?>(null) }
    var ticks by remember { mutableStateOf<Set<String>>(emptySet()) }
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var results by remember { mutableStateOf<List<ImportRun.Result>?>(null) }
    fun take(s: ImportState) { st = s; ticks = s.scan?.parts.orEmpty().filter { it.importable && it.tick && it.id != "passwords" }.map { it.id }.toSet() }
    LaunchedEffect(Unit) { runCatching { json.decodeFromString(ImportState.serializer(), vm.raw("/api/import-computer")) }.onSuccess(::take).onFailure { error = it.message } }
    fun scan() = scope.launch {
        busy = "scan"; error = null
        runCatching { json.decodeFromString(ImportState.Scan.serializer(), vm.raw("/api/import-computer/scan", "POST", emptyMap(), long = true)) }
            .onSuccess { s -> take((st ?: ImportState()).copy(scan = s)) }.onFailure { error = it.message }
        busy = null
    }
    fun run() = scope.launch {
        busy = "run"; error = null
        runCatching { json.decodeFromString(ImportRun.serializer(), vm.raw("/api/import-computer/run", "POST", mapOf("parts" to ticks.toList()), long = true)) }
            .onSuccess { results = it.results }.onFailure { error = it.message }
        busy = null
    }
    val name = st?.computer?.name ?: tr("your computer")
    Page(tr(SettingsTree.Mac.IMPORT), onBack) {
        error?.let { e -> item { Text(e, color = p.danger, modifier = Modifier.padding(16.dp)) } }
        val s = st
        when {
            s == null -> if (error == null) item { CircularProgressIndicator(Modifier.padding(16.dp).size(20.dp), strokeWidth = 2.dp) }
            s.computer == null -> item { Foot(tr("No computer is connected yet")) }
            else -> {
                item {
                    Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = ::scan, enabled = busy == null && s.computer.online) { Text(if (busy == "scan") tr("Reading…") else if (s.scan == null) tr("Read my computer") else tr("Read it again")) }
                    }
                }
                if (!s.computer.online) item { Foot(tr("{name} is not connected", "name" to name)) }
                val parts = s.scan?.parts.orEmpty().filter { it.id != "passwords" }
                if (s.scan == null) item { Foot(tr("{name} has not been read yet", "name" to name)) }
                else if (parts.isEmpty()) item { Foot(tr("Nothing found on {name}", "name" to name)) }
                else {
                    item { Head(tr("Tick what to import")) }
                    item {
                        Panel {
                            parts.forEachIndexed { i, part ->
                                if (i > 0) HorizontalDivider(color = p.line)
                                Row(Modifier.fillMaxWidth().clickable(enabled = part.importable) { ticks = if (part.id in ticks) ticks - part.id else ticks + part.id }, verticalAlignment = Alignment.CenterVertically) {
                                    Checkbox(part.id in ticks, { on -> ticks = if (on) ticks + part.id else ticks - part.id }, enabled = part.importable)
                                    Column(Modifier.weight(1f)) {
                                        Text(part.title, color = if (part.importable) p.ink else p.inkFaint)
                                        Text(part.why ?: part.detail, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 3, overflow = TextOverflow.Ellipsis)
                                    }
                                    results?.firstOrNull { it.id == part.id }?.let { r ->
                                        Text(tr(when (r.state) { "done" -> "Done"; "failed" -> "Failed"; else -> "Skipped" }), style = MaterialTheme.typography.labelSmall, color = if (r.state == "failed") p.danger else p.inkMuted) // i18n-ignore: translated here
                                    }
                                }
                            }
                        }
                    }
                    item {
                        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                            androidx.compose.material3.Button(onClick = ::run, enabled = busy == null && ticks.isNotEmpty() && s.computer.online) { Text(if (busy == "run") tr("Importing…") else tr("Import")) }
                        }
                    }
                    results?.let { r ->
                        item { Foot(tr("{done} imported · {skipped} skipped · {failed} failed", "done" to r.count { it.state == "done" }, "skipped" to r.count { it.state == "skipped" }, "failed" to r.count { it.state == "failed" })) }
                    }
                }
            }
        }
    }
}

// ---- Passwords and keys: Your vaults (New vault, Import), Your devices, Copy a connected vault in ----

/** GET /api/passwords (the web's PwPage): no secret, only names, levels and the devices. */
@Serializable internal data class PwWeb(
    val available: Boolean = false,
    val vaults: List<Vault> = emptyList(),
    val phone: Boolean = false,
    val computers: List<Computer> = emptyList(),
    val connected: List<Connected> = emptyList(),
) {
    @Serializable data class Vault(val slug: String = "", val name: String = "", val level: String = "", val from: From? = null)
    @Serializable data class From(val vault: String = "", val sync: Boolean = false, val at: Double? = null, val error: String? = null)
    @Serializable data class Computer(val publicKey: String = "", val host: String = "", val online: Boolean = false, val linked: Boolean = false)
    @Serializable data class Connected(val slug: String = "", val name: String = "", val manager: String = "", val tier: String = "")
}

internal suspend fun loadPwWeb(vm: VaultModel): PwWeb? = runCatching { json.decodeFromString(PwWeb.serializer(), vm.raw("/api/passwords")) }.getOrNull()

/** The vault levels as the web names them (web/PasswordVaults.tsx LEVEL), English keys. */
private val LEVELS = listOf("free" to "Fills at once", "approval" to "Asks you", "never" to "Never for agents") // i18n-ignore: translated where shown

/** Your vaults' two rows: New vault (a name and a level, POST /api/passwords/vault) and Import (an export file of another
 *  password manager: a preview, the vault, then POST /api/passwords/import). `reload`: the lists again after a change. */
@Composable
internal fun VaultActions(vm: VaultModel, web: PwWeb?, reload: () -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var creating by remember { mutableStateOf(false) }
    var file by remember { mutableStateOf<Pair<String, String>?>(null) }
    var preview by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val name = runCatching { ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } }.getOrNull() ?: "export.csv" // i18n-ignore: a file name
        val data = runCatching { ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } }.getOrNull()
        if (data == null) { vm.note.value = Note(false, tr("The file could not be read.")); return@rememberLauncherForActivityResult }
        val b64 = Base64.encodeToString(data, Base64.NO_WRAP)
        file = name to b64
        scope.launch {
            busy = true
            runCatching { json.parseToJsonElement(vm.raw("/api/passwords/preview", "POST", mapOf("fileName" to name, "data" to b64))).jsonObject }
                .onSuccess { preview = it }.onFailure { file = null; vm.note.value = Note(false, it.message ?: tr("Failed.")) }
            busy = false
        }
    }
    Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = { creating = true }, enabled = web?.available == true) { Text(tr(SettingsTree.Passwords.NEW_VAULT)) }
        TextButton(onClick = { pick.launch("*/*") }, enabled = web?.available == true && web.vaults.isNotEmpty() && !busy) { Text(if (busy) tr("Reading…") else tr(SettingsTree.Passwords.IMPORT)) }
    }
    if (creating) {
        var name by remember { mutableStateOf("") }
        var level by remember { mutableStateOf("approval") }
        AlertDialog(
            onDismissRequest = { creating = false },
            title = { Text(tr("New vault")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(name, { name = it }, singleLine = true, label = { Text(tr("New vault name")) }, modifier = Modifier.fillMaxWidth())
                    Text(tr("Level"), style = MaterialTheme.typography.labelMedium, color = p.inkFaint)
                    LEVELS.forEach { (id, label) ->
                        Row(Modifier.fillMaxWidth().clickable { level = id }, verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(level == id, { level = id })
                            Text(tr(label))
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = name.isNotBlank(), onClick = {
                    creating = false
                    scope.launch {
                        runCatching { vm.raw("/api/passwords/vault", "POST", mapOf("name" to name.trim(), "level" to level)) }
                            .onFailure { vm.note.value = Note(false, it.message ?: tr("Failed.")) }
                        reload()
                    }
                }) { Text(tr("Make vault")) }
            },
            dismissButton = { TextButton(onClick = { creating = false }) { Text(tr("Cancel")) } },
        )
    }
    val pv = preview
    val f = file
    if (pv != null && f != null) {
        var into by remember { mutableStateOf(web?.vaults?.firstOrNull()?.slug ?: "") }
        val close = { preview = null; file = null }
        AlertDialog(
            onDismissRequest = close,
            title = { Text(tr("Import")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(tr("Export file"), style = MaterialTheme.typography.labelMedium, color = p.inkFaint)
                    val n = { k: String -> pv[k]?.jsonPrimitive?.intOrNull ?: 0 }
                    Text("${pv["label"]?.jsonPrimitive?.contentOrNull ?: f.first} · ${tr("{n} logins", "n" to n("logins"))}" + (if (n("cards") > 0) " · " + tr("{n} cards", "n" to n("cards")) else "") + (if (n("notes") > 0) " · " + tr("{n} notes", "n" to n("notes")) else "")) // i18n-ignore: its parts go through tr()
                    Text(tr("Into vault"), style = MaterialTheme.typography.labelMedium, color = p.inkFaint)
                    web?.vaults.orEmpty().forEach { v ->
                        Row(Modifier.fillMaxWidth().clickable { into = v.slug }, verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(into == v.slug, { into = v.slug })
                            Text(v.name)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = into.isNotEmpty(), onClick = {
                    close()
                    scope.launch {
                        runCatching { json.parseToJsonElement(vm.raw("/api/passwords/import", "POST", mapOf("slug" to into, "fileName" to f.first, "data" to f.second), long = true)).jsonObject }
                            .onSuccess { r ->
                                val k = { x: String -> r[x]?.jsonPrimitive?.intOrNull ?: 0 }
                                vm.note.value = Note(true, if (k("skipped") > 0) tr("Imported: {added} new, {updated} updated, {skipped} skipped (nothing to keep). Delete the export file now: it holds every password in the clear.", "added" to k("added"), "updated" to k("updated"), "skipped" to k("skipped"))
                                    else tr("Imported: {added} new, {updated} updated. Delete the export file now: it holds every password in the clear.", "added" to k("added"), "updated" to k("updated")))
                            }
                            .onFailure { vm.note.value = Note(false, it.message ?: tr("Failed.")) }
                        reload()
                    }
                }) { Text(tr("Import")) }
            },
            dismissButton = { TextButton(onClick = close) { Text(tr("Cancel")) } },
        )
    }
}

/** Your devices: this phone and each computer that keeps its own key of the vaults that ask you (read only here; setting
 *  a computer up happens on it). */
internal fun LazyListScope.devicesBlock(web: PwWeb) {
    val P = SettingsTree.Passwords
    item { Head(tr(P.DEVICES)) }
    item {
        val p = LocalPalette.current
        Panel {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(tr(P.PHONE), color = p.ink, modifier = Modifier.weight(1f))
                Text(if (web.phone) tr("Ready") else tr("Not set up"), style = MaterialTheme.typography.bodySmall, color = if (web.phone) p.live else p.inkMuted)
            }
            HorizontalDivider(color = p.line)
            Text(tr(P.COMPUTERS), color = p.ink)
            if (web.computers.isEmpty()) Text(tr("None yet"), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
            web.computers.forEach { c ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(c.host, color = p.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(if (c.online) tr("Online") else tr("Offline"), style = MaterialTheme.typography.bodySmall, color = if (c.online) p.live else p.inkFaint)
                }
            }
        }
    }
    item { Foot(tr("Each device keeps its own key for the vaults that ask you, and works on its own. Set up as many computers as you like; link your phone with each and they show the same vaults. A request goes to all of them, and any one decides.")) }
}

/** Copy a connected vault in: a connected vault that fills at once into one of the person's vaults, kept in sync or once
 *  (POST /api/passwords/copy), and Stop syncing for the ones that sync (POST /api/passwords/stop-sync). */
internal fun LazyListScope.copyBlock(vm: VaultModel, web: PwWeb, reload: () -> Unit) {
    val free = web.connected.filter { it.tier == "free" }
    if (free.isEmpty() || web.vaults.isEmpty()) return
    item { Head(tr(SettingsTree.Passwords.COPY_IN)) }
    item {
        val p = LocalPalette.current
        val scope = rememberCoroutineScope()
        var from by remember { mutableStateOf(free.first().slug) }
        var to by remember { mutableStateOf(web.vaults.first().slug) }
        var sync by remember { mutableStateOf(true) }
        var busy by remember { mutableStateOf(false) }
        Panel {
            PickRow(tr("From"), free.map { it.slug to "${it.name} (${it.manager})" }, from) { from = it }
            PickRow(tr("Into"), web.vaults.map { it.slug to it.name }, to) { to = it }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(tr("Keep in sync"), color = p.ink, modifier = Modifier.weight(1f))
                Switch(sync, { sync = it }, colors = tdSwitchColors())
            }
            TextButton(enabled = !busy, onClick = {
                busy = true
                scope.launch {
                    runCatching { json.parseToJsonElement(vm.raw("/api/passwords/copy", "POST", mapOf("from" to from, "to" to to, "sync" to sync), long = true)).jsonObject }
                        .onSuccess { r ->
                            val k = { x: String -> r[x]?.jsonPrimitive?.intOrNull ?: 0 }
                            vm.note.value = Note(true, if (k("failed") > 0) tr("Copied: {added} new, {updated} updated, {failed} could not be read.", "added" to k("added"), "updated" to k("updated"), "failed" to k("failed"))
                                else tr("Copied: {added} new, {updated} updated.", "added" to k("added"), "updated" to k("updated")))
                        }
                        .onFailure { vm.note.value = Note(false, it.message ?: tr("Failed.")) }
                    busy = false
                    reload()
                }
            }) { Text(if (busy) tr("Copying…") else tr("Copy")) }
            web.vaults.filter { it.from?.sync == true }.forEach { v ->
                HorizontalDivider(color = p.line)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("${v.name} ← ${web.connected.firstOrNull { it.slug == v.from!!.vault }?.name ?: v.from!!.vault}", color = p.ink) // i18n-ignore: names
                        (v.from!!.error ?: v.from.at?.let { tr("last copied {when}", "when" to ago(it.toLong())) })?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint) }
                    }
                    TextButton(onClick = { scope.launch { runCatching { vm.raw("/api/passwords/stop-sync", "POST", mapOf("slug" to v.slug)) }; reload() } }) { Text(tr("Stop syncing")) }
                }
            }
        }
    }
    item { Foot(tr("Reads every login of a connected vault that fills at once and stores it in one of your vaults. Kept in sync: copied again every 6 hours. Vaults that ask you each time cannot be read by the server: export them from the app and import the file.")) }
}

@Composable
private fun PickRow(label: String, options: List<Pair<String, String>>, value: String, onPick: (String) -> Unit) {
    val p = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth().clickable { open = true }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, color = p.ink, modifier = Modifier.weight(1f))
            Text(options.firstOrNull { it.first == value }?.second ?: "", style = MaterialTheme.typography.bodySmall, color = p.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        DropdownMenu(open, { open = false }, modifier = Modifier.align(Alignment.TopEnd)) {
            options.forEach { (id, name) -> DropdownMenuItem(text = { Text(name, fontWeight = if (id == value) FontWeight.SemiBold else null) }, onClick = { open = false; onPick(id) }) }
        }
    }
}

// ---- Environments › Shared links ----

@Serializable private data class SharesPage(val shares: List<Share> = emptyList()) {
    @Serializable data class Share(val id: String = "", val label: String = "", val port: Int = 0, val link: String = "", val people: List<String> = emptyList())
}

/** Shared links (server/mesh.ts shares): local ports shared only on this server's network, with Copy link and Stop
 *  (GET /api/mesh/shares, DELETE /api/mesh/shares/<id>). */
internal fun LazyListScope.sharedLinksBlock(api: Api) {
    item { Head(tr(SettingsTree.Places.SHARED_LINKS)) }
    item {
        val p = LocalPalette.current
        val scope = rememberCoroutineScope()
        val clipboard = LocalClipboardManager.current
        var shares by remember { mutableStateOf<List<SharesPage.Share>?>(null) }
        suspend fun load() { shares = runCatching { json.decodeFromString(SharesPage.serializer(), api.call("/api/mesh/shares")).shares }.getOrNull() ?: shares ?: emptyList() }
        LaunchedEffect(Unit) { load() }
        val list = shares
        Panel {
            when {
                list == null -> CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                list.isEmpty() -> Text(tr("No shared links open."), color = p.inkFaint)
                else -> list.forEachIndexed { i, s ->
                    if (i > 0) HorizontalDivider(color = p.line)
                    Column {
                        Text(s.label, color = p.ink)
                        Text(if (s.people.isNotEmpty()) tr("Port {port} · {people}", "port" to s.port, "people" to s.people.joinToString(", ")) else tr("Port {port} · Only you", "port" to s.port), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            TextButton(onClick = { clipboard.setText(AnnotatedString(s.link)) }) { Text(tr("Copy link")) }
                            TextButton(onClick = { scope.launch { runCatching { api.call("/api/mesh/shares/${java.net.URLEncoder.encode(s.id, "UTF-8")}", "DELETE") }; load() } }) { Text(tr("Stop"), color = p.danger) }
                        }
                    }
                }
            }
        }
    }
    item { Foot(tr("Local ports shared only on this server's network. They do not work outside the network.")) }
}
