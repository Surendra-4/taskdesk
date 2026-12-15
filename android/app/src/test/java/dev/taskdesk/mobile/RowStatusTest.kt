package dev.taskdesk.mobile

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A task row's status line: every case of web/rowstatus.cases.json, as web/rowstatus.test.ts and the iPhone's RowStatusTests. */
class RowStatusTest {
    @Test
    fun everyCase() {
        val text = javaClass.classLoader!!.getResource("rowstatus.cases.json")!!.readText()
        val cases = Json.parseToJsonElement(text).jsonObject["cases"]!!.jsonArray
        assertTrue(cases.size > 10)
        for (c in cases) {
            val o = c.jsonObject
            val name = o["name"]!!.jsonPrimitive.content
            val t = o["task"] as JsonObject
            fun has(k: String) = t[k] != null && t[k] != JsonNull
            val input = RowStatus.Input(
                busy = t["busy"]!!.jsonPrimitive.boolean,
                status = t["status"]!!.jsonPrimitive.content,
                pending = t["pending"]?.jsonPrimitive?.contentOrNull,
                approval = has("approval"),
                placeWait = has("placeWait"),
                limitLogin = t["limitLogin"]?.jsonPrimitive?.booleanOrNull == true,
                limitNoModel = t["limitNoModel"]?.jsonPrimitive?.booleanOrNull == true,
                limitFailed = has("limitFailed"),
                limitRemoved = has("limitRemoved"),
                remindAt = has("remindAt"),
                view = View.valueOf(o["view"]!!.jsonPrimitive.content.uppercase()),
                needsYou = o["needsYou"]!!.jsonPrimitive.boolean,
                hasRun = o["hasRun"]!!.jsonPrimitive.boolean,
            )
            assertEquals("$name: kind", o["kind"]!!.jsonPrimitive.content, RowStatus.kind(input).name.lowercase())
            assertEquals("$name: word", o["word"]!!.jsonPrimitive.content, RowStatus.word(input).key)
            assertEquals("$name: mark", o["mark"]!!.jsonPrimitive.content, RowStatus.mark(input).name.lowercase())
        }
    }
}
