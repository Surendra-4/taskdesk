import XCTest
@testable import Taskdesk

/// Video and image paths in a message's text (TaskDetailView.swift Media.inText): the folders the service serves, in a
/// home on a Mac or on a Linux server (server/routes/media.ts).
final class MediaInTextTests: XCTestCase {
    func testMacHome() {
        XCTAssertEqual(Media.inText("Video: /Users/alex/ui-walkthroughs/login/walkthrough.mp4."), ["/Users/alex/ui-walkthroughs/login/walkthrough.mp4"])
    }

    func testLinuxHomes() {
        XCTAssertEqual(Media.inText("Before: /home/td-alice/ui-walkthroughs/menu/before.png"), ["/home/td-alice/ui-walkthroughs/menu/before.png"])
        XCTAssertEqual(Media.inText("file:///root/.taskdesk/uploads/2026-12-15/clip.webm"), ["/root/.taskdesk/uploads/2026-12-15/clip.webm"])
    }

    func testOtherFoldersStayText() {
        XCTAssertEqual(Media.inText("/tmp/ui-walkthroughs/x.mp4"), [])
        XCTAssertEqual(Media.inText("/rootless/ui-walkthroughs/x.mp4"), [])
    }
}
