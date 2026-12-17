import XCTest
@testable import Taskdesk

/// The share target's text and file names (ShareInbox.swift), and the Later menu's Monday 9:00 (RemindTime).
final class ShareTargetTests: XCTestCase {
    func testTextJoinsPartsWithoutRepeats() {
        XCTAssertEqual(ShareInbox.text(["  Hello  ", "", "https://example.com/a"]), "Hello\nhttps://example.com/a")
        // Safari: the page's link, and text that already holds it.
        XCTAssertEqual(ShareInbox.text(["https://example.com/a", "Read this https://example.com/a"]), "Read this https://example.com/a")
        XCTAssertEqual(ShareInbox.text(["Read this https://example.com/a", "https://example.com/a"]), "Read this https://example.com/a")
        XCTAssertEqual(ShareInbox.text([]), "")
    }

    func testUniqueNames() {
        XCTAssertEqual(ShareInbox.unique("photo.jpg", in: []), "photo.jpg")
        XCTAssertEqual(ShareInbox.unique("photo.jpg", in: ["photo.jpg"]), "photo-2.jpg")
        XCTAssertEqual(ShareInbox.unique("photo.jpg", in: ["photo.jpg", "photo-2.jpg"]), "photo-3.jpg")
        XCTAssertEqual(ShareInbox.unique("notes", in: ["notes"]), "notes-2")
        XCTAssertEqual(ShareInbox.unique("", in: []), "file")
        XCTAssertEqual(ShareInbox.unique("a/b.txt", in: []), "a-b.txt")
    }

    /// Next Monday 9:00, as Android's RemindTimes: a Monday's own preset is the Monday a week on.
    func testNextMonday() {
        let cal = Calendar.current
        func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int) -> Date { cal.date(from: DateComponents(year: y, month: m, day: d, hour: h))! }
        let fromWednesday = Date(timeIntervalSince1970: RemindTime.nextMonday(at(2026, 12, 9, 15)) / 1000)
        XCTAssertEqual(fromWednesday, at(2026, 12, 14, 9))
        let fromMonday = Date(timeIntervalSince1970: RemindTime.nextMonday(at(2026, 12, 7, 8)) / 1000)
        XCTAssertEqual(fromMonday, at(2026, 12, 14, 9))
    }

    func testRemindPresetsIncludeEveningAndWeek() {
        let cal = Calendar.current
        func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int, _ mi: Int = 0) -> Date {
            cal.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: mi))!
        }
        let early = RemindTime.presets(at(2026, 12, 4, 15, 30))
        XCTAssertEqual(early.count, 6)
        XCTAssertEqual(early[2].at, at(2026, 12, 4, 18, 0).timeIntervalSince1970 * 1000)
        XCTAssertEqual(early[5].at, at(2026, 12, 4, 15, 30).timeIntervalSince1970 * 1000 + 7 * 86_400_000)

        let late = RemindTime.presets(at(2026, 12, 4, 17, 30))
        XCTAssertEqual(late[2].at, at(2026, 12, 5, 18, 0).timeIntervalSince1970 * 1000)
    }

    func testRepeatScheduleCron() {
        var r = RepeatSchedule.off
        XCTAssertNil(r.toCron())
        r.kind = .day; r.hour = 8; r.minute = 15
        XCTAssertEqual(r.toCron(), "15 8 * * *")
        r.kind = .weekday; r.hour = 9; r.minute = 0
        XCTAssertEqual(r.toCron(), "0 9 * * 1-5")
        r.kind = .week; r.weekday = 3
        XCTAssertEqual(r.toCron(), "0 9 * * 3")
        r.kind = .month; r.dayOfMonth = 15
        XCTAssertEqual(r.toCron(), "0 9 15 * *")
        XCTAssertNil(RepeatSchedule.cronProblem("0 9 * * 1-5"))
        XCTAssertNotNil(RepeatSchedule.cronProblem("*/5 * * * *"))
        XCTAssertNotNil(RepeatSchedule.cronProblem("0 9 12 4 *"))
    }

    func testChatFindStepAndFold() {
        XCTAssertEqual(ChatFind.fold("FİLE"), "file")
        XCTAssertEqual(ChatFind.step(current: -1, count: 3, by: -1), 2)
        XCTAssertEqual(ChatFind.step(current: 0, count: 3, by: -1), 2)
        XCTAssertEqual(ChatFind.step(current: 2, count: 3, by: 1), 0)
        XCTAssertEqual(ChatFind.step(current: 0, count: 0, by: 1), -1)
    }
}
