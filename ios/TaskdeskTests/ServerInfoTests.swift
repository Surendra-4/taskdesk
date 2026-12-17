import XCTest
@testable import Taskdesk

/// The Server page's words: every case of web/serverinfo.cases.json, the same cases web/serverinfo.test.ts and the
/// Android app's ServerInfoTest run.
final class ServerInfoTests: XCTestCase {
    struct Facts: Decodable { var installed: Bool?; var state: String?; var pending: Bool?; var auto: Bool? }
    struct Behind: Decodable { var commits: Int?; var stale: Bool? }
    struct Cases: Decodable {
        var update: [Update]
        var behind: [BehindCase]
        var summary: [Summary]
        var appVersion: [AppVersion]
        var serverVersion: [ServerVersion]
        struct AppVersion: Decodable { struct In: Decodable { var version: String?; var build: String? }; var name: String; var `in`: In; var out: String? }
        struct ServerVersion: Decodable { struct In: Decodable { var version: String?; var commit: String? }; var name: String; var `in`: In; var out: String? }
        struct Update: Decodable { var name: String; var `in`: Facts?; var out: ServerInfo.Label? }
        struct BehindCase: Decodable { var name: String; var `in`: Behind?; var out: String? }
        struct Summary: Decodable {
            struct In: Decodable { var offline: Bool?; var update: Facts?; var behind: Behind? }
            var name: String; var `in`: In; var out: String
        }
    }

    private func cases() throws -> Cases {
        let url = try XCTUnwrap(Bundle(for: ServerInfoTests.self).url(forResource: "serverinfo.cases", withExtension: "json"))
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
    }

    private func update(_ f: Facts?) -> ServerUpdate? {
        f.map { ServerUpdate(installed: $0.installed ?? false, auto: $0.auto, state: $0.state, pending: $0.pending) }
    }

    func testUpdateCases() throws {
        for c in try cases().update { XCTAssertEqual(ServerInfo.updateLabel(update(c.in)), c.out, c.name) }
    }

    func testBehindCases() throws {
        for c in try cases().behind { XCTAssertEqual(ServerInfo.behindLabel(c.in?.commits), c.out, c.name) }
    }

    func testSummaryCases() throws {
        for c in try cases().summary {
            let b = c.in.behind.map { VersionInfo.Behind(commits: $0.commits ?? 0, stale: $0.stale) }
            XCTAssertEqual(ServerInfo.summary(offline: c.in.offline ?? false, update: update(c.in.update), behind: b), c.out, c.name)
        }
    }

    func testVersionCases() throws {
        let all = try cases()
        for c in all.appVersion { XCTAssertEqual(ServerInfo.appVersion(c.in.version, build: c.in.build), c.out, c.name) }
        for c in all.serverVersion { XCTAssertEqual(ServerInfo.serverVersion(c.in.version, commit: c.in.commit), c.out, c.name) }
    }

    func testChannelSwitchingRules() {
        XCTAssertEqual(ServerInfo.channelId(nil), "stable")
        XCTAssertEqual(ServerInfo.channelId("stable"), "stable")
        XCTAssertEqual(ServerInfo.channelId("beta"), "beta")
        XCTAssertEqual(ServerInfo.channelId("edge"), "edge")
        XCTAssertEqual(ServerInfo.channelId("trunk"), "edge")
        XCTAssertEqual(ServerInfo.channelName("trunk"), "Edge")

        XCTAssertTrue(ServerInfo.canSwitchChannel(ServerUpdate(installed: true, admin: true)))
        XCTAssertFalse(ServerInfo.canSwitchChannel(ServerUpdate(installed: false, admin: true)))
        XCTAssertFalse(ServerInfo.canSwitchChannel(ServerUpdate(installed: true, admin: false)))
        XCTAssertFalse(ServerInfo.canSwitchChannel(ServerUpdate(installed: true, admin: nil)))
        XCTAssertFalse(ServerInfo.canSwitchChannel(nil))
    }
}
