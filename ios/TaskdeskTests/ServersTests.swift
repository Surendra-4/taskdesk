import XCTest
@testable import Taskdesk

/// The saved servers (Servers.swift): every case of web/servers.cases.json, the same cases web/servers.test.ts and the
/// Android app's ServersTest run.
final class ServersTests: XCTestCase {
    struct Entry: Decodable, Equatable { var id: String; var name: String; var host: String }
    struct Cases: Decodable {
        struct Key: Decodable { var name: String; var `in`: String; var out: String }
        struct Upsert: Decodable { var name: String; var list: [Entry]; var add: Entry; var out: [Entry] }
        struct Remove: Decodable {
            struct Out: Decodable { var list: [String]; var current: String? }
            var name: String; var list: [String]; var current: String?; var remove: String; var out: Out
        }
        struct Labels: Decodable { var name: String; var list: [Entry]; var out: [String] }
        var key: [Key]
        var upsert: [Upsert]
        var remove: [Remove]
        var labels: [Labels]
    }

    private func cases() throws -> Cases {
        let url = try XCTUnwrap(Bundle(for: ServersTests.self).url(forResource: "servers.cases", withExtension: "json"))
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
    }

    private func saved(_ e: Entry) -> SavedServer { SavedServer(id: e.id, name: e.name, host: e.host) }
    private func entry(_ s: SavedServer) -> Entry { Entry(id: s.id, name: s.name, host: s.host) }

    func testKeyCases() throws {
        for c in try cases().key { XCTAssertEqual(Servers.key(c.in), c.out, c.name) }
    }

    func testUpsertCases() throws {
        for c in try cases().upsert {
            XCTAssertEqual(Servers.upsert(c.list.map(saved), saved(c.add)).map(entry), c.out, c.name)
        }
    }

    func testRemoveCases() throws {
        for c in try cases().remove {
            let r = Servers.remove(c.list, current: c.current, id: c.remove)
            XCTAssertEqual(r.list, c.out.list, c.name)
            XCTAssertEqual(r.current, c.out.current, c.name)
        }
    }

    func testLabelCases() throws {
        for c in try cases().labels { XCTAssertEqual(Servers.labels(c.list.map(saved)), c.out, c.name) }
    }

    /// The phone's ids: one on the Taskdesk network by its control host, the demo (and a pairing straight to a host)
    /// by its address. A saved pairing straight to a host of an older build no longer loads (`Pairing.isOld`).
    func testPairingIds() {
        XCTAssertEqual(Pairing(host: "Host.Example.com", port: 5271, token: "").id, "phone://host.example.com:5271")
        XCTAssertTrue(Pairing(host: "100.64.0.1", port: 5272, token: "").isOld)
        XCTAssertFalse(Demo.pairing.isOld)
        let m = MeshServer(control: "https://net.example.com", target: "taskdesk:5272")
        XCTAssertEqual(Pairing(host: m.targetHost, port: m.targetPort, token: "", mesh: m).id, "net:net.example.com")
        XCTAssertEqual(Pairing(host: m.targetHost, port: m.targetPort, token: "", mesh: m).entry(name: "").host, "net.example.com")
    }

    /// A server's sid8 and a task's notification group: server/pushsid.cases.json, the same as server/push.ts.
    func testPushSidCases() throws {
        struct C: Decodable { var sid: String; var sid8: String; var group: String }
        struct All: Decodable { var cases: [C]; var none: String }
        let url = try XCTUnwrap(Bundle(for: ServersTests.self).url(forResource: "pushsid.cases", withExtension: "json"))
        let all = try JSONDecoder().decode(All.self, from: Data(contentsOf: url))
        XCTAssertFalse(all.cases.isEmpty)
        for c in all.cases {
            XCTAssertEqual(PushBadges.sid8(c.sid), c.sid8, c.sid)
            XCTAssertEqual(PushBadges.thread(sid: c.sid, taskId: "t-123"), c.group, c.sid)
        }
        XCTAssertEqual(PushBadges.thread(sid: nil, taskId: "t-123"), all.none)
        XCTAssertEqual(PushBadges.thread(sid: "", taskId: "t-123"), all.none)
    }
}
