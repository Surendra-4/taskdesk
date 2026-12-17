import Foundation

/// Where a link opens when the server is on the Taskdesk network (docs/mesh.md, "Pages and links"): the same rule as
/// web/netlinks.ts `routeLink`, which every client runs (`web/netlinks.cases.json`; NetLinksTests runs every case,
/// Android's NetLinksTest too). A phone on the Taskdesk network reaches only the server, through the app's own node: a
/// share link (server/meshshare.ts) or a page of the server itself must open in the app's preview, never in a browser
/// that cannot reach it. Pure, no UI: Previews.swift (`PreviewLink`, `NetOpen`) acts on it.
enum NetLink: Equatable {
    /// A share link (`taskdesk://netshare/<id>`, the older `taskdesk://share/<id>`, `/s/<id>/…` on the server,
    /// `http://<id>.share.<host>/…`); `path` is the page in it (starts with `/`).
    case share(id: String, path: String)
    /// A task's files on the server (`/local-browser/<token>/…` or legacy `/preview/<token>/…`); `path` as on the server.
    case localBrowser(path: String)
    /// Taskdesk network only: a page of the server on another port; the app shares that port first
    /// (`POST /api/mesh/shares`), then opens the share.
    case port(port: Int, path: String)
    /// Taskdesk network only: any other page of the server; only the desktop app or a browser on the server's network
    /// opens it.
    case server(path: String)
    /// Any other link: it opens as before.
    case web
}

/// `mesh`: the phone is paired over the Taskdesk network (then every `*.ts.net` page, an old link in a chat, counts as
/// the server's: it can reach no other). `hosts`: the server's own host names as the phone knows them (no port).
struct NetCtx: Equatable {
    var mesh: Bool
    var hosts: [String]

    static let none = NetCtx(mesh: false, hosts: [])

    /// This phone's pairing (read from the same defaults as `Pairing.load`, without the Keychain): the Taskdesk
    /// network when it has a `mesh` server; its host (on the Taskdesk network the server's name there).
    static var current: NetCtx {
        let d = UserDefaults.standard
        guard let host = d.string(forKey: "host"), !host.isEmpty else { return .none }
        let mesh = d.data(forKey: "mesh").flatMap { try? JSONDecoder().decode(MeshServer.self, from: $0) }
        var hosts = [host]
        if let m = mesh, !m.targetHost.isEmpty, m.targetHost != host { hosts.append(m.targetHost) }
        return NetCtx(mesh: mesh != nil, hosts: hosts)
    }
}

enum NetLinks {
    /// A network-only share link's id: 12 to 32 lowercase hex digits (meshshare.ts `SHARE_ID_RE`).
    static func isShareId(_ s: String) -> Bool {
        (12 ... 32).contains(s.count) && s.allSatisfy { ("0" ... "9").contains($0) || ("a" ... "f").contains($0) }
    }

    /// The canonical share link (server/meshshare.ts `shareDeepLink`): opens in every app.
    static func shareLink(_ id: String) -> String { "taskdesk://netshare/\(id)" }

    /// The page part of a link: path (with a leading `/`), query and fragment.
    private static func pageOf(_ path: String, _ search: String = "", _ hash: String = "") -> String {
        (path.hasPrefix("/") ? path : "/" + path) + search + hash
    }

    /// `/s/<id>` or `/s/<id>/rest` → the share, else nil.
    private static func sharePath(_ path: String, _ search: String, _ hash: String) -> NetLink? {
        guard let m = path.wholeMatch(of: #/\/s\/([^\/]+)(\/.*)?/#), isShareId(String(m.1)) else { return nil }
        return .share(id: String(m.1), path: pageOf(m.2.map(String.init) ?? "/", search, hash))
    }

    static func route(_ raw: String, _ ctx: NetCtx) -> NetLink {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return .web }
        // The app's deep link. `taskdesk://share?id=…` (no id in the path) is the share extension's: not ours.
        if let d = s.wholeMatch(of: #/taskdesk:\/\/(netshare|share)\/([^\/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?/#.ignoresCase()) {
            let id = String(d.2).lowercased()
            guard isShareId(id) else { return .web }
            return .share(id: id, path: pageOf(d.3.map(String.init) ?? "/", d.4.map(String.init) ?? "", d.5.map(String.init) ?? ""))
        }
        // A path on the server (as an agent's tool keeps it).
        if s.hasPrefix("/"), !s.hasPrefix("//") {
            var rest = Substring(s)
            var hash = "", search = ""
            if let i = rest.firstIndex(of: "#") { hash = String(rest[i...]); rest = rest[..<i] }
            if let i = rest.firstIndex(of: "?") { search = String(rest[i...]); rest = rest[..<i] }
            let path = String(rest)
            if let share = sharePath(path, search, hash) { return share }
            if path.hasPrefix("/local-browser/") || path.hasPrefix("/preview/") { return .localBrowser(path: pageOf(path, search, hash)) }
            return .web
        }
        guard let u = URLComponents(string: s), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https",
              var host = u.host?.lowercased(), !host.isEmpty else { return .web }
        if host.hasSuffix(".") { host.removeLast() }
        // As a browser's URL: an empty path is `/`, an empty query or fragment is none.
        let path = u.percentEncodedPath.isEmpty ? "/" : u.percentEncodedPath
        let search = u.percentEncodedQuery.flatMap { $0.isEmpty ? nil : "?" + $0 } ?? ""
        let hash = u.percentEncodedFragment.flatMap { $0.isEmpty ? nil : "#" + $0 } ?? ""
        // A share's own origin: `<id>.share.localhost` (the desktop app's proxy) or `<id>.share.<the server's name>`.
        if let own = host.wholeMatch(of: #/([a-f0-9]{12,32})\.share\.[a-z0-9.\-]+/#) {
            return .share(id: String(own.1), path: pageOf(path, search, hash))
        }
        let known = ctx.hosts.map { h -> String in
            var k = h.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if k.hasSuffix(".") { k.removeLast() }
            if let r = k.range(of: #":\d+$"#, options: .regularExpression) { k.removeSubrange(r) }
            return k
        }.filter { !$0.isEmpty }
        let isServer = known.contains(host) || (ctx.mesh && host.hasSuffix(".ts.net"))
        guard isServer else { return .web }
        if let share = sharePath(path, search, hash) { return share }
        if path.hasPrefix("/local-browser/") || path.hasPrefix("/preview/") { return .localBrowser(path: pageOf(path, search, hash)) }
        guard ctx.mesh else { return .web }
        // A browser leaves out the scheme's own port.
        let port = u.port.flatMap { p -> Int? in (scheme == "https" && p == 443) || (scheme == "http" && p == 80) ? nil : p } ?? 0
        if port != 0, port != 443, port != 80 { return .port(port: port, path: pageOf(path, search, hash)) }
        return .server(path: pageOf(path, search, hash))
    }
}
