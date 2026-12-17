package dev.taskdesk.mobile

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

class RemindTimesTest {
    private val zone = ZoneId.of("Europe/Berlin")
    private fun ms(y: Int, mo: Int, d: Int, h: Int, mi: Int = 0) = ZonedDateTime.of(y, mo, d, h, mi, 0, 0, zone).toInstant().toEpochMilli()

    @Test fun presets() {
        val now = ms(2026, 12, 4, 15, 30) // a Friday
        val p = RemindTimes.presets(now, zone)
        assertEquals(listOf("In 1 hour", "In 3 hours", "This evening", "Tomorrow 9:00", "Monday 9:00", "In one week"), p.map { it.label })
        assertEquals(ms(2026, 12, 4, 16, 30), p[0].at)
        assertEquals(ms(2026, 12, 4, 18, 0), p[2].at)
        assertEquals(ms(2026, 12, 5, 9), p[3].at)
        assertEquals(ms(2026, 12, 7, 9), p[4].at)
        assertEquals(now + 7L * 86_400_000L, p[5].at)

        val late = ms(2026, 12, 4, 17, 30)
        val pLate = RemindTimes.presets(late, zone)
        assertEquals("Tomorrow evening", pLate[2].label)
        assertEquals(ms(2026, 12, 5, 18, 0), pLate[2].at)
    }

    @Test fun repeatSchedule() {
        assertEquals(null, RepeatSchedule().toCron())
        assertEquals("15 8 * * *", RepeatSchedule(kind = RepeatSchedule.Kind.DAY, hour = 8, minute = 15).toCron())
        assertEquals("0 9 * * 1-5", RepeatSchedule(kind = RepeatSchedule.Kind.WEEKDAY, hour = 9, minute = 0).toCron())
        assertEquals("0 9 * * 3", RepeatSchedule(kind = RepeatSchedule.Kind.WEEK, hour = 9, minute = 0, weekday = 3).toCron())
        assertEquals("0 9 15 * *", RepeatSchedule(kind = RepeatSchedule.Kind.MONTH, hour = 9, minute = 0, dayOfMonth = 15).toCron())
        assertEquals(null, RepeatSchedule.cronProblem("0 9 * * 1-5"))
        org.junit.Assert.assertNotNull(RepeatSchedule.cronProblem("*/5 * * * *"))
        org.junit.Assert.assertNotNull(RepeatSchedule.cronProblem("0 9 12 4 *"))
    }

    @Test fun chatFind() {
        assertEquals("file", ChatFind.fold("FİLE"))
        assertEquals(2, ChatFind.step(-1, 3, -1))
        assertEquals(2, ChatFind.step(0, 3, -1))
        assertEquals(0, ChatFind.step(2, 3, 1))
        assertEquals(-1, ChatFind.step(0, 0, 1))
    }

    @Test fun preview() {
        val now = ms(2026, 12, 4, 15, 30)
        assertEquals("+2h", RemindTimes.preview("+2h", (now + 60000).toDouble(), now))
        assertEquals("fri 9:00", RemindTimes.preview("fri 9:00", now.toDouble(), now))
        assertEquals(null, RemindTimes.preview(null, null, now))
        val future = now + 3600000
        assertEquals(RemindTimes.text(future, now), RemindTimes.preview("in an hour", future.toDouble(), now))
    }

    @Test fun text() {
        val now = ms(2026, 12, 4, 15, 30)
        assertEquals("18:30", RemindTimes.text(ms(2026, 12, 4, 18, 30), now, zone))
        assertEquals("tomorrow 9:00", RemindTimes.text(ms(2026, 12, 5, 9), now, zone))
        assertEquals("Mon 9:00", RemindTimes.text(ms(2026, 12, 7, 9), now, zone))
        assertEquals("24 Dec 9:00", RemindTimes.text(ms(2026, 12, 24, 9), now, zone))
    }
}
