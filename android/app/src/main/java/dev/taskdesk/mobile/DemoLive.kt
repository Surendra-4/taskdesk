package dev.taskdesk.mobile

/**
 * The demo's server browser (Demo.kt): two sample tabs (and the bank's ID page, opened from its card) with pictures from the app's assets (`demo/live-*.jpg`), so the
 * live view can be tried and reviewed without a Taskdesk. Tabs, the address bar, Back and Reload answer as on a real
 * one; taps on the sign-in page's fields bring up the keyboard. Nothing leaves the phone.
 */
class DemoLive(startUrl: String?, private val emit: (LiveMsg) -> Unit, private val picture: (String) -> Unit = {}) {
    data class Page(val url: String, val title: String, val picture: String)

    private val tabs = mutableListOf(
        DemoTab("d1", mutableListOf(page(SIGN_IN))),
        DemoTab("d2", mutableListOf(page(DOCS))),
    )
    private var active = "d1"
    private var paused = false
    private var n = 2

    private class DemoTab(val id: String, val history: MutableList<Page>) { val page get() = history.last() }

    init {
        // Like web/tabpick.ts: a tab already on that address is shown, else a new one opens.
        if (startUrl != null) {
            val open = tabs.firstOrNull { it.page.url == page(startUrl).url }
            if (open != null) active = open.id else { tabs += DemoTab("d${++n}", mutableListOf(page(startUrl))); active = "d$n" }
        }
    }

    fun start() = show()

    fun state(): LiveState {
        val t = tabs.first { it.id == active }
        return LiveState(
            running = true, tabs = tabs.map { LiveTab(it.id, it.page.url, it.page.title) }, active = active,
            url = t.page.url, title = t.page.title, agent = false, paused = paused, manualPause = paused,
        )
    }

    private fun show() {
        emit(LiveMsg.State(state()))
        picture(tabs.first { it.id == active }.page.picture)
    }

    fun input(m: Map<String, Any?>) {
        val tab = tabs.first { it.id == active }
        when (m["t"]) {
            "nav" -> { tab.history += page((m["url"] as? String).orEmpty()); show() }
            "back" -> { if (tab.history.size > 1) tab.history.removeAt(tab.history.lastIndex); show() }
            "reload", "viewport" -> show()
            "tab" -> { (m["id"] as? String)?.takeIf { id -> tabs.any { it.id == id } }?.let { active = it }; show() }
            "newtab" -> { tabs += DemoTab("d${++n}", mutableListOf(page((m["url"] as? String) ?: "about:blank"))); active = "d$n"; show() }
            "closetab" -> {
                if (tabs.size > 1) {
                    tabs.removeAll { it.id == m["id"] }
                    if (tabs.none { it.id == active }) active = tabs.last().id
                }
                show()
            }
            "pause" -> { paused = m["on"] == true; show() }
            "touch" -> if (m["type"] == "touchStart") {
                @Suppress("UNCHECKED_CAST")
                val y = ((m["points"] as? List<Map<String, Any?>>)?.firstOrNull()?.get("y") as? Number)?.toFloat() ?: 0f
                // The demo sign-in page's two fields (email, password) lie between 225 and 355 CSS px from the top.
                val field = tab.page.picture == "signin" && y in 225f..355f
                emit(LiveMsg.Focus(field, if (y < 290f) "email" else "password", false))
            }
        }
    }

    companion object {
        const val SIGN_IN = "https://stats.example.com"
        const val DOCS = "https://docs.example.com/guides/getting-started"
        const val IDENTITY = "https://bank.example"
        /** The pictures are 412 × 700 CSS pixels (made at 2× from the pages in android/demo-live). */
        const val W = 412.0
        const val H = 700.0

        fun page(url: String): Page = when {
            url.contains("stats.example.com") -> Page(url, "Sign in · Analytics", "signin")
            url.contains("docs.example.com") -> Page(url, "Getting started · Docs", "docs")
            url.contains("bank.example") -> Page(url, "Verify your ID · Northbank", "identity")
            url.isBlank() || url == "about:blank" -> Page("about:blank", "New tab", "blank")
            else -> Page(if (url.contains("://")) url else "https://$url", url.substringAfter("://").substringBefore('/'), "blank")
        }
    }
}
