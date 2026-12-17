package dev.taskdesk.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases as `computerLabel` in web/device.test.ts and iOS ComputerNameTests. */
class ComputerNameTest {
    @Test
    fun macNamesLoseTheClashNumber() {
        assertEquals("Alices MacBook Pro", ComputerName.pretty("Alices-MacBook-Pro-2.fritz.box"))
        assertEquals("Alices MacBook Pro", ComputerName.pretty("Alices-MacBook-Pro.local"))
        assertEquals("Bobs iMac", ComputerName.pretty("Bobs-iMac-3.local"))
        assertEquals("Janes Mac mini", ComputerName.pretty("Janes-Mac-mini-2"))
    }

    @Test
    fun otherNamesKeepTheModelNumber() {
        assertEquals("alice Latitude 5420", ComputerName.pretty("alice-Latitude-5420"))
        assertEquals("alice XPS 13 9310", ComputerName.pretty("alice-XPS-13-9310"))
        assertEquals("sam HP Pavilion Laptop 15", ComputerName.pretty("sam-HP-Pavilion-Laptop-15"))
    }

    @Test
    fun plainHostnamesStayAsTheyAre() {
        assertEquals("DESKTOP-7QK2F1M", ComputerName.pretty("DESKTOP-7QK2F1M"))
        assertEquals("ip-10-0-131-212", ComputerName.pretty("ip-10-0-131-212"))
        assertEquals("192.0.2.4", ComputerName.pretty("192.0.2.4"))
        assertEquals("alices-macbook-pro-2", ComputerName.pretty("alices-macbook-pro-2"))
    }
}
