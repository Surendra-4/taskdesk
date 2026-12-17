// Settings › Environments (web/Environments.tsx): the pure parts, tested in envmap.test.ts with envmap.cases.json; the
// iPhone (ios/Taskdesk/EnvMap.swift, EnvMapTests) and Android (android/…/EnvMap.kt, EnvMapTest) run the same cases.
// One list of every machine you have: the server, your computers and phones on the Taskdesk network, and the machines
// agents reach over SSH. The map draws the Taskdesk network as one area with the Taskdesk service host at its centre;
// an SSH environment sits outside it, its line marked "SSH". The list under the map groups the same devices.

/** A place where agents run, as GET /api/places has it (web/api.ts Place). */
export type MapPlace = { id: string; name: string; ssh?: string; mac?: boolean; default: boolean; tasks: number; status: { ok: boolean; error?: string } };
/** A device of the Taskdesk network, as GET /api/mesh has it (web/api.ts MeshDevice). */
export type MapMeshDevice = { id: string; name: string; ip: string | null; online: boolean; lastSeen: string | null; place?: string | null; kind?: "phone" | "computer" | "server"; self?: boolean };
/** A server this device keeps in its list (ServerSwitch.tsx, the phone apps' saved servers). */
export type MapServer = { id: string; name: string; host: string; current: boolean };

export type EnvKind = "server" | "computer" | "phone" | "ssh";
/** Working: tasks run there. Online: reachable, idle. Offline: not reachable. Unknown: a saved server this device
 *  does not show (nobody asked it), so no state badge. */
export type EnvState = "working" | "online" | "offline" | "unknown";
/** Inside the Taskdesk network's area, outside it with an SSH line, or only in the list (another saved server). */
export type EnvWhere = "net" | "ssh" | "list";

export type EnvDevice = {
  id: string;
  kind: EnvKind;
  name: string;
  state: EnvState;
  tasks: number;
  /** the device you use Taskdesk on */
  me: boolean;
  /** its name on the network ("alex-macbook") when that is not already its name; the map's This device card shows
   *  `netName ?? name` under "This device" */
  netName: string | null;
  /** new tasks run here */
  isDefault: boolean;
  where: EnvWhere;
  /** the place (GET /api/places) it is, the device of the network, the saved server */
  place: string | null;
  device: string | null;
  server: string | null;
  /** the place is the person's own computer (it runs tasks, never the default) */
  linked: boolean;
  ssh: string | null;
  host: string | null;
  lastSeen: string | null;
};

export type EnvInput = {
  places: MapPlace[];
  devices: MapMeshDevice[];
  servers: MapServer[];
  /** what the place "mac" (the service this app talks to) is to you: this device itself (Taskdesk on this
   *  computer), a server, or a computer you paired (the phone apps on a Mac) */
  hub: "me" | "server" | "computer";
  /** the hub's name when there is no place for it yet */
  hubName: string;
  /** this device when the network does not name it (a browser, an older server, no network): its kind and a name */
  client: { kind: "computer" | "phone"; name: string };
};

/** What saving an SSH place keeps from it (rename, undo remove): its folder and custom Claude binary path. */
export function placeSaveBody(p: { id?: string; ssh?: string; home?: string; claude?: string }, name: string): { id?: string; name: string; ssh: string; home?: string; claude?: string } | null {
  if (!p.ssh) return null;
  return { ...(p.id ? { id: p.id } : {}), name, ssh: p.ssh, ...(p.home ? { home: p.home } : {}), ...(p.claude ? { claude: p.claude } : {}) };
}

const AUTO = "auto";
const HUB = "mac";
export const GROUPS: EnvKind[] = ["server", "computer", "phone", "ssh"];

const placeState = (p: MapPlace): EnvState => (!p.status.ok ? "offline" : p.tasks > 0 ? "working" : "online");
const blank = (id: string, kind: EnvKind, name: string): EnvDevice => ({ id, kind, name, state: "online", tasks: 0, me: false, netName: null, isDefault: false, where: "net", place: null, device: null, server: null, linked: false, ssh: null, host: null, lastSeen: null });

/** Every machine once, in the list's order: servers, computers, phones, SSH environments; this device first in its group. */
export function envDevices(input: EnvInput): EnvDevice[] {
  const places = input.places.filter((p) => p.id !== AUTO);
  const hubPlace = places.find((p) => p.id === HUB);
  const own = places.filter((p) => p.id !== HUB && (p.mac || p.ssh));
  const others = places.filter((p) => p.id !== HUB && !p.mac && !p.ssh);
  const out: EnvDevice[] = [];
  const current = input.servers.find((s) => s.current);

  // The service this app talks to: a server, this computer itself, or the computer the phone is paired with.
  const hub = blank(`place:${HUB}`, input.hub === "server" ? "server" : "computer", hubPlace?.name ?? input.hubName);
  hub.place = HUB;
  hub.isDefault = !!hubPlace?.default;
  hub.state = hubPlace ? placeState(hubPlace) : "online";
  hub.tasks = hubPlace?.tasks ?? 0;
  hub.me = input.hub === "me";
  if (input.hub === "server" && current) {
    hub.server = current.id;
    hub.host = current.host && current.host !== hub.name ? current.host : null;
  }
  out.push(hub);
  for (const p of others) {
    const d = blank(`place:${p.id}`, "server", p.name);
    Object.assign(d, { place: p.id, isDefault: p.default, state: placeState(p), tasks: p.tasks });
    out.push(d);
  }

  // The person's devices on the Taskdesk network; one that is their computer running tasks is that place, once.
  const used = new Set<string>();
  for (const m of input.devices) {
    const p = m.place ? own.find((x) => x.id === m.place) : undefined;
    if (p) used.add(p.id);
    const kind: EnvKind = m.kind === "phone" ? "phone" : m.kind === "server" ? "server" : "computer";
    const d = blank(`device:${m.id}`, kind, p?.name ?? m.name);
    d.device = m.id;
    d.me = !!m.self && !hub.me;
    d.netName = m.name && m.name !== d.name ? m.name : null;
    d.lastSeen = m.online ? null : m.lastSeen;
    if (p) Object.assign(d, { place: p.id, linked: !!p.mac, isDefault: p.default, tasks: p.tasks });
    d.state = !m.online ? "offline" : p && p.tasks > 0 ? "working" : "online";
    out.push(d);
  }
  // Computers and SSH machines that run tasks and are no device of the network.
  for (const p of own) {
    if (used.has(p.id)) continue;
    const d = blank(`place:${p.id}`, p.ssh ? "ssh" : "computer", p.name);
    Object.assign(d, { place: p.id, linked: !!p.mac, isDefault: p.default, state: placeState(p), tasks: p.tasks, ssh: p.ssh ?? null, where: p.ssh ? "ssh" : "net" });
    out.push(d);
  }
  // This device, when the network did not name it: a browser on a server, a phone without the network.
  if (!out.some((d) => d.me)) {
    const me = blank("this", input.client.kind, input.client.name);
    me.me = true;
    out.push(me);
  }
  // The other servers this device keeps: only in the list (they are not in this network); switch to one or forget it.
  for (const s of input.servers) {
    if (s.current) continue;
    const d = blank(`server:${s.id}`, "server", s.name);
    Object.assign(d, { server: s.id, state: "unknown", where: "list", host: s.host && s.host !== s.name ? s.host : null });
    out.push(d);
  }
  const rank = (d: EnvDevice) => GROUPS.indexOf(d.kind) * 2 + (d.me ? 0 : 1);
  return out.map((d, i) => ({ d, i })).sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i).map((x) => x.d);
}

export type EnvAction = "use" | "switch" | "remove";

/** What a device's strip and ⋯ menu offer. Phones only Remove; this device never Remove; Use for new tasks only for a
 *  place an admin may pick (never the person's own linked computer); Switch to another saved server. */
export function actionsFor(d: EnvDevice, ctx: { admin: boolean; canForget: (serverId: string) => boolean }): EnvAction[] {
  const a: EnvAction[] = [];
  if (d.kind !== "phone" && d.place && !d.linked && ctx.admin) a.push("use");
  if (d.kind === "server" && d.server && d.where === "list") a.push("switch");
  if (!d.me && removeTarget(d, ctx)) a.push("remove");
  return a;
}

/** What Remove does: the device leaves the network, the SSH machine goes (an admin's, while no task runs there), or
 *  this device forgets the saved server. Null: nothing to remove. */
export function removeTarget(d: EnvDevice, ctx: { admin: boolean; canForget: (serverId: string) => boolean }): "device" | "place" | "server" | null {
  if (d.me) return null;
  if (d.device) return "device";
  if (d.kind === "ssh" && d.place && ctx.admin && d.tasks === 0) return "place";
  if (d.server && ctx.canForget(d.server)) return "server";
  return null;
}

// ---- The map ----

export type Pt = { x: number; y: number };
export type MapLayout = {
  w: number;
  h: number;
  area: { x: number; y: number; w: number; h: number; r: number };
  label: Pt;
  cardW: number;
  cardH: number;
  /** each device's card centre */
  nodes: Record<string, Pt>;
  lines: { id: string; x1: number; y1: number; x2: number; y2: number; state: EnvState }[];
  /** "SSH" on each line that leaves the area */
  pills: { id: string; x: number; y: number }[];
};

export const CARD_H = 56;

/**
 * The Taskdesk service host sits at the centre, with network devices in columns on either side.
 * SSH environments sit outside the network area, on the right when wide and below when narrow.
 */
export function layoutMap(devices: EnvDevice[], wide: boolean): MapLayout {
  const hub = devices.find((d) => d.place === HUB);
  const inNet = devices.filter((d) => d.where === "net" && d !== hub);
  const order: EnvKind[] = ["server", "computer", "phone"];
  const seq = order.flatMap((k) => inNet.filter((d) => d.kind === k));
  const half = Math.ceil(seq.length / 2);
  const left = seq.slice(0, half);
  const right = seq.slice(half);
  const ssh = devices.filter((d) => d.where === "ssh");
  const rows = Math.max(1, left.length, right.length);
  const nodes: Record<string, Pt> = {};
  const lines: MapLayout["lines"] = [];
  const pills: MapLayout["pills"] = [];
  const line = (d: EnvDevice, c: Pt) => {
    const p = nodes[d.id];
    lines.push({ id: d.id, x1: c.x, y1: c.y, x2: p.x, y2: p.y, state: d.state });
  };
  if (wide) {
    const spacing = rows === 2 ? 180 : 90;
    const span = (rows - 1) * spacing;
    const areaH = Math.max(144, span + 168, (ssh.length - 1) * 76 + CARD_H + 24);
    const c = { x: 316, y: 16 + areaH / 2 };
    const columnY = (index: number, count: number) => c.y + (index - (count - 1) / 2) * spacing;
    // Three rows or more put a card level with the host: the columns move out to keep a gap.
    const [lx, rx] = rows > 2 ? [110, 522] : [130, 502];
    left.forEach((d, i) => (nodes[d.id] = { x: lx, y: columnY(i, left.length) }));
    right.forEach((d, i) => (nodes[d.id] = { x: rx, y: columnY(i, right.length) }));
    const sTop = c.y - ((ssh.length - 1) * 76) / 2;
    ssh.forEach((d, i) => (nodes[d.id] = { x: 770, y: sTop + i * 76 }));
    if (hub) nodes[hub.id] = c;
    for (const d of seq) line(d, c);
    for (const d of ssh) {
      const p = nodes[d.id];
      const yAt = (x: number) => c.y + ((p.y - c.y) * (x - c.x)) / (p.x - c.x);
      // The SSH connection starts at the network border so it can clear the right column.
      line(d, { x: 616, y: yAt(616) });
      pills.push({ id: d.id, x: 649, y: yAt(649) });
    }
    return { w: ssh.length ? 880 : 632, h: areaH + 32, area: { x: 16, y: 16, w: 600, h: areaH, r: 36 }, label: { x: 36, y: 28 }, cardW: 176, cardH: CARD_H, nodes, lines, pills };
  }
  const topRows = Math.ceil(rows / 2);
  const rowY = (i: number) => (i < topRows ? 69 + i * 76 : 222 + (topRows - 1) * 76 + (i - topRows) * 76);
  const c = { x: 190, y: 148 + (topRows - 1) * 76 };
  left.forEach((d, i) => (nodes[d.id] = { x: 96, y: rowY(i) }));
  right.forEach((d, i) => (nodes[d.id] = { x: 284, y: rowY(i) }));
  const areaBottom = Math.max(c.y, rowY(rows - 1)) + CARD_H / 2 + 8;
  ssh.forEach((d, i) => (nodes[d.id] = { x: 190, y: areaBottom + 67 + i * 76 }));
  if (hub) nodes[hub.id] = c;
  for (const d of [...seq, ...ssh]) line(d, c);
  // The SSH cards share the same vertical connection in the narrow map.
  if (ssh.length) pills.push({ id: ssh[0].id, x: c.x, y: areaBottom + 16 });
  const h = ssh.length ? nodes[ssh[ssh.length - 1].id].y + 41 : areaBottom + 8;
  return { w: 380, h, area: { x: 8, y: 8, w: 364, h: areaBottom - 8, r: 22 }, label: { x: 23, y: 19 }, cardW: 158, cardH: CARD_H, nodes, lines, pills };
}

export type View = { s: number; x: number; y: number };

/** The map in the page: fits the width, with height determined by the layout. Full size (`full`): the whole map
 *  in the view with a margin, up to 1.6×, centred. */
export function fitView(view: { w: number; h: number }, world: { w: number; h: number }, full = false): View & { h: number } {
  if (!world.w || !world.h || !view.w) return { s: 1, x: 0, y: 0, h: world.h };
  if (full) {
    const s = Math.min((view.w - 32) / world.w, (view.h - 32) / world.h, 1.6);
    return { s, x: (view.w - world.w * s) / 2, y: (view.h - world.h * s) / 2, h: view.h };
  }
  const s = Math.min(1, view.w / world.w);
  const h = Math.ceil(world.h * s);
  return { s, x: (view.w - world.w * s) / 2, y: (h - world.h * s) / 2, h };
}

/** Zoom by a step around a point of the view, kept between 0.35 and 3. */
export function zoomAt(v: View, factor: number, at: Pt): View {
  const s = Math.min(3, Math.max(0.35, v.s * factor));
  const k = s / v.s;
  return { s, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k };
}
