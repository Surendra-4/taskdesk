package dev.taskdesk.mobile.push

import android.content.Context
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessaging
import dev.taskdesk.mobile.BuildConfig
import dev.taskdesk.mobile.Pairing
import dev.taskdesk.mobile.SavedServers
import dev.taskdesk.mobile.TaskdeskApp
import dev.taskdesk.mobile.api.Api
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/** The phone's FCM token on the server (POST /api/push, platform "fcm"), like ios/Taskdesk/Push.swift: with this phone's
 *  own switch (`muted`) and the kinds it does not want (`off`), both set in Settings › Profile › Notifications. */
object Push {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private const val PREFS = "push"
    private const val ENABLED = "enabled"
    private const val OFF = "off"

    private val _enabled = MutableStateFlow(true)
    private val _off = MutableStateFlow<Set<String>>(emptySet())
    private val _configured = MutableStateFlow<Boolean?>(null)
    private var loaded = false

    /** This phone's own switch: off, Taskdesk sends it nothing (server/push.ts `muted`). */
    val enabled: StateFlow<Boolean> get() = _enabled
    /** The kinds this phone does not want (server/push.ts `off`). Empty: every kind comes. */
    val off: StateFlow<Set<String>> get() = _off
    /** Whether Taskdesk can reach this phone (the last registration's `configured`; null: not known yet). */
    val configured: StateFlow<Boolean?> get() = _configured

    /** Reads the saved switches once (the first call that has a Context). */
    fun load(ctx: Context) {
        if (loaded) return
        loaded = true
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        _enabled.value = p.getBoolean(ENABLED, true)
        _off.value = p.getStringSet(OFF, emptySet())?.toSet().orEmpty()
    }

    /** Whether Android lets the app show notifications (Android 13+ asks; the person can turn it off any time). */
    fun osAllowed(ctx: Context) = NotificationManagerCompat.from(ctx).areNotificationsEnabled()

    /** What each server got last (token, switches) and when: a start or a return to the front sends again only what
     *  changed or is older than [AGAIN_MS]; one send per server at a time. */
    private val sent = mutableMapOf<String, Pair<String, Long>>()
    private val sending = mutableSetOf<String>()
    private const val AGAIN_MS = 10 * 60_000L

    /**
     * Sends the token to every saved server (docs/multi-server-push.md: notifications come from all of them), each with
     * its own `sid`: on every start and return to the front, after pairing, a switch and a changed setting (tokens
     * can change). A server that is not the current one is skipped (its node on the Taskdesk network would stop the
     * current one's); it was registered while it was current and stays registered.
     */
    fun register(ctx: Context, token: String? = null) {
        if (!TaskdeskApp.pushBuilt) return
        load(ctx)
        val current = SavedServers.current(ctx)
        for (e in SavedServers.list(ctx)) {
            if (e.id != current) continue
            val pairing = SavedServers.pairing(ctx, e.id) ?: continue
            scope.launch { send(ctx, e.id, pairing, token, current = e.id == current) }
        }
    }

    private suspend fun send(ctx: Context, sid: String, pairing: Pairing, token: String? = null, current: Boolean) {
        runCatching {
            val t = token ?: fcmToken() ?: return
            val muted = NotifyKinds.muted(_enabled.value, osAllowed(ctx))
            val off = NotifyKinds.offList(_off.value)
            val what = listOf(t, muted, off, pairing.token).joinToString("|")
            val now = System.currentTimeMillis()
            synchronized(sending) {
                val last = sent[sid]
                if (sid in sending || (last != null && last.first == what && now - last.second < AGAIN_MS)) return
                sending += sid
            }
            try {
                // This server's own sealing key (PushSeal): no server can seal notifications of another.
                val sealKey = PushSeal.keyBase64(ctx, sid)
                val r = Api(pairing).registerPush(
                    t, Build.MODEL ?: "Android", muted = muted, off = off,
                    key = sealKey, bundle = BuildConfig.APPLICATION_ID, project = BuildConfig.FCM_PROJECT_ID, sid = sid,
                )
                synchronized(sending) { sent[sid] = what to now }
                if (sealKey != null) PushSeal.told(ctx, sid)
                if (current) _configured.value = r
            } finally {
                synchronized(sending) { sending -= sid }
            }
        }
    }

    /** The notification tag of a task (docs/multi-server-push.md): `<sid8>:<taskId>`, the task alone without a sid. */
    fun tag(sid: String?, taskId: String): String = if (sid.isNullOrEmpty()) taskId else sid8(sid) + ":" + taskId

    /** The first 8 hex characters of SHA-256(sid), the same on the server, iOS and Android. */
    fun sid8(sid: String): String = java.security.MessageDigest.getInstance("SHA-256").digest(sid.toByteArray()).joinToString("") { "%02x".format(it) }.take(8)

    /** A removed server: its notifications on this phone go. */
    fun clearShown(ctx: Context, sid: String) {
        val prefix = sid8(sid) + ":"
        val nm = ctx.getSystemService(android.app.NotificationManager::class.java) ?: return
        runCatching { nm.activeNotifications.filter { it.tag?.startsWith(prefix) == true }.forEach { nm.cancel(it.tag, it.id) } }
    }

    /** The main switch. Kept when the server is not reachable now: the next start sends it. */
    fun setEnabled(ctx: Context, on: Boolean) {
        load(ctx)
        _enabled.value = on
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(ENABLED, on).apply()
        register(ctx)
    }

    /** One kind on or off. Kept when the server is not reachable now: the next start sends it. */
    fun setKind(ctx: Context, id: String, on: Boolean) {
        load(ctx)
        _off.value = if (on) _off.value - id else _off.value + id
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putStringSet(OFF, _off.value).apply()
        register(ctx)
    }

    /** A test notification to this person's phones (after sending the token again). Returns what to show. */
    suspend fun test(ctx: Context): String {
        val pairing = Pairing.load(ctx) ?: return dev.taskdesk.mobile.tr("Not connected.")
        SavedServers.current(ctx)?.let { id -> synchronized(sending) { sent.remove(id) }; send(ctx, id, pairing, current = true) }
        val r = runCatching { Api(pairing).pushTest() }.getOrNull()
        return NotifyKinds.testResult(r?.first, r?.second)
    }

    /** The FCM token, or null when Firebase cannot give one now. */
    private suspend fun fcmToken(): String? = suspendCancellableCoroutine { c ->
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { c.resume(it) }
            .addOnFailureListener { c.resume(null) }
    }

    /** A removed server stops pushing to this phone, and its own seal key goes (each server has its own). */
    suspend fun stop(ctx: Context, pairing: Pairing) {
        PushSeal.forget(ctx, dev.taskdesk.mobile.Servers.idOf(pairing))
        if (!TaskdeskApp.pushBuilt) return
        fcmToken()?.let { t -> runCatching { Api(pairing).removePush(t) } }
        synchronized(sending) { sent.remove(dev.taskdesk.mobile.Servers.idOf(pairing)) }
    }

    /** The last server is gone: it stops pushing, and the seal key goes (a new pairing gets a new key). */
    suspend fun unregister(ctx: Context, pairing: Pairing) {
        stop(ctx, pairing)
        _configured.value = null
        PushSeal.forget(ctx)
    }
}
