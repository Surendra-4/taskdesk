package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.ChatEvent

/** Find text in an open chat (port of web/find.ts and ios/Taskdesk/ChatFind.swift). */
object ChatFind {
    fun fold(s: String): String = s.replace('İ', 'i').replace('ı', 'i').lowercase()

    fun searchableText(e: ChatEvent): String = buildList {
        e.text?.takeIf { it.isNotEmpty() }?.let(::add)
        e.question?.takeIf { it.isNotEmpty() }?.let(::add)
        e.context?.takeIf { it.isNotEmpty() }?.let(::add)
        e.summary?.takeIf { it.isNotEmpty() }?.let(::add)
        e.label?.takeIf { it.isNotEmpty() }?.let(::add)
        e.reason?.takeIf { it.isNotEmpty() }?.let(::add)
        e.options?.forEach { o ->
            add(o.label)
            o.description?.takeIf { it.isNotEmpty() }?.let(::add)
        }
    }.joinToString("\n")

    /** Indices in `rows` whose event (or grouped tools) matches `query`. */
    fun matchingIndices(rows: List<ChatEvent>, toolRuns: Map<String, List<ChatEvent>>, query: String): List<Int> {
        val q = fold(query).trim()
        if (q.isEmpty()) return emptyList()
        return buildList {
            rows.forEachIndexed { idx, e ->
                val list = toolRuns[e.id] ?: listOf(e)
                if (list.any { fold(searchableText(it)).contains(q) }) add(idx)
            }
        }
    }

    /** Indices in `shown` (including folded turns) matching `query`. */
    fun matchingShownIndices(shown: List<TurnFold.Shown>, toolRuns: Map<String, List<ChatEvent>>, query: String): List<Int> {
        val q = fold(query).trim()
        if (q.isEmpty()) return emptyList()
        return buildList {
            shown.forEachIndexed { idx, item ->
                val hit = when (item) {
                    is TurnFold.Shown.One -> (toolRuns[item.e.id] ?: listOf(item.e)).any { fold(searchableText(it)).contains(q) }
                    is TurnFold.Shown.Turn -> item.events.any { e ->
                        (toolRuns[e.id] ?: listOf(e)).any { fold(searchableText(it)).contains(q) }
                    }
                    is TurnFold.Shown.FileOverlaps -> item.alerts.any { fold(searchableText(it)).contains(q) }
                }
                if (hit) add(idx)
            }
        }
    }

    fun step(current: Int, count: Int, delta: Int): Int {
        if (count <= 0) return -1
        if (current < 0) return if (delta >= 0) 0 else count - 1
        return ((current + delta) % count + count) % count
    }

    fun countLabel(current: Int, count: Int, query: String): String {
        if (query.trim().isEmpty()) return ""
        if (count == 0) return tr("No results")
        return tr("{n} of {count}", "n" to (current + 1), "count" to count)
    }
}
