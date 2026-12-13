package dev.taskdesk.mobile

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** SettingsTree.kt against web/settings.cases.json (the test resources include web/): every entry the spec shows on
 *  "android", in its order and with its words. web/settingstree.test.ts and the iPhone's SettingsTreeTests check theirs. */
class SettingsTreeTest {
    private val spec = Json.parseToJsonElement(javaClass.classLoader!!.getResource("settings.cases.json")!!.readText()).jsonObject
    private fun s(o: JsonObject, k: String) = o[k]!!.jsonPrimitive.content

    /** Shown on Android: no `on` (every app) or `on` names android. */
    private fun onAndroid(o: JsonObject) = o["on"]?.jsonArray?.any { it.jsonPrimitive.content == "android" } ?: true

    @Test
    fun groupsAndSections() {
        assertEquals(spec["groups"]!!.jsonArray.map { it.jsonPrimitive.content }, SettingsTree.groups)
        val profile = spec["profile"]!!.jsonObject
        assertTrue(onAndroid(profile))
        assertEquals(s(profile, "id"), SettingsTree.profile.id)
        assertEquals(s(profile, "label"), SettingsTree.profile.label)
        assertEquals(s(profile, "sub"), SettingsTree.PROFILE_SUB)
        val want = spec["sections"]!!.jsonArray.map { it.jsonObject }.filter(::onAndroid)
            .map { SettingsTree.Section(s(it, "id"), s(it, "label"), s(it, "group")) }
        assertEquals(want, SettingsTree.sections)
        // The root lists the sections group by group: each group's sections must follow each other in the spec's order.
        assertEquals(want, SettingsTree.groups.flatMap { SettingsTree.sectionsIn(it) })
    }

    @Test
    fun pages() {
        // Only the pages of the sections Android shows: a section still to be built here (`why: "later"`) has none
        // yet; once it is on "android", every row of its page is checked.
        val shown = setOf(s(spec["profile"]!!.jsonObject, "id")) +
            spec["sections"]!!.jsonArray.map { it.jsonObject }.filter(::onAndroid).map { s(it, "id") }
        val pages = spec["pages"]!!.jsonObject.filterKeys { it in shown }
        assertEquals(pages.keys, SettingsTree.pages.keys)
        for ((name, groups) in pages) {
            val want = groups.jsonArray.map { it.jsonObject }.filter(::onAndroid).map { g ->
                SettingsTree.Group(s(g, "title"), g["rows"]!!.jsonArray.map { it.jsonObject }.filter(::onAndroid).map { s(it, "label") })
            }
            assertEquals(name, want, SettingsTree.pages[name])
        }
    }

    @Test
    fun everyLabelHasGerman() {
        val dir = listOf(File("src/main/assets/i18n"), File("app/src/main/assets/i18n")).first { it.isDirectory }
        val german = dir.listFiles { f -> f.name.startsWith("de-") && f.name.endsWith(".json") }!!
            .fold(mutableMapOf<String, String>()) { acc, f -> acc.apply { putAll(I18n.parse(f.readText())) } }
        // Names stay as written in every language.
        val missing = SettingsTree.keys.filter { it !in german && it !in setOf("GitHub", "Taskdesk") }
        assertEquals("German missing for", emptyList<String>(), missing)
    }
}
