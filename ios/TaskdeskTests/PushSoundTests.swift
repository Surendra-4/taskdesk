import UserNotifications
import XCTest
@testable import Taskdesk

/// "Sound when a chat needs you" on the iPhone (PushSound.swift): the switch and pick give the sound a task's push plays.
final class PushSoundTests: XCTestCase {
    func testChoiceGivesTheSound() {
        XCTAssertEqual(PushSound.play(on: false, pick: "marimba"), .silent)
        XCTAssertEqual(PushSound.play(on: true, pick: "marimba"), .file("needs_marimba.wav"))
        XCTAssertEqual(PushSound.play(on: true, pick: "system"), .system)
        // Nothing saved, or a pick that is no longer a choice (an uncached shared sound): the chime, as on the web.
        XCTAssertEqual(PushSound.play(on: true, pick: nil), .file("needs_chime.wav"))
        XCTAssertEqual(PushSound.play(on: true, pick: "s-abc123"), .file("needs_chime.wav"))
        // A cached shared sound plays its Library/Sounds file.
        XCTAssertTrue(PushSound.isShared("s-abc123"))
        XCTAssertFalse(PushSound.isShared("chime"))
        XCTAssertEqual(PushSound.play(on: true, pick: "s-abc123", sharedFile: PushSound.sharedFile("s-abc123")), .file("shared_s-abc123.caf"))
    }

    func testEveryBuiltinIsBundled() {
        for id in PushSound.builtins {
            XCTAssertNotNil(Bundle(for: Store.self).url(forResource: "needs_\(id)", withExtension: "wav"), id)
        }
    }

    func testOnlyATaskPushGetsIt() {
        XCTAssertTrue(PushSound.isTaskPush(["taskId": "t1", "sid": "phone://x"]))
        XCTAssertFalse(PushSound.isTaskPush(["open": "logins"]))
        XCTAssertFalse(PushSound.isTaskPush(["taskId": "t1", "open": "vault"]))
        XCTAssertFalse(PushSound.isTaskPush(["clip": "c1", "open": "clipboard"]))
    }

    func testAppliedOnlyToATaskPushWithASound() {
        let silentPush = UNMutableNotificationContent()
        silentPush.userInfo = ["taskId": "t1"]
        PushSound.apply(to: silentPush)
        XCTAssertNil(silentPush.sound)
        let login = UNMutableNotificationContent()
        login.sound = .default
        login.userInfo = ["open": "logins"]
        PushSound.apply(to: login)
        XCTAssertEqual(login.sound, .default)
    }
}
