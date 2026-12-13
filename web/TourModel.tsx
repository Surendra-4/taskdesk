// The tour's agent connection: pick a model account and connect it right here, without leaving the tour.
// Claude (sign in in the browser), Codex or Google Antigravity (sign in), OpenRouter (an API key) or a local model (Ollama, LM Studio).
// Sign-in opens in the browser. The terminal is an alternative, and keys go straight to the key store.
// On a server with the paired computer online, ChatGPT, Google and OpenRouter can open their page on that computer
// ("Sign in on <computer>", server/signinoncomputer.ts); the sign-in itself still runs on the server.
import { CopySignInLink } from './CopySignInLink.tsx';
import { useEffect, useRef, useState } from 'react';
import { api, type ClaudeKeyView, type ClaudeOffer, type ProviderKind, type ProviderStatus, type SignInComputer } from './api.ts';
import { opensOnComputer, remoteButton, remoteLine, type RemoteState } from './signinoncomputer.ts';
import { keyLine, keyStep, offerChoice } from './claudefromcomputer.ts';
import { KIND_INFO } from './dialogs.tsx';
import { Logo } from './Logo.tsx';
import { TerminalPane } from './TerminalLazy.tsx';
import type { TermSpec } from './Terminal.tsx';
import { TourSignIn } from './TourSignIn.tsx';
import { reserveLoginTab, type BrowserProvider } from './tourSignIn.ts';
import { AddAccount } from './Team.tsx';
import { InstallList } from './TourInstall.tsx';
import { useT, useTN, serverText } from './i18n.ts';
import { Button, Card } from './ui.tsx';
import { buttonClass } from './ui/classes.ts';
import { Button as UiButton } from './components/ui/button.tsx';
import { Input } from './components/ui/input.tsx';
import { TourMore } from './TourChoice.tsx';


// 'computer': "Use Claude from <computer>" (server/claudefromcomputer.ts), first and recommended when the person's
// computer is online and signed in to Claude Code there; Claude's own sign-in stays the next card.
type Pick = 'computer' | 'claude' | 'codex' | 'antigravity' | 'openrouter' | 'local';
// English (the keys); translated where they show. OpenRouter and a model on this computer share one card.
const CHOICES: { id: Pick; label: string; note: string; kind: ProviderKind; go: string }[] = [
  // i18n-ignore
  { id: 'claude', label: 'Claude', note: 'Pro or Max plan.', kind: 'claude', go: 'Sign in with Claude' },
  // i18n-ignore
  { id: 'codex', label: 'ChatGPT', note: 'Plus or Pro plan.', kind: 'codex', go: 'Sign in with ChatGPT' },
  // i18n-ignore
  { id: 'antigravity', label: 'Google Gemini', note: 'A Google account.', kind: 'antigravity', go: 'Sign in with Google' },
  // i18n-ignore
  { id: 'openrouter', label: 'OpenRouter, or a model on this computer', note: 'Pay per use, or free with Ollama or LM Studio.', kind: 'openrouter', go: 'Continue' },
];
/** The label a sign-in shows for each choice ('local' shares OpenRouter's card). */
const LABEL: Record<Pick, string> = { computer: 'Claude', claude: 'Claude', codex: 'ChatGPT', antigravity: 'Google Gemini', openrouter: 'OpenRouter', local: 'Local model' };

/** The setup wizard's footer for this part (web/SetupShell.tsx): on the list its primary button picks and starts the
 *  sign-in; once a choice is open, Back returns to the list and the sign-in button in the content is the main action. */
export type ModelFoot = { picked: boolean; label: string; go: () => void; other: () => void };

const INSTALL_LINKS = {
  codex: 'https://learn.chatgpt.com/docs/cli',
  antigravity: 'https://antigravity.google/docs/cli/tutorial/',
};

/** The provider of this kind, added with its defaults when it is not there yet. */
async function ensure(kind: ProviderKind): Promise<ProviderStatus> {
  const { providers } = await api.providers();
  const have = providers.find((p) => p.kind === kind);
  if (have) return have;
  const info = KIND_INFO.find((k) => k.kind === kind);
  return api.addProvider({ kind, baseUrl: info?.baseUrl || undefined, key: info?.key });
}

/** `admin`: on a shared server, may add a Claude account here (Claude's sign-in page and its code, like ⇧A). */
export function ConnectModel({ server, shared, admin = false, claudeInstalled, onKeys, onConnected, bindFoot }: { server: boolean; shared: boolean; admin?: boolean; claudeInstalled: boolean; onKeys: (on: boolean) => void; onConnected: () => void; bindFoot: (f: ModelFoot) => void }) {
  // `sel`: the card marked on the list (Claude to start with); `pick`: the one that was confirmed with Next and now shows its sign-in.
  const tr = useT();
  const tn = useTN();
  const [sel, setSel] = useState<Pick>('claude');
  const [pick, setPick] = useState<Pick | null>(null);
  const [key, setKey] = useState('');
  const [term, setTerm] = useState<TermSpec | null>(null);
  const [login, setLogin] = useState<{ provider: Exclude<BrowserProvider, 'github'>; spec: TermSpec; tab: Window | null } | null>(null);
  const [showTerminal, setShowTerminal] = useState(false);
  const [keyForm, setKeyForm] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [missingEngine, setMissingEngine] = useState<Exclude<BrowserProvider, 'github'> | null>(null);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<ProviderStatus | null>(null);
  const [teamClaude, setTeamClaude] = useState(false);
  const [openRouterUrl, setOpenRouterUrl] = useState<string | null>(null);
  const cancelLogin = useRef<(() => void) | null>(null);
  const canAuthorizeOpenRouter = !server || window.location.protocol === 'https:';
  // The computer's Claude Code, on a server only: asked once (its hello says whether it is signed in there).
  const [offer, setOffer] = useState<ClaudeOffer | null>(null);
  useEffect(() => {
    if (!server) return;
    let live = true;
    api
      .claudeFromComputer()
      .then((r) => {
        if (!live || !r.offer) return;
        setOffer(r.offer);
        setSel((s) => (s === 'claude' ? 'computer' : s));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [server]);
  // "Sign in on <computer>" for ChatGPT, Google Gemini and OpenRouter (server/signinoncomputer.ts): the paired computer
  // while it is online. Their sign-in runs on this server as before; only the page opens in the computer's browser.
  const [computer, setComputer] = useState<SignInComputer | null>(null);
  useEffect(() => {
    if (!server) return;
    let live = true;
    api
      .signInComputer()
      .then((r) => live && setComputer(r.computer))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [server]);
  const desktop = navigator.userAgent.includes('Electron');
  const onComputer = opensOnComputer({ server, computer, desktop });
  const [orRemote, setOrRemote] = useState<RemoteState | null>(null);
  const fromComputer = offer ? offerChoice(offer) : null;
  const choices: { id: Pick; label: string; note: string; kind: ProviderKind; go: string; own?: boolean }[] = fromComputer ? [{ id: 'computer', kind: 'claude', own: true, ...fromComputer }, ...CHOICES] : CHOICES;

  useEffect(() => onKeys(!!pick), [pick, onKeys]);

  const reset = () => {
    cancelLogin.current?.();
    login?.tab?.close();
    setLogin(null);
    setTerm(null);
    setKey('');
    setKeyForm(false);
    setShowTerminal(false);
    setMissingEngine(null);
    setTeamClaude(false);
    setOpenRouterUrl(null);
    setOrRemote(null);
    setLocal(null);
    setNote(null);
  };
  const choose = (c: Pick) => {
    reset();
    setPick(c);
  };

  // The list's main button: pick the card and, where a sign-in can start at once, start it in the same click (the
  // browser tab must open inside the click). Claude here needs Claude Code first: then only the card opens.
  const start = (c: Pick) => {
    choose(c);
    if (c === 'codex' || c === 'antigravity' || (c === 'claude' && !server && claudeInstalled)) void begin(c);
  };
  const choice = choices.find((x) => x.id === sel) ?? choices[0];
  useEffect(() => {
    // On the computer: ChatGPT's and Google's main button says where the page opens.
    const there = onComputer && computer && (choice.id === 'codex' || choice.id === 'antigravity');
    bindFoot({ picked: !!pick, label: choice.own ? choice.go : there ? tr('Sign in on {computer}', { computer: computer.name }) : tr(choice.go), go: () => start(sel), other: () => chooseAnother() });
  });

  const localPollSeq = useRef(0);
  const localPollInFlight = useRef(false);
  useEffect(() => {
    const localId = local?.id;
    if ((pick !== 'local' && pick !== 'openrouter') || !localId || local?.ready) return;
    const poll = () => {
      if (localPollInFlight.current) return;
      const seq = ++localPollSeq.current;
      localPollInFlight.current = true;
      api.providers()
        .then(({ providers }) => {
          if (seq !== localPollSeq.current) return;
          const next = providers.find((p) => p.id === localId);
          if (!next) return;
          setLocal(next);
          if (next.ready) onConnected();
        })
        .catch(() => {})
        .finally(() => {
          if (seq === localPollSeq.current) localPollInFlight.current = false;
        });
    };
    const t = setInterval(poll, 3000);
    return () => {
      clearInterval(t);
      localPollSeq.current++;
      localPollInFlight.current = false;
    };
  }, [pick, local?.id, local?.ready, onConnected]);

  const begin = async (
    provider: Exclude<BrowserProvider, 'github'>,
    method: 'subscription' | 'console' | 'sso' = 'subscription',
    terminal = false,
  ) => {
    if (busy) return;
    reset();
    // On the computer (a server viewed from a phone or another browser): no tab here, the page opens there.
    const tab = terminal || (onComputer && provider !== 'claude') ? null : reserveLoginTab();
    const label = tr('{name}: sign in', { name: tr(LABEL[provider]) });
    setShowTerminal(terminal);
    setBusy(true);
    setLogin({ provider, spec: { id: '', label }, tab });
    try {
      let result: { terminalId: string };
      if (provider === 'claude') {
        result = await api.loginAccount('', method);
      } else {
        const configured = await ensure(provider);
        if (!configured.loginCommand && /not installed/i.test(configured.status)) throw new Error(configured.status);
        result = await api.providerLogin(configured.id);
      }
      setLogin({ provider, spec: { id: result.terminalId, label }, tab });
    } catch (e) {
      tab?.close();
      setLogin(null);
      const message = (e as Error).message;
      if (!server && /not installed|not found|missing.*(?:cli|binary)/i.test(message)) setMissingEngine(provider);
      else setNote(message);
    } finally {
      setBusy(false);
    }
  };

  const authorizeOpenRouter = async () => {
    if (busy) return;
    const tab = reserveLoginTab();
    setBusy(true);
    setNote(null);
    try {
      const result = await api.authorizeOpenRouter((await ensure('openrouter')).id);
      setOpenRouterUrl(result.url);
      if (tab && !tab.closed) tab.location.href = result.url;
      else if (navigator.userAgent.includes('Electron')) window.open(result.url, '_blank', 'noopener');
    } catch (e) {
      tab?.close();
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** OpenRouter's sign-in page in the computer's browser: the server mints the link and opens it there. */
  const openRouterOnComputer = async () => {
    if (busy || !computer) return;
    setBusy(true);
    setNote(null);
    setOrRemote({ state: 'opening' });
    try {
      const p = await ensure('openrouter');
      await api.signInOnComputer({ provider: 'openrouter', providerId: p.id, mac: computer.id });
      setOrRemote({ state: 'open', code: null });
    } catch (e) {
      setOrRemote({ state: 'failed', message: serverText((e as Error).message) });
    } finally {
      setBusy(false);
    }
  };

  const saveKey = async (kind: 'openrouter' | 'codex') => {
    if (busy || !key.trim()) return;
    setBusy(true);
    setNote(null);
    try {
      const p = await ensure(kind);
      const st = await api.setProviderKey(p.id, key.trim());
      setNote(st.ready ? tr('Key saved. Checking your connection…') : st.status);
      if (st.ready) onConnected();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setKey('');
      setBusy(false);
    }
  };

  const connectLocal = async (provider: 'ollama' | 'lmstudio') => {
    setBusy(true);
    setNote(null);
    try {
      setLocal(await ensure(provider));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const chooseAnother = () => {
    reset();
    setPick(null);
  };

  const enterKeyInTerminal = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api.providerKey((await ensure('openrouter')).id);
      setTerm({ id: r.terminalId, label: tr('OpenRouter: enter your key') });
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!pick)
    return (
      <div className="tm-grid" role="radiogroup" aria-label={tr('AI account')}>
        {choices.map((c, i) => (
          <Card key={c.id} role="radio" aria-checked={sel === c.id} selected={sel === c.id} className={`tm-card ${sel === c.id ? 'sel' : ''}`} onClick={() => setSel(c.id)} onDoubleClick={() => start(c.id)}>
            <Logo kind={c.kind} size={22} />
            <span className="tm-text">
              <b>
                {c.own ? c.label : tr(c.label)}
                {i === 0 && <span className="tm-rec">{tr('Recommended')}</span>}
              </b>
              <span>{c.own ? c.note : tr(c.note)}</span>
            </span>
            <span className="tm-radio" aria-hidden />
          </Card>
        ))}
      </div>
    );

  if (pick === 'computer' && offer)
    return <FromComputer offer={offer} onConnected={onConnected} onOther={() => choose('claude')} />;
  const c = { ...(CHOICES.find((x) => x.id === pick) ?? CHOICES[3]), label: LABEL[pick] };
  // Only Claude needs Claude Code: without it, OpenRouter and local models run on Taskdesk's own agent loop.
  const needsInstall = missingEngine ?? (pick === 'claude' && !claudeInstalled ? 'claude' : null);
  // A sign-in runs the provider's CLI: never before it is installed (it could only fail, "Login did not finish").
  const signInBlocked = !server && !!needsInstall;
  return (
    <div className="tm-step">
      <div className="tm-head">
        <Logo kind={c.kind} size={18} />
        <b>{tr(c.label)}</b>

      </div>

      {pick === 'claude' && server && (
        shared ? (
          teamClaude ? <AddAccount openBrowser own={!admin} onDone={(m) => { setNote(m); onConnected(); }} onCancel={() => setTeamClaude(false)} /> : (
            <Button variant="primary" onClick={() => setTeamClaude(true)}>{tr('Sign in with Claude')}</Button>
          )
        ) : <p className="tm-note">{tr('A Claude account on this server is added by an admin. Every other provider you can connect here.')}</p>
      )}

      {needsInstall && !server && (
        <>
          {needsInstall === 'claude' ? (
            <>
              {/* Claude needs Claude Code on this computer: picking Claude installs it right here (nothing is installed
                  up front any more), and the sign-in opens once it is there. Other engines link to their own installer. */}
              <p className="tm-note">{tr('Claude needs Claude Code on this computer. Taskdesk installs it for you.')}</p>
              <InstallList only={['claude']} onReady={onConnected} autoStart quiet />
            </>
          ) : (
            <>
              <p className="tm-note">{tr('Install {name} on this computer, then return here to sign in.', { name: tr(c.label) })}</p>
              <UiButton asChild variant="outline" size="sm" className={buttonClass("outline", "sm")}>
                <a href={INSTALL_LINKS[needsInstall]} target="_blank" rel="noreferrer" data-here="">{tr('Installation instructions')}</a>
              </UiButton>
            </>
          )}
        </>
      )}

      {((pick === 'claude' && !server) || pick === 'codex' || pick === 'antigravity') && (
        <>
          {!login && !keyForm && (
            <div className="tm-actions">
              <Button variant="primary" disabled={busy || signInBlocked} title={signInBlocked ? tr('Install Claude Code first') : undefined} onClick={() => void begin(pick)}>
                {pick === 'claude' ? tr('Open claude.com') : onComputer && computer ? tr('Sign in on {computer}', { computer: computer.name }) : pick === 'codex' ? tr('Sign in with ChatGPT') : tr('Sign in with Google')}
              </Button>
            </div>
          )}
          {pick === 'codex' && server && !keyForm && (
            // A server signs in to Codex with a device code (`codex login --device-auth`), which ChatGPT refuses until
            // the person allows it once in their ChatGPT security settings.
            <p className="tm-note">
              {tn('First allow device code sign-in once: ChatGPT › Settings › Security › "Enable device code sign-in for Codex" ({link}). Without it, ChatGPT stops at the code.', {
                link: <a href="https://chatgpt.com/#settings/Security" target="_blank" rel="noreferrer" data-here="">{tr('open it')}</a>,
              })}
            </p>
          )}
          {login && (
            <TourSignIn
              provider={login.provider}
              spec={login.spec}
              tab={login.tab}
              terminal={showTerminal}
              // Claude and Codex already open the local computer's browser from their login commands.
              openAutomatically={server || login.provider === 'antigravity' || !navigator.userAgent.includes('Electron')}
              computer={login.provider === 'claude' ? null : computer}
              onComputer={onComputer && login.provider !== 'claude'}
              cancel={cancelLogin}
              onConnected={onConnected}
              onRetry={reset}
            />
          )}
          <TourMore summary={tr('Other ways to sign in')}>
            <div className="tm-actions">
              {pick === 'claude' && (
                <>
                  <Button size="sm" disabled={busy || signInBlocked} onClick={() => void begin('claude', 'console')}>{tr('Anthropic Console')}</Button>
                  <Button size="sm" disabled={busy || signInBlocked} onClick={() => void begin('claude', 'sso')}>{tr('Single sign-on')}</Button>
                </>
              )}
              {pick === 'codex' && (!server || shared) && (
                <Button size="sm" disabled={busy} onClick={() => { reset(); setKeyForm(true); }}>{tr('Use an API key')}</Button>
              )}
              <Button size="sm" disabled={busy || showTerminal || signInBlocked} onClick={() => login ? setShowTerminal(true) : void begin(pick, 'subscription', true)}>
                {tr('Use a terminal')}
              </Button>
            </div>
          </TourMore>
        </>
      )}

      {pick === 'openrouter' && computer && (
        // The server mints the sign-in link and opens it on the computer; it comes back to this server's own sign-in
        // address (or its https address), so it works also where this page cannot receive it.
        <>
          {orRemote && <p className={`tm-note${orRemote.state === 'failed' ? ' err' : ''}`} role="status">{remoteLine('openrouter', orRemote, computer.name)}</p>}
          <div className="tm-actions">
            <Button variant={onComputer ? 'primary' : undefined} size={onComputer ? undefined : 'sm'} disabled={busy} onClick={() => void openRouterOnComputer()}>
              {orRemote ? remoteButton(computer.name, true) : tr('Sign in on {computer}', { computer: computer.name })}
            </Button>
          </div>
        </>
      )}

      {pick === 'openrouter' && canAuthorizeOpenRouter && (
        <div className="tm-actions">
          {openRouterUrl ? (
            <UiButton asChild variant="default" className={buttonClass("primary")}>
              <a href={openRouterUrl} target="_blank" rel="noreferrer" data-here="">{tr('Open sign-in page')}</a>
            </UiButton>
          ) : (
            <Button variant={onComputer ? undefined : 'primary'} size={onComputer ? 'sm' : undefined} disabled={busy} onClick={() => void authorizeOpenRouter()}>{onComputer ? tr('Sign in here instead') : tr('Sign in with OpenRouter')}</Button>
          )}
          {openRouterUrl && <CopySignInLink key={openRouterUrl} url={openRouterUrl} />}
          {openRouterUrl && <Button size="sm" disabled={busy} onClick={() => void authorizeOpenRouter()}>{tr('Start again')}</Button>}
        </div>
      )}

      {pick === 'openrouter' && (
        <TourMore key={String(canAuthorizeOpenRouter)} defaultOpen={!canAuthorizeOpenRouter} summary={canAuthorizeOpenRouter ? tr('Other ways to sign in') : tr('Connect an API key')}>
          <div className="tm-actions">
            <UiButton asChild variant="outline" size="sm" className={buttonClass("outline", "sm")}>
              <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer" data-here="">{tr('Get an API key')}</a>
            </UiButton>
            {server && !shared && <Button size="sm" disabled={busy || !!term} onClick={enterKeyInTerminal}>{tr('Use a terminal')}</Button>}
          </div>
          {(!server || shared) && (
            <form className="tm-row" onSubmit={(e) => { e.preventDefault(); void saveKey('openrouter'); }}>
              <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} aria-label={tr('API key')} placeholder={tr('OpenRouter API key')} spellCheck={false} autoComplete="off" />
              <Button type="submit" disabled={busy || !key.trim()}>{tr('Save key')}</Button>
            </form>
          )}
        </TourMore>
      )}

      {pick === 'codex' && keyForm && (
        <form className="tm-row" onSubmit={(e) => { e.preventDefault(); void saveKey('codex'); }}>
          <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} aria-label={tr('API key')} placeholder={tr('OpenAI API key')} spellCheck={false} autoComplete="off" />
          <Button type="submit" disabled={busy || !key.trim()}>{tr('Save key')}</Button>
        </form>
      )}

      {(pick === 'local' || pick === 'openrouter') && (
        <>
          <p className="tm-note tm-local-head"><b>{tr('A model on this computer')}</b></p>
          <p className="tm-note">{tr('Start Ollama or LM Studio and load a model before connecting.')}</p>
          <div className="tm-actions">
            <Button disabled={busy} onClick={() => void connectLocal('ollama')}>{tr('Connect Ollama')}</Button>
            <Button disabled={busy} onClick={() => void connectLocal('lmstudio')}>{tr('Connect LM Studio')}</Button>
          </div>
          {local && <p className="tm-note" role="status">{serverText(local.status)}</p>}
        </>
      )}

      {term && <div className="tm-term"><TerminalPane key={term.id} spec={term} onClose={() => setTerm(null)} /></div>}
      {note && <p className="tm-note" role="status">{note}</p>}
    </div>
  );
}

/** "Use Claude from <computer>": starts at once (the click that opened it), then shows what happens on the computer.
 *  A Mac or Linux computer also prints a link whose page shows a code: for a browser there that did not open, the
 *  code can be pasted here (it goes to setup-token there). The token never reaches this page. */
function FromComputer({ offer, onConnected, onOther }: { offer: ClaudeOffer; onConnected: () => void; onOther: () => void }) {
  const tr = useT();
  const [v, setV] = useState<ClaudeKeyView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const flowId = useRef<string | null>(null);
  const step = keyStep(err ? { ...(v ?? ({} as ClaudeKeyView)), state: 'failed' } : v);

  const begin = async () => {
    setErr(null);
    setCode('');
    setBusy(true);
    try {
      const f = await api.claudeFromComputerStart(offer.computer.id);
      flowId.current = f.id;
      setV(f);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void begin();
    // Back to the list ends a key still being made there.
    return () => {
      const id = flowId.current;
      if (id) void api.claudeFromComputerCancel(id).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const live = !!v && (v.state === 'waiting' || v.state === 'code-sent' || v.state === 'saving');
  useEffect(() => {
    if (!live) return;
    const tm = setInterval(() => {
      api
        .claudeFromComputer()
        .then((r) => r.flow && r.flow.id === flowId.current && setV(r.flow))
        .catch(() => {});
    }, 1500);
    return () => clearInterval(tm);
  }, [live]);
  useEffect(() => {
    if (v?.state !== 'done') return;
    flowId.current = null;
    onConnected();
  }, [v?.state, onConnected]);

  const sendCode = async () => {
    if (!v || !code.trim()) return;
    setBusy(true);
    try {
      setV(await api.claudeFromComputerCode(v.id, code.trim()));
      setCode('');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tm-step">
      <div className="tm-head">
        <Logo kind="claude" size={18} />
        <b>{offerChoice(offer).label}</b>
      </div>
      <p className="tm-note" role="status">
        {err ?? (v ? keyLine(v) : tr('Asking {computer}…', { computer: offer.computer.name }))}
      </p>
      {v?.detail && !step.done && <p className="tm-note muted">{v.detail}</p>}
      {step.code && v?.url && (
        <TourMore summary={tr('The browser did not open on {computer}?', { computer: offer.computer.name })}>
          <div className="tm-key-paste">
          <p className="tm-note">{tr('Open this link in any browser, sign in with the same Claude account, then paste the code the page shows.')}</p>
          <div className="tm-actions">
            <UiButton asChild variant="outline" size="sm" className={buttonClass('outline', 'sm')}>
              <a href={v.url} target="_blank" rel="noreferrer" data-here="">{tr('Open sign-in page')}</a>
            </UiButton>
            <CopySignInLink url={v.url} />
          </div>
          <form className="tm-row" onSubmit={(e) => { e.preventDefault(); void sendCode(); }}>
            <Input value={code} onChange={(e) => setCode(e.target.value)} aria-label={tr('Code from the sign-in page')} placeholder={tr('Paste the code')} spellCheck={false} autoComplete="off" />
            <Button type="submit" disabled={busy || !code.trim()}>{tr('Send code')}</Button>
          </form>
          </div>
        </TourMore>
      )}
      {(step.retry || !!err) && (
        <div className="tm-actions">
          <Button variant="primary" disabled={busy} onClick={() => void begin()}>{tr('Try again')}</Button>
          <Button disabled={busy} onClick={onOther}>{tr('Sign in with Claude here')}</Button>
        </div>
      )}
      {step.busy && !err && (
        <div className="tm-actions">
          <Button size="sm" disabled={busy} onClick={onOther}>{tr('Sign in with Claude here instead')}</Button>
        </div>
      )}
    </div>
  );
}
