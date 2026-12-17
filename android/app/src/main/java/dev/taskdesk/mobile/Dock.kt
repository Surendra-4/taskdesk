package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.ChatEvent
import dev.taskdesk.mobile.api.NextStep
import dev.taskdesk.mobile.api.Option
import dev.taskdesk.mobile.api.Proposal

/**
 * The open cards and how past cards were answered: the rules of web/dock.ts (docs/cards.md), the same as the web and the
 * iPhone. Pure, tested in DockTest against the cases of web/dock.test.ts.
 */
data class Dock(
    /** The open question card: at most one (the newest). */
    val ask: ChatEvent? = null,
    /** An open merge/split/move/Mac proposal ("Taskdesk suggests"), only when no question is open. */
    val proposal: ChatEvent? = null,
    /** The open done card, only when nothing else is open. */
    val done: ChatEvent? = null,
    /** The decision stack whose cards wait (Stack.kt), only when no question is open. */
    val stack: ChatEvent? = null,
) {
    /** The one card the dock draws. */
    val card: ChatEvent? get() = ask ?: stack ?: proposal ?: done
}

object Cards {
    const val SEVERAL = "I pick several of the options:\n"

    fun askIsOpen(e: ChatEvent): Boolean =
        e.kind == "ask" && e.answered != true && e.closed == null && e.hidden == null && e.deciding != true

    /** A person's message that moves the work on: not a question only (wait), not an Explain, not one the agent only answered,
     *  not a voice message in which nothing was said (the service gives it to nobody). */
    fun movesOn(e: ChatEvent): Boolean =
        e.kind == "user" && e.hidden == null && (e.by == "person" || e.by == "coordinator" || e.handover == true) && e.explain != true && e.asks != true && e.mode != "wait" && e.voice?.state != "empty"

    fun openDoneOf(events: List<ChatEvent>): ChatEvent? {
        for (e in events.asReversed()) {
            if (e.hidden != null) continue
            if (movesOn(e)) return null
            if (e.kind == "done") return if (e.chosen == null && e.chosenMany.isNullOrEmpty()) e else null
        }
        return null
    }

    private fun voiceOnItsWay(e: ChatEvent): Boolean =
        e.kind == "user" && e.hidden == null && e.explain != true && e.by != "system" && e.by != "orchestrator" && e.voice?.state == "pending"

    /** The open question cards a voice message on its way answers: every one before such a message. */
    fun voiceAnswered(events: List<ChatEvent>): Set<String> {
        val last = events.indexOfLast(::voiceOnItsWay)
        return (0 until maxOf(last, 0)).map { events[it] }.filter { askIsOpen(it) && it.proposal == null }.map { it.id }.toSet()
    }

    /** The replies of a Bot takeover card's two buttons (server routes/tasks.ts answerProposal, web/takeover.ts). */
    const val TAKEOVER_YES = "takeover-yes"
    const val TAKEOVER_NO = "takeover-no"

    /**
     * Whether a card with this proposal shows to `me` (web/takeover.ts `proposalShown`, the cases of
     * web/takeover.cases.json): a Bot takeover offer only for the person it is offered to (`me` null: single-user, no
     * person, never); every other proposal and a plain question for everyone.
     */
    fun proposalShown(p: Proposal?, me: String?): Boolean = p?.kind != "takeover" || (me != null && p.to == me)

    /**
     * A handover offered to `me` that waits for their answer (web/takeover.ts `offeredToMe`, the `offered` cases of
     * web/takeover.cases.json): it heads my list, above the pins, with its own mark.
     */
    fun offeredToMe(o: dev.taskdesk.mobile.api.TaskItem.OwnerOffer?, status: String?, me: String?): Boolean =
        me != null && o != null && o.to == me && o.taken != true && status != "archived"

    /** The open cards. `live`: the task is not archived (an archived task has none, but a takeover card offered to me,
     *  web/dock.ts). `me`: the viewer's person id
     *  (null on a single-user Taskdesk): a takeover offer for someone else is never this person's card. */
    fun dockOf(events: List<ChatEvent>, live: Boolean, me: String? = null): Dock {
        if (!live) return Dock(proposal = events.lastOrNull { askIsOpen(it) && it.proposal?.kind == "takeover" && me != null && proposalShown(it.proposal, me) })
        val byVoice = voiceAnswered(events)
        val open = events.filter { askIsOpen(it) && it.id !in byVoice }
        open.lastOrNull { it.proposal == null }?.let { return Dock(ask = it) }
        Stacks.openStack(events)?.let { return Dock(stack = it) }
        open.lastOrNull { it.proposal != null && proposalShown(it.proposal, me) }?.let { return Dock(proposal = it) }
        openDoneOf(events)?.let { return Dock(done = it) }
        Stacks.monitorStack(events)?.let { return Dock(stack = it) }
        return Dock()
    }

    /** What the toast says after a proposal's option (`reply`: the option's reply): a takeover's yes or no, else "Sent". */
    fun proposalResult(p: Proposal?, reply: String): String = when {
        p?.kind == "takeover" && reply == TAKEOVER_YES -> tr("Taken over")
        p?.kind == "takeover" && reply == TAKEOVER_NO -> tr("Said no")
        else -> tr("Sent")
    }

    /** A question card that wants a written answer: it has `input`, or nothing to click. */
    fun wantsText(a: ChatEvent): Boolean =
        a.proposal == null && (a.input != null || (a.options.orEmpty().all { it.isRemind } && a.commands.isNullOrEmpty() && a.browser == null))

    /** One answer for several picked options (combineReplies in web/Chat.tsx, Picks.combine on the iPhone). */
    fun combine(replies: List<String>): String =
        if (replies.size == 1) replies[0] else SEVERAL + replies.joinToString("\n") { "- $it" }

    data class Steps(val primary: Int?, val more: List<Int>, val remind: List<Int>)

    /** The done card's steps: the first plain one is the recommendation, reminders are chips. */
    fun doneSteps(steps: List<NextStep>): Steps {
        val plain = steps.indices.filter { !steps[it].isRemind }
        return Steps(plain.firstOrNull(), plain.drop(1), steps.indices.filter { steps[it].isRemind })
    }

    data class Answer(val evId: String, val text: String, val picked: List<Int>, val note: String)

    /** Reads an answer message against the card's options (the forms `withNote` and `combine` make). */
    fun readAnswer(options: List<Option>, text: String): Pair<List<Int>, String> {
        val t = text.trim()
        val replies = options.map { if (it.isRemind) "" else it.replyText.trim() }
        fun index(r: String) = replies.indexOfFirst { it.isNotEmpty() && it == r.trim() }
        if (t.startsWith(SEVERAL)) {
            val parts = t.removePrefix(SEVERAL).split("\n\n")
            val picked = parts[0].split("\n").map { index(it.removePrefix("- ")) }.filter { it >= 0 }
            if (picked.isNotEmpty()) return picked to parts.drop(1).joinToString("\n\n").trim()
        }
        // The longest reply first: "Send" must not win over "Send and archive".
        val order = replies.indices.filter { replies[it].isNotEmpty() }.sortedByDescending { replies[it].length }
        for (i in order) {
            val r = replies[i]
            if (t == r) return listOf(i) to ""
            if (t.startsWith("$r\n\n")) return listOf(i) to t.substring(r.length).trim()
        }
        return emptyList<Int>() to ""
    }

    private val NOT_ASKING = Regex("```[\\s\\S]*?```|`[^`]*`|https?://\\S+")

    /** A question mark outside code and links: the message asks something (web/dock.ts `asksSomething`). */
    fun asksSomething(text: String): Boolean = NOT_ASKING.replace(text, "").contains('?')

    /**
     * A side question while a choice card is open (web/dock.ts `sideQuestion`): it asks something, picks none of the
     * card's options, and the card has options to click. It answers no card: the card stays open for the pick after it.
     */
    fun sideQuestion(card: ChatEvent, text: String): Boolean {
        if (card.proposal != null || wantsText(card) || !asksSomething(text)) return false
        val t = text.trim()
        // The answers of a card with several questions repeat the questions (and their "?"): an answer.
        if (MultiAsk.isPagedAnswer(card, t)) return false
        // A pick (also "option + note" with a "?" in the note) is an answer.
        val replies = card.options.orEmpty().filter { !it.isRemind }.map { it.replyText.trim() }.filter { it.isNotEmpty() }
        if (replies.any { t == it || t.startsWith("$it\n") }) return false
        return readAnswer(card.options.orEmpty(), t).first.isEmpty()
    }

    private fun byPerson(e: ChatEvent) = e.kind == "user" && (e.by == "person" || e.by == "coordinator") && e.explain != true

    /** The answers of the past question cards, by card id: the next message a person wrote after the card. */
    fun cardAnswers(events: List<ChatEvent>): Map<String, Answer> {
        val out = mutableMapOf<String, Answer>()
        val waiting = mutableListOf<ChatEvent>()
        for (e in events) {
            if (e.hidden != null) continue
            if (e.kind == "ask" && e.answered == true && e.byOrchestrator != true && e.closed == null && e.proposal == null) waiting += e
            else if (byPerson(e) && waiting.isNotEmpty()) {
                // A side question the card stayed open for (stamped `asks`) answers no card: the pick after it does.
                val left = mutableListOf<ChatEvent>()
                for (a in waiting) {
                    if (e.asks == true && sideQuestion(a, e.text.orEmpty())) { left += a; continue }
                    val (picked, note) = readAnswer(a.options.orEmpty(), e.text.orEmpty())
                    out[a.id] = Answer(e.id, e.text.orEmpty(), picked, note)
                }
                waiting.clear()
                waiting += left
            }
        }
        return out
    }

    data class DoneAnswer(val evId: String, val note: String)

    /** How past done cards were answered: the message that picked the step(s) and the note with it. */
    fun doneAnswers(events: List<ChatEvent>): Map<String, DoneAnswer> {
        val out = mutableMapOf<String, DoneAnswer>()
        var waiting: ChatEvent? = null
        for (e in events) {
            if (e.hidden != null) continue
            if (e.kind == "done") waiting = if (e.chosen != null || !e.chosenMany.isNullOrEmpty()) e else null
            else if (waiting != null && byPerson(e)) {
                val w = waiting
                val steps = w.nextSteps.orEmpty()
                val picked = (if (!w.chosenMany.isNullOrEmpty()) w.chosenMany else listOf(w.chosen ?: -1)).mapNotNull { steps.getOrNull(it) }
                val here = picked.filter { it.kind != "new" && !it.isRemind }
                val t = e.text.orEmpty().trim()
                var note: String? = null
                if (Regex("picked several next steps at once", RegexOption.IGNORE_CASE).containsMatchIn(t.substringBefore('\n'))) {
                    note = t.split("\n\n").drop(1).joinToString("\n\n")
                } else if (here.size == 1) {
                    val r = (here[0].reply?.trim()?.takeIf { it.isNotEmpty() } ?: here[0].label).trim()
                    if (t == r || t.startsWith("$r\n\n")) note = t.substring(r.length)
                }
                if (note != null) {
                    // Taskdesk's own line (server routes/tasks.ts), in its older wording ("tasks") too.
                    note = note.split("\n\n").filter { b -> b.trim().let { !it.startsWith("(Started as their own chats") && !it.startsWith("(Started as their own tasks") } }.joinToString("\n\n").trim()
                    out[w.id] = DoneAnswer(e.id, note)
                }
                waiting = null
            }
        }
        return out
    }

    /** Where the small Archive goes under the agent's last text (replyArchiveOf in web/dock.ts), or null. */
    fun replyArchive(events: List<ChatEvent>, dock: Dock, busy: Boolean, status: String): String? {
        // Whenever the agent is idle and no card is open, whatever the turn ended with (also a question or an error).
        if (busy || status != "input") return null
        if (dock.card != null || events.any { it.kind == "ask" && it.answered != true && it.closed == null && it.hidden == null }) return null
        val last = events.lastOrNull { it.hidden == null && it.kind in setOf("user", "ask", "done", "assistant") }
        return if (last?.kind == "assistant") last.id else null
    }

    /**
     * The person's messages after the open card while it stays open (an Explain, a question): the card then folds to one
     * line at the end of the chat, so the message and the agent's answer show right above it (web/dock.ts
     * `sentAfterCard`, the cases of web/cardfold.cases.json).
     */
    fun sentAfterCard(events: List<ChatEvent>, cardId: String): Int {
        val at = events.indexOfFirst { it.id == cardId }
        if (at < 0) return 0
        // A question on a card (`cardQ`, CardQA.kt) shows inside the card with its answer: it folds nothing.
        return events.drop(at + 1).count { it.kind == "user" && it.hidden == null && (it.by == "person" || it.by == "coordinator") && it.voice?.state != "empty" && it.cardQ == null }
    }

    /** Whether the open card shows as its folded line. `fold`: a card folded at once by a tap on this phone (an
     *  Explain); `opened`/`openedAt`: the card the person opened again and how many messages were after it then. */
    fun cardFolded(cardId: String, sent: Int, fold: String?, opened: String?, openedAt: Int): Boolean {
        if (opened == cardId && openedAt == sent && fold != cardId) return false
        return sent > 0 || fold == cardId
    }

    /** What the folded line of the open card says (web/dock.ts `foldLineText`). */
    fun foldLineText(card: ChatEvent): String {
        fun first(t: String?) = t.orEmpty().replace(Regex("[*`_#>]"), "").lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()
        return when {
            card.kind == "done" -> "Done · " + first(card.summary)
            card.kind == "stack" -> "Decisions · " + first(card.title)
            card.proposal?.kind == "risky-login" || card.proposal?.kind == "hard-site" || card.proposal?.kind == "site-blocked" -> "Taskdesk warns · " + first(card.question)
            card.proposal != null -> "Taskdesk suggests · " + first(card.question)
            else -> first(card.question)
        }
    }

    private val EMPHASIS = Regex("""(^|[^\p{L}\p{N}_])(__?)(?=\S)(.+?)(?<=\S)\2(?![\p{L}\p{N}_])""")

    /** The first sentence of a done card's summary: what an older done card folds to. */
    fun firstSentence(text: String): String {
        // `_`/`__` only as emphasis: an underscore inside a name (`parse_date`) stays (web/headline.ts `noMarks`).
        val t = text.trim().replace(EMPHASIS, "$1$3").replace(Regex("[*`#]"), "").lineSequence().firstOrNull { it.isNotBlank() }.orEmpty().trim()
        val m = Regex("""^(.+?[.!?])(\s|$)""").find(t)
        return m?.groupValues?.get(1) ?: t
    }
}
