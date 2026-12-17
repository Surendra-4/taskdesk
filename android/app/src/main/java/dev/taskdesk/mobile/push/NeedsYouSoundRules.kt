package dev.taskdesk.mobile.push

/**
 * "Sound when a chat needs you" on this phone, the pure part (tested in NeedsYouSoundRulesTest): like the web's switch and
 * Sound picker (web/sound.ts), with the system's sound as one more choice. An Android notification channel fixes its
 * sound when it is made, so each choice has a channel of its own: the system's sound keeps the old ids ("tasks",
 * "priority"), off is "<base>-silent", a Taskdesk or shared sound "<base>-<id>". A change makes the new channel and
 * deletes the others (NeedsYouSound.makeChannel).
 */
object NeedsYouSoundRules {
    /** The web's built-ins, in its order (web/soundtones.ts; web/soundwav.test.ts checks this list). */
    val builtins = listOf("chime", "pop", "ding", "marimba", "arpeggio", "knock")
    const val SYSTEM = "system"
    /** The default, as on the web: on, the chime. */
    const val FALLBACK = "chime"
    private val SHARED_ID = Regex("^s-[a-z0-9]{4,24}$")

    /** Whether an id is a shared sound from the server (server/sounds.ts). */
    fun isShared(id: String?): Boolean = id != null && SHARED_ID.matches(id)

    /** A saved pick that is no longer a choice (none yet, an older build's, or an uncached shared sound): the chime. */
    fun valid(id: String?, sharedCached: Boolean = false): String = when {
        id == SYSTEM || id in builtins -> id!!
        sharedCached && isShared(id) -> id!!
        else -> FALLBACK
    }

    /** The channel a task's notification goes to for this base ("tasks" or "priority"), switch and pick. */
    fun channelId(base: String, on: Boolean, pick: String?, sharedCached: Boolean = false): String {
        if (!on) return "$base-silent"
        val id = valid(pick, sharedCached)
        return if (id == SYSTEM) base else "$base-$id"
    }

    /** Every built-in channel id of a base: the ones not in use go. */
    fun allChannelIds(base: String): List<String> = listOf(base, "$base-silent") + builtins.map { "$base-$it" }

    /** The res/raw name of a built-in (the iPhone bundles the same files). */
    fun rawName(id: String) = "needs_$id"
}
