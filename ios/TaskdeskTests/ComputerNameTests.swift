import XCTest
@testable import Taskdesk

/// The same cases as `computerLabel` in web/device.test.ts and Android ComputerNameTest.
final class ComputerNameTests: XCTestCase {
    func testMacNamesLoseTheClashNumber() {
        XCTAssertEqual(ComputerName.pretty("Alices-MacBook-Pro-2.fritz.box"), "Alices MacBook Pro")
        XCTAssertEqual(ComputerName.pretty("Alices-MacBook-Pro.local"), "Alices MacBook Pro")
        XCTAssertEqual(ComputerName.pretty("Bobs-iMac-3.local"), "Bobs iMac")
        XCTAssertEqual(ComputerName.pretty("Janes-Mac-mini-2"), "Janes Mac mini")
    }

    func testOtherNamesKeepTheModelNumber() {
        XCTAssertEqual(ComputerName.pretty("alice-Latitude-5420"), "alice Latitude 5420")
        XCTAssertEqual(ComputerName.pretty("alice-XPS-13-9310"), "alice XPS 13 9310")
        XCTAssertEqual(ComputerName.pretty("sam-HP-Pavilion-Laptop-15"), "sam HP Pavilion Laptop 15")
    }

    func testPlainHostnamesStayAsTheyAre() {
        XCTAssertEqual(ComputerName.pretty("DESKTOP-7QK2F1M"), "DESKTOP-7QK2F1M")
        XCTAssertEqual(ComputerName.pretty("ip-10-0-131-212"), "ip-10-0-131-212")
        XCTAssertEqual(ComputerName.pretty("192.0.2.4"), "192.0.2.4")
        XCTAssertEqual(ComputerName.pretty("alices-macbook-pro-2"), "alices-macbook-pro-2")
    }
}
