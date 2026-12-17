import Foundation
import Security

/// One saved server of this phone (Settings › Environments › Connection › Your servers, the quick switch in the task list). `id` is the phone's
/// own key of it: "net:<control host>" for one on the Taskdesk network, `serverKey("phone://host:port")` for the demo
/// (and an older build's pairing straight to a host, which no longer loads: `Pairing.isOld`). `host` is the network's
/// control host: what the switcher shows when there is no name. The token and the Taskdesk network's join key live
/// in the Keychain under the same id (`Pairing.writeToken`, `MeshNet.saveKey`).
struct SavedServer: Codable, Equatable, Identifiable {
    var id: String
    var name: String
    var host: String
    var port: Int = 5272
    var mesh: MeshServer? = nil
}

/// The saved servers: one list in the order they were added, one current entry. The rules (`key`, `upsert`, `remove`,
/// `labels`) are web/servers.ts's, with the same cases (web/servers.cases.json, ServersTests); the desktop app and
/// Android run them too. Kept in UserDefaults ("servers", "currentServer"); the current one is also written to the
/// older keys "host", "port" and "mesh", which NetLinks and MeshNet read.
enum Servers {
    static let listKey = "servers"
    static let currentKey = "currentServer"

    // MARK: Rules (web/servers.ts)

    private static let defaultPort = ["https:": "443", "http:": "80"]

    /// A server's key from its address: lowercase, no path, no default port; an address without a scheme is https.
    static func key(_ address: String) -> String {
        var s = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*://"#, options: .regularExpression) == nil { s = "https://" + s }
        guard let m = s.firstMatch(of: #/^([a-zA-Z][a-zA-Z0-9+.\-]*:)\/\/([^\/?#]*)/#) else { return s.lowercased() }
        let scheme = String(m.1).lowercased()
        var host = String(m.2).lowercased()
        if let p = host.firstMatch(of: #/:(\d+)$/#), defaultPort[scheme] == String(p.1) {
            host = String(host.dropLast(p.1.count + 1))
        }
        return "\(scheme)//\(host)"
    }

    /// Adds a server at the end, or updates a known one in its place (an empty name keeps the old name).
    static func upsert(_ list: [SavedServer], _ add: SavedServer) -> [SavedServer] {
        guard let i = list.firstIndex(where: { $0.id == add.id }) else { return list + [add] }
        var next = list
        var s = add
        if s.name.isEmpty { s.name = list[i].name }
        next[i] = s
        return next
    }

    /// Removes a server; when it was the current one, the next becomes current (or the one before, or none).
    static func remove(_ ids: [String], current: String?, id: String) -> (list: [String], current: String?) {
        guard let i = ids.firstIndex(of: id) else { return (ids, current) }
        var next = ids
        next.remove(at: i)
        if current != id { return (next, current) }
        let pick: String? = i < next.count ? next[i] : i > 0 ? next[i - 1] : nil
        return (next, pick)
    }

    /// What the switcher shows: the name, the host when there is none, and the host after a name two servers share.
    static func labels(_ list: [SavedServer]) -> [String] {
        var count: [String: Int] = [:]
        for s in list where !s.name.isEmpty { count[s.name, default: 0] += 1 }
        return list.map { s in s.name.isEmpty ? s.host : (count[s.name] ?? 0) > 1 ? "\(s.name) (\(s.host))" : s.name }
    }

    // MARK: Storage

    static var all: [SavedServer] {
        UserDefaults.standard.data(forKey: listKey).flatMap { try? JSONDecoder().decode([SavedServer].self, from: $0) } ?? []
    }

    static var currentId: String? { UserDefaults.standard.string(forKey: currentKey) }

    static var current: SavedServer? {
        guard let id = currentId else { return nil }
        return all.first { $0.id == id }
    }

    static func save(_ list: [SavedServer]) {
        if let data = try? JSONEncoder().encode(list) { UserDefaults.standard.set(data, forKey: listKey) }
        PushBadges.setKnown(list.map(\.id))  // the notification extension drops pushes of other servers
    }

    /// Makes `id` the current server (nil: none) and writes it to the older keys the rest of the app reads.
    static func setCurrent(_ id: String?) {
        let d = UserDefaults.standard
        guard let id, let s = all.first(where: { $0.id == id }) else {
            d.removeObject(forKey: currentKey)
            d.removeObject(forKey: "host")
            d.removeObject(forKey: "port")
            d.removeObject(forKey: "mesh")
            return
        }
        d.set(id, forKey: currentKey)
        d.set(s.mesh?.targetHost ?? s.host, forKey: "host")
        d.set(s.mesh?.targetPort ?? s.port, forKey: "port")
        if let m = s.mesh, let data = try? JSONEncoder().encode(m) { d.set(data, forKey: "mesh") } else { d.removeObject(forKey: "mesh") }
    }

    /// Takes the server out of the list with its token and join key, and moves "current" by `remove`'s rule.
    /// Returns the new current id (nil: none left, or none was current).
    @discardableResult
    static func drop(_ id: String) -> String? {
        let list = all
        let r = remove(list.map(\.id), current: currentId, id: id)
        save(list.filter { $0.id != id })
        Pairing.deleteToken(account: id)
        setCurrent(r.current)
        return r.current
    }

    /// Once: the single pairing of older builds ("host", "port", "mesh" and one Keychain item without an account)
    /// becomes the first saved server, its token and join key moved to the account = its id, so nobody has to pair again.
    static func migrate() {
        let d = UserDefaults.standard
        guard d.object(forKey: listKey) == nil else { return }
        guard let host = d.string(forKey: "host"), !host.isEmpty else { save([]); return }
        let port = d.integer(forKey: "port") == 0 ? 5272 : d.integer(forKey: "port")
        let mesh = d.data(forKey: "mesh").flatMap { try? JSONDecoder().decode(MeshServer.self, from: $0) }
        let p = Pairing(host: host, port: port, token: "", mesh: mesh)
        Pairing.adoptLegacyToken(account: p.id)
        // The token cannot be read now (the Keychain before the first unlock): everything stays as it is and the next
        // start tries again, so nobody has to pair again.
        guard Pairing.readToken(account: p.id) != nil else { return }
        if let mesh { MeshNet.adoptLegacyKey(for: mesh) }
        save([p.entry(name: "")])
        d.set(p.id, forKey: currentKey)
    }
}

extension MeshServer {
    /// The phone's key of a server on the Taskdesk network (web/servers.cases.json: "net:<control host>").
    var serverId: String { "net:\(controlHost)" }
}

extension Pairing {
    /// This pairing's key in the saved list.
    var id: String {
        if let mesh { return mesh.serverId }
        return Servers.key("phone://\(host):\(port)")
    }

    /// Its entry for the list. `host`: the network's control host (its address there is in `mesh`), or the demo's.
    func entry(name: String) -> SavedServer {
        SavedServer(id: id, name: isDemo ? "Demo" : name, host: mesh?.controlHost ?? host, port: port, mesh: mesh)
    }
}
