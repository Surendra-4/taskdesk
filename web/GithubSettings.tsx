// Settings › Connectors › GitHub (the GitHub row's detail, `#/settings/connector-github`; the old Settings › GitHub
// address opens it until 2027-06-30, web/route.ts): the one GitHub sign-in of the person's agents (git, gh and the github connector) and which GitHub
// App it goes through: Taskdesk Agents by default, or the person's own app for self-hosting (slug + client ID, device
// flow on, no secret; `GET`/`POST /api/github/app`, kit/lib/github.mjs; docs/github-app.md). The slug and client ID are
// checked with the kit's own rule (kit/lib/githubapp.mjs) before they go out. Another app signs the person out of
// GitHub, so the page says so and offers the sign-in again. Sign out (`POST /api/github/logout`, the person's own click,
// a second click confirms in place) signs gh out and drops the app's token; the app setting and the repositories stay.
import { useCallback, useEffect, useState } from "react";
import { api, type GithubAppState } from "./api.ts";
import { appProblem } from "../kit/lib/githubapp.mjs";
import { SetAdvanced, SetGroup, SetRow, SetTitle } from "./Settings.tsx";
import { Button, Notice, Skeleton } from "./ui.tsx";
import { I } from "./icons.tsx";
import { Input } from "./components/ui/input.tsx";
import { useT } from "./i18n.ts";
import { useConfirm } from "./ConfirmDialog.tsx";

/** Where self-hosters read how to register their own app. */
export const GITHUB_APP_DOCS = "https://github.com/taskdeskdev/taskdesk/blob/master/docs/github-app.md";

/** The person's GitHub sign-in from the setup checklist's check (`gh auth status`): the login, null (not signed in) or
 *  undefined while it loads. Read again every `everyMs`. */
export function useGithubLogin(everyMs = 5000): string | null | undefined {
  const tr = useT();
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const look = () =>
      api.setupItems().then((c) => {
        const gh = c.items.find((i) => i.id === "github");
        setLogin(gh?.state === "done" ? gh.detail || tr("Signed in") : null);
      }).catch(() => {});
    look();
    const t = setInterval(look, everyMs);
    return () => clearInterval(t);
  }, [everyMs, tr]);
  return login;
}

export function GithubSettings({ onSignIn, flash }: { onSignIn: () => void; flash: (m: string) => void }) {
  const tr = useT();
  const [app, setApp] = useState<GithubAppState | null>(null);
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  const [slug, setSlug] = useState("");
  const [clientId, setClientId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  // Sign out: the first click arms the button, the second signs out (no dialog).
  const [confirmUi, ask] = useConfirm();
  const [leaving, setLeaving] = useState(false);

  const load = useCallback(() => {
    api.githubApp().then((a) => {
      setApp(a);
      if (a.own) {
        setSlug((s) => s || a.slug);
        setClientId((c) => c || a.clientId);
      }
    }).catch((e) => setErr((e as Error).message));
    api.setupItems().then((c) => {
      const gh = c.items.find((i) => i.id === "github");
      setLogin(gh?.state === "done" ? gh.detail || tr("Signed in") : null);
    }).catch(() => {});
  }, [tr]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const save = async (next: { slug: string; clientId: string } | null) => {
    const bad = next && appProblem(next);
    if (bad) return setErr(tr(bad));
    setErr(null);
    setBusy(true);
    try {
      const r = await api.setGithubApp(next);
      setApp(r);
      if (!next) {
        setSlug("");
        setClientId("");
      }
      setSignedOut(!!r.signedOut);
      if (r.signedOut) setLogin(null);
      flash(r.own ? tr("Uses your GitHub App {slug} now", { slug: r.slug }) : tr("Uses Taskdesk Agents now"));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    if (!(await ask({ title: tr("Sign out of GitHub?"), body: tr("Your agents lose GitHub until you sign in again."), action: tr("Sign out") }))) return;
    setLeaving(true);
    try {
      await api.githubLogout();
      setLogin(null);
      setSignedOut(false);
      flash(tr("Signed out of GitHub"));
      load();
    } catch (e) {
      flash((e as Error).message);
    } finally {
      setLeaving(false);
    }
  };

  const typed = { slug: slug.trim(), clientId: clientId.trim() };
  const unchanged = !!app && app.own && typed.slug === app.slug && typed.clientId === app.clientId;

  return (
    <>
      <SetTitle title="GitHub" icon={<I.github />} sub={tr("One sign-in for your agents: git, gh and the github connector reach only the repositories you pick.")} />
      {signedOut && (
        <Notice tone="warn" action={<Button size="sm" variant="primary" icon={<I.github />} onClick={onSignIn}>{tr("Sign in to GitHub")}</Button>}>
          {tr("The old GitHub sign-in belonged to the other app and is gone. Sign in again.")}
        </Notice>
      )}
      <SetGroup>
        <SetRow label={tr("Signed in")}>
          {login === undefined ? (
            <Skeleton className="set-skel-val" />
          ) : login ? (
            <>
              <span className="muted">{tr("Signed in as {login}", { login })}</span>
              <Button
                size="sm"
                variant="ghost"
                busy={leaving}
                disabled={leaving}
                onClick={() => void signOut()}
                tip={tr("Your agents lose GitHub until you sign in again")}
                data-testid="gh-sign-out"
              >
                {tr("Sign out")}
              </Button>
              {confirmUi}
            </>
          ) : (
            <Button size="sm" icon={<I.github />} onClick={onSignIn}>
              {tr("Sign in to GitHub")}
            </Button>
          )}
        </SetRow>
        <SetRow label={tr("GitHub App")} tip={tr("The app your GitHub sign-in goes through. Its token reaches only the repositories you install it on.")}>
          {app ? <span className="muted">{app.own ? tr("{slug} (your own)", { slug: app.slug }) : "Taskdesk Agents"}</span> : <Skeleton className="set-skel-val" />}{/* i18n-ignore: the app's name */}
        </SetRow>
        <SetRow label={tr("Repositories")} tip={tr("Pick the repositories agents may code in, on GitHub")}>
          <Button size="sm" disabled={!app} onClick={() => app && window.open(app.installUrl, "_blank", "noopener")}>
            {tr("Pick repositories")}
          </Button>
        </SetRow>
      </SetGroup>
      <SetAdvanced title={tr("Use your own GitHub App")}>
        <SetRow label={tr("Your own GitHub App")} tip={tr("For a server you run yourself: register a GitHub App of your own with device flow on (no secret needed) and the same permissions as Taskdesk Agents. Whoever owns an app can see where it is installed, so with Taskdesk Agents the Taskdesk team can; with your own app nobody else can. Changing the app signs you out of GitHub. Bug reports as GitHub issues need Taskdesk Agents; with your own app, send them privately.")}>
          <Button size="sm" variant="ghost" onClick={() => window.open(GITHUB_APP_DOCS, "_blank", "noopener")}>
            {tr("How to set one up")}
          </Button>
        </SetRow>
        <SetRow label={tr("App slug")} tip={tr("The last part of github.com/apps/<slug>")}>
          <Input
            className="set-input mono"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !unchanged && void save(typed)}
            placeholder="my-taskdesk-agents"
            aria-label={tr("App slug")}
            data-testid="gh-app-slug"
          />
        </SetRow>
        <SetRow label={tr("Client ID")} tip={tr("On the app's settings page on GitHub: starts with Iv1. or Iv23 (not the app ID number)")}>
          <Input
            className="set-input mono"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !unchanged && void save(typed)}
            placeholder="Iv23li…" // i18n-ignore
            aria-label={tr("Client ID")}
            data-testid="gh-app-client-id"
          />
          <Button busy={busy} size="sm" variant="primary" kbd="↵" disabled={busy || unchanged || !typed.slug || !typed.clientId} onClick={() => void save(typed)} tip={tr("Use this app (↵)")}>
            {busy ? tr("Saving…") : tr("Use this app")}
          </Button>
        </SetRow>
        {app?.own && (
          <SetRow label={tr("Back to Taskdesk Agents")}>
            <Button size="sm" disabled={busy} onClick={() => void save(null)}>
              {tr("Use Taskdesk Agents")}
            </Button>
          </SetRow>
        )}
        {err && (
          <div className="mrow">
            <Notice tone="danger" inline>{err}</Notice>
          </div>
        )}
      </SetAdvanced>
    </>
  );
}
