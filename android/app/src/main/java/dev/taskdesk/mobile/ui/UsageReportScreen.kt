package dev.taskdesk.mobile.ui

import dev.taskdesk.mobile.tr
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.taskdesk.mobile.UsageRules
import dev.taskdesk.mobile.api.UsageSummary
import kotlinx.coroutines.delay

/** Settings › Usage and costs of the web (web/Usage.tsx) on the phone: list price, actually paid, the subscriptions per vendor and
 *  the breakdowns (GET /api/usage, read only; picking an account's plan stays on the web). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UsageReportScreen(
    load: suspend (Int) -> UsageSummary,
    onBack: () -> Unit,
    onOpenTask: (String) -> Unit,
    /** Limits: the Claude accounts with their 5-hour and weekly windows (GET /api/accounts, the web's Limits). */
    loadAccounts: (suspend () -> List<dev.taskdesk.mobile.api.AccountUsage>)? = null,
) {
    val p = LocalPalette.current
    var days by rememberSaveable { mutableIntStateOf(7) }
    var s by remember { mutableStateOf<UsageSummary?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var accounts by remember { mutableStateOf<List<dev.taskdesk.mobile.api.AccountUsage>>(emptyList()) }
    var details by rememberSaveable { mutableStateOf(false) }
    // Limits: read again every minute while the page is open, as on the web.
    LaunchedEffect(loadAccounts) {
        val l = loadAccounts ?: return@LaunchedEffect
        while (true) {
            runCatching { l() }.onSuccess { a -> accounts = a.filter { it.usage != null && it.expired != true } }
            delay(60_000)
        }
    }
    LaunchedEffect(days) {
        while (true) {
            val r = runCatching { load(days) }
            r.onSuccess { s = it; error = null }.onFailure { error = it.message ?: tr("Could not load the usage.") }
            // The classifier sorts new tasks in the background: look again shortly (like the web page).
            if (r.getOrNull()?.classifying != true) break
            delay(5000)
        }
    }
    Scaffold(
        containerColor = p.bg,
        topBar = {
            TopAppBar(
                title = { Text(tr(dev.taskdesk.mobile.SettingsTree.section("usage").key), fontWeight = FontWeight.SemiBold) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, tr("Back")) } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.bg),
            )
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            item {
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(7, 14, 30).forEach { d -> FilterChip(selected = d == days, onClick = { days = d }, label = { Text(tr("{n} days", "n" to d)) }) }
                }
            }
            error?.let { e -> item { Text(e, color = p.danger, modifier = Modifier.padding(16.dp)) } }
            val sum = s
            if (sum == null) {
                if (error == null) item { Text(tr("Loading…"), color = p.inkFaint, modifier = Modifier.padding(16.dp)) }
                return@LazyColumn
            }
            item { Figures(sum) }
            // The spec's blocks (web/settings.cases.json "usage"): Limits, Per day, Per person, Subscriptions, Pay-per-use
            // costs, Most expensive tasks, then Details folded.
            val U = dev.taskdesk.mobile.SettingsTree.Usage
            if (accounts.isNotEmpty()) item {
                Section(tr(U.LIMITS), tr("Claude has no daily limit: a 5-hour window that starts with your first message, and a weekly one. Until the time shown you can use all of it; then it starts again.")) {
                    accounts.forEach { a ->
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(a.email, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (a.usage?.noFiveHour != true) UsageBar(tr("5 hours"), a.usage?.fiveHour?.pct, a.usage?.fiveHour?.resetsAt)
                            UsageBar(tr("Week"), a.usage?.sevenDay?.pct, a.usage?.sevenDay?.resetsAt)
                        }
                    }
                }
            }
            item { Section(tr(U.PER_DAY)) { Daily(sum) } }
            if (sum.scope == "all" && sum.people.size > 1) item { Section(tr(U.PER_PERSON)) { Bars(sum.people) { Color(0xff000000 or UsageRules.personColor(it)) } } }
            if (sum.fees.isNotEmpty()) item { Section(tr(U.SUBSCRIPTIONS), UsageRules.subscriptionNotes(sum)) { sum.fees.forEach { FeeLine(it) } } }
            if (sum.paid.isNotEmpty()) item { Section(tr(U.PAID_PER_USE)) { Bars(sum.paid) } }
            item { Head2(tr(U.TOP_TASKS)) }
            items(sum.top, key = { "t-" + it.id }) { t ->
                // An id with ":" is a session outside Taskdesk: nothing to open.
                val open = !t.id.contains(":")
                Column(Modifier.fillMaxWidth().then(if (open) Modifier.clickable { onOpenTask(t.id) } else Modifier).padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (sum.scope == "all" && t.person != null) Box(Modifier.padding(end = 6.dp).size(7.dp).background(Color(0xff000000 or UsageRules.personColor(t.person)), CircleShape))
                        Text(t.title, color = p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(UsageRules.money(t.cost), color = p.ink, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 8.dp))
                    }
                    val cat = tr(sum.categories.firstOrNull { it.id == t.category }?.label ?: t.category)
                    Text("$cat · ${t.why} · " + tr("{n} calls · {ctx} avg · {hits} cache hits", "n" to t.calls.toLong(), "ctx" to UsageRules.kTok(t.avgContext), "hits" to UsageRules.pct(t.cacheHit)), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                }
                HorizontalDivider(color = p.line, modifier = Modifier.padding(start = 16.dp))
            }
            // Details: folded, as the web's Advanced fold.
            item {
                Row(Modifier.fillMaxWidth().clickable { details = !details }.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(tr(U.DETAILS), style = MaterialTheme.typography.labelLarge, color = p.inkFaint, modifier = Modifier.weight(1f))
                    Text(if (details) "▾" else "▸", color = p.inkFaint) // i18n-ignore: a fold arrow
                }
            }
            if (details) {
                item { Section(tr(U.PER_KIND), tr("Task turns: your tasks' own sessions. Workflow runs: scheduled runs.")) { Bars(sum.kinds) } }
                item { Section(tr(U.PER_CATEGORY), if (sum.classifying) tr("Sorting new tasks…") else tr("A small model on OpenRouter sorts each task once.")) { Bars(sum.categories) } }
                item {
                    Section(tr(U.WHY_FAST)) {
                        Line(tr("Opus and Fable"), tr("{share} of cost", "share" to UsageRules.pct(sum.stats.opusShare)))
                        Line(tr("Calls above 400k context"), tr("{calls} of calls · {cost} of cost", "calls" to UsageRules.pct(sum.stats.over400kCalls), "cost" to UsageRules.pct(sum.stats.over400k)))
                        Line(tr("Average context per call"), UsageRules.kTok(sum.stats.avgContext))
                        Line(tr("Cache hits"), UsageRules.pct(sum.stats.cacheHit))
                        Bars(UsageRules.contextRows(sum))
                    }
                }
                if (sum.stats.parts != null) item {
                    Section(tr(U.COST_PARTS), tr("A long session pays mostly for reading and writing its prompt cache, not for the answers.")) {
                        Bars(UsageRules.costParts(sum))
                        sum.stats.night?.let { Line(tr("Night work (00:00–07:00)"), UsageRules.pct(it)) }
                    }
                }
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
    }
}

@Composable
private fun Figures(s: UsageSummary) {
    val p = LocalPalette.current
    val priceNote = s.prices?.fetched?.takeIf { it > 0 }?.let { tr("Prices from OpenRouter's model list, updated {ago}.", "ago" to UsageRules.ago(it)) } ?: tr("Built-in Claude prices: the price list was not fetched yet.")
    Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Figure(UsageRules.money(s.total.cost), if (s.scope == "all") tr("list price · everyone") else tr("list price · your tasks"), Modifier.weight(1f))
            Figure(UsageRules.money(s.total.paid), UsageRules.paidNote(s), Modifier.weight(1f))
        }
        Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Figure("%,d".format(s.total.calls.toLong()), tr("model calls"), Modifier.weight(1f))
            val c = s.change
            if (c != null && c.afterHours >= 6) Figure("${UsageRules.money(c.beforePerDay)} → ${UsageRules.money(c.afterPerDay)}", tr("a day, before → since 3 Dec"), Modifier.weight(1f))
            else Spacer(Modifier.weight(1f))
        }
        Text(
            tr("List price: what the tokens cost at list price; for Claude accounts it shows how fast the limits fill, not money. Actually paid: the subscriptions ({subs}, spread over the days) + calls paid per use ({perUse}).", "subs" to UsageRules.money(s.total.subscriptions), "perUse" to UsageRules.money(s.total.perUse)) + " " + priceNote,
            style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.padding(top = 10.dp),
        )
    }
}

@Composable
private fun Figure(value: String, label: String, modifier: Modifier) {
    val p = LocalPalette.current
    Column(modifier) {
        Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1)
        Text(label, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
    }
}

@Composable
private fun Head2(text: String) {
    Text(text, style = MaterialTheme.typography.labelLarge, color = LocalPalette.current.inkFaint, modifier = Modifier.padding(start = 16.dp, top = 20.dp, bottom = 6.dp))
}

@Composable
private fun Section(title: String, note: String? = null, content: @Composable () -> Unit) {
    val p = LocalPalette.current
    Head2(title)
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        content()
        note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint) }
    }
}

@Composable
private fun Line(label: String, value: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = p.ink, modifier = Modifier.weight(1f))
        Text(value, style = MaterialTheme.typography.bodySmall, color = p.inkMuted, modifier = Modifier.padding(start = 8.dp))
    }
}

@Composable
private fun Bars(rows: List<UsageSummary.Share>, color: ((String) -> Color)? = null) {
    val p = LocalPalette.current
    val max = rows.maxOfOrNull { it.cost }?.takeIf { it > 0 } ?: 1.0
    rows.forEach { r ->
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(tr(r.label), color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                Text("${UsageRules.pct(r.share)} · ${UsageRules.money(r.cost)}", style = MaterialTheme.typography.bodySmall, color = p.inkMuted, modifier = Modifier.padding(start = 8.dp))
            }
            Box(Modifier.padding(top = 3.dp).fillMaxWidth().height(5.dp).background(p.surfaceStrong, RoundedCornerShape(3.dp))) {
                Box(Modifier.fillMaxWidth((r.cost / max).toFloat().coerceIn(0f, 1f)).height(5.dp).background(color?.invoke(r.id) ?: p.ink, RoundedCornerShape(3.dp)))
            }
        }
    }
}

@Composable
private fun Daily(s: UsageSummary) {
    val p = LocalPalette.current
    val max = s.daily.maxOfOrNull { it.cost }?.takeIf { it > 0 } ?: 1.0
    val people = s.daily.flatMap { it.byPerson.keys }.distinct().sorted()
    Row(Modifier.fillMaxWidth().height(110.dp), horizontalArrangement = Arrangement.spacedBy(if (s.daily.size > 14) 2.dp else 5.dp), verticalAlignment = Alignment.Bottom) {
        s.daily.forEach { d ->
            Column(Modifier.weight(1f).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                Column(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.Bottom) {
                    val f = (d.cost / max).toFloat().coerceIn(0f, 1f)
                    if (f > 0f) Column(Modifier.fillMaxWidth().fillMaxHeight(f)) {
                        if (people.size > 1) people.forEach { pid ->
                            val v = d.byPerson[pid] ?: 0.0
                            if (v > 0) Box(Modifier.fillMaxWidth().weight(v.toFloat()).background(Color(0xff000000 or UsageRules.personColor(pid))))
                        } else Box(Modifier.fillMaxSize().background(p.ink, RoundedCornerShape(2.dp)))
                    }
                }
                Text(d.day.takeLast(2), fontSize = 9.sp, color = p.inkFaint)
            }
        }
    }
}

@Composable
private fun FeeLine(f: UsageSummary.Fee) {
    val p = LocalPalette.current
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(f.label, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text(if (f.monthly == null) "–" else UsageRules.money(f.inPeriod), color = p.ink, modifier = Modifier.padding(start = 8.dp))
        }
        val parts = listOfNotNull(f.planName ?: f.plan ?: tr("Plan unknown"), f.monthly?.let { tr("{cost} a month", "cost" to UsageRules.money(it)) }, if (f.source == "manual") tr("set by hand, may have changed") else null)
        Text(parts.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
    }
}

