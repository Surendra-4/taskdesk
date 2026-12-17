import Foundation

/// Settings › Environments (DevicesView): the pure rules, a port of the web's `envmap.ts` (Android: `EnvMap.kt`); cases:
/// web/envmap.cases.json (EnvMapTests, the same cases web/envmap.test.ts and Android's EnvMapTest run). One list of every
/// machine you have: the server, your computers and phones on the Taskdesk network, and the machines agents reach over
/// SSH. The map centres the Taskdesk service host inside the network area. An SSH environment sits outside it with an
/// "SSH" line. The list under the map groups the same devices. The phone renders the narrow layout. The shared cases
/// also check the wide layout.

/// A server this phone keeps in its list (Servers.swift, the web's ServerSwitch): only what the page needs.
struct EnvServer: Decodable, Equatable {
    var id: String
    var name: String
    var host: String
    var current: Bool
}

/// What the page is built from (the web's `EnvInput`).
struct EnvInput: Decodable {
    struct Client: Decodable, Equatable {
        /// "computer" or "phone"
        var kind: String
        var name: String
    }
    var places: [PlaceItem]
    var devices: [MeshDevice]
    var servers: [EnvServer]
    /// What the place "mac" (the service this app talks to) is to you: "me" (Taskdesk on this computer, never on the
    /// phone), "server" or "computer" (a computer the phone is paired with).
    var hub: String
    /// The hub's name when there is no place for it yet.
    var hubName: String
    /// This device when the network does not name it.
    var client: Client
}

/// One machine of the page (the web's `EnvDevice`, field by field; `zone` is the web's `where`).
struct EnvDevice: Decodable, Equatable, Identifiable {
    enum Kind: String, Decodable { case server, computer, phone, ssh }
    /// Working: tasks run there. Online: reachable, idle. Offline: not reachable. Unknown: a saved server this device
    /// does not show (nobody asked it), so no state badge.
    enum State: String, Decodable { case working, online, offline, unknown }
    /// Inside the Taskdesk network's area, outside it with an SSH line, or only in the list (another saved server).
    enum Zone: String, Decodable { case net, ssh, list }

    var id: String
    var kind: Kind
    var name: String
    var state: State = .online
    var tasks: Int = 0
    /// the device you use Taskdesk on
    var me: Bool = false
    /// its name on the network when that is not already its name; the map's This device card shows `netName ?? name`
    var netName: String? = nil
    /// new tasks run here
    var isDefault: Bool = false
    var zone: Zone = .net
    /// the place (GET /api/places) it is, the device of the network, the saved server
    var place: String? = nil
    var device: String? = nil
    var server: String? = nil
    /// the place is the person's own computer (it runs tasks, never the default)
    var linked: Bool = false
    var ssh: String? = nil
    var host: String? = nil
    var lastSeen: String? = nil
    /// Free memory there in MB (a place that answered), for the row's number column.
    var memMb: Double? = nil
    /// Why a place cannot be reached: the red line under its name.
    var error: String? = nil

    init(id: String, kind: Kind, name: String) {
        self.id = id
        self.kind = kind
        self.name = name
    }

    private enum CodingKeys: String, CodingKey {
        case id, kind, name, state, tasks, me, netName, isDefault, zone = "where", place, device, server, linked, ssh, host, lastSeen
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(Kind.self, forKey: .kind)
        name = try c.decode(String.self, forKey: .name)
        state = try c.decode(State.self, forKey: .state)
        tasks = try c.decode(Int.self, forKey: .tasks)
        me = try c.decode(Bool.self, forKey: .me)
        netName = try c.decodeIfPresent(String.self, forKey: .netName)
        isDefault = try c.decode(Bool.self, forKey: .isDefault)
        zone = try c.decode(Zone.self, forKey: .zone)
        place = try c.decodeIfPresent(String.self, forKey: .place)
        device = try c.decodeIfPresent(String.self, forKey: .device)
        server = try c.decodeIfPresent(String.self, forKey: .server)
        linked = try c.decode(Bool.self, forKey: .linked)
        ssh = try c.decodeIfPresent(String.self, forKey: .ssh)
        host = try c.decodeIfPresent(String.self, forKey: .host)
        lastSeen = try c.decodeIfPresent(String.self, forKey: .lastSeen)
    }
}

enum EnvMap {
    enum Action: String { case use, switchTo = "switch", remove }
    /// What Remove does: the device leaves the network, the SSH machine goes, or this phone forgets the saved server.
    enum RemoveTarget: String { case device, place, server }

    struct Pt: Equatable { var x: Double; var y: Double }
    struct Area: Equatable { var x: Double; var y: Double; var w: Double; var h: Double; var r: Double }
    struct Line: Equatable { var id: String; var x1: Double; var y1: Double; var x2: Double; var y2: Double; var state: EnvDevice.State }
    struct Pill: Equatable { var id: String; var x: Double; var y: Double }
    struct Layout: Equatable {
        var w: Double
        var h: Double
        var area: Area
        var label: Pt
        var cardW: Double
        var cardH: Double
        /// each device's card centre
        var nodes: [String: Pt]
        var lines: [Line]
        /// "SSH" on each line that leaves the area
        var pills: [Pill]
    }
    /// How the map sits in its view: scale, then offset.
    struct Viewport: Equatable { var s: Double; var x: Double; var y: Double }

    static let cardH: Double = 56
    static let groups: [EnvDevice.Kind] = [.server, .computer, .phone, .ssh]
    private static let auto = "auto"
    private static let hubId = "mac"

    /// A text that is there (the web's truthy string).
    private static func set(_ s: String?) -> Bool { !(s ?? "").isEmpty }
    private static func placeState(_ p: PlaceItem) -> EnvDevice.State {
        p.status?.ok == false ? .offline : (p.tasks ?? 0) > 0 ? .working : .online
    }
    private static func placeMem(_ p: PlaceItem?) -> Double? { p?.status?.ok == false ? nil : p?.status?.memAvailableMb }
    private static func placeError(_ p: PlaceItem?) -> String? { p?.status?.ok == false ? (p?.status?.error ?? "") : nil }

    /// Every machine once, in the list's order: servers, computers, phones, SSH environments; this device first in its group.
    static func envDevices(_ input: EnvInput) -> [EnvDevice] {
        let places = input.places.filter { $0.id != auto }
        let hubPlace = places.first { $0.id == hubId }
        let own = places.filter { $0.id != hubId && ($0.mac == true || set($0.ssh)) }
        let others = places.filter { $0.id != hubId && $0.mac != true && !set($0.ssh) }
        var out: [EnvDevice] = []
        let current = input.servers.first { $0.current }

        // The service this app talks to: a server, this computer itself, or the computer the phone is paired with.
        var hub = EnvDevice(id: "place:\(hubId)", kind: input.hub == "server" ? .server : .computer, name: hubPlace?.name ?? input.hubName)
        hub.place = hubId
        hub.isDefault = hubPlace?.default ?? false
        hub.state = hubPlace.map(placeState) ?? .online
        hub.tasks = hubPlace?.tasks ?? 0
        hub.memMb = placeMem(hubPlace)
        hub.error = placeError(hubPlace)
        hub.me = input.hub == "me"
        if input.hub == "server", let current {
            hub.server = current.id
            hub.host = !current.host.isEmpty && current.host != hub.name ? current.host : nil
        }
        out.append(hub)
        for p in others {
            var d = EnvDevice(id: "place:\(p.id)", kind: .server, name: p.name)
            d.place = p.id
            d.isDefault = p.default
            d.state = placeState(p)
            d.tasks = p.tasks ?? 0
            d.memMb = placeMem(p)
            d.error = placeError(p)
            out.append(d)
        }

        // The person's devices on the Taskdesk network; one that is their computer running tasks is that place, once.
        var used = Set<String>()
        for m in input.devices {
            let p = set(m.place) ? own.first(where: { $0.id == m.place }) : nil
            if let p { used.insert(p.id) }
            let kind: EnvDevice.Kind = m.kind == "phone" ? .phone : m.kind == "server" ? .server : .computer
            var d = EnvDevice(id: "device:\(m.id)", kind: kind, name: p?.name ?? m.name)
            d.device = m.id
            d.me = m.isSelf == true && !hub.me
            d.netName = !m.name.isEmpty && m.name != d.name ? m.name : nil
            d.lastSeen = m.online ? nil : m.lastSeen
            if let p {
                d.place = p.id
                d.linked = p.mac == true
                d.isDefault = p.default
                d.tasks = p.tasks ?? 0
                d.memMb = placeMem(p)
                d.error = placeError(p)
            }
            d.state = !m.online ? .offline : (p.map { ($0.tasks ?? 0) > 0 } ?? false) ? .working : .online
            out.append(d)
        }
        // Computers and SSH machines that run tasks and are no device of the network.
        for p in own where !used.contains(p.id) {
            let ssh = set(p.ssh)
            var d = EnvDevice(id: "place:\(p.id)", kind: ssh ? .ssh : .computer, name: p.name)
            d.place = p.id
            d.linked = p.mac == true
            d.isDefault = p.default
            d.state = placeState(p)
            d.tasks = p.tasks ?? 0
            d.memMb = placeMem(p)
            d.error = placeError(p)
            d.ssh = p.ssh
            d.zone = ssh ? .ssh : .net
            out.append(d)
        }
        // This device, when the network did not name it: a phone without the network, an older server.
        if !out.contains(where: { $0.me }) {
            var me = EnvDevice(id: "this", kind: input.client.kind == "phone" ? .phone : .computer, name: input.client.name)
            me.me = true
            out.append(me)
        }
        // The other servers this phone keeps: only in the list (they are not in this network); switch to one or forget it.
        for s in input.servers where !s.current {
            var d = EnvDevice(id: "server:\(s.id)", kind: .server, name: s.name)
            d.server = s.id
            d.state = .unknown
            d.zone = .list
            d.host = !s.host.isEmpty && s.host != s.name ? s.host : nil
            out.append(d)
        }
        func rank(_ d: EnvDevice) -> Int { (groups.firstIndex(of: d.kind) ?? 0) * 2 + (d.me ? 0 : 1) }
        return out.enumerated()
            .sorted { a, b in rank(a.element) != rank(b.element) ? rank(a.element) < rank(b.element) : a.offset < b.offset }
            .map(\.element)
    }

    /// What a device's strip and ⋯ menu offer. Phones only Remove; this device never Remove; Use for new tasks only for a
    /// place an admin may pick (never the person's own linked computer); Switch to another saved server.
    static func actionsFor(_ d: EnvDevice, admin: Bool, canForget: (String) -> Bool) -> [Action] {
        var a: [Action] = []
        if d.kind != .phone, d.place != nil, !d.linked, admin { a.append(.use) }
        if d.kind == .server, d.server != nil, d.zone == .list { a.append(.switchTo) }
        if !d.me, removeTarget(d, admin: admin, canForget: canForget) != nil { a.append(.remove) }
        return a
    }

    /// What Remove does: the device leaves the network, the SSH machine goes (an admin's, while no task runs there), or
    /// this phone forgets the saved server. nil: nothing to remove.
    static func removeTarget(_ d: EnvDevice, admin: Bool, canForget: (String) -> Bool) -> RemoveTarget? {
        if d.me { return nil }
        if d.device != nil { return .device }
        if d.kind == .ssh, d.place != nil, admin, d.tasks == 0 { return .place }
        if let s = d.server, canForget(s) { return .server }
        return nil
    }

    // MARK: The map

    /// The Taskdesk service host sits at the centre, with network devices in columns on either side.
    /// SSH environments sit outside the network area, on the right when wide and below when narrow.
    static func layoutMap(_ devices: [EnvDevice], wide: Bool) -> Layout {
        let hub = devices.first { $0.place == hubId }
        let inNet = devices.filter { $0.zone == .net && $0.id != hub?.id }
        let seq = ([.server, .computer, .phone] as [EnvDevice.Kind]).flatMap { k in inNet.filter { $0.kind == k } }
        let half = (seq.count + 1) / 2
        let left = Array(seq.prefix(half))
        let right = Array(seq.dropFirst(half))
        let ssh = devices.filter { $0.zone == .ssh }
        let rows = max(1, left.count, right.count)
        var nodes: [String: Pt] = [:]
        var lines: [Line] = []
        var pills: [Pill] = []
        func line(_ d: EnvDevice, _ c: Pt) {
            guard let p = nodes[d.id] else { return }
            lines.append(Line(id: d.id, x1: c.x, y1: c.y, x2: p.x, y2: p.y, state: d.state))
        }
        if wide {
            let spacing: Double = rows == 2 ? 180 : 90
            let span = Double(rows - 1) * spacing
            let areaH = max(144, span + 168, Double(ssh.count - 1) * 76 + cardH + 24)
            let c = Pt(x: 316, y: 16 + areaH / 2)
            func columnY(_ index: Int, _ count: Int) -> Double {
                c.y + (Double(index) - Double(count - 1) / 2) * spacing
            }
            // Three rows or more put a card level with the host: the columns move out to keep a gap.
            let (lx, rx): (Double, Double) = rows > 2 ? (110, 522) : (130, 502)
            for (i, d) in left.enumerated() { nodes[d.id] = Pt(x: lx, y: columnY(i, left.count)) }
            for (i, d) in right.enumerated() { nodes[d.id] = Pt(x: rx, y: columnY(i, right.count)) }
            let sTop = c.y - (Double(ssh.count - 1) * 76) / 2
            for (i, d) in ssh.enumerated() { nodes[d.id] = Pt(x: 770, y: sTop + Double(i) * 76) }
            if let hub { nodes[hub.id] = c }
            for d in seq { line(d, c) }
            for d in ssh {
                guard let p = nodes[d.id] else { continue }
                func yAt(_ x: Double) -> Double { c.y + ((p.y - c.y) * (x - c.x)) / (p.x - c.x) }
                line(d, Pt(x: 616, y: yAt(616)))
                pills.append(Pill(id: d.id, x: 649, y: yAt(649)))
            }
            return Layout(w: ssh.isEmpty ? 632 : 880, h: areaH + 32, area: Area(x: 16, y: 16, w: 600, h: areaH, r: 36), label: Pt(x: 36, y: 28), cardW: 176, cardH: cardH, nodes: nodes, lines: lines, pills: pills)
        }
        let topRows = (rows + 1) / 2
        func rowY(_ i: Int) -> Double {
            i < topRows ? 69 + Double(i) * 76 : 222 + Double(topRows - 1) * 76 + Double(i - topRows) * 76
        }
        let c = Pt(x: 190, y: 148 + Double(topRows - 1) * 76)
        for (i, d) in left.enumerated() { nodes[d.id] = Pt(x: 96, y: rowY(i)) }
        for (i, d) in right.enumerated() { nodes[d.id] = Pt(x: 284, y: rowY(i)) }
        let areaBottom = max(c.y, rowY(rows - 1)) + cardH / 2 + 8
        for (i, d) in ssh.enumerated() { nodes[d.id] = Pt(x: 190, y: areaBottom + 67 + Double(i) * 76) }
        if let hub { nodes[hub.id] = c }
        for d in seq + ssh { line(d, c) }
        if let first = ssh.first {
            pills.append(Pill(id: first.id, x: c.x, y: areaBottom + 16))
        }
        let h = ssh.last.flatMap { nodes[$0.id] }.map { $0.y + 41 } ?? areaBottom + 8
        return Layout(w: 380, h: h, area: Area(x: 8, y: 8, w: 364, h: areaBottom - 8, r: 22), label: Pt(x: 23, y: 19), cardW: 158, cardH: cardH, nodes: nodes, lines: lines, pills: pills)
    }

    /// The map fits the width in the page, or the whole viewport in full size.
    static func fitView(view: (w: Double, h: Double), world: (w: Double, h: Double), full: Bool = false) -> (v: Viewport, h: Double) {
        if world.w == 0 || world.h == 0 || view.w == 0 { return (Viewport(s: 1, x: 0, y: 0), world.h) }
        if full {
            let s = min((view.w - 32) / world.w, (view.h - 32) / world.h, 1.6)
            return (Viewport(s: s, x: (view.w - world.w * s) / 2, y: (view.h - world.h * s) / 2), view.h)
        }
        let s = min(1, view.w / world.w)
        let h = (world.h * s).rounded(.up)
        return (Viewport(s: s, x: (view.w - world.w * s) / 2, y: (h - world.h * s) / 2), h)
    }

    /// Zoom by a step around a point of the view, kept between 0.35 and 3.
    static func zoomAt(_ v: Viewport, factor: Double, at: Pt) -> Viewport {
        let s = min(3, max(0.35, v.s * factor))
        let k = s / v.s
        return Viewport(s: s, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k)
    }
}
