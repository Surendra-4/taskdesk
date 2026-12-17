package dev.taskdesk.mobile

import java.net.URI

/**
 * Where a link opens when the server is on the Taskdesk network (docs/mesh.md, "Pages and links"): a port of
 * web/netlinks.ts `routeLink`, one rule for the web, the iPhone and this app. NetLinksTest runs every case of
 * web/netlinks.cases.json: change them together. A phone on the Taskdesk network reaches only the server, through the
 * node's proxy: a share link or a page of the server itself must open in the app's preview, never in a browser that
 * cannot reach it. Pure.
 */
object NetLinks {
    /** A network-only share link's id: 12 to 32 lowercase hex digits (server/meshshare.ts `SHARE_ID_RE`). */
    val SHARE_ID = Regex("^[a-f0-9]{12,32}$")

    /** What a link is (web/netlinks.ts `NetLink`). `path` always starts with `/` (with the query and fragment). */
    sealed interface Link {
        /** A share link (`taskdesk://netshare/<id>`, the older `taskdesk://share/<id>`, `/s/<id>/…`, `http://<id>.share.<host>/…`). */
        data class Share(val id: String, val path: String) : Link
        /** A task's files on the server (`/local-browser/<token>/…` or legacy `/preview/<token>/…`). */
        data class LocalBrowser(val path: String) : Link
        /** Taskdesk network only: a page of the server on another port; the app shares the port first (`POST /api/mesh/shares`). */
        data class Port(val port: Int, val path: String) : Link
        /** Taskdesk network only: any other page of the server; only the desktop app or a browser on the server's network opens it. */
        data class Server(val path: String) : Link
        /** Any other link: it opens as before. */
        data object Web : Link
    }

    /** `mesh`: paired over the Taskdesk network (then every `*.ts.net` page, an old link in a chat, counts as the server's). `hosts`: the server's own host names. */
    data class Ctx(val mesh: Boolean, val hosts: List<String>)

    val NO_CTX = Ctx(false, emptyList())

    /** The context of a pairing: over the Taskdesk network or not, and the server's names the phone knows. */
    fun ctxOf(p: Pairing?): Ctx {
        if (p == null || p.isDemo) return NO_CTX
        val hosts = listOfNotNull(p.host, p.mesh?.target?.substringBeforeLast(':')).filter { it.isNotBlank() }.distinct()
        return Ctx(p.mesh != null, hosts)
    }

    /** What the app says for a page only the desktop app or a browser on the server's network opens (`Link.Server`). */
    const val SERVER_NOTE = "This page is on your Taskdesk server. Open it in the desktop app or in a browser on the server's network."

    /** The canonical share link (server/meshshare.ts `shareDeepLink`): opens in every app. */
    fun shareLink(id: String) = "taskdesk://netshare/$id"

    /** The share link of a page in a share (the page left out when it is the share's root). */
    fun shareLink(id: String, path: String) = shareLink(id) + if (path == "/" || path.isEmpty()) "" else if (path.startsWith("/")) path else "/$path"

    private fun pageOf(path: String, search: String = "", hash: String = "") = (if (path.startsWith("/")) path else "/$path") + search + hash

    private val SHARE_PATH = Regex("^/s/([^/]+)(/.*)?$")
    private val DEEP = Regex("^taskdesk://(netshare|share)/([^/?#]+)(/[^?#]*)?(\\?[^#]*)?(#.*)?$", RegexOption.IGNORE_CASE)
    private val SERVER_PATH = Regex("^([^?#]*)(\\?[^#]*)?(#.*)?$")
    private val OWN_ORIGIN = Regex("^([a-f0-9]{12,32})\\.share\\.[a-z0-9.-]+$")

    /** `/s/<id>` or `/s/<id>/rest` → the share, else null. */
    private fun sharePathOf(path: String, search: String, hash: String): Link? {
        val m = SHARE_PATH.find(path) ?: return null
        val id = m.groupValues[1]
        if (!SHARE_ID.matches(id)) return null
        return Link.Share(id, pageOf(m.groupValues[2].ifEmpty { "/" }, search, hash))
    }

    fun routeLink(raw: String?, ctx: Ctx): Link {
        val s = raw.orEmpty().trim()
        if (s.isEmpty()) return Link.Web
        // The app's deep link. `taskdesk://share?id=…` (no id in the path) is the iPhone share extension's: not ours.
        DEEP.find(s)?.let { d ->
            val id = d.groupValues[2].lowercase()
            return if (SHARE_ID.matches(id)) Link.Share(id, pageOf(d.groupValues[3].ifEmpty { "/" }, d.groupValues[4], d.groupValues[5])) else Link.Web
        }
        // A path on the server (as an agent's tool keeps it).
        if (s.startsWith("/") && !s.startsWith("//")) {
            val m = SERVER_PATH.find(s)
            val path = m?.groupValues?.get(1) ?: s
            val search = m?.groupValues?.get(2).orEmpty()
            val hash = m?.groupValues?.get(3).orEmpty()
            sharePathOf(path, search, hash)?.let { return it }
            if (path.startsWith("/local-browser/") || path.startsWith("/preview/")) return Link.LocalBrowser(pageOf(path, search, hash))
            return Link.Web
        }
        val u = runCatching { URI(s) }.getOrNull() ?: return Link.Web
        val scheme = u.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return Link.Web
        val host = (u.host ?: return Link.Web).lowercase().removeSuffix(".")
        val path = u.rawPath.orEmpty().ifEmpty { "/" }
        val search = u.rawQuery?.let { "?$it" }.orEmpty()
        val hash = u.rawFragment?.let { "#$it" }.orEmpty()
        // A share's own origin: `<id>.share.localhost` (the desktop app's proxy) or `<id>.share.<the server's mesh name>`.
        OWN_ORIGIN.find(host)?.let { return Link.Share(it.groupValues[1], pageOf(path, search, hash)) }
        val known = ctx.hosts.map { it.trim().lowercase().removeSuffix(".").replace(Regex(":\\d+$"), "") }.filter { it.isNotEmpty() }
        val isServer = host in known || (ctx.mesh && host.endsWith(".ts.net"))
        if (!isServer) return Link.Web
        sharePathOf(path, search, hash)?.let { return it }
        if (path.startsWith("/local-browser/") || path.startsWith("/preview/")) return Link.LocalBrowser(pageOf(path, search, hash))
        if (!ctx.mesh) return Link.Web
        val port = if (u.port > 0) u.port else 0
        if (port != 0 && port != 443 && port != 80) return Link.Port(port, pageOf(path, search, hash))
        return Link.Server(pageOf(path, search, hash))
    }
}
