package dev.taskdesk.mobile

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every case of web/servers.cases.json (the test resources include web/), the cases web/servers.test.ts and
 *  ios/TaskdeskTests/ServersTests.swift run too. */
class ServersTest {
    private val cases = Json.parseToJsonElement(javaClass.classLoader!!.getResource("servers.cases.json")!!.readText()).jsonObject

    private fun str(e: JsonElement?): String? = if (e == null || e is JsonNull) null else e.jsonPrimitive.content
    private fun server(e: JsonElement) = e.jsonObject.let { SavedServer(str(it["id"])!!, str(it["name"]).orEmpty(), str(it["host"]).orEmpty()) }
    private fun servers(e: JsonElement?) = e!!.jsonArray.map(::server)

    @Test fun keyCases() {
        val list = cases["key"]!!.jsonArray
        assertTrue(list.isNotEmpty())
        for (c in list) {
            val o = c.jsonObject
            assertEquals(str(o["name"]), str(o["out"]), Servers.key(str(o["in"])!!))
        }
    }

    @Test fun upsertCases() {
        val list = cases["upsert"]!!.jsonArray
        assertTrue(list.isNotEmpty())
        for (c in list) {
            val o = c.jsonObject
            assertEquals(str(o["name"]), servers(o["out"]), Servers.upsert(servers(o["list"]), server(o["add"]!!)))
        }
    }

    @Test fun removeCases() {
        val list = cases["remove"]!!.jsonArray
        assertTrue(list.isNotEmpty())
        for (c in list) {
            val o = c.jsonObject
            val out = o["out"]!!.jsonObject
            val r = Servers.remove(o["list"]!!.jsonArray.map { str(it)!! }, str(o["current"]), str(o["remove"])!!) { it }
            assertEquals(str(o["name"]), out["list"]!!.jsonArray.map { str(it)!! }, r.list)
            assertEquals(str(o["name"]), str(out["current"]), r.current)
        }
    }

    @Test fun labelCases() {
        val list = cases["labels"]!!.jsonArray
        assertTrue(list.isNotEmpty())
        for (c in list) {
            val o = c.jsonObject
            assertEquals(str(o["name"]), o["out"]!!.jsonArray.map { str(it)!! }, Servers.labels(servers(o["list"])))
        }
    }

    @Test fun idOfAPairing() {
        assertEquals("phone://host.example.com:5272", Servers.idOf(Pairing("Host.example.com", 5272, "t")))
        assertEquals("phone://100.64.0.1:5272", Servers.idOf(Pairing("100.64.0.1", 5272, "t")))
        assertEquals("net:net.example.com", Servers.idOf(Pairing("office", 5272, "t", MeshLink("https://NET.example.com", "office:5272"))))
    }

    /** The notification tag (docs/multi-server-push.md): first 8 hex of SHA-256(sid), then the task; the task alone without a sid. */
    @Test fun notificationTag() {
        // SHA-256("abc") starts with ba7816bf.
        assertEquals("ba7816bf", dev.taskdesk.mobile.push.Push.sid8("abc"))
        assertEquals("ba7816bf:t1", dev.taskdesk.mobile.push.Push.tag("abc", "t1"))
        assertEquals("t1", dev.taskdesk.mobile.push.Push.tag(null, "t1"))
        assertEquals("t1", dev.taskdesk.mobile.push.Push.tag("", "t1"))
    }

    /** Every case of server/pushsid.cases.json (read from the repository: the test resources hold only web/). */
    @Test fun pushSidCases() {
        val f = listOf(java.io.File("../server/pushsid.cases.json"), java.io.File("../../server/pushsid.cases.json"), java.io.File("server/pushsid.cases.json")).first { it.isFile }
        val o = Json.parseToJsonElement(f.readText()).jsonObject
        val list = o["cases"]!!.jsonArray
        assertTrue(list.isNotEmpty())
        for (c in list) {
            val x = c.jsonObject
            val sid = str(x["sid"])!!
            assertEquals(sid, str(x["sid8"]), dev.taskdesk.mobile.push.Push.sid8(sid))
            assertEquals(sid, str(x["group"]), dev.taskdesk.mobile.push.Push.tag(sid, "t-123"))
        }
        assertEquals(str(o["none"]), dev.taskdesk.mobile.push.Push.tag(null, "t-123"))
    }
}
