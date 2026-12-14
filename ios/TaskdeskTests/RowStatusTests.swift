import XCTest
@testable import Taskdesk

/// A task row's status line: every case of web/rowstatus.cases.json, the same cases web/rowstatus.test.ts and
/// Android's RowStatusTest run.
final class RowStatusTests: XCTestCase {
    struct Cases: Decodable { var cases: [Case] }
    struct Case: Decodable {
        var name: String
        var task: T
        var view: String
        var needsYou: Bool
        var hasRun: Bool
        var kind: String
        var word: String
        var mark: String
        struct T: Decodable {
            var busy: Bool
            var status: String
            var pending: String?
            var approval: String?
            var placeWait: Place?
            var limitLogin: Bool?
            var limitNoModel: Bool?
            var limitFailed: String?
            var limitRemoved: String?
            var remindAt: Double?
        }
        struct Place: Decodable {}
    }

    func testCases() throws {
        let url = try XCTUnwrap(Bundle(for: RowStatusTests.self).url(forResource: "rowstatus.cases", withExtension: "json"))
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url)).cases
        XCTAssertGreaterThan(cases.count, 10)
        for c in cases {
            let t = RowStatus.Input(
                busy: c.task.busy, status: c.task.status, pending: c.task.pending, approval: c.task.approval != nil,
                placeWait: c.task.placeWait != nil, limitLogin: c.task.limitLogin == true, limitNoModel: c.task.limitNoModel == true,
                limitFailed: c.task.limitFailed != nil, limitRemoved: c.task.limitRemoved != nil, remindAt: c.task.remindAt != nil,
                view: c.view, needsYou: c.needsYou, hasRun: c.hasRun)
            XCTAssertEqual(RowStatus.kind(t).rawValue, c.kind, "\(c.name): kind")
            XCTAssertEqual(RowStatus.word(t).rawValue, c.word, "\(c.name): word")
            XCTAssertEqual(RowStatus.mark(t).rawValue, c.mark, "\(c.name): mark")
        }
    }
}
