import XCTest
@testable import Taskdesk

/// A Claude account's ⋯ menu and the Sharing editor's rules (AccountMenu.swift), as web/ModelsPage.tsx `accountRow`
/// and web/Team.tsx `Sharing`.
final class AccountMenuTests: XCTestCase {
    private let admin = AccountMenu.Viewer(multiplayer: true, me: "alice", admin: true)
    private let member = AccountMenu.Viewer(multiplayer: true, me: "bob", admin: false)
    private let single = AccountMenu.Viewer(multiplayer: false, me: nil, admin: false)

    private func account(_ id: String, email: String = "a@example.com", owner: String? = "company", shared: [String]? = ["*"],
                         expired: Bool? = nil, problem: String? = nil, mayUse: Bool? = true, hasToken: Bool? = true,
                         connectors: Bool? = nil) -> AccountUsage {
        AccountUsage(accountId: id, email: email, name: email, expired: expired, problem: problem, mayUse: mayUse, hasToken: hasToken,
                     owner: owner, sharedWith: shared, connectors: connectors)
    }

    func testAdminGetsEveryEntryInTheWebsOrder() {
        let a = account("a1", expired: true, problem: "rejected")
        let items = AccountMenu.items(a, pos: 0, usable: 2, all: [a], viewer: admin)
        XCTAssertEqual(items, [.moveUp(disabled: true), .moveDown(disabled: false), .check, .signInAgain, .bringConnectors, .cap, .sharing, .moreUsage, .remove])
    }

    func testMemberOfSomeoneElsesAccountOnlyMovesAndBringsConnectors() {
        let a = account("a1")
        XCTAssertEqual(AccountMenu.items(a, pos: 1, usable: 2, all: [a], viewer: member), [.moveUp(disabled: false), .moveDown(disabled: true), .bringConnectors])
        // One account: no order to change.
        XCTAssertEqual(AccountMenu.items(a, pos: 0, usable: 1, all: [a], viewer: member), [.bringConnectors])
    }

    func testOwnerManagesTheirOwnAccount() {
        let a = account("a1", owner: "bob", shared: [], hasToken: false)
        let items = AccountMenu.items(a, pos: 0, usable: 1, all: [a], viewer: member)
        XCTAssertEqual(items, [.signInAgain, .bringConnectors, .cap, .remove])
    }

    func testFullLoginIsSignedInAgainOnlyByItsOwnerAndNeverShared() {
        let a = account("a1", owner: "bob", shared: [], expired: true, connectors: true)
        XCTAssertFalse(AccountMenu.items(a, pos: 0, usable: 1, all: [a], viewer: admin).contains(.signInAgain))
        XCTAssertFalse(AccountMenu.items(a, pos: 0, usable: 1, all: [a], viewer: admin).contains(.sharing))
        XCTAssertTrue(AccountMenu.items(a, pos: 0, usable: 1, all: [a], viewer: member).contains(.signInAgain))
    }

    func testNoBringConnectorsWhenIHaveThemForTheSameEmail() {
        let shared = account("a1", email: "Team@example.com")
        let mine = account("a2", email: "team@example.com", owner: "bob", shared: [], connectors: true)
        XCTAssertFalse(AccountMenu.items(shared, pos: 0, usable: 2, all: [shared, mine], viewer: member).contains(.bringConnectors))
        let off = account("a3", mayUse: false)
        XCTAssertFalse(AccountMenu.items(off, pos: nil, usable: 2, all: [off], viewer: member).contains(.bringConnectors))
    }

    func testSingleComputerOnlyMoreUsageAndRemove() {
        let a = AccountUsage(email: "me@example.com", expired: true, problem: "x")
        XCTAssertEqual(AccountMenu.items(a, pos: 0, usable: 2, all: [a], viewer: single), [.moreUsage, .remove])
    }

    func testCapText() {
        XCTAssertEqual(AccountMenu.capText(nil), "")
        XCTAssertEqual(AccountMenu.capText(.init(fiveHour: 80, sevenDay: nil)), "5 h 80 %")
        XCTAssertEqual(AccountMenu.capText(.init(fiveHour: 80, sevenDay: 90)), "5 h 80 % · week 90 %")
        XCTAssertEqual(AccountMenu.capText(.init(fiveHour: nil, sevenDay: 50)), "week 50 %")
    }

    func testLabels() {
        var a = account("a1")
        XCTAssertEqual(AccountMenu.label(.cap, a), "Usage cap")
        a.cap = .init(fiveHour: 80, sevenDay: nil)
        XCTAssertEqual(AccountMenu.label(.cap, a), "Usage cap (5 h 80 %)")
        XCTAssertEqual(AccountMenu.label(.moreUsage, a), "Get more usage…")
        a.usage = .init(extra: .init(enabled: false))
        XCTAssertEqual(AccountMenu.label(.moreUsage, a), "Get more usage… (Extra usage: off)")
    }

    func testExtraText() {
        let us = Locale(identifier: "en_US")
        XCTAssertEqual(AccountMenu.extraText(nil, locale: us), "")
        XCTAssertEqual(AccountMenu.extraText(.init(enabled: false), locale: us), "Extra usage: off")
        XCTAssertEqual(AccountMenu.extraText(.init(enabled: true), locale: us), "Extra usage: on")
        XCTAssertEqual(AccountMenu.extraText(.init(enabled: true, usedMinor: 1250, limitMinor: 5000, currency: "USD"), locale: us), "Extra usage: $12.50 of $50.00 used")
        XCTAssertEqual(AccountMenu.extraText(.init(enabled: true, usedMinor: 1250, currency: "USD"), locale: us), "Extra usage: $12.50 used")
    }

    func testSub() {
        var a = account("a1", email: "team@example.com")
        a.name = "Team"
        a.org = "Example"
        a.plan = "Max"
        a.connectors = true
        a.cap = .init(fiveHour: nil, sevenDay: 90)
        XCTAssertEqual(AccountMenu.sub(a), "team@example.com · Example · Max · claude.ai connectors · Usage cap (week 90 %)")
        XCTAssertEqual(AccountMenu.sub(account("a2")), "")
    }

    func testCapValidation() {
        for ok in ["", " ", "0", "1", "50", "99", "100", " 7 "] { XCTAssertTrue(AccountMenu.capValid(ok), ok) }
        for bad in ["101", "1000", "5.5", "-1", "x", "١٢"] { XCTAssertFalse(AccountMenu.capValid(bad), bad) }
        // Empty, 0 and 100 all save as no cap, as on the web and in the server's normalizeCap.
        for none in ["", " ", "0", "00", "100"] { XCTAssertNil(AccountMenu.capValue(none), none) }
        XCTAssertEqual(AccountMenu.capValue(" 80 "), 80)
        XCTAssertNil(AccountMenu.capValue(""))
        XCTAssertEqual(AccountMenu.capValue(" 42 "), 42)
    }

    func testMoveInOrder() {
        XCTAssertEqual(AccountMenu.moveInOrder(["a", "b", "c"], "b", -1), ["b", "a", "c"])
        XCTAssertEqual(AccountMenu.moveInOrder(["a", "b", "c"], "b", 1), ["a", "c", "b"])
        XCTAssertEqual(AccountMenu.moveInOrder(["a", "b", "c"], "a", -1), ["a", "b", "c"])
        XCTAssertEqual(AccountMenu.moveInOrder(["a", "b", "c"], "c", 1), ["a", "b", "c"])
        XCTAssertEqual(AccountMenu.moveInOrder(["a"], "x", 1), ["a"])
    }

    // MARK: - Sharing

    private let people = ["alice", "bob", "carol"]
    private func name(_ id: String) -> String { id == "company" ? "Company" : id.capitalized }

    func testSharingToggles() {
        let all = AccountMenu.Shares(owner: "company", sharedWith: ["*"])
        XCTAssertTrue(all.everyone)
        XCTAssertEqual(all.tapEveryone(), .init(sharedWith: []))
        XCTAssertEqual(all.toggle("bob"), .init(sharedWith: ["bob"]))
        let some = AccountMenu.Shares(owner: "alice", sharedWith: ["bob"])
        XCTAssertEqual(some.tapEveryone(), .init(sharedWith: ["*"]))
        XCTAssertEqual(some.toggle("bob"), .init(sharedWith: []))
        XCTAssertEqual(some.toggle("carol"), .init(sharedWith: ["bob", "carol"]))
        XCTAssertEqual(some.tapPrivate(people), .init(sharedWith: []))
        XCTAssertNil(AccountMenu.Shares(owner: "alice", sharedWith: []).tapPrivate(people))
        XCTAssertEqual(some.applying(.init(sharedWith: ["*"])), .init(owner: "alice", sharedWith: ["*"]))
    }

    func testPickOwner() {
        let some = AccountMenu.Shares(owner: "alice", sharedWith: ["bob"])
        XCTAssertNil(some.pickOwner("alice"))
        XCTAssertEqual(some.pickOwner("bob"), .init(owner: "bob", sharedWith: []))
        XCTAssertEqual(some.pickOwner("carol"), .init(owner: "carol"))
        XCTAssertEqual(AccountMenu.Shares(owner: "alice", sharedWith: []).pickOwner("company"), .init(owner: "company", sharedWith: ["*"]))
        XCTAssertEqual(some.pickOwner("company"), .init(owner: "company"))
    }

    func testSummary() {
        XCTAssertEqual(AccountMenu.Shares(owner: "company", sharedWith: ["*"]).summary(people, name: name), "Everyone")
        XCTAssertEqual(AccountMenu.Shares(owner: "company", sharedWith: []).summary(people, name: name), "Private")
        XCTAssertEqual(AccountMenu.Shares(owner: "company", sharedWith: ["bob", "carol"]).summary(people, name: name), "Bob, Carol")
        XCTAssertEqual(AccountMenu.Shares(owner: "alice", sharedWith: []).summary(people, name: name), "Alice")
        XCTAssertEqual(AccountMenu.Shares(owner: "alice", sharedWith: ["bob"]).summary(people, name: name), "Alice, Bob")
    }

    func testSharingBody() {
        let b = AccountMenu.SharingChange(owner: "company", sharedWith: ["*"]).body
        XCTAssertEqual(b["owner"] as? String, "company")
        XCTAssertEqual(b["sharedWith"] as? [String], ["*"])
        XCTAssertTrue(AccountMenu.SharingChange().body.isEmpty)
    }
}
