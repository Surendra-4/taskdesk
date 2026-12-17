package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.MeshDevice
import dev.taskdesk.mobile.api.Place
import kotlin.math.ceil

/**
 * Settings › Environments (ui/DevicesScreen.kt, ui/EnvMapView.kt): the pure parts, a port of web/envmap.ts. The web
 * (envmap.test.ts), the iPhone (EnvMapTests) and EnvMapTest run the same cases, web/envmap.cases.json: change them
 * together. One list of every machine the person has: the server, their computers and phones on the Taskdesk network,
 * and the machines agents reach over SSH. The map centres the Taskdesk service host inside the network area. An SSH
 * environment sits outside it with an "SSH" line. The list under the map groups the same devices. Kinds, states and
 * places are the web's words ("server", "working", "net", …), so the cases compare as they are.
 */
object EnvMap {
    /** A server this device keeps in its list (the saved servers, ServerChoice). */
    data class MapServer(val id: String, val name: String, val host: String, val current: Boolean)

    /** This device when the network does not name it: "computer" or "phone", and a name. */
    data class Client(val kind: String, val name: String)

    /**
     * `hub`: what the place "mac" (the service this app talks to) is: "me" (Taskdesk on this device; never on a phone),
     * "server" or "computer" (a computer's own Taskdesk the phone is paired with). `hubName`: its name while there is no
     * place for it yet.
     */
    data class EnvInput(
        val places: List<Place>,
        val devices: List<MeshDevice>,
        val servers: List<MapServer>,
        val hub: String,
        val hubName: String,
        val client: Client,
    )

    /**
     * One machine. `kind`: server, computer, phone, ssh. `state`: working (tasks run there), online, offline, unknown (a
     * saved server nobody asked: no badge). `where`: net (inside the network's area), ssh (outside, an SSH line), list (only
     * in the list: another saved server). `netName`: its name on the network when that is not already its name (the map's
     * This device card shows `netName ?: name`). `place`, `device`, `server`: the place (GET /api/places), the device of
     * the network, the saved server it is. `linked`: the place is the person's own computer (runs tasks, never the default).
     */
    data class EnvDevice(
        val id: String,
        val kind: String,
        val name: String,
        val state: String = "online",
        val tasks: Int = 0,
        val me: Boolean = false,
        val netName: String? = null,
        val isDefault: Boolean = false,
        val where: String = "net",
        val place: String? = null,
        val device: String? = null,
        val server: String? = null,
        val linked: Boolean = false,
        val ssh: String? = null,
        val host: String? = null,
        val lastSeen: String? = null,
        /** Free memory there in MB (a place that answered), for the row's number column. */
        val memMb: Double? = null,
        /** Why a place cannot be reached: the red line under its name. */
        val error: String? = null,
    )

    private const val AUTO = "auto"
    private const val HUB = "mac"
    val GROUPS = listOf("server", "computer", "phone", "ssh")

    private val Place.ok: Boolean get() = status?.ok != false
    private val Place.taskCount: Int get() = tasks ?: 0
    private val Place.sshHost: String? get() = ssh?.takeIf { it.isNotEmpty() }
    private fun Place.memOf(): Double? = if (ok) status?.memAvailableMb else null
    private fun Place.errOf(): String? = if (ok) null else status?.error ?: ""
    private fun placeState(p: Place): String = if (!p.ok) "offline" else if (p.taskCount > 0) "working" else "online"

    /** Every machine once, in the list's order: servers, computers, phones, SSH environments; this device first in its group. */
    fun envDevices(input: EnvInput): List<EnvDevice> {
        val places = input.places.filter { it.id != AUTO }
        val hubPlace = places.find { it.id == HUB }
        val own = places.filter { it.id != HUB && (it.mac == true || it.sshHost != null) }
        val others = places.filter { it.id != HUB && it.mac != true && it.sshHost == null }
        val out = mutableListOf<EnvDevice>()
        val current = input.servers.find { it.current }

        // The service this app talks to: a server, or the computer the phone is paired with.
        val hubName = hubPlace?.name ?: input.hubName
        val asServer = input.hub == "server" && current != null
        val hub = EnvDevice(
            id = "place:$HUB", kind = if (input.hub == "server") "server" else "computer", name = hubName,
            state = hubPlace?.let(::placeState) ?: "online", tasks = hubPlace?.taskCount ?: 0, me = input.hub == "me",
            isDefault = hubPlace?.default == true, place = HUB, memMb = hubPlace?.memOf(), error = hubPlace?.errOf(),
            server = if (asServer) current!!.id else null,
            host = if (asServer) current!!.host.takeIf { it.isNotEmpty() && it != hubName } else null,
        )
        out += hub
        for (p in others) out += EnvDevice(id = "place:${p.id}", kind = "server", name = p.name, place = p.id, isDefault = p.default, state = placeState(p), tasks = p.taskCount, memMb = p.memOf(), error = p.errOf())

        // The person's devices on the Taskdesk network; one that is their computer running tasks is that place, once.
        val used = mutableSetOf<String>()
        for (m in input.devices) {
            val p = m.place?.takeIf { it.isNotEmpty() }?.let { id -> own.find { it.id == id } }
            if (p != null) used += p.id
            val kind = when (m.kind) { "phone" -> "phone"; "server" -> "server"; else -> "computer" }
            val name = p?.name ?: m.name
            out += EnvDevice(
                id = "device:${m.id}", kind = kind, name = name, device = m.id,
                me = m.self == true && !hub.me,
                netName = m.name.takeIf { it.isNotEmpty() && it != name },
                lastSeen = if (m.online) null else m.lastSeen,
                place = p?.id, linked = p?.mac == true, isDefault = p?.default == true, tasks = p?.taskCount ?: 0, memMb = p?.memOf(), error = p?.errOf(),
                state = if (!m.online) "offline" else if (p != null && p.taskCount > 0) "working" else "online",
            )
        }
        // Computers and SSH machines that run tasks and are no device of the network.
        for (p in own) {
            if (p.id in used) continue
            val ssh = p.sshHost
            out += EnvDevice(
                id = "place:${p.id}", kind = if (ssh != null) "ssh" else "computer", name = p.name, place = p.id, linked = p.mac == true,
                isDefault = p.default, state = placeState(p), tasks = p.taskCount, ssh = ssh, where = if (ssh != null) "ssh" else "net",
                memMb = p.memOf(), error = p.errOf(),
            )
        }
        // This device, when the network did not name it: a phone without the network, an older server.
        if (out.none { it.me }) out += EnvDevice(id = "this", kind = input.client.kind, name = input.client.name, me = true)
        // The other servers this device keeps: only in the list (they are not in this network); switch to one or forget it.
        for (s in input.servers) {
            if (s.current) continue
            out += EnvDevice(id = "server:${s.id}", kind = "server", name = s.name, server = s.id, state = "unknown", where = "list", host = s.host.takeIf { it.isNotEmpty() && it != s.name })
        }
        // A stable sort: the groups' order, this device first in its group, else as added.
        return out.sortedBy { GROUPS.indexOf(it.kind) * 2 + if (it.me) 0 else 1 }
    }

    /** What a device's strip and ⋯ menu offer: "use", "switch", "remove". Phones only Remove; this device never Remove;
     *  Use for new tasks only for a place an admin may pick (never the person's own linked computer); Switch to another
     *  saved server. */
    fun actionsFor(d: EnvDevice, admin: Boolean, canForget: (String) -> Boolean): List<String> = buildList {
        if (d.kind != "phone" && d.place != null && !d.linked && admin) add("use")
        if (d.kind == "server" && d.server != null && d.where == "list") add("switch")
        if (!d.me && removeTarget(d, admin, canForget) != null) add("remove")
    }

    /** What Remove does: "device" (it leaves the network), "place" (the SSH machine goes: an admin's, while no task runs
     *  there), "server" (this device forgets the saved server). Null: nothing to remove. */
    fun removeTarget(d: EnvDevice, admin: Boolean, canForget: (String) -> Boolean): String? = when {
        d.me -> null
        d.device != null -> "device"
        d.kind == "ssh" && d.place != null && admin && d.tasks == 0 -> "place"
        d.server != null && canForget(d.server) -> "server"
        else -> null
    }

    // ---- The map ----

    data class Pt(val x: Double, val y: Double)
    data class Area(val x: Double, val y: Double, val w: Double, val h: Double, val r: Double)
    data class Line(val id: String, val x1: Double, val y1: Double, val x2: Double, val y2: Double, val state: String)
    data class Pill(val id: String, val x: Double, val y: Double)

    /** The world: its size, the network's area and label, each card's centre (`nodes`), the connection lines and
     *  "SSH" on each line that leaves the area (`pills`). */
    data class MapLayout(
        val w: Double, val h: Double, val area: Area, val label: Pt, val cardW: Double, val cardH: Double,
        val nodes: Map<String, Pt>, val lines: List<Line>, val pills: List<Pill>,
    )

    const val CARD_H = 56.0

    /**
     * The Taskdesk service host sits at the centre, with network devices in columns on either side.
     * SSH environments sit outside the network area, on the right when wide and below when narrow.
     */
    fun layoutMap(devices: List<EnvDevice>, wide: Boolean): MapLayout {
        val hub = devices.find { it.place == HUB }
        val inNet = devices.filter { it.where == "net" && it !== hub }
        val seq = listOf("server", "computer", "phone").flatMap { k -> inNet.filter { it.kind == k } }
        val half = (seq.size + 1) / 2
        val left = seq.take(half)
        val right = seq.drop(half)
        val ssh = devices.filter { it.where == "ssh" }
        val rows = maxOf(1, left.size, right.size)
        val nodes = LinkedHashMap<String, Pt>()
        val lines = mutableListOf<Line>()
        val pills = mutableListOf<Pill>()
        fun line(d: EnvDevice, c: Pt) {
            val p = nodes.getValue(d.id)
            lines += Line(d.id, c.x, c.y, p.x, p.y, d.state)
        }
        if (wide) {
            val spacing = if (rows == 2) 180.0 else 90.0
            val span = (rows - 1) * spacing
            val areaH = maxOf(144.0, span + 168, (ssh.size - 1) * 76 + CARD_H + 24)
            val c = Pt(316.0, 16 + areaH / 2)
            fun columnY(index: Int, count: Int) = c.y + (index - (count - 1) / 2.0) * spacing
            // Three rows or more put a card level with the host: the columns move out to keep a gap.
            val (lx, rx) = if (rows > 2) 110.0 to 522.0 else 130.0 to 502.0
            left.forEachIndexed { i, d -> nodes[d.id] = Pt(lx, columnY(i, left.size)) }
            right.forEachIndexed { i, d -> nodes[d.id] = Pt(rx, columnY(i, right.size)) }
            val sTop = c.y - ((ssh.size - 1) * 76.0) / 2
            ssh.forEachIndexed { i, d -> nodes[d.id] = Pt(770.0, sTop + i * 76) }
            if (hub != null) nodes[hub.id] = c
            for (d in seq) line(d, c)
            for (d in ssh) {
                val p = nodes.getValue(d.id)
                fun yAt(x: Double) = c.y + ((p.y - c.y) * (x - c.x)) / (p.x - c.x)
                line(d, Pt(616.0, yAt(616.0)))
                pills += Pill(d.id, 649.0, yAt(649.0))
            }
            return MapLayout(if (ssh.isNotEmpty()) 880.0 else 632.0, areaH + 32, Area(16.0, 16.0, 600.0, areaH, 36.0), Pt(36.0, 28.0), 176.0, CARD_H, nodes, lines, pills)
        }
        val topRows = (rows + 1) / 2
        fun rowY(i: Int): Double = if (i < topRows) 69.0 + i * 76 else 222.0 + (topRows - 1) * 76 + (i - topRows) * 76
        val c = Pt(190.0, 148.0 + (topRows - 1) * 76)
        left.forEachIndexed { i, d -> nodes[d.id] = Pt(96.0, rowY(i)) }
        right.forEachIndexed { i, d -> nodes[d.id] = Pt(284.0, rowY(i)) }
        val areaBottom = maxOf(c.y, rowY(rows - 1)) + CARD_H / 2 + 8
        ssh.forEachIndexed { i, d -> nodes[d.id] = Pt(190.0, areaBottom + 67 + i * 76) }
        if (hub != null) nodes[hub.id] = c
        for (d in seq + ssh) line(d, c)
        ssh.firstOrNull()?.let { pills += Pill(it.id, c.x, areaBottom + 16) }
        val h = if (ssh.isNotEmpty()) nodes.getValue(ssh.last().id).y + 41 else areaBottom + 8
        return MapLayout(380.0, h, Area(8.0, 8.0, 364.0, areaBottom - 8, 22.0), Pt(23.0, 19.0), 158.0, CARD_H, nodes, lines, pills)
    }

    /** The world's scale and offset in the view (`s`, `x`, `y`). */
    data class View(val s: Double, val x: Double, val y: Double)
    /** A fitted view and the height the view takes. */
    data class Fit(val s: Double, val x: Double, val y: Double, val h: Double) {
        val view: View get() = View(s, x, y)
    }

    /** The map fits the width in the page, or the whole viewport in full size. */
    fun fitView(viewW: Double, viewH: Double, worldW: Double, worldH: Double, full: Boolean = false): Fit {
        if (worldW == 0.0 || worldH == 0.0 || viewW == 0.0) return Fit(1.0, 0.0, 0.0, worldH)
        if (full) {
            val s = minOf((viewW - 32) / worldW, (viewH - 32) / worldH, 1.6)
            return Fit(s, (viewW - worldW * s) / 2, (viewH - worldH * s) / 2, viewH)
        }
        val s = minOf(1.0, viewW / worldW)
        val h = ceil(worldH * s)
        return Fit(s, (viewW - worldW * s) / 2, (h - worldH * s) / 2, h)
    }

    /** Zoom by a step around a point of the view, kept between 0.35 and 3. */
    fun zoomAt(v: View, factor: Double, at: Pt): View {
        val s = (v.s * factor).coerceIn(0.35, 3.0)
        val k = s / v.s
        return View(s, at.x - (at.x - v.x) * k, at.y - (at.y - v.y) * k)
    }
}
