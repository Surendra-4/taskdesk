package dev.taskdesk.mobile.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import androidx.core.content.FileProvider
import dev.taskdesk.mobile.R
import dev.taskdesk.mobile.TaskdeskApp
import dev.taskdesk.mobile.tr
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.io.File

/**
 * "Sound when a chat needs you" on this phone (Settings › Notifications), like the web's switch and Sound picker: a task's
 * notification plays one of Taskdesk's own sounds (res/raw, the web's built-ins made by scripts/phone-sounds.ts), a
 * shared sound cached in filesDir/sounds/, the system's sound, or none. The app builds every notification itself
 * (TaskdeskMessaging), sealed or not, so the sound comes from this phone's choice through the channel it posts to
 * (NeedsYouSoundRules); in the foreground too. This device only.
 */
object NeedsYouSound {
    const val MAX_BYTES = 1_000_000
    private const val PREFS = "push"
    private const val ON = "soundOn"
    private const val PICK = "sound"
    private const val PICK_NAME = "soundName"
    private val _on = MutableStateFlow(true)
    private val _pick = MutableStateFlow(NeedsYouSoundRules.FALLBACK)
    private val _pickName = MutableStateFlow<String?>(null)
    private var loaded = false
    private var player: MediaPlayer? = null

    val on: StateFlow<Boolean> get() = _on
    val pick: StateFlow<String> get() = _pick
    val pickName: StateFlow<String?> get() = _pickName

    fun load(ctx: Context) {
        if (loaded) return
        loaded = true
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        _on.value = p.getBoolean(ON, true)
        val raw = p.getString(PICK, null)
        val cached = NeedsYouSoundRules.isShared(raw) && findSharedFile(ctx, raw!!) != null
        _pick.value = NeedsYouSoundRules.valid(raw, sharedCached = cached)
        _pickName.value = if (NeedsYouSoundRules.isShared(_pick.value)) p.getString(PICK_NAME, null) else null
    }

    /** Saves the switch and pick, and moves the task channels to the new sound. */
    fun set(ctx: Context, on: Boolean, pick: String, sharedName: String? = null) {
        load(ctx)
        val cached = NeedsYouSoundRules.isShared(pick) && findSharedFile(ctx, pick) != null
        val clean = NeedsYouSoundRules.valid(pick, sharedCached = cached)
        _on.value = on
        _pick.value = clean
        _pickName.value = if (NeedsYouSoundRules.isShared(clean)) sharedName ?: _pickName.value else null
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(ON, on)
            .putString(PICK, clean)
            .apply {
                if (_pickName.value != null) putString(PICK_NAME, _pickName.value) else remove(PICK_NAME)
            }
            .apply()
        TaskdeskApp.createChannels(ctx)
    }

    /** The channel of a task's notification ("tasks" or "priority" as the base). */
    fun channel(ctx: Context, base: String): String {
        load(ctx)
        val cached = NeedsYouSoundRules.isShared(_pick.value) && findSharedFile(ctx, _pick.value) != null
        return NeedsYouSoundRules.channelId(base, _on.value, _pick.value, sharedCached = cached)
    }

    private fun soundsDir(ctx: Context): File = File(ctx.filesDir, "sounds").apply { mkdirs() }

    /** Finds the cached local file of a shared sound id, if present. */
    fun findSharedFile(ctx: Context, id: String): File? {
        if (!NeedsYouSoundRules.isShared(id)) return null
        val dir = File(ctx.filesDir, "sounds")
        if (!dir.isDirectory) return null
        return listOf("mp3", "wav", "m4a", "ogg").map { File(dir, "$id.$it") }.firstOrNull { it.isFile && it.length() > 0 }
    }

    /** Saves downloaded/uploaded shared audio bytes into filesDir/sounds/<id>.<ext>. */
    fun saveSharedBytes(ctx: Context, id: String, bytes: ByteArray): File {
        require(NeedsYouSoundRules.isShared(id))
        removeSharedFile(ctx, id)
        val ext = detectExt(bytes)
        val dst = File(soundsDir(ctx), "$id.$ext")
        dst.writeBytes(bytes)
        return dst
    }

    /** Deletes any cached file for a shared sound id. */
    fun removeSharedFile(ctx: Context, id: String) {
        val dir = File(ctx.filesDir, "sounds")
        if (!dir.isDirectory) return
        listOf("mp3", "wav", "m4a", "ogg").forEach { File(dir, "$id.$it").delete() }
    }

    private fun detectExt(b: ByteArray): String {
        if (b.size >= 12) {
            val a = b[0].toInt() and 0xff
            val b1 = b[1].toInt() and 0xff
            val b2 = b[2].toInt() and 0xff
            val b3 = b[3].toInt() and 0xff
            if ((a == 0x49 && b1 == 0x44 && b2 == 0x33) || (a == 0xff && (b1 and 0xe0) == 0xe0)) return "mp3"
            if (a == 0x52 && b1 == 0x49 && b2 == 0x46 && b3 == 0x46 &&
                (b[8].toInt() and 0xff) == 0x57 && (b[9].toInt() and 0xff) == 0x41 &&
                (b[10].toInt() and 0xff) == 0x56 && (b[11].toInt() and 0xff) == 0x45) return "wav"
            if (a == 0x4f && b1 == 0x67 && b2 == 0x67 && b3 == 0x53) return "ogg"
            if ((b[4].toInt() and 0xff) == 0x66 && (b[5].toInt() and 0xff) == 0x74 &&
                (b[6].toInt() and 0xff) == 0x79 && (b[7].toInt() and 0xff) == 0x70) return "m4a"
        }
        return "mp3"
    }

    /** The bundled sounds by id: referenced here, so resource shrinking keeps them. */
    private fun raw(id: String): Int = when (id) {
        "pop" -> R.raw.needs_pop
        "ding" -> R.raw.needs_ding
        "marimba" -> R.raw.needs_marimba
        "arpeggio" -> R.raw.needs_arpeggio
        "knock" -> R.raw.needs_knock
        else -> R.raw.needs_chime
    }

    private fun uri(ctx: Context, id: String): Uri {
        if (id == NeedsYouSoundRules.SYSTEM) return RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        if (NeedsYouSoundRules.isShared(id)) {
            val f = findSharedFile(ctx, id)
            if (f != null) {
                val u = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f)
                for (pkg in listOf("com.android.systemui", "android")) {
                    runCatching { ctx.grantUriPermission(pkg, u, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
                }
                return u
            }
        }
        return Uri.parse("${ContentResolver.SCHEME_ANDROID_RESOURCE}://${ctx.packageName}/${raw(id)}")
    }

    /** The name of a choice in the app's language (the web's built-in names, or a shared sound's name). */
    fun name(id: String, shared: Map<String, String> = emptyMap()): String = when (id) {
        NeedsYouSoundRules.SYSTEM -> tr("System sound")
        "chime" -> tr("Chime")
        "pop" -> tr("Pop")
        "ding" -> tr("Ding")
        "marimba" -> tr("Marimba")
        "arpeggio" -> tr("Arpeggio")
        "knock" -> tr("Knock")
        else -> shared[id] ?: _pickName.value?.takeIf { id == _pick.value } ?: tr("Chime")
    }

    /** Makes the task channel of [base] for the current choice (name and look from [make]) and deletes its others. */
    fun makeChannel(ctx: Context, nm: NotificationManager, base: String, make: (id: String) -> NotificationChannel) {
        load(ctx)
        val id = channel(ctx, base)
        val ch = make(id)
        when {
            !_on.value -> ch.setSound(null, null)
            _pick.value != NeedsYouSoundRules.SYSTEM -> ch.setSound(
                uri(ctx, _pick.value),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
            )
        }
        nm.createNotificationChannel(ch)
        val stale = (NeedsYouSoundRules.allChannelIds(base) +
            runCatching { nm.notificationChannels.map { it.id }.filter { it == base || it.startsWith("$base-") } }.getOrDefault(emptyList()))
            .distinct()
            .filter { it != id }
        stale.forEach { runCatching { nm.deleteNotificationChannel(it) } }
    }

    /** Plays a choice once, as picking a sound does on the web. */
    fun preview(ctx: Context, id: String) {
        val cached = NeedsYouSoundRules.isShared(id) && findSharedFile(ctx, id) != null
        val clean = NeedsYouSoundRules.valid(id, sharedCached = cached)
        if (NeedsYouSoundRules.isShared(clean)) {
            val f = findSharedFile(ctx, clean)
            if (f != null) {
                runCatching {
                    player?.runCatching { stop(); release() }
                    player = MediaPlayer().apply {
                        setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build(),
                        )
                        setDataSource(f.absolutePath)
                        setOnCompletionListener { mp -> mp.release(); if (player === mp) player = null }
                        prepare()
                        start()
                    }
                }
                return
            }
        }
        runCatching { RingtoneManager.getRingtone(ctx, uri(ctx, clean))?.play() }
    }
}
