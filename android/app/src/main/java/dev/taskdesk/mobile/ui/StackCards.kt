package dev.taskdesk.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.taskdesk.mobile.Stacks
import dev.taskdesk.mobile.api.ChatEvent
import dev.taskdesk.mobile.api.StackCard
import dev.taskdesk.mobile.tr
import kotlinx.coroutines.delay

/** What the stack's card does: a pick (reconciles 200/409 server snapshots), taking a decision back (or asking the
 *  agent to, once it runs), flushing queued grace picks, and a question on the card or one of its options. */
class StackActions(
    val pick: (stack: ChatEvent, card: StackCard, option: Int, note: String?, skip: List<Int>, done: (Stacks.PickOutcome) -> Unit) -> Unit,
    val undo: (stack: ChatEvent, card: StackCard, done: (String?, String?) -> Unit) -> Unit,
    val openUrl: (String) -> Unit,
    val ask: (stack: ChatEvent, card: StackCard, text: String, index: Int?, done: (Boolean, String?) -> Unit) -> Unit = { _, _, _, _, _ -> },
    val flush: (stack: ChatEvent, done: (Boolean, String?) -> Unit) -> Unit = { _, _ -> },
    val close: (stack: ChatEvent) -> Unit = {},
)

@Composable
private fun stateColor(state: String): Color {
    val p = LocalPalette.current
    return when (state) {
        "back" -> p.warn
        "decided" -> p.inkMuted
        "running" -> p.live
        "done" -> p.inkFaint
        "failed" -> p.danger
        else -> p.surfaceStrong
    }
}

@Composable
fun StackStateTag(state: String) {
    val tone = when (state) {
        "failed" -> BadgeTone.bad
        "back" -> BadgeTone.warn
        "running" -> BadgeTone.ok
        else -> BadgeTone.neutral
    }
    Badge(tr(Stacks.word(state)), tone, size = BadgeSize.sm)
}

/** The decision stack's waiting card at the end of the chat: one card at a time (docs/cards.md "Decision stack"). A tap
 *  on an option picks it and the next card shows at once; Skip marks the card done without an option; swipe or the
 *  arrows only move back and forth between cards; Undo reopens the last skipped or decided card; the header's Overview
 *  lists every card with its state. Custom Instructions on a waiting card count as its answer (done, does not come
 *  back); "?" next to an option sends a question that waits at the end of the queue. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StackDockCard(stack: ChatEvent, a: StackActions) {
    val p = LocalPalette.current
    val density = LocalDensity.current
    val rawCards = stack.cards.orEmpty()
    var pending by remember(stack.id) { mutableStateOf<Map<String, Stacks.PendingPick>>(emptyMap()) }
    var inFlight by remember(stack.id) { mutableStateOf<Set<String>>(emptySet()) }
    var undoing by remember(stack.id) { mutableStateOf<String?>(null) }
    var error by remember(stack.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(rawCards) {
        val pruned = Stacks.prunePendingPicks(rawCards, pending)
        if (pruned != pending) pending = pruned
    }
    val cards = remember(rawCards, pending) { Stacks.applyPendingPicks(rawCards, pending) }
    var at by rememberSaveable(stack.id) { mutableStateOf<String?>(null) }
    var undoIds by rememberSaveable(stack.id) { mutableStateOf(listOf<String>()) }
    var plain by rememberSaveable(stack.id) { mutableStateOf(false) }
    var overview by rememberSaveable(stack.id) { mutableStateOf(false) }
    var overviewFilter by rememberSaveable(stack.id) { mutableStateOf("all") }
    var monitorFilter by rememberSaveable(stack.id) { mutableStateOf("all") }
    var flushing by remember(stack.id) { mutableStateOf(false) }
    var clock by remember(stack.id) { mutableStateOf(System.currentTimeMillis().toDouble()) }
    var note by rememberSaveable(stack.id) { mutableStateOf("") }
    var noteOpen by rememberSaveable(stack.id) { mutableStateOf(false) }
    var leftOut by rememberSaveable(stack.id) { mutableStateOf(listOf<Int>()) }
    // The card on screen stays there while the stack changes under it (an answer brings another card back to its place).
    var pin by rememberSaveable(stack.id) { mutableStateOf<String?>(null) }
    // The question field of an option, by index; null closed.
    var asking by rememberSaveable(stack.id) { mutableStateOf<Int?>(null) }
    // In-flight stack-ask keys so rapid taps do not send duplicate questions before the server update arrives.
    var askingKeys by remember(stack.id) { mutableStateOf(emptySet<String>()) }
    // Cards currently requesting the whole-card explanation ("Ask the agent to explain more").
    var explaining by remember(stack.id) { mutableStateOf(emptySet<String>()) }
    val askingBusy = askingKeys.isNotEmpty()
    // Notice shown on the next card (e.g. after asking a question or a card being withdrawn).
    var info by rememberSaveable(stack.id) { mutableStateOf<Pair<String, String>?>(null) }
    val allDecided = cards.none { Stacks.waiting(it) }
    val monitorMode = allDecided && at == null
    val unsent = remember(cards) { Stacks.unsent(cards) }
    val dueAt = remember(cards) { Stacks.graceDueAt(cards) }
    LaunchedEffect(dueAt) {
        if (dueAt == null) return@LaunchedEffect
        clock = System.currentTimeMillis().toDouble()
        while (true) {
            delay(250)
            clock = System.currentTimeMillis().toDouble()
        }
    }
    val graceSec = Stacks.graceCountdownSec(dueAt, clock)
    val gracePct = if (dueAt == null) 0f else ((dueAt - clock) / Stacks.GRACE_MS).toFloat().coerceIn(0f, 1f)
    val latestUnsent = remember(unsent) { unsent.maxByOrNull { it.decision?.at ?: 0.0 } }
    val pinned = pin?.takeIf { id -> cards.any { it.id == id && Stacks.waiting(it) } }
    val card = Stacks.current(cards, emptyList(), at ?: pinned)
    val canUndo = cards.any { Stacks.undoKind(it) != null }
    LaunchedEffect(card?.id, card?.state) { if (card != null && Stacks.waiting(card) && card.id != pin) pin = card.id }
    LaunchedEffect(card?.id) { note = ""; noteOpen = false; leftOut = emptyList(); plain = false; asking = null; error = null }
    LaunchedEffect(card?.rev) { leftOut = emptyList() }

    fun go(id: String?) {
        error = null
        info = null
        at = id
        if (id == null) pin = null
    }
    fun advanceTo(nextId: String?) {
        error = null
        at = null
        pin = nextId
    }
    fun pickCard(c: StackCard, option: Int, instructions: String? = null) {
        if (!Stacks.waiting(c) || c.id in inFlight) return
        val n = (instructions ?: if (noteOpen) note else "").trim().ifEmpty { null }
        val out = leftOut.toList()
        val label = if (option == Stacks.SKIP) (if (n != null) tr("Instructions only") else tr("Skipped")) else (c.options.getOrNull(option)?.label ?: "")
        val entry = Stacks.PendingPick(option = option, label = label, note = n, skip = out.ifEmpty { null }, rev = c.rev, at = System.currentTimeMillis().toDouble())
        val nextPending = pending + (c.id to entry)
        val nextCards = Stacks.applyPendingPicks(rawCards, nextPending)
        val next = Stacks.next(nextCards, emptyList(), c.id)
        pending = nextPending
        inFlight = inFlight + c.id
        info = null
        if (noteOpen || instructions != null) {
            note = ""
            noteOpen = false
        }
        advanceTo(next)
        a.pick(stack, c, option, n, out) { outcome ->
            inFlight = inFlight - c.id
            pending = pending - c.id
            when (outcome) {
                Stacks.PickOutcome.Ok -> {
                    undoIds = undoIds.filter { it != c.id } + c.id
                }
                Stacks.PickOutcome.ReconciledSame -> {
                    // Already decided by the same person with the same option: reconcile silently, never bounce back.
                }
                is Stacks.PickOutcome.Withdrawn -> {
                    info = c.id to outcome.message
                }
                is Stacks.PickOutcome.DecidedOther -> {
                    at = c.id
                    info = "" to outcome.message
                }
                is Stacks.PickOutcome.Changed -> {
                    at = c.id
                    if (n != null) { note = n; noteOpen = true }
                    if (out.isNotEmpty()) leftOut = out
                    error = outcome.message
                }
                is Stacks.PickOutcome.Failed -> {
                    at = c.id
                    if (n != null) { note = n; noteOpen = true }
                    if (out.isNotEmpty()) leftOut = out
                    error = outcome.message
                }
            }
        }
    }
    fun skip() {
        val c = card ?: return
        if (Stacks.waiting(c)) pickCard(c, Stacks.SKIP)
    }
    fun navigate(direction: Int) {
        val next = Stacks.navigate(cards, card?.id, direction) ?: return
        go(next)
    }
    fun takeBack(target: StackCard) {
        if (undoing == target.id || target.id in inFlight) return
        undoing = target.id
        error = null
        a.undo(stack, target) { kind, err ->
            if (undoing == target.id) undoing = null
            if (err != null) {
                error = err
                return@undo
            }
            pending = pending - target.id
            undoIds = undoIds.filter { it != target.id }
            if (kind != "ask") {
                overview = false
                advanceTo(target.id)
            }
        }
    }
    fun undoLast() {
        val target = undoIds.asReversed().firstNotNullOfOrNull { id -> cards.firstOrNull { it.id == id && Stacks.undoKind(it) != null } }
            ?: card?.takeIf { Stacks.undoKind(it) != null }
            ?: cards.lastOrNull { Stacks.undoKind(it) != null }
            ?: return
        takeBack(target)
    }
    /** A question on the card (`index` null) or one of its options: it goes to the agent, and the person goes on with
     *  the next card; this one comes back with the answer (Stacks.queue). */
    fun ask(text: String, index: Int?, clearNote: Boolean = false) {
        val c = card ?: return
        val key = Stacks.askKey(c.id, text, index)
        if (key in askingKeys) return
        val isCardExplain = Stacks.isCardExplain(text, index)
        askingKeys = askingKeys + key
        if (isCardExplain) explaining = explaining + c.id
        error = null
        val askedId = c.id
        val wasWaiting = Stacks.waiting(c)
        a.ask(stack, c, text, index) { ok, err ->
            askingKeys = askingKeys - key
            if (isCardExplain) explaining = explaining - askedId
            if (!ok) {
                if (card?.id == askedId) error = err ?: tr("Did not go through.")
                return@ask
            }
            if (clearNote && card?.id == askedId) { note = ""; noteOpen = false }
            if (card?.id != askedId) return@ask
            val next = if (wasWaiting) Stacks.next(cards, emptyList(), askedId) else null
            if (next != null && next != askedId) {
                info = askedId to tr("Asked about {card}. It comes back with the answer.", "card" to askedId)
                advanceTo(next)
            } else info = null
        }
    }

    fun flushNow() {
        if (flushing || inFlight.isNotEmpty() || unsent.isEmpty()) return
        flushing = true
        error = null
        a.flush(stack) { ok, err ->
            flushing = false
            if (!ok && err != null) error = err
        }
    }

    val swipePx = with(density) { 64.dp.toPx() }
    val counts = Stacks.counts(cards)
    Column(
        Modifier.fillMaxWidth().background(p.surface, RoundedCornerShape(12.dp)).border(1.dp, p.line, RoundedCornerShape(12.dp))
            .pointerInput(stack.id, card?.id, cards, overview, monitorMode) {
                if (overview || monitorMode || Stacks.shown(cards).size < 2) return@pointerInput
                var dx = 0f
                detectHorizontalDragGestures(onDragStart = { dx = 0f }, onDragEnd = { if (dx < -swipePx) navigate(1) else if (dx > swipePx) navigate(-1) }) { _, d -> dx += d }
            }
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stack.title ?: tr("Decisions"), fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            if (monitorMode) {
                val doneCount = counts.done + counts.failed
                val runPart = if (counts.running > 0) " · " + tr("{n} running", "n" to counts.running) else ""
                val queuedPart = if (unsent.isNotEmpty()) " · " + tr("{n} queued", "n" to unsent.size) else ""
                Text(tr("{done} of {total} done", "done" to doneCount, "total" to counts.total) + runPart + queuedPart, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1)
            } else if (card != null) {
                val (n, of) = Stacks.position(cards, card.id)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(tr("{n} of {of}", "n" to n, "of" to of) + " ·", style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1)
                    Text(
                        tr("{n} wait", "n" to counts.waiting),
                        style = MaterialTheme.typography.bodySmall,
                        color = p.inkMuted,
                        textDecoration = TextDecoration.Underline,
                        maxLines = 1,
                        modifier = Modifier.clickable { overviewFilter = "open"; overview = true },
                    )
                    if (counts.running > 0) {
                        Text("·", style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                        Text(
                            tr("{n} running", "n" to counts.running),
                            style = MaterialTheme.typography.bodySmall,
                            color = p.inkMuted,
                            textDecoration = TextDecoration.Underline,
                            maxLines = 1,
                            modifier = Modifier.clickable { overviewFilter = "active"; overview = true },
                        )
                    }
                }
            }
            Spacer(Modifier.weight(1f))
            if (!monitorMode) {
                TextButton(onClick = { if (!overview) overviewFilter = "all"; overview = !overview }) {
                    Text(if (overview) tr("Back to the card") else tr("Overview"))
                }
            }
            if (inFlight.isEmpty()) {
                IconButton(onClick = { a.close(stack) }) {
                    Icon(Icons.Filled.Close, tr("Close decision stack"), Modifier.size(IconSize.inline), tint = p.inkFaint)
                }
            }
        }
        if (unsent.isNotEmpty()) {
            GraceBar(
                count = unsent.size,
                sec = graceSec,
                pct = gracePct,
                flushing = flushing || inFlight.isNotEmpty(),
                canUndo = latestUnsent != null && undoing == null,
                onFlush = ::flushNow,
                onUndo = { latestUnsent?.let(::takeBack) },
            )
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(2.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Stacks.shown(cards).forEach { c ->
                val cur = !monitorMode && c.id == card?.id
                val phase = Stacks.decisionPhase(c, inFlight)
                val fill = when (phase) {
                    "saving" -> p.inkMuted.copy(alpha = 0.55f)
                    "sent" -> p.info.copy(alpha = 0.72f)
                    else -> stateColor(c.state)
                }
                Box(
                    Modifier
                        .clickable(onClickLabel = c.id + ": " + tr(Stacks.word(c.state))) { overview = false; go(c.id) }
                        .padding(4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier.size(14.dp).background(fill, RoundedCornerShape(3.dp))
                            .border(if (cur) 2.dp else 0.5.dp, if (cur) p.ink else p.line, RoundedCornerShape(3.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        // A card with an open question: a small dot in its square.
                        if (Stacks.asking(c)) Dot(DotTone.accent, PartSize.sm)
                    }
                }
            }
        }
        when {
            overview -> StackOverview(cards, filter = overviewFilter, onFilter = { overviewFilter = it }, inFlight = inFlight) { id -> overview = false; go(id) }
            monitorMode -> LiveMonitor(
                cards = cards,
                filter = monitorFilter,
                onFilter = { monitorFilter = it },
                inFlight = inFlight,
                undoing = undoing,
                error = error,
                onGo = { id -> go(id) },
                onUndo = ::takeBack,
            )
            card == null -> Text(tr("Every card is decided. The agent works on them; their state shows in the overview."), color = p.inkMuted, style = MaterialTheme.typography.bodyMedium)
            else -> {
                val waits = Stacks.waiting(card)
                val phase = Stacks.decisionPhase(card, inFlight)
                val isBusy = card.id in inFlight
                val phaseText = when (phase) {
                    "saving" -> tr("Saving your answer…")
                    "queued" -> tr("Queued for the agent · Undo is instant")
                    "sent" -> tr("Sent to the agent · processing")
                    "running" -> tr("Agent is working on this")
                    else -> null
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(card.id, fontFamily = GeistMono, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                    if (!waits) StackStateTag(card.state)
                    if (phase == "saving") ShimmerText(tr("Saving…"))
                }
                if (card.state == "back" && card.note != null) Banner("↩ " + tr("Came back") + ": " + card.note, p.warn.copy(alpha = 0.14f))
                if (waits && card.changed != null) Banner("↻ " + tr("Changed by the agent") + (card.changed.why?.let { ": $it" } ?: ""), p.bubble)
                val blocked = Stacks.waitsFor(cards, card)
                if (blocked.isNotEmpty()) Banner("⏸ " + tr("Waits for {ids}. You can still decide it now.", "ids" to blocked.joinToString(", ")), p.bubble)
                if (Stacks.asking(card)) Banner("? " + tr("Your question is with the agent. The answer shows here; decide the other cards meanwhile."), p.info.copy(alpha = 0.12f))
                info?.let { (from, text) -> if (card.id != from) Banner(text, p.bubble) }
                error?.let { Banner(it, p.danger.copy(alpha = 0.14f)) }
                Markdown(card.question, card = true)
                card.context?.takeIf { it.isNotBlank() }?.let { Markdown(it, muted = true, card = true) }
                card.media?.takeIf { it.isNotEmpty() }?.let { MediaList(it, card.captions) }
                card.links.orEmpty().forEach { l ->
                    Text(l.label, color = p.ink, fontWeight = FontWeight.Medium, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.clickable { a.openUrl(l.url) }.padding(vertical = 2.dp))
                }
                QuestionThread(card.qa, null)
                card.items?.takeIf { it.isNotEmpty() }?.let { items ->
                    val skippedItems = if (waits) leftOut else card.decision?.skip.orEmpty()
                    Column {
                        items.forEachIndexed { i, it ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = i !in skippedItems, enabled = waits, onCheckedChange = { on -> leftOut = if (on) leftOut - i else leftOut + i })
                                Text(it.label, color = p.ink, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                                it.url?.takeIf { url -> android.util.Patterns.WEB_URL.matcher(url).matches() && (url.startsWith("https://", true) || url.startsWith("http://", true)) }?.let { url ->
                                    TextButton(onClick = { a.openUrl(url) }) { Text(tr("Open")) }
                                }
                            }
                        }
                    }
                }
                if (plain) PlainWords(card, card.id in explaining) { ask("", null) }
                if (waits) {
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).border(0.5.dp, p.line, RoundedCornerShape(10.dp))) {
                        card.options.forEachIndexed { k, o ->
                            if (k > 0) Box(Modifier.fillMaxWidth().background(p.line).heightIn(min = 0.5.dp, max = 0.5.dp))
                            val first = k == 0
                            val showRec = first && !o.label.contains("recommend", ignoreCase = true)
                            Row(
                                Modifier.fillMaxWidth().background(if (first) p.ink else p.surface).clickable(enabled = !isBusy) {
                                    pickCard(card, k)
                                }.padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f).padding(vertical = 4.dp)) {
                                    Text(if (noteOpen && note.isNotBlank()) tr("{label} + instructions", "label" to o.label) else o.label, fontWeight = FontWeight.Medium, color = if (first) p.onInk else p.ink)
                                    o.description?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = if (first) p.onInk.copy(alpha = 0.72f) else p.inkMuted) }
                                }
                                if (showRec) Text(tr("Recommended"), style = MaterialTheme.typography.labelSmall, color = p.onInk.copy(alpha = 0.72f))
                                IconButton(onClick = { asking = if (asking == k) null else k }) {
                                    Icon(Glyphs.Help, tr("Ask about this option"), tint = if (first) p.onInk.copy(alpha = 0.75f) else p.inkFaint.copy(alpha = 0.7f), modifier = Modifier.size(IconSize.row))
                                }
                            }
                            if (asking == k) AskField(onSend = { ask(it, k) }, onClose = { asking = null }, key = stack.id + ":" + card.id + ":" + k)
                            QuestionThread(card.qa, k)
                        }
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        val ansText = card.decision?.let { d ->
                            tr("Your answer: {label}", "label" to d.label) + (d.note?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: "")
                        } ?: tr(Stacks.word(card.state))
                        Text(ansText, color = p.ink, style = MaterialTheme.typography.bodyMedium)
                        phaseText?.let { pt ->
                            if (phase == "saving") ShimmerText(pt)
                            else Text(pt, color = p.inkMuted, style = MaterialTheme.typography.bodySmall)
                        }
                        card.note?.let { Text(it, color = p.inkMuted, style = MaterialTheme.typography.bodySmall) }
                        card.link?.let { l -> Text(l.label, color = p.ink, fontWeight = FontWeight.Medium, modifier = Modifier.clickable { a.openUrl(l.url) }) }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Stacks.undoKind(card)?.let { k ->
                                OutlinedButton(onClick = { takeBack(card) }, enabled = undoing != card.id && phase != "saving") {
                                    Text(if (k == "undo") tr("Change answer") else tr("Ask to undo"))
                                }
                            }
                            if (counts.waiting > 0) {
                                TextButton(onClick = { go(null) }) { Text(tr("Back to next open")) }
                            } else if (allDecided) {
                                TextButton(onClick = { go(null) }) { Text(tr("Back to live monitor")) }
                            }
                        }
                    }
                }
                // Custom Instructions (web Stack.tsx): on a waiting card, Send counts as the card's answer (done, does
                // not come back); on a decided card it asks the agent; a pick takes the text along. Closing empties it.
                if (noteOpen) Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    OutlinedTextField(
                        note, { note = it }, Modifier.fillMaxWidth(),
                        placeholder = { Text(if (waits) tr("Send instructions or pick an option to attach them") else tr("Write instructions")) }, maxLines = 4,
                    )
                    OutlinedButton(onClick = {
                        val text = note.trim()
                        if (text.isNotEmpty()) {
                            if (waits) {
                                note = ""; noteOpen = false
                                pickCard(card, Stacks.SKIP, text)
                            } else {
                                ask(text, null, clearNote = true)
                            }
                        }
                    }, enabled = note.isNotBlank() && !isBusy && !askingBusy) { Text(tr("Send instructions")) }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        TextButton(onClick = { plain = !plain }) { Text(if (plain) tr("Hide plain words") else tr("Plain words")) }
                        TextButton(onClick = { if (noteOpen) note = ""; noteOpen = !noteOpen }) { Text(tr("Custom Instructions")) }
                        if (waits) TextButton(onClick = ::skip, enabled = !isBusy) { Text(tr("Skip")) }
                        if (canUndo) TextButton(onClick = ::undoLast, enabled = undoing == null) { Text(tr("Undo")) }
                    }
                    if (Stacks.shown(cards).size > 1) {
                        IconButton(onClick = { navigate(-1) }) {
                            Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, tr("Previous card"), tint = p.inkMuted, modifier = Modifier.size(IconSize.row))
                        }
                        IconButton(onClick = { navigate(1) }) {
                            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, tr("Next card"), tint = p.inkMuted, modifier = Modifier.size(IconSize.row))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Banner(text: String, fill: Color) {
    val p = LocalPalette.current
    Text(text, style = MaterialTheme.typography.bodySmall, color = p.ink, modifier = Modifier.fillMaxWidth().background(fill, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 6.dp))
}

@Composable
private fun PlainWords(card: StackCard, explaining: Boolean, onExplain: () -> Unit) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().background(p.bubble, RoundedCornerShape(10.dp)).padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(if (card.explain == null) tr("The agent wrote no plain words for this card.") else tr("In plain words"), style = MaterialTheme.typography.labelMedium, color = p.inkMuted)
        card.explain?.let { Markdown(it, card = true) }
        if (card.qa.orEmpty().none { it.option == null && it.q == "Explain this card before I decide." }) {
            if (explaining) {
                ShimmerText(tr("Asking the agent to explain…"), style = MaterialTheme.typography.bodySmall)
            } else {
                TextButton(onClick = onExplain, enabled = !Stacks.asking(card)) { Text(tr("Ask the agent to explain more")) }
            }
        }
        card.risks?.takeIf { it.isNotEmpty() }?.let { r ->
            Text(tr("Risks"), style = MaterialTheme.typography.labelMedium, color = p.inkMuted, modifier = Modifier.padding(top = 4.dp))
            r.forEach { Text("• $it", color = p.ink, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

@Composable
private fun GraceBar(
    count: Int,
    sec: Int,
    pct: Float,
    flushing: Boolean,
    canUndo: Boolean,
    onFlush: () -> Unit,
    onUndo: () -> Unit,
) {
    val p = LocalPalette.current
    val text = when {
        flushing || sec <= 0 -> tr("Sending to the agent…")
        count == 1 -> tr("Sending 1 decision in {s}s", "s" to sec)
        else -> tr("Sending {n} decisions in {s}s", "n" to count, "s" to sec)
    }
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.bubble)) {
        Row(
            Modifier.fillMaxWidth().padding(start = 10.dp, end = 6.dp, top = 6.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(Modifier.weight(1f)) {
                if (flushing || sec <= 0) ShimmerText(text)
                else Text(text, color = p.ink, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
            }
            OutlinedButton(onClick = onFlush, enabled = !flushing) { Text(tr("Send now")) }
            if (canUndo) TextButton(onClick = onUndo, enabled = !flushing) { Text(tr("Undo")) }
        }
        Box(Modifier.fillMaxWidth().height(2.dp).background(p.line)) {
            Box(Modifier.fillMaxWidth(if (flushing) 0f else pct).fillMaxHeight().background(p.ink))
        }
    }
}

@Composable
private fun StackProgressBar(cards: List<StackCard>) {
    val p = LocalPalette.current
    val shown = Stacks.shown(cards)
    if (shown.size < 2) return
    val total = shown.size.toFloat()
    val done = shown.count { it.state == "done" }.toFloat()
    val failed = shown.count { it.state == "failed" }.toFloat()
    val active = shown.count { it.state == "running" || (it.state == "decided" && it.decision?.sent == true) }.toFloat()
    val queued = shown.count { it.state == "decided" && it.decision?.sent != true }.toFloat()
    Row(
        Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(50)).background(p.line),
        horizontalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        if (done > 0f) Box(Modifier.weight(done).fillMaxHeight().background(p.live))
        if (failed > 0f) Box(Modifier.weight(failed).fillMaxHeight().background(p.danger))
        if (active > 0f) Box(Modifier.weight(active).fillMaxHeight().background(p.info))
        if (queued > 0f) Box(Modifier.weight(queued).fillMaxHeight().background(p.inkMuted))
        val rem = total - done - failed - active - queued
        if (rem > 0f) Spacer(Modifier.weight(rem))
    }
}

@Composable
private fun StackFilterBar(
    cards: List<StackCard>,
    filter: String,
    onFilter: (String) -> Unit,
    allowWithdrawn: Boolean = false,
) {
    val p = LocalPalette.current
    val fc = Stacks.filterCounts(cards, allowWithdrawn)
    val buckets = listOf(
        Triple("all", tr("All"), fc.all),
        Triple("open", tr("Open"), fc.open),
        Triple("active", tr("Active"), fc.active),
        Triple("done", tr("Done"), fc.done),
    ).filter { it.first == "all" || it.third > 0 }
    if (buckets.size <= 2) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        buckets.forEach { (id, label, count) ->
            val on = filter == id
            Row(
                Modifier
                    .clip(RoundedCornerShape(50))
                    .background(if (on) p.ink else Color.Transparent)
                    .border(1.dp, if (on) p.ink else p.line, RoundedCornerShape(50))
                    .clickable { onFilter(id) }
                    .padding(horizontal = 9.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(label, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium, color = if (on) p.onInk else p.inkMuted)
                Text(count.toString(), style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = (if (on) p.onInk else p.inkMuted).copy(alpha = 0.78f))
            }
        }
    }
}

@Composable
private fun StackPhaseTag(card: StackCard, phase: String?) {
    val p = LocalPalette.current
    when (phase) {
        "saving" -> ShimmerText(tr("Saving…"))
        "running" -> ShimmerText(tr("Running"))
        "queued" -> Text(
            tr("Queued"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = p.inkMuted,
            modifier = Modifier.background(p.bubble, RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 2.dp),
        )
        "sent" -> Text(
            tr("Sent"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = p.onInk,
            modifier = Modifier.background(p.info, RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 2.dp),
        )
        else -> StackStateTag(card.state)
    }
}

@Composable
private fun LiveMonitor(
    cards: List<StackCard>,
    filter: String,
    onFilter: (String) -> Unit,
    inFlight: Set<String>,
    undoing: String?,
    error: String?,
    onGo: (String) -> Unit,
    onUndo: (StackCard) -> Unit,
) {
    val p = LocalPalette.current
    val filtered = Stacks.filterCards(cards, filter, allowWithdrawn = false)
    val rows = filtered.ifEmpty { Stacks.filterCards(cards, "all", allowWithdrawn = false) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        error?.let { Banner(it, p.danger.copy(alpha = 0.14f)) }
        StackProgressBar(cards)
        StackFilterBar(cards, filter, onFilter)
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            rows.forEach { c ->
                val ph = Stacks.decisionPhase(c, inFlight)
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).border(0.5.dp, p.line, RoundedCornerShape(8.dp)).background(p.surface),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(
                        Modifier.weight(1f).clickable { onGo(c.id) }.padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            StackPhaseTag(c, ph)
                            Text(c.id, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), color = p.inkFaint, maxLines = 1)
                            Text(c.question, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            c.decision?.let { d -> Text("→ " + d.label, style = MaterialTheme.typography.bodySmall, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                            c.note?.takeIf { it.isNotBlank() }?.let { n -> Text("· $n", style = MaterialTheme.typography.bodySmall, color = p.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        }
                    }
                    if (ph == "queued") {
                        TextButton(onClick = { onUndo(c) }, enabled = undoing != c.id) { Text(tr("Undo")) }
                    }
                }
            }
        }
    }
}

/** Every card with its state and answer: the dock's overview and, folded in the chat, the stack's row. */
@Composable
fun StackOverview(
    cards: List<StackCard>,
    allowWithdrawn: Boolean = false,
    filter: String? = null,
    onFilter: ((String) -> Unit)? = null,
    inFlight: Set<String> = emptySet(),
    onGo: ((String) -> Unit)? = null,
) {
    val p = LocalPalette.current
    var localFilter by remember { mutableStateOf("all") }
    val activeFilter = filter ?: localFilter
    val setFilter: (String) -> Unit = onFilter ?: { localFilter = it }
    val filtered = Stacks.filterCards(cards, activeFilter, allowWithdrawn)
    val rows = filtered.ifEmpty { Stacks.filterCards(cards, "all", allowWithdrawn) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        StackProgressBar(cards)
        StackFilterBar(cards, activeFilter, setFilter, allowWithdrawn)
        Column {
            rows.forEach { c ->
                val go = onGo != null && (allowWithdrawn || c.state != "withdrawn")
                val ph = if (inFlight.isEmpty() && c.state != "decided") null else Stacks.decisionPhase(c, inFlight)
                Row(
                    Modifier.fillMaxWidth().then(if (go) Modifier.clickable { onGo?.invoke(c.id) } else Modifier).padding(vertical = 7.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    StackPhaseTag(c, ph)
                    Column(Modifier.weight(1f)) {
                        Text(c.question, color = p.ink, style = MaterialTheme.typography.bodyMedium)
                        c.note?.let { Text(it, color = p.inkMuted, style = MaterialTheme.typography.bodySmall) }
                    }
                    c.decision?.let { d ->
                        Column(horizontalAlignment = Alignment.End) {
                            Text(d.label, color = p.inkMuted, style = MaterialTheme.typography.labelMedium)
                            d.note?.takeIf { it.isNotBlank() }?.let { Text(it, color = p.inkFaint, style = MaterialTheme.typography.bodySmall) }
                        }
                    }
                }
                Box(Modifier.fillMaxWidth().background(p.line).heightIn(min = 0.5.dp, max = 0.5.dp))
            }
        }
    }
}

/** One card of a past decision stack, opened read-only from StackRow so every detail stays inspectable afterwards. */
@Composable
private fun PastStackCard(cards: List<StackCard>, card: StackCard, openUrl: (String) -> Unit, onBack: () -> Unit, onGo: (String) -> Unit) {
    val p = LocalPalette.current
    val idx = cards.indexOfFirst { it.id == card.id }.coerceAtLeast(0)
    val skipped = card.decision?.skip.orEmpty().toSet()
    fun step(dir: Int) {
        if (cards.size < 2) return
        onGo(cards[(idx + dir + cards.size) % cards.size].id)
    }
    Column(Modifier.fillMaxWidth().padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.fillMaxWidth().background(p.line).heightIn(min = 0.5.dp, max = 0.5.dp))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.clickable { onBack() }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
                Text(tr("Overview"), color = p.inkMuted, style = MaterialTheme.typography.labelMedium)
            }
            Spacer(Modifier.weight(1f))
            Text(tr("{n} of {of}", "n" to (idx + 1), "of" to cards.size), color = p.inkFaint, style = MaterialTheme.typography.bodySmall)
            if (cards.size > 1) {
                IconButton(onClick = { step(-1) }, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, tr("Previous card"), tint = p.inkMuted, modifier = Modifier.size(18.dp))
                }
                IconButton(onClick = { step(1) }, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, tr("Next card"), tint = p.inkMuted, modifier = Modifier.size(18.dp))
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(card.id, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), color = p.inkFaint)
            StackStateTag(card.state)
        }
        Markdown(card.question, card = true)
        card.context?.takeIf { it.isNotBlank() }?.let { Markdown(it, muted = true, card = true) }
        card.media?.takeIf { it.isNotEmpty() }?.let { MediaList(it, card.captions) }
        card.links.orEmpty().forEach { l ->
            Text(l.label, color = p.ink, fontWeight = FontWeight.Medium, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.clickable { openUrl(l.url) }.padding(vertical = 2.dp))
        }
        QuestionThread(card.qa, null)
        card.items?.takeIf { it.isNotEmpty() }?.let { items ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                items.forEachIndexed { i, it ->
                    val leftOut = i in skipped
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (leftOut) Spacer(Modifier.size(IconSize.inline))
                        else Icon(Icons.Filled.Check, null, Modifier.size(IconSize.inline), tint = p.ink)
                        Text(
                            it.label,
                            color = if (leftOut) p.inkFaint else p.ink,
                            style = MaterialTheme.typography.bodyMedium,
                            textDecoration = if (leftOut) TextDecoration.LineThrough else TextDecoration.None,
                            modifier = if (it.url != null) Modifier.clickable { openUrl(it.url) } else Modifier,
                        )
                    }
                }
            }
        }
        if (card.options.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                card.options.forEachIndexed { k, o ->
                    val picked = card.decision?.option == k
                    IconLabel(icon = {
                        if (picked) Icon(Icons.Filled.Check, tr("Selected"), Modifier.size(IconSize.inline), tint = p.ink)
                        else Spacer(Modifier.size(IconSize.inline))
                    }, style = MaterialTheme.typography.bodyMedium) {
                        Text(
                            o.label + (o.description?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""),
                            color = if (picked) p.ink else p.inkFaint,
                            fontWeight = if (picked) FontWeight.SemiBold else FontWeight.Normal,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    QuestionThread(card.qa, k)
                }
            }
        }
        if (card.decision?.option == Stacks.SKIP || !card.decision?.note.isNullOrBlank() || !card.note.isNullOrBlank() || card.link != null) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                card.decision?.takeIf { it.option == Stacks.SKIP }?.let {
                    Text(tr("Your answer: {label}", "label" to it.label), color = p.ink, style = MaterialTheme.typography.bodyMedium)
                }
                card.decision?.note?.takeIf { it.isNotBlank() }?.let { Text(it, color = p.inkMuted, style = MaterialTheme.typography.bodySmall) }
                card.note?.takeIf { it.isNotBlank() }?.let { Text(it, color = p.inkMuted, style = MaterialTheme.typography.bodySmall) }
                card.link?.let { l ->
                    Text(l.label, color = p.ink, fontWeight = FontWeight.Medium, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.clickable { openUrl(l.url) })
                }
            }
        }
        if (!card.explain.isNullOrBlank() || !card.risks.isNullOrEmpty()) {
            Column(Modifier.fillMaxWidth().background(p.bubble, RoundedCornerShape(10.dp)).padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                card.explain?.takeIf { it.isNotBlank() }?.let {
                    Text(tr("In plain words"), style = MaterialTheme.typography.labelMedium, color = p.inkMuted)
                    Markdown(it, card = true)
                }
                card.risks?.takeIf { it.isNotEmpty() }?.let { r ->
                    Text(tr("Risks"), style = MaterialTheme.typography.labelMedium, color = p.inkMuted, modifier = Modifier.padding(top = 4.dp))
                    r.forEach { Text("• $it", color = p.ink, style = MaterialTheme.typography.bodyMedium) }
                }
            }
        }
    }
}

/** Where the stack stays in the chat once finished or closed: one line with the counts; a tap shows every card and lets
 *  the person inspect each card in full. */
@Composable
fun StackRow(e: ChatEvent, openUrl: (String) -> Unit = {}) {
    val p = LocalPalette.current
    var open by rememberSaveable(e.id) { mutableStateOf(false) }
    var selectedId by rememberSaveable(e.id) { mutableStateOf<String?>(null) }
    val cards = e.cards.orEmpty()
    val selected = selectedId?.let { id -> cards.firstOrNull { it.id == id } }
    Column(Modifier.fillMaxWidth().background(p.surface, RoundedCornerShape(12.dp)).border(0.5.dp, p.line, RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 9.dp)) {
        Row(
            Modifier.fillMaxWidth().clickable {
                if (open) selectedId = null
                open = !open
            },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(tr("Decisions") + " · " + e.title.orEmpty(), fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text(Stacks.shownLine(cards) + (e.closed?.takeIf { it.isNotEmpty() }?.let { " · $it" } ?: ""), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1)
            Icon(if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown, null, tint = p.inkFaint, modifier = Modifier.size(18.dp))
        }
        if (open) {
            if (selected != null) PastStackCard(cards, selected, openUrl, onBack = { selectedId = null }, onGo = { selectedId = it })
            else StackOverview(cards, onGo = { selectedId = it }, allowWithdrawn = true)
        }
    }
}
