import XCTest
@testable import Taskdesk

/// Elements picked in the local browser (or, in older messages, the preview), read back from a message: every case of web/picker.cases.json, the same cases
/// web/picker.test.ts runs against splitPicks (web/picker.ts).
final class PicksTests: XCTestCase {
    struct Cases: Decodable { var cases: [Case] }
    struct Case: Decodable { var name: String; var text: String; var body: String; var picks: [PickedBlock.Shown] }

    func testSharedCases() throws {
        let url = try XCTUnwrap(Bundle(for: PicksTests.self).url(forResource: "picker.cases", withExtension: "json"))
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url)).cases
        XCTAssertGreaterThanOrEqual(cases.count, 5)
        for c in cases {
            let got = PickedBlock.split(c.text)
            XCTAssertEqual(got.body, c.body, c.name)
            XCTAssertEqual(got.picks, c.picks, c.name)
        }
    }

    func testHeadMatchesTheWeb() {
        XCTAssertEqual(PickedBlock.head, "Elements picked in the local browser (each one's screenshot is the image named):")
    }
}

/// Where a preview loads from the phone, and what its row says (Previews.swift).
final class PreviewLinkTests: XCTestCase {
    func testTaskdeskFilesLoadThroughTheAppsConnection() {
        // The web view asks PreviewScheme, which goes through the API (the Taskdesk network's node).
        XCTAssertEqual(PreviewLink.resolve("/preview/abcdefghijklmnopqrstuv/index.html", paired: true),
                       .web(URL(string: "taskdesk-preview://task/preview/abcdefghijklmnopqrstuv/index.html")!))
        XCTAssertEqual(PreviewLink.resolve("/preview/abcdefghijklmnopqrstuv/", paired: false), .note(PreviewLink.unknown))
    }

    func testWebPagesLoadAsTheyAre() {
        let u = "https://box.example.com:8443/versions.html"
        XCTAssertEqual(PreviewLink.resolve(u, paired: true), .web(URL(string: u)!))
        XCTAssertEqual(PreviewLink.resolve("https://claude.ai/public/artifacts/x", paired: true), .web(URL(string: "https://claude.ai/public/artifacts/x")!))
    }

    func testThePersonsComputerIsANote() {
        for u in ["http://localhost:5173/", "http://127.0.0.1:3000/x", "http://[::1]:8080/", "http://app.localhost/", "http://0.0.0.0:4000"] {
            XCTAssertEqual(PreviewLink.resolve(u, paired: true), .note(PreviewLink.onComputer), u)
        }
        XCTAssertEqual(PreviewLink.resolve("file:///tmp/x.html", paired: true), .note(PreviewLink.unknown))
        XCTAssertEqual(PreviewLink.resolve("not a url", paired: true), .note(PreviewLink.unknown))
    }

    func testSchemeMapsBackToTheServerPath() {
        let u = PreviewScheme.url("/preview/abcdefghijklmnopqrstuv/docs/My%20Plan.md?raw=1")!
        XCTAssertEqual(PreviewScheme.serverPath(u), "/preview/abcdefghijklmnopqrstuv/docs/My%20Plan.md?raw=1")
        // A relative link of the page resolves inside the same scheme and folder.
        let pic = URL(string: "img/a.png", relativeTo: u)!.absoluteURL
        XCTAssertEqual(PreviewScheme.serverPath(pic), "/preview/abcdefghijklmnopqrstuv/docs/img/a.png")
        // Nothing but /preview/ of this scheme reaches the server.
        XCTAssertNil(PreviewScheme.serverPath(URL(string: "taskdesk-preview://task/api/tasks")!))
        XCTAssertNil(PreviewScheme.serverPath(URL(string: "taskdesk-preview://other/preview/x/a.html")!))
        XCTAssertNil(PreviewScheme.serverPath(URL(string: "https://task/preview/x/a.html")!))
        XCTAssertNil(PreviewScheme.url("/api/tasks"))
    }

    func testAFoldersRedirectBecomesAPageThatGoesOn() {
        let from = PreviewScheme.url("/preview/abcdefghijklmnopqrstuv/site")!
        let page = String(data: PreviewScheme.redirectPage(to: "/preview/abcdefghijklmnopqrstuv/site/", from: from)!, encoding: .utf8)!
        XCTAssertTrue(page.contains("url=taskdesk-preview://task/preview/abcdefghijklmnopqrstuv/site/"), page)
        // Never a redirect out of the scheme.
        XCTAssertNil(PreviewScheme.redirectPage(to: "https://evil.example/", from: from))
    }

    func testRowText() {
        XCTAssertEqual(PreviewLink.name(url: "https://x.example/a", label: " Pricing v2 "), "Pricing v2")
        XCTAssertEqual(PreviewLink.name(url: "https://box.example.com:8443/versions.html", label: ""), "box:8443/versions.html")
        XCTAssertEqual(PreviewLink.detail("/preview/abcdefghijklmnopqrstuv/docs/My%20Plan.md"), "docs/My Plan.md")
        XCTAssertEqual(PreviewLink.detail("/preview/abcdefghijklmnopqrstuv/"), "Files of this chat")
        let now = 1_800_000_000_000.0
        XCTAssertEqual(PreviewLink.ago(now - 10_000, now: now), "now")
        XCTAssertEqual(PreviewLink.ago(now - 5 * 60_000, now: now), "5 min")
        XCTAssertEqual(PreviewLink.ago(now - 2 * 3_600_000, now: now), "2 h")
        XCTAssertEqual(PreviewLink.ago(now - 3 * 86_400_000, now: now), "3 d")
    }

    func testTaskListReadsPreviews() throws {
        let json = #"{"id":"t","title":"x","cwd":"/tmp","status":"input","busy":false,"updatedAt":1,"previews":[{"url":"/preview/abcdefghijklmnopqrstuv/","label":"Plan","at":5},{"url":"https://x.example/"}]}"#
        let t = try JSONDecoder().decode(TaskItem.self, from: Data(json.utf8))
        XCTAssertEqual(t.previews?.count, 2)
        XCTAssertEqual(t.previews?[1].label, "")
    }
}
