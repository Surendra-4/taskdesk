import XCTest
@testable import Taskdesk

/// #1413: the agent's newest page waits in the chat until it is opened on this phone, and a tapped server path opens
/// the task's preview of it (Previews.swift `PreviewSeen`, `PreviewTap`). Android runs the same cases (PreviewsTest).
final class PreviewSeenTests: XCTestCase {
    func testUnseenIsTheNewestPageUntilOpened() {
        let a = TaskPreview(url: "/preview/t/a.html", label: "A", at: 200)
        let b = TaskPreview(url: "https://box.example.com/", label: "B", at: 100)
        XCTAssertEqual(PreviewSeen.unseen([a, b], seen: nil, since: 50), a)
        XCTAssertEqual(PreviewSeen.unseen([a, b], seen: 100, since: 50), a)
        XCTAssertNil(PreviewSeen.unseen([a, b], seen: 200, since: 50))
        // Pages from before this app version tracked them count as seen.
        XCTAssertNil(PreviewSeen.unseen([a, b], seen: nil, since: 300))
        XCTAssertNil(PreviewSeen.unseen([], seen: nil, since: 0))
    }

    func testMarkKeepsTheNewest() {
        let task = "test-1413-\(UUID().uuidString)"
        defer { UserDefaults.standard.removeObject(forKey: "previewSeen." + task) }
        XCTAssertNil(PreviewSeen.seen(task))
        PreviewSeen.mark(task, at: 200)
        PreviewSeen.mark(task, at: 100)
        XCTAssertEqual(PreviewSeen.seen(task), 200)
    }

    func testATappedServerPath() {
        let site = TaskPreview(url: "/preview/tok1/index.html", label: "Pricing", at: 300, path: "/home/td-alice/work/site/index.html")
        let folder = TaskPreview(url: "/preview/tok2/", label: "docs", at: 200, path: "/home/td-alice/work/docs")
        let old = TaskPreview(url: "/preview/tok3/My%20Plan.md", label: "My Plan.md", at: 100)
        let web = TaskPreview(url: "https://box.example.com:8443/", label: "App", at: 50)
        let all = [site, folder, old, web]
        XCTAssertEqual(PreviewTap.of("/home/td-alice/work/site/index.html", previews: all), .open(site))
        XCTAssertEqual(PreviewTap.of("file:///home/td-alice/work/site/index.html", previews: all), .open(site))
        XCTAssertEqual(PreviewTap.of("~/work/site/index.html", previews: all), .open(site))
        XCTAssertEqual(PreviewTap.of("/home/td-alice/work/docs/", previews: all), .open(folder))
        XCTAssertEqual(PreviewTap.of("/home/td-alice/work/docs/index.html", previews: all), .open(folder))
        // An older server sent no path: the same file name.
        XCTAssertEqual(PreviewTap.of("/tmp/out/My%20Plan.md", previews: all), .open(old))
        XCTAssertEqual(PreviewTap.of("/preview/tok1/index.html", previews: all), .open(site))
        XCTAssertEqual(PreviewTap.of("/home/td-alice/work/notes.txt", previews: all), .serverFile)
        XCTAssertEqual(PreviewTap.of("file:///etc/hosts", previews: []), .serverFile)
        for u in ["https://example.com/a.html", "mailto:a@example.com", "//cdn.example.com/x", "relative/a.html", "/", "/preview/other/x.html"] {
            XCTAssertEqual(PreviewTap.of(u, previews: all), .other, u)
        }
        XCTAssertEqual(PreviewTap.serverPath("file://localhost/tmp/a%20b.html"), "/tmp/a b.html")
        XCTAssertEqual(PreviewTap.note, "This file is on the server; ask the agent to open it in the local browser.")
    }

    func testTaskListReadsThePath() throws {
        let json = #"{"id":"t","title":"x","cwd":"/tmp","status":"input","busy":false,"updatedAt":1,"previews":[{"url":"/preview/a/index.html","label":"index.html","at":7,"path":"/srv/work/site/index.html"}]}"#
        let t = try JSONDecoder().decode(TaskItem.self, from: Data(json.utf8))
        XCTAssertEqual(t.previews?.first?.path, "/srv/work/site/index.html")
    }
}
