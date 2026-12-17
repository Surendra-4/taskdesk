package dev.taskdesk.mobile

import java.net.URI

/**
 * The pages an agent opened "in the preview next to the chat" (`ui` open_artifact), kept on the task as `previews`
 * (server/store.ts `addPreview`, newest first, at most 8). The desktop app shows them next to the chat
 * (web/Previews.tsx, web/previews.ts); the phone shows them beside the chat when it is wide enough (a foldable open,
 * a tablet, ui/PreviewScreen.kt `PreviewPane`), else full screen. Pure, tested in PreviewsTest.
 */
object Previews {
    enum class Kind {
        /** `/preview/<token>/…`: the task's own files, served by Taskdesk (server/preview.ts), also on the phone listener. */
        TASK_FILE,
        /** A page the phone can load itself: claude.ai, any other https address. */
        WEB,
        /** localhost / 127.0.0.1: it runs on the person's computer, out of the phone's reach. */
        ON_COMPUTER,
        /** Anything else (file:, a broken address). */
        NONE,
        /** A share link (NetLinks `Share`): a page on the server shared with the phone, loaded through the app's
         *  connection on its own origin (`<id>.share.taskdesk.invalid`, [shareOrigin]). */
        SHARE,
        /** Taskdesk network only: a page of the server on another port (NetLinks `Port`): the preview shares the port
         *  first (`POST /api/mesh/shares`), then loads the share. */
        PORT,
        /** Taskdesk network only: any other page of the server (NetLinks `Server`): only the desktop app or a browser
         *  on the server's network opens it ([NetLinks.SERVER_NOTE]). */
        SERVER,
    }

    private val LOCAL = Regex("""^https?://(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(/|$|\?|#)""", RegexOption.IGNORE_CASE)

    /** `net`: the pairing's NetLinks context (on the Taskdesk network an old `*.ts.net` page of a chat is the server's, NetLinks.kt). */
    fun kindOf(url: String, net: NetLinks.Ctx = NetLinks.NO_CTX): Kind = when {
        url.startsWith("/local-browser/") || url.startsWith("/preview/") -> Kind.TASK_FILE
        else -> when (NetLinks.routeLink(url, net)) {
            is NetLinks.Link.Share -> Kind.SHARE
            is NetLinks.Link.LocalBrowser -> Kind.TASK_FILE
            is NetLinks.Link.Port -> Kind.PORT
            is NetLinks.Link.Server -> Kind.SERVER
            NetLinks.Link.Web -> plainKindOf(url)
        }
    }

    private fun plainKindOf(url: String): Kind = when {
        LOCAL.containsMatchIn(url) -> Kind.ON_COMPUTER
        Regex("^https?://[^/\\s]+", RegexOption.IGNORE_CASE).containsMatchIn(url) -> Kind.WEB
        else -> Kind.NONE
    }

    /**
     * The WebView's own origin for a task's files. Nothing goes there over the network: the preview answers every
     * request to it itself (`shouldInterceptRequest` in ui/PreviewScreen.kt) through the app's connection (Api
     * `previewFile`), with the bearer token and, on the Taskdesk network, the node's secret, which a WebView could not
     * add to the page's own requests. Relative links and a page's pictures, scripts and styles stay on it. The iPhone
     * does the same with its own scheme (ios/Taskdesk/Previews.swift `PreviewScheme`).
     */
    const val ORIGIN = "https://preview.taskdesk.invalid"
    private const val HOST = "preview.taskdesk.invalid"

    /** What the preview says for a page on the person's computer (localhost), which the phone cannot reach. */
    const val ON_COMPUTER = "This page runs on your computer, which the phone cannot reach. Open it there."

    /**
     * A share's own origin in the preview: one per share, so a shared app's cookies, storage and root-relative links
     * (`/login`, `/assets/…`) stay its own. Like [ORIGIN] nothing goes there over the network: the preview answers
     * each request through the app's connection (Api `shareFile`, the phone listener's `/s/<id>/…`).
     */
    const val SHARE_SUFFIX = ".share.taskdesk.invalid"
    fun shareOrigin(id: String) = "https://$id$SHARE_SUFFIX"

    /** The address the WebView loads: a task's file on the preview's own origin, a share on its own one, a web page as
     *  it is, nothing for a page on the computer or one the preview must share first (PORT) or cannot open (SERVER). */
    fun resolve(url: String, net: NetLinks.Ctx = NetLinks.NO_CTX): String? = when (val r = NetLinks.routeLink(url, net)) {
        is NetLinks.Link.Share -> shareOrigin(r.id) + r.path
        is NetLinks.Link.LocalBrowser -> ORIGIN + r.path
        else -> when (kindOf(url, net)) {
            Kind.TASK_FILE -> ORIGIN + url
            Kind.WEB -> url
            else -> null
        }
    }

    /** The share's id of an address on a share's origin (https, no port), else null. */
    fun shareIdOf(address: String): String? {
        val u = runCatching { URI(address) }.getOrNull() ?: return null
        val host = u.host?.lowercase() ?: return null
        if (u.scheme != "https" || u.port != -1 || !host.endsWith(SHARE_SUFFIX)) return null
        return host.removeSuffix(SHARE_SUFFIX).takeIf { NetLinks.SHARE_ID.matches(it) }
    }

    /**
     * The phone listener's path for an address on a share's origin: `/s/<id>/<path>` with the query, only ever for
     * that share. Null for anything else, and for a path with a `.` or `..` segment (raw or percent-encoded) or an
     * encoded slash or backslash in a segment: nothing may leave the share.
     */
    fun sharePath(address: String): String? {
        val id = shareIdOf(address) ?: return null
        val u = runCatching { URI(address) }.getOrNull() ?: return null
        val path = u.rawPath.orEmpty().ifEmpty { "/" }
        if (!path.startsWith("/")) return null
        for (seg in path.split('/')) {
            val plain = runCatching { java.net.URLDecoder.decode(seg.replace("+", "%2B"), "UTF-8") }.getOrNull() ?: return null
            if (plain == "." || plain == ".." || plain.contains('/') || plain.contains('\\')) return null
        }
        return "/s/$id$path" + (u.rawQuery?.let { "?$it" } ?: "")
    }

    /** The server's path (with the query) for an address on the preview's origin; null for anything but `/preview/…` there. */
    fun serverPath(address: String): String? {
        val u = runCatching { URI(address) }.getOrNull() ?: return null
        if (u.scheme != "https" || u.host != HOST || u.port != -1) return null
        val path = u.rawPath ?: return null
        if (!(path.startsWith("/local-browser/") || path.startsWith("/preview/")) || path.contains("/../") || path.endsWith("/..")) return null
        return path + (u.rawQuery?.let { "?$it" } ?: "")
    }

    /**
     * A WebView takes no redirect from `shouldInterceptRequest`: a page that goes on at once instead (the server
     * redirects a folder's address to the one with a slash, so its relative links work). Only within the preview's origin.
     */
    fun redirectPage(location: String, from: String): String? {
        val next = runCatching { URI(from).resolve(location.trim()) }.getOrNull() ?: return null
        // A share's root-relative redirect (`Location: /login`) stays on its own origin; never to another share.
        val inShare = sharePath(next.toString()) != null && shareIdOf(next.toString()) == shareIdOf(from)
        if (serverPath(next.toString()) == null && !inShare) return null
        return "<!doctype html><meta http-equiv=\"refresh\" content=\"0;url=" + next.toString().replace("\"", "%22") + "\">"
    }

    /** The headers that go to the server: what says which part and kind of file the page wants (server/preview.ts renders Markdown and text only as a page). */
    fun forwarded(headers: Map<String, String>, mainFrame: Boolean): Map<String, String> {
        val want = listOf("Range", "Accept", "If-None-Match", "If-Modified-Since")
        val out = LinkedHashMap<String, String>()
        for ((k, v) in headers) want.firstOrNull { it.equals(k, ignoreCase = true) }?.let { out[it] = v }
        out["Sec-Fetch-Dest"] = if (mainFrame) "document" else "empty"
        return out
    }

    /** Where the page is, short: the file's name of a task's file, else the host (with a port). */
    fun whereOf(address: String): String {
        // A share (its link or its origin in the preview): "Shared page", or the page in it.
        if (shareIdOf(address) != null || kindOf(address) == Kind.SHARE) {
            val page = (NetLinks.routeLink(address, NetLinks.NO_CTX) as? NetLinks.Link.Share)?.path
                ?: runCatching { URI(address).rawPath }.getOrNull().orEmpty()
            val path = page.substringBefore('?').substringBefore('#')
            return if (path.isEmpty() || path == "/") tr("Shared page") else path
        }
        // A page of the task's files the person went on to: its file's name, like the agent's page.
        val url = if (address.startsWith("$ORIGIN/local-browser/") || address.startsWith("$ORIGIN/preview/")) address.removePrefix(ORIGIN) else address
        if (kindOf(url) == Kind.TASK_FILE) {
            val path = url.substringBefore('?').substringBefore('#').trimEnd('/')
            return java.net.URLDecoder.decode(path.substringAfterLast('/').replace("+", "%2B"), "UTF-8")
        }
        val u = runCatching { URI(url) }.getOrNull() ?: return url
        val host = u.host ?: return url
        return if (u.port > 0) "$host:${u.port}" else host
    }

    /** What a row says (web/previews.ts `previewName`): the agent's label, else where the page is with its path. */
    fun nameOf(url: String, label: String): String {
        if (label.isNotBlank()) return label.trim()
        if (kindOf(url) == Kind.TASK_FILE || kindOf(url) == Kind.SHARE) return whereOf(url)
        val u = runCatching { URI(url) }.getOrNull() ?: return url
        val host = u.host ?: return url
        val path = u.rawPath.orEmpty()
        return host.substringBefore('.') + (if (u.port > 0) ":${u.port}" else "") + (if (path == "/" || path.isEmpty()) "" else path)
    }

    /** How long ago (web/previews.ts `previewAgo`): now, 5 min, 2 h, 3 d. */
    fun ago(at: Double, now: Double): String {
        val m = Math.round((now - at) / 60_000.0)
        if (m < 1) return tr("now")
        if (m < 60) return tr("{n} min", "n" to m)
        val h = Math.round(m / 60.0)
        return if (h < 24) tr("{n} h", "n" to h) else tr("{n} d", "n" to Math.round(h / 24.0))
    }

    /** True when the page shown is not the one the agent opened any more (the start page button then shows). */
    fun away(current: String?, start: String): Boolean {
        if (current.isNullOrBlank()) return false
        fun norm(s: String) = s.substringBefore('#').trimEnd('/')
        return norm(current) != norm(start)
    }
}

/**
 * Which of a task's pages the person has not opened yet on this phone (#1413): the agent's newest page, until it is
 * opened (the chat's "Open preview" row, the Preview button, a link or beside the chat). Kept on this device per task
 * as the time of the newest page opened; pages from before this app version count as seen (`since`), so old tasks do
 * not all light up at once. The iPhone does the same (ios/Taskdesk/Previews.swift `PreviewSeen`). Pure parts tested in PreviewsTest.
 */
object PreviewSeen {
    /** The newest page when it is newer than the one opened last (and than `since`), else null. */
    fun unseen(previews: List<dev.taskdesk.mobile.api.TaskItem.PreviewRef>, seen: Double?, since: Double): dev.taskdesk.mobile.api.TaskItem.PreviewRef? {
        val p = previews.firstOrNull() ?: return null
        return if (p.at > maxOf(seen ?: 0.0, since)) p else null
    }

    private fun prefs(ctx: android.content.Context) = ctx.applicationContext.getSharedPreferences("previewSeen", 0)

    /** Start tracking once, without resetting the baseline on later launches. */
    fun initialize(ctx: android.content.Context) {
        val pr = prefs(ctx)
        if (!pr.contains("since")) pr.edit().putLong("since", System.currentTimeMillis()).apply()
    }

    /** Read the baseline that TaskdeskApp sets before any chat opens. */
    fun since(ctx: android.content.Context): Double = prefs(ctx).getLong("since", 0L).toDouble()

    fun seen(ctx: android.content.Context, task: String): Double? = prefs(ctx).let { if (it.contains("t.$task")) it.getLong("t.$task", 0L).toDouble() else null }

    /** A page of the task was opened: its time counts as seen (never back to an older one). */
    fun mark(ctx: android.content.Context, task: String, at: Double) {
        if (at <= (seen(ctx, task) ?: 0.0)) return
        prefs(ctx).edit().putLong("t.$task", at.toLong()).apply()
    }
}

/**
 * A link tapped in the chat or on a card (#1413). A path on the server (`/home/…/index.html`, `file://…`, `~/…`) does
 * not open on the phone: when it is one of the task's previews (same path, the folder's index.html, else the same file
 * name) that preview opens, else a short note says so ([NOTE]). Anything else goes the usual way. The iPhone does the
 * same (ios/Taskdesk/Previews.swift `PreviewTap`). Tested in PreviewsTest.
 */
object PreviewTap {
    sealed interface Result {
        data class Open(val preview: dev.taskdesk.mobile.api.TaskItem.PreviewRef) : Result
        data object ServerFile : Result
        data object Other : Result
    }

    const val NOTE = "This file is on the server; ask the agent to open it in the local browser."

    fun of(raw: String, previews: List<dev.taskdesk.mobile.api.TaskItem.PreviewRef>): Result {
        val s = raw.trim()
        // A link to one of the task's own pages (`/local-browser/<token>/…` or legacy `/preview/<token>/…`).
        if (s.startsWith("/local-browser/") || s.startsWith("/preview/")) return previews.firstOrNull { it.url == s }?.let { Result.Open(it) } ?: Result.Other
        val path = serverPath(s) ?: return Result.Other
        return match(path, previews)?.let { Result.Open(it) } ?: Result.ServerFile
    }

    /** The path a link names on the server, or null for anything else (a web page, mailto:, a relative link). */
    fun serverPath(s: String): String? {
        var p = when {
            s.lowercase().startsWith("file://") -> s.substring(7).let { if (it.lowercase().startsWith("localhost/")) it.substring(9) else it }
            s.startsWith("~/") || (s.startsWith("/") && !s.startsWith("//")) -> s
            else -> return null
        }
        p = runCatching { java.net.URLDecoder.decode(p.replace("+", "%2B"), "UTF-8") }.getOrDefault(p)
        return if (p.length > 1) p else null
    }

    /** The task's page for a server path: the same file, a folder's index.html, else the same file name (newest first). */
    fun match(path: String, previews: List<dev.taskdesk.mobile.api.TaskItem.PreviewRef>): dev.taskdesk.mobile.api.TaskItem.PreviewRef? {
        fun trim(s: String) = if (s.length > 1 && s.endsWith("/")) s.dropLast(1) else s
        val want = trim(path)
        // `~/x` from the agent: the same file as `/home/<user>/x` on the server.
        fun same(a: String, b: String) = a == b || (b.startsWith("~/") && a.endsWith(b.substring(1)))
        previews.firstOrNull { p -> p.path?.let { same(trim(it), want) } ?: false }?.let { return it }
        previews.firstOrNull { p -> p.path?.let { same(trim(it) + "/index.html", want) } ?: false }?.let { return it }
        val name = base(want)
        if (name.isEmpty()) return null
        return previews.firstOrNull { p ->
            (p.path != null && base(trim(p.path)) == name) ||
                ((p.url.startsWith("/local-browser/") || p.url.startsWith("/preview/")) && runCatching { java.net.URLDecoder.decode(base(trim(p.url)).replace("+", "%2B"), "UTF-8") }.getOrNull() == name) ||
                p.label.trim() == name
        }
    }

    private fun base(s: String) = s.split('/').lastOrNull { it.isNotEmpty() }.orEmpty()
}

/**
 * Elements the person picked in the desktop app's local browser (web/picker.ts `pickBlock`): the block the agent reads after
 * the person's text. The chat shows a short list instead (web/Chat.tsx `PickedList`). A port of `splitPicks`, tested
 * against web/picker.cases.json (PicksTest), like the iPhone.
 */
object Picks {
    const val HEAD = "Elements picked in the local browser (each one's screenshot is the image named):"
    /** The head before the preview was renamed "Local browser": messages sent before still carry it. */
    const val OLD_HEAD = "Elements picked in the preview (each one's screenshot is the image named):"
    private const val ATTACHED = "Attached files (open them with the Read tool):"

    /** One picked element: its screenshot's image number (0: none), its first line, where it is written, selector, page. */
    data class Shown(val n: Int, val what: String, val source: String, val selector: String, val url: String)

    private val HEAD_LINE = Regex("""^- (?:\[image #(\d+)\]|element): (.*)$""")
    private val DETAIL = Regex("""^ {2}(\w+): (.*)$""")
    private val FRAMEWORK = Regex("^(react|vue|svelte|angular)$")
    private val SOURCE = Regex(""" · (?:written )?at (\S+)""")

    /** The message's text without the block, and the elements in it. */
    fun split(text: String): Pair<String, List<Shown>> {
        val found = listOf(HEAD, OLD_HEAD).mapNotNull { h ->
            val i = text.indexOf("\n$h\n")
            val at = if (text.startsWith("$h\n")) 0 else if (i >= 0) i + 1 else -1
            if (at >= 0) at to h else null
        }.minByOrNull { it.first } ?: return text to emptyList()
        val (at, head) = found
        val rest = text.substring(at + head.length + 1)
        val end = rest.indexOf("\n\n$ATTACHED")
        val block = if (end >= 0) rest.substring(0, end) else rest
        val after = if (end >= 0) rest.substring(end) else ""
        data class M(val n: Int, val what: String, var source: String = "", var selector: String = "", var url: String = "")
        val picks = mutableListOf<M>()
        for (line in block.split('\n')) {
            val head = HEAD_LINE.find(line)
            if (head != null) {
                picks += M(head.groupValues[1].toIntOrNull() ?: 0, head.groupValues[2])
                continue
            }
            val last = picks.lastOrNull() ?: continue
            val kv = DETAIL.find(line) ?: continue
            val (key, value) = kv.destructured
            when {
                key == "selector" -> last.selector = value
                key == "page" -> last.url = value.split(" · ").last()
                FRAMEWORK.matches(key) -> last.source = SOURCE.find(value)?.groupValues?.get(1) ?: ""
            }
        }
        val body = (text.substring(0, at).trimEnd('\n') + after).trim()
        return body to picks.map { Shown(it.n, it.what, it.source, it.selector, it.url) }
    }
}
