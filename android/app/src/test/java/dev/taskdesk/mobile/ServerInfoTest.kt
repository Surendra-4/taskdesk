package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.ServerUpdate
import dev.taskdesk.mobile.api.VersionInfo
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every case of web/serverinfo.cases.json (the test resources include web/), the cases web/serverinfo.test.ts and
 *  ios/TaskdeskTests/ServerInfoTests.swift run too. */
class ServerInfoTest {
    private val cases = Json.parseToJsonElement(javaClass.classLoader!!.getResource("serverinfo.cases.json")!!.readText()).jsonObject

    private fun obj(e: JsonElement?): JsonObject? = if (e == null || e is JsonNull) null else e.jsonObject
    private fun str(e: JsonElement?): String? = if (e == null || e is JsonNull) null else e.jsonPrimitive.content
    private fun update(e: JsonElement?): ServerUpdate? = obj(e)?.let {
        ServerUpdate(
            installed = it["installed"]?.jsonPrimitive?.booleanOrNull ?: false,
            state = str(it["state"]),
            pending = it["pending"]?.jsonPrimitive?.booleanOrNull,
            auto = it["auto"]?.jsonPrimitive?.booleanOrNull,
        )
    }
    private fun behind(e: JsonElement?): VersionInfo.Behind? = obj(e)?.let {
        VersionInfo.Behind(commits = it["commits"]?.jsonPrimitive?.intOrNull ?: 0, stale = it["stale"]?.jsonPrimitive?.booleanOrNull)
    }

    @Test
    fun updateCases() {
        val list = cases["update"]!!.jsonArray
        assertTrue(list.size >= 10)
        for (c in list) {
            val o = c.jsonObject
            val want = obj(o["out"])?.let { ServerInfo.Label(str(it["text"])!!, str(it["tone"])!!) }
            assertEquals(str(o["name"]), want, ServerInfo.updateLabel(update(o["in"])))
        }
    }

    @Test
    fun behindCases() {
        for (c in cases["behind"]!!.jsonArray) {
            val o = c.jsonObject
            assertEquals(str(o["name"]), str(o["out"]), ServerInfo.behindLabel(obj(o["in"])?.get("commits")?.jsonPrimitive?.intOrNull))
        }
    }

    @Test
    fun summaryCases() {
        for (c in cases["summary"]!!.jsonArray) {
            val o = c.jsonObject
            val i = o["in"]!!.jsonObject
            val got = ServerInfo.summary(i["offline"]?.jsonPrimitive?.booleanOrNull ?: false, update(i["update"]), behind(i["behind"]))
            assertEquals(str(o["name"]), str(o["out"]), got)
        }
    }

    @Test
    fun versionCases() {
        for (c in cases["appVersion"]!!.jsonArray) {
            val o = c.jsonObject
            val i = o["in"]!!.jsonObject
            assertEquals(str(o["name"]), str(o["out"]), ServerInfo.appVersion(str(i["version"]), str(i["build"])))
        }
        for (c in cases["serverVersion"]!!.jsonArray) {
            val o = c.jsonObject
            val i = o["in"]!!.jsonObject
            assertEquals(str(o["name"]), str(o["out"]), ServerInfo.serverVersion(str(i["version"]), str(i["commit"])))
        }
    }

    @Test
    fun channelSwitchingRules() {
        assertEquals("stable", ServerInfo.channelId(null))
        assertEquals("stable", ServerInfo.channelId("stable"))
        assertEquals("beta", ServerInfo.channelId("beta"))
        assertEquals("edge", ServerInfo.channelId("edge"))
        assertEquals("edge", ServerInfo.channelId("trunk"))
        assertEquals("Edge", ServerInfo.channelName("trunk"))

        assertEquals(true, ServerInfo.canSwitchChannel(ServerUpdate(installed = true, admin = true)))
        assertEquals(false, ServerInfo.canSwitchChannel(ServerUpdate(installed = false, admin = true)))
        assertEquals(false, ServerInfo.canSwitchChannel(ServerUpdate(installed = true, admin = false)))
        assertEquals(false, ServerInfo.canSwitchChannel(ServerUpdate(installed = true, admin = null)))
        assertEquals(false, ServerInfo.canSwitchChannel(null))
    }
}
