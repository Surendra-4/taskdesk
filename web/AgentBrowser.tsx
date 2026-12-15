// Settings › Agent browser on a server: the Chrome on this server that agents use for websites. Its live view, one row
// for the network exit each site goes through and one for the sites whose sign-ins are wiped after each task. Both lists
// have a page of their own inside it, like on the phone apps: Settings › Agent browser › Network exit per site
// (`browser-sites`, GET/POST /api/browser/routes, server/browsernet.ts) and › Sign out after each task
// (`browser-signout`, GET/POST /api/browser/sensitive, server/sensitive.ts; only an admin changes that list).
// A single computer shows MacBrowserDialog (web/Browser.tsx) under the same name.
import { useEffect, useState } from "react";
import { api, type SensitiveSites } from "./api.ts";
import { useT } from "./i18n.ts";
import { amAdmin } from "./team.ts";
import { SetGroup, SetRow, SetTitle } from "./Settings.tsx";
import { Input } from "./components/ui/input.tsx";
import { Button, CloseX, Notice, Select, Shimmer, SkeletonRows } from "./ui.tsx";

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
    exit === "careful" ? (short ? tr("Careful") : tr("Careful: home internet address, paced like a person")) : exit === "default" ? tr("Default") : exit;
}

export function AgentBrowserPage({ onOpenLive, onSites, onSignOut }: { onOpenLive: () => void; onSites: () => void; onSignOut: () => void }) {
  const tr = useT();
  const exitName = useExitName();
  const [routes, setRoutes] = useState<Routes | null>(null);
  const [sensitive, setSensitive] = useState<SensitiveSites | null>(null);
  const [error, setError] = useState("");

  const load = () => {
    setError("");
    api.browserRoutes().then(setRoutes, (e: Error) => setError(e.message));
    api.sensitiveSites().then(setSensitive, () => setSensitive({ sites: [], canEditSites: false }));
  };
  useEffect(load, []);

  // One line for the sites page's row: how many sites go out another way, by exit.
  const counts = new Map<string, number>();
  for (const exit of Object.values(routes?.sites ?? {})) counts.set(exit, (counts.get(exit) ?? 0) + 1);
  const summary = !routes
    ? <Shimmer>{tr("Loading…")}</Shimmer>
    : counts.size === 0
      ? tr("Every site uses the default exit")
      : [...counts].map(([exit, n]) => tr("{n} sites through {exit}", { n, exit: exitName(exit, true) })).join(" · ");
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
      <SetTitle title={tr("Agent browser")} sub={tr("The Chrome on this server that agents use for websites. Sign-ins made there stay for later tasks.")} />
      <SetGroup>
        <SetRow label={tr("Live view")} sub={tr("Watch the agents, sign in to a site yourself, paste a key")}>
          <Button variant="primary" size="sm" onClick={onOpenLive} tip={tr("Open the live view · ⇧B")} kbd="⇧B">
            {tr("Open")}
          </Button>
        </SetRow>
        <SetRow
          label={tr("Network exit per site")}
          status={summary}
          tip={tr("A site with a hard bot check (Cloudflare and similar) works better through the careful exit. Agents may move a site there themselves when they hit a check.")}
        >
          <Button variant="outline" size="sm" onClick={onSites} tip={tr("Network exit per site")}>
            {tr("Open ›")}
          </Button>
        </SetRow>
        <SetRow
          label={tr("Sign out after each task")}
          status={signOutSummary}
          tip={tr("Production dashboards and other sensitive sites: their sign-ins are deleted when a task's turn ends, so no agent stays signed in.")}
        >
          <Button variant="outline" size="sm" onClick={onSignOut} tip={tr("Sign out after each task")}>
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

/** Settings › Agent browser › Sign out after each task (`browser-signout`, a page of its own like Network exit per
 *  site): the sites whose sign-ins are deleted when a task's turn ends, each a row with a ×, and Add a site. Only who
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
      <SetTitle title={tr("Sign out after each task")} sub={tr("Production dashboards and other sensitive sites: their sign-ins are deleted when a task's turn ends, so no agent stays signed in.")} />

      {error && (
        <Notice tone="danger" action={<Button variant="outline" size="sm" onClick={load}>{tr("Try again")}</Button>}>
          {error}
        </Notice>
      )}

      <SetGroup foot={sensitive && !sensitive.canEditSites ? tr("Only an admin changes this list.") : undefined}>
        {!sensitive ? (
          !error && <SkeletonRows rows={3} label={tr("Loading…")} className="set-skel" />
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

/** Settings › Agent browser › Network exit per site: the sites that go out another way than the default, one group per
 *  exit, each site a plain row with a ×. A site's exit is picked when it is added; a menu per row only where the server
 *  has more than one exit besides the default (else it would only repeat Remove). A search once the list is long. */
export function BrowserSitesPage({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const exitName = useExitName();
  const [routes, setRoutes] = useState<Routes | null>(null);
  const [error, setError] = useState("");
  const [newSite, setNewSite] = useState("");
  const [newExit, setNewExit] = useState("careful");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");

  const load = () => {
    setError("");
    api.browserRoutes().then((r) => {
      setRoutes(r);
      // The exit a new site goes to: careful where the server has it, else its first exit besides the default.
      const own = r.exits.filter((x) => x !== "default");
      setNewExit((x) => (own.includes(x) ? x : own.includes("careful") ? "careful" : own[0] ?? ""));
    }, (e: Error) => setError(e.message));
  };
  useEffect(load, []);

  // The routes hold for everyone on the server: an admin changes them here (agents still move a site that hits a check).
  const admin = amAdmin();
  const own = (routes?.exits ?? []).filter((x) => x !== "default");
  const ownOptions = own.map((x) => ({ value: x, label: exitName(x) }));

  const route = async (site: string, exit: string) => {
    setBusy(site);
    try {
      const r = await api.browserRoute(site, exit);
      setRoutes(r);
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

  const all = Object.entries(routes?.sites ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const q = query.trim().toLowerCase();
  const shown = q ? all.filter(([site]) => site.includes(q)) : all;
  const exits = [...new Set(all.map(([, exit]) => exit))].sort((a, b) => (a === "careful" ? -1 : b === "careful" ? 1 : a.localeCompare(b)));
  const defaultText = routes ? (routes.defaultExit.startsWith("direct") ? tr("The server's own internet address") : tr("The server's default proxy")) : <Shimmer>{tr("Loading…")}</Shimmer>;

  return (
    <>
      <SetTitle title={tr("Network exit per site")} sub={tr("A site with a hard bot check (Cloudflare and similar) works better through the careful exit. Agents may move a site there themselves when they hit a check.")} />

      {error && (
        <Notice tone="danger" action={<Button variant="outline" size="sm" onClick={load}>{tr("Try again")}</Button>}>
          {error}
        </Notice>
      )}

      <SetGroup foot={admin ? undefined : tr("Only an admin changes this list.")}>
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
        {all.length > 12 && (
          <SetRow label={tr("Find a site")}>
            <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("Search {n} sites", { n: all.length })} aria-label={tr("Find a site")} className="w-52" />
          </SetRow>
        )}
      </SetGroup>

      {exits.map((exit) => {
        const sites = shown.filter(([, x]) => x === exit);
        if (!sites.length) return null;
        return (
          <SetGroup key={exit} title={`${exitName(exit)} · ${sites.length}`}>
            {sites.map(([site]) => (
              <SetRow key={site} label={site}>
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
      {q && shown.length === 0 && (
        <SetGroup>
          <SetRow label={tr("No site matches “{q}”", { q: query.trim() })} />
        </SetGroup>
      )}
    </>
  );
}
