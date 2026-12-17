// Settings › Agent browser on a server: the Chrome on this server that agents use for websites. Its live view, one row
// for the residential IP and the sites that go through it, and one for the sites whose sign-ins are wiped after each
// task. Both have a page of their own inside it, like on the phone apps: Settings › Agent browser › Residential IP
// (`residential-ip`, ResidentialIpPage) and › Sign out after each task
// (`browser-signout`, GET/POST /api/browser/sensitive, server/sensitive.ts; only an admin changes that list).
// A single computer shows MacBrowserDialog (web/Browser.tsx) under the same name.
import { useEffect, useState } from "react";
import { api, type HomeIpStatus, type SensitiveSites } from "./api.ts";
import { useT } from "./i18n.ts";
import { amAdmin } from "./team.ts";
import { SetGroup, SetRow, SetSwitch, SetTitle } from "./Settings.tsx";
import { Input } from "./components/ui/input.tsx";
import { Button, CloseX, Highlight, Notice, SearchEmpty, SearchField, Select, Shimmer, SkeletonRows } from "./ui.tsx";

import { filterBy } from "./search.ts";

type Routes = { defaultExit: string; exits: string[]; sites: Record<string, string>; careful: string[] };

/** A site as people type it: a host name without scheme, path or "www.". Empty when it is no host name. */
export function siteOf(text: string): string {
  const h = text.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^www\./, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : "";
}

/** An exit's name for people. */
function useExitName() {
  const tr = useT();
  return (exit: string, short = false) =>
    exit === "careful" ? (short ? tr("Residential IP") : tr("Residential IP, paced like a person")) : exit === "default" ? tr("Default") : exit;
}

export function AgentBrowserPage({ onOpenLive, onSignOut, onResidential }: { onOpenLive: () => void; onSignOut: () => void; onResidential: () => void }) {
  const tr = useT();
  const exitName = useExitName();
  const [routes, setRoutes] = useState<Routes | null>(null);
  const [sensitive, setSensitive] = useState<SensitiveSites | null>(null);
  const [homeIp, setHomeIp] = useState<HomeIpStatus | null>(null);
  const [error, setError] = useState("");

  const load = () => {
    setError("");
    api.browserRoutes().then(setRoutes, (e: Error) => setError(e.message));
    api.homeIp().then(setHomeIp, () => setHomeIp(null));
    api.sensitiveSites().then(setSensitive, () => setSensitive({ sites: [], canEditSites: false }));
  };
  useEffect(load, []);

  // One line for the Residential IP row: whether it is set up and how many sites go through it (other exits of the
  // server's own, if any, after it).
  const counts = new Map<string, number>();
  for (const exit of Object.values(routes?.sites ?? {})) counts.set(exit, (counts.get(exit) ?? 0) + 1);
  const others = [...counts].filter(([exit]) => exit !== "careful").map(([exit, n]) => tr("{n} sites through {exit}", { n, exit: exitName(exit, true) }));
  const residential = !homeIp || !routes
    ? <Shimmer>{tr("Loading…")}</Shimmer>
    : [
        !homeIp.set ? tr("Not set up") : homeIp.always ? tr("On for every site") : tr("On for {n} sites", { n: counts.get("careful") ?? 0 }),
        ...others,
      ].join(" · ");
  // One line for the sign-out row: how many sites are signed out after each task.
  const signOutSummary = !sensitive
    ? <Shimmer>{tr("Loading…")}</Shimmer>
    : sensitive.sites.length === 0
      ? tr("No sites yet")
      : sensitive.sites.length === 1
        ? tr("{n} site", { n: 1 })
        : tr("{n} sites", { n: sensitive.sites.length });

  return (
    <>
      <SetTitle title={tr("Agent browser")} sub={tr("The Chrome on this server that agents use for websites. Sign-ins made there stay for later chats.")} />
      <SetGroup>
        <SetRow label={tr("Live view")} sub={tr("Watch the agents, sign in to a site yourself, paste a key")}>
          <Button variant="primary" size="sm" onClick={onOpenLive} tip={tr("Open the live view · ⇧B")} kbd="⇧B">
            {tr("Open")}
          </Button>
        </SetRow>
        <SetRow
          label={tr("Residential IP")}
          status={residential}
          tip={tr("A residential internet address for the server browser: sites that ban accounts or block servers then see a residential connection, not a datacenter. Also the list of sites that go through it.")}
        >
          <Button variant={homeIp && !homeIp.set ? "primary" : "outline"} size="sm" onClick={onResidential} tip={tr("Residential IP")}>
            {homeIp && !homeIp.set ? tr("Set up") : tr("Open ›")}
          </Button>
        </SetRow>
        <SetRow
          label={tr("Sign out after each chat")}
          status={signOutSummary}
          tip={tr("Production dashboards and other sensitive sites: their sign-ins are deleted when a chat's turn ends, so no agent stays signed in.")}
        >
          <Button variant="outline" size="sm" onClick={onSignOut} tip={tr("Sign out after each chat")}>
            {tr("Open ›")}
          </Button>
        </SetRow>
      </SetGroup>

      {error && (
        <Notice tone="danger" action={<Button variant="outline" size="sm" onClick={load}>{tr("Try again")}</Button>}>
          {error}
        </Notice>
      )}
    </>
  );
}

/** Settings › Agent browser › Sign out after each task (`browser-signout`, a page of its own like Residential IP): the sites whose sign-ins are deleted when a task's turn ends, each a row with a ×, and Add a site. Only who
 *  may edit the list (an admin) changes it. */
export function SignOutSitesPage({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const [sensitive, setSensitive] = useState<SensitiveSites | null>(null);
  const [error, setError] = useState("");
  const [newSensitive, setNewSensitive] = useState("");
  const [busy, setBusy] = useState("");

  const load = () => {
    setError("");
    api.sensitiveSites().then(setSensitive, (e: Error) => setError(e.message));
  };
  useEffect(load, []);

  const saveSensitive = async (sites: string[]) => {
    setBusy("sensitive");
    try {
      setSensitive(await api.setSensitiveSites({ sites }));
      return true;
    } catch (e) {
      flash((e as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };

  const addSensitive = async () => {
    const site = siteOf(newSensitive);
    if (!site || !sensitive) return flash(tr("Type a site such as example.com"));
    if (sensitive.sites.includes(site)) return setNewSensitive("");
    if (await saveSensitive([...sensitive.sites, site])) setNewSensitive("");
  };

  return (
    <>
      <SetTitle title={tr("Sign out after each chat")} sub={tr("Production dashboards and other sensitive sites: their sign-ins are deleted when a chat's turn ends, so no agent stays signed in.")} />

      {error && (
        <Notice tone="danger" action={<Button variant="outline" size="sm" onClick={load}>{tr("Try again")}</Button>}>
          {error}
        </Notice>
      )}

      <SetGroup foot={sensitive && !sensitive.canEditSites ? tr("Only an admin changes this list.") : undefined}>
        {!sensitive ? (
          !error && <SkeletonRows variant="settings" rows={3} label={tr("Loading…")} trailing="value" />
        ) : sensitive.sites.length === 0 ? (
          <SetRow label={tr("No sites yet")} />
        ) : (
          sensitive.sites.map((site) => (
            <SetRow key={site} label={site}>
              {sensitive.canEditSites && <CloseX label={tr("Remove {site}", { site })} tip={tr("Remove")} disabled={busy === "sensitive"} onClick={() => void saveSensitive(sensitive.sites.filter((s) => s !== site))} />}
            </SetRow>
          ))
        )}
        {sensitive?.canEditSites && (
          <SetRow label={tr("Add a site")}>
            <Input value={newSensitive} onChange={(e) => setNewSensitive(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addSensitive()} placeholder="dashboard.example.com" aria-label={tr("Site address")} className="w-52" />
            <Button size="sm" disabled={!newSensitive.trim() || busy === "sensitive"} onClick={() => void addSensitive()}>
              {tr("Add")}
            </Button>
          </SetRow>
        )}
      </SetGroup>
    </>
  );
}

/** Settings › Agent browser › Residential IP (`residential-ip`; until 2026-12 two pages, Home IP and Network exit per
 *  site): the residential proxy (IPRoyal recommended) that is the careful exit (server/homeip.ts) and the sites that go
 *  through it (GET/POST /api/browser/routes, server/browsernet.ts). Not set up: the provider and one field for its address
 *  with the login (an admin's own hand); Taskdesk checks it and puts the recommended sites of server/hardsites.ts on it.
 *  Set up: where it comes from, Every site, the sites on it (a recommended one says why), the recommended ones taken off
 *  (Add puts one back) and Add a site. A server with more exits of its own (TASKDESK_BROWSER_EXITS) lists their sites
 *  below, a menu per row moves a site between them. A search once the list is long. */
export function ResidentialIpPage({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const exitName = useExitName();
  const [st, setSt] = useState<HomeIpStatus | null>(null);
  const [routes, setRoutes] = useState<Routes | null>(null);
  const [error, setError] = useState("");
  const [address, setAddress] = useState("");
  const [newSite, setNewSite] = useState("");
  const [newExit, setNewExit] = useState("careful");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const admin = amAdmin();

  const loadRoutes = () =>
    api.browserRoutes().then((r) => {
      setRoutes(r);
      // The exit a new site goes to: careful (the residential IP) where the server has it, else its first own exit.
      const own = r.exits.filter((x) => x !== "default");
      setNewExit((x) => (own.includes(x) ? x : own.includes("careful") ? "careful" : own[0] ?? ""));
    }, (e: Error) => setError(e.message));
  const load = () => {
    setError("");
    api.homeIp().then(setSt, (e: Error) => setError(e.message));
    void loadRoutes();
  };
  useEffect(load, []);

  const save = async (body: Parameters<typeof api.setHomeIp>[0], key: string, done?: (r: HomeIpStatus & { ip?: string }) => string) => {
    setBusy(key);
    try {
      const r = await api.setHomeIp(body);
      setSt(r);
      if (done) flash(done(r));
      void loadRoutes(); // setting it up puts the recommended sites on it
      return true;
    } catch (e) {
      flash((e as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };

  const setUp = async () => {
    if (!address.trim()) return;
    if (await save({ upstream: address.trim() }, "setup", (r) => tr("The residential IP works: sites now see {ip}", { ip: r.ip ?? "?" }))) setAddress("");
  };

  const route = async (site: string, exit: string) => {
    setBusy(site);
    try {
      setRoutes(await api.browserRoute(site, exit));
      api.homeIp().then(setSt, () => {}); // a recommended site's switch follows its route
      flash(exit === "default" ? tr("{site} uses the default exit again", { site }) : tr("{site} goes out through {exit}", { site, exit: exitName(exit, true) }));
      return true;
    } catch (e) {
      flash((e as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };

  const addRoute = async () => {
    const site = siteOf(newSite);
    if (!site) return flash(tr("Type a site such as example.com"));
    if (await route(site, newExit)) setNewSite("");
  };

  const own = (routes?.exits ?? []).filter((x) => x !== "default");
  const ownOptions = own.map((x) => ({ value: x, label: exitName(x) }));
  const hard = new Map((st?.sites ?? []).map((x) => [x.site, x]));
  const why = (site: string) => {
    const h = hard.get(site);
    return h ? `${h.who} · ${h.why === "locks" ? tr("may lock accounts signed in from a server") : tr("often blocks servers")}` : undefined;
  };
  const all = Object.entries(routes?.sites ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const shown = filterBy(all, query, ([site]) => site);
  const exits = [...new Set(all.map(([, exit]) => exit))].sort((a, b) => (a === "careful" ? -1 : b === "careful" ? 1 : a.localeCompare(b)));
  // Recommended sites the admin took off (or routed elsewhere): one Add each puts it back on the residential IP.
  const offHard = st?.set && !st.always ? filterBy(st.sites.filter((x) => !x.on && !routes?.sites[x.site]), query, (x) => x.site) : [];
  const defaultText = !routes
    ? <Shimmer>{tr("Loading…")}</Shimmer>
    : st?.always
      ? tr("Through the residential IP")
      : routes.defaultExit.startsWith("direct") ? tr("The server's own internet address") : tr("The server's default proxy");

  return (
    <>
      <SetTitle title={tr("Residential IP")} sub={tr("A residential internet address for the server browser. Sites that ban accounts or block servers see a residential connection instead of a datacenter, and agents act at a person's pace there.")} />

      {error && (
        <Notice tone="danger" action={<Button variant="outline" size="sm" onClick={load}>{tr("Try again")}</Button>}>
          {error}
        </Notice>
      )}

      {!st ? (
        !error && <SkeletonRows variant="settings" rows={3} label={tr("Loading…")} trailing="value" />
      ) : !st.set ? (
        <SetGroup
          title={tr("Set up")}
          foot={st.canEdit ? tr("Buy one static residential (ISP) proxy, best in your own country, and paste its address with the login. Taskdesk checks it, then puts the recommended sites on it. The login stays on this server and never shows again.") : tr("Only an admin of this server sets up the residential IP.")}
        >
          <SetRow label={tr("Recommended provider")} status={`${st.provider.name} · ${tr(st.provider.product)}`}>
            <Button variant="outline" size="sm" onClick={() => window.open(st.provider.url, "_blank", "noopener")} tip={st.provider.url}>
              {tr("Open {name}", { name: st.provider.name })}
            </Button>
          </SetRow>
          {st.canEdit && (
            <SetRow label={tr("Proxy address")}>
              <Input type="password" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void setUp()} placeholder="http://user:password@host:port" aria-label={tr("Proxy address")} className="w-60" />
              <Button variant="primary" size="sm" disabled={!address.trim() || !!busy} busy={busy === "setup"} onClick={() => void setUp()}>
                {tr("Check and save")}
              </Button>
            </SetRow>
          )}
        </SetGroup>
      ) : (
        <SetGroup>
          <SetRow label={tr("Proxy")} status={`${st.host ?? ""} · ${st.source === "server" ? tr("set up by this server's settings") : tr("set up here")}`}>
            {st.source === "app" && st.canEdit && (
              <Button variant="outline" size="sm" disabled={!!busy} busy={busy === "remove"} onClick={() => void save({ remove: true }, "remove", () => tr("Residential IP removed: sites use the server's own address again"))}>
                {tr("Remove")}
              </Button>
            )}
          </SetRow>
          <SetSwitch
            label={tr("Every site through the residential IP")}
            on={st.always}
            disabled={!admin || !!busy}
            onChange={(v) => void save({ always: v }, "always")}
            tip={tr("Off: only the sites below. On: every site, and the list below no longer matters.")}
          />
        </SetGroup>
      )}

      <SetGroup title={tr("Sites")} foot={admin ? tr("A site with a hard bot check (Cloudflare and similar) works better through the residential IP. Agents may move a site there themselves when they hit a check.") : tr("Only an admin changes this list.")}>
        <SetRow label={tr("All other sites")} status={defaultText} />
        {admin && routes && own.length > 0 && newExit && (
          <SetRow label={tr("Add a site")}>
            <Input value={newSite} onChange={(e) => setNewSite(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addRoute()} placeholder="example.com" aria-label={tr("Site address")} className="w-44" />
            {ownOptions.length > 1 && <Select value={newExit} options={ownOptions} onChange={setNewExit} ariaLabel={tr("Exit")} />}
            <Button size="sm" disabled={!newSite.trim() || !!busy} onClick={() => void addRoute()}>
              {tr("Add")}
            </Button>
          </SetRow>
        )}
        {(all.length > 12 || query) && (
          <SetRow label={tr("Find a site")}>
            <SearchField size="sm" value={query} onChange={setQuery} placeholder={tr("Search {n} sites", { n: all.length })} className="w-52" />
          </SetRow>
        )}
      </SetGroup>

      {exits.map((exit) => {
        const sites = shown.filter(([, x]) => x === exit);
        if (!sites.length) return null;
        return (
          <SetGroup key={exit} title={`${exitName(exit)} · ${sites.length}`}>
            {sites.map(([site]) => (
              <SetRow key={site} label={<Highlight text={site} query={query} />} status={exit === "careful" ? why(site) : undefined}>
                {admin && (
                  <>
                    {own.length > 1 && <Select value={exit} options={ownOptions.some((o) => o.value === exit) ? ownOptions : [...ownOptions, { value: exit, label: exit }]} onChange={(x) => void route(site, x)} ariaLabel={tr("Exit for {site}", { site })} disabled={busy === site} />}
                    <CloseX label={tr("Remove {site}", { site })} tip={tr("Back to the default exit")} disabled={busy === site} onClick={() => void route(site, "default")} />
                  </>
                )}
              </SetRow>
            ))}
          </SetGroup>
        );
      })}

      {offHard.length > 0 && (
        <SetGroup title={`${tr("Recommended, taken off")} · ${offHard.length}`} foot={tr("These go out the server's own way, and Taskdesk does not warn about them again.")}>
          {offHard.map((x) => (
            <SetRow key={x.site} label={<Highlight text={x.site} query={query} />} status={why(x.site)}>
              {admin && (
                <Button variant="outline" size="sm" disabled={busy === x.site} busy={busy === x.site} onClick={() => void route(x.site, "careful")}>
                  {tr("Add")}
                </Button>
              )}
            </SetRow>
          ))}
        </SetGroup>
      )}
      {query.trim() && shown.length === 0 && offHard.length === 0 && <SearchEmpty query={query} things={tr("sites")} onClear={() => setQuery("")} />}
    </>
  );
}
