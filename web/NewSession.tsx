// Start a task like a new session in Claude Code desktop: a big composer in the middle, folder and model in its bar.
import { type Draft, openDraft, read, saveDraft, shownError, write } from './newdraft.ts';
import { modKey } from './keys.ts';
import { keptKey, RefChips, useAttachments } from './Attach.tsx';
import { cutLine, dropRef, goneRefs, insertRef, plainRefs, promptFirstLine } from './imagerefs.ts';
import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import { api, isViewOnly, onViewOnly, VIEW_ONLY, type GitInfo, type SidebarProject, type Task, type VoiceMeta } from './api.ts';
import { createModelFields, resolveSessionModel } from './defaultModel.ts';
import { AUTO_PICK, isAutoPick, providerCan, syncDefaultModel, useModels, type Pick } from './Models.tsx';
import { ModelPicker, optionsOf } from './ModelPicker.tsx';
import { triggerDetail, validTraits, type Traits } from './modeloptions.ts';
import { stickyTraits } from './modelpicker.ts';
import { I } from './icons.tsx';
import { DictationState, useDictationBox, useVoice, VoiceBar, VoiceError, VoiceLive, VoiceMic, isVoiceKey } from './Voice.tsx';
import { around, dictate, joinSaid, takeWorking } from './voicetext.ts';
import type { Recording } from './voice.ts';
import { folderName, tildify } from './md.tsx';
import { PlacePicker, placeName, usePlaces } from './Places.tsx';
import { myId } from './team.ts';
import { FolderRefPicker } from './FolderRef.tsx';
import { atTrigger, insertFolder } from './folderrefs.ts';
import { fold, hasFolded } from './find.ts';
import { isServerMode } from './mode.ts';
import { getCaps } from './caps.ts';
import { REPEAT_OFF, repeatWords, toCron, type Repeat } from './repeat.ts';
import { PickPopover, RepeatPicker } from './Repeat.tsx';
import { useT } from './i18n.ts';
import { Notice, Empty, Chip, Button, IconButton, Kbd } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { Textarea } from "./components/ui/textarea.tsx";
import { chipClass } from "./ui/classes.ts";

const NEW_FILES = keptKey('new');

/**
 * Private (⇧⌘I): the Mac app showing a server can start the task in the Mac's own Taskdesk instead, a private session
 * that never reaches the server (server/private.ts). The app does it (electron/main.cjs, taskdesk://private-task).
 * Incognito (⇧⌘U, a server that has the box): the agent runs in an empty box and knows nothing of the person, their
 * files or the server (server/incognito.ts). No folder and no place to pick; a provider whose engine has a box.
 */
/** A provider an incognito task can run on: its engine has a box (caps.incognito). */
const incognitoOk = (provider: string) => providerCan(provider, 'incognito');
const canPrivate = () => navigator.userAgent.includes('Electron') && navigator.userAgent.includes('Macintosh') && isServerMode();

type Folder = { path: string; recent: boolean };

/** Folder "auto": Taskdesk picks the folder from the task, or makes a new one. */
/** Event: put the cursor into the New task text field. */
export const NEW_TASK_FOCUS = "taskdesk:new-task-focus";
/** Event: open the Repeat picker on the New task screen (⌘K, the Scheduled page's New scheduled task). */
export const NEW_TASK_REPEAT = "taskdesk:new-task-repeat";
let repeatNext = false;
/** Open New task with the Repeat picker up ("New scheduled task"): the event when it is open, else on its first render. */
export function openRepeat() {
  repeatNext = true;
  window.dispatchEvent(new Event(NEW_TASK_REPEAT));
}

export const AUTO_FOLDER = 'auto';
/** A task id like the service makes (8 hex digits): the app shows a new task before the service has it. */
export const newTaskId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
const AUTO_HINT = 'Picks the folder from the task, or makes one';
/** The prompt "Add instructions" puts in the box: the agent writes the folder's CLAUDE.md. */
const INSTRUCTIONS_PROMPT =
  'Write a short CLAUDE.md for this folder: what the project is, how to build, test and run it, and the rules an agent must follow here. Read the code first; keep it under 60 lines.';

export function FolderPicker({ folders, current, onPick, onClose }: { folders: Folder[]; current: string; onPick: (p: string) => void; onClose: () => void }) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const needle = fold(q.trim());
    const match = folders.filter((f) => !needle || hasFolded(f.path, needle));
    const typed = /^[~/]/.test(q.trim()) && !folders.some((f) => f.path === q.trim()) ? [{ path: q.trim(), recent: false, typed: true }] : [];
    const auto = !needle || hasFolded('automatic', needle) ? [{ path: AUTO_FOLDER, recent: false, typed: false }] : [];
    return [...typed, ...auto, ...match.map((f) => ({ ...f, typed: false }))];
  }, [folders, q]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.pick-row.on')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  let lastSection = '';
  return (
    <div className="pick">
      <Input
        bare
        autoFocus
        className="pick-search"
        aria-label={tr('Search folders, or type a path')}
        placeholder={tr('Search folders, or type a path')}
        value={q}
        spellCheck={false}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(rows.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const r = rows[active];
            if (r) onPick(r.path);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <div className="pick-list" ref={listRef}>
        {rows.length === 0 && <Empty>{tr('No folder matches.')}</Empty>}
        {rows.map((r, i) => {
          const isAuto = r.path === AUTO_FOLDER;
          const section = r.typed || isAuto ? '' : r.recent ? 'Recent' : 'Repositories';
          const head = section && section !== lastSection ? section : null;
          lastSection = section || lastSection;
          return (
            <div key={r.path}>
              {head && <div className="pick-section">{tr(head)}</div>}
              <button type="button" className={`pick-row ${i === active ? 'on' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => onPick(r.path)}>
                <I.folder />
                <span className="pick-name">{r.typed ? tr('Use {path}', { path: tildify(r.path) }) : isAuto ? tr('Automatic') : folderName(r.path)}</span>
                {!r.typed && <span className="pick-path">{isAuto ? tr(AUTO_HINT) : tildify(r.path).split('/').slice(0, -1).join('/')}</span>}
                {r.path === current && (
                  <span className="pick-check">
                    <I.check />
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A new task the app shows at once; `create` makes it on the service (after the uploads end). */
export type NewTask = {
  task: Task;
  text: string;
  /** Only an explicit pick. The optimistic task uses "~" for Automatic too. */
  folder?: string;
  create: () => Promise<Task>;
  /** started with a voice message: its bubble shows at once */
  voice?: VoiceMeta;
  /** Developer off: the project (a sidebar folder, sidesort.ts) the new task goes into; App files it there. */
  project?: string;
  projectId?: string;
};

/** `developer` (web/features.ts): folders, branches and places show. Off: the agent picks the folder by itself and the
 *  chips are the person's projects (the sidebar's own folders) instead of folders on disk. */
export function NewSession({ onCancel, onStart, waiting, onTake, developer = true, projects = [], initialProject = null }: { onCancel: () => void; onStart: (n: NewTask) => void; waiting: Draft[]; onTake: (draft: Draft) => void; developer?: boolean; projects?: SidebarProject[]; initialProject?: string | null }) {
  const [draft] = useState(() => openDraft(read(NEW_FILES) ? [] : waiting, initialProject));
  const nextDraft = waiting.find((d) => d !== draft);
  const [prompt, setPrompt] = useState(draft.text);
  // A folder belongs to this draft. The next new task still starts on Automatic.
  const [cwdPicked, setCwd] = useState(draft.folder ?? AUTO_FOLDER);
  // Developer off: always the automatic folder.
  const cwd = developer ? cwdPicked : AUTO_FOLDER;
  const startProject = initialProject ?? draft.project;
  const [project, setProject] = useState(startProject);
  useEffect(() => setProject(startProject), [startProject]);
  const [newProject, setNewProject] = useState<string | null>(null);
  // The folder picker (FolderRef.tsx): "@" puts @path/ into the text.
  const [folderPick, setFolderPick] = useState<{ from: number; to: number } | null>(null);
  const insertFolderRef = (label: string) => {
    const at = folderPick;
    setFolderPick(null);
    if (!at) return;
    const r = insertFolder(textRef.current?.value ?? prompt, at.from, at.to, label);
    setPrompt(r.text);
    requestAnimationFrame(() => {
      const el = textRef.current;
      el?.focus();
      el?.setSelectionRange(r.caret, r.caret);
    });
  };
  // The default for new tasks (⇧A, "New tasks use"; Automatic unless the person picked another). A model picked here is
  // for this task only: a pick of OpenRouter at a usage limit must not stay the default after the limit is over.
  const { models, providers, use: defaultModel, label: modelLabelOf } = useModels();
  const [picked, setPicked] = useState<Pick | null>(null);
  // Reasoning and the other options of the model (T3's picker; web/modeloptions.ts). null = this model's last picks.
  const [traits, setTraits] = useState<Traits | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [info, setInfo] = useState<(GitInfo & { exists: boolean; instructions?: boolean }) | null>(null);
  const [picker, setPicker] = useState<'folder' | 'model' | 'place' | 'repeat' | 'project' | null>(() => (repeatNext ? ((repeatNext = false), 'repeat') : null));
  // Repeat (web/repeat.ts): the task starts now and runs again on this schedule (a job the service adds, server/addjob.ts).
  const [repeat, setRepeat] = useState<Repeat>(REPEAT_OFF);
  const tr = useT();
  const { places } = usePlaces();
  // The place of the last task; else the default for new tasks (⇧P).
  const [place, setPlace] = useState<string | null>(() => read('last-place'));
  const placeId = place && places?.some((p) => p.id === place) ? place : (places?.find((p) => p.default)?.id ?? 'mac');
  const [privateOn, setPrivateOn] = useState(false);
  // From the caps App already loaded (no pop-in when the screen opens); /api/setup below confirms it.
  const [canIncognito, setCanIncognito] = useState(() => getCaps().incognito);
  const [incognitoOn, setIncognitoOn] = useState(false);
  const incognito = incognitoOn && canIncognito;
  const folder = !incognito && cwd !== AUTO_FOLDER ? cwd : undefined;
  const [privateError, setPrivateError] = useState<string | null>(null);
  // Follows the live connection (api.ts setViewOnly), so an "Offline" refusal goes once Taskdesk is back.
  const [viewOnly, setViewOnlyState] = useState(isViewOnly);
  useEffect(() => {
    setViewOnlyState(isViewOnly());
    return onViewOnly(setViewOnlyState);
  }, []);
  const folderChecked = !!draft.folder && (draft.folder !== folder || info !== null);
  const error = shownError(privateError ?? draft.error, viewOnly, VIEW_ONLY, folderChecked);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Enter or R on the New task page while its text field lost focus (App's key handler sends it).
  useEffect(() => {
    const on = () => textRef.current?.focus();
    const onRepeat = () => {
      repeatNext = false;
      setPicker('repeat');
    };
    window.addEventListener(NEW_TASK_FOCUS, on);
    window.addEventListener(NEW_TASK_REPEAT, onRepeat);
    return () => {
      window.removeEventListener(NEW_TASK_FOCUS, on);
      window.removeEventListener(NEW_TASK_REPEAT, onRepeat);
    };
  }, []);

  useEffect(() => {
    api.folders().then(setFolders).catch(() => {}); // A failed list only leaves the folder picker empty.
    api
      .setup()
      .then((s) => setCanIncognito(!!s.incognito))
      .catch(() => {});
    // Confirm the person's default model (fast settings read, no slow provider checks).
    void syncDefaultModel();
  }, []);
  useEffect(() => saveDraft(prompt, project, folder), [prompt, project, folder]);
  useEffect(() => {
    if (waiting.includes(draft)) onTake(draft);
  }, [draft, waiting, onTake]);
  // Closing the picker also checks a folder picked again at the same path.
  const pickingFolder = picker === 'folder';
  useEffect(() => {
    if (pickingFolder) return;
    setInfo(null);
    if (!folder) return;
    let current = true;
    const check = async () => {
      const result = await api.folderInfo(folder).catch(() => null);
      if (!current) return;
      setInfo(result);
      // The person may have switched away to restore the missing checkout.
      if (!result?.exists) window.addEventListener('focus', check, { once: true });
    };
    void check();
    return () => {
      current = false;
      window.removeEventListener('focus', check);
    };
  }, [folder, viewOnly, pickingFolder]);

  // The pickers open at the composer box (their frame), below it, as before.
  const composerRef = useRef<HTMLDivElement>(null);
  const frame = useRef({ getBoundingClientRect: () => composerRef.current?.getBoundingClientRect() ?? new DOMRect() });
  const closePicker = () => {
    setPicker(null);
    textRef.current?.focus();
  };

  // An image added puts "[image #n]" in at the cursor (or at the end), a removed one takes it out, as in the reply box.
  const prevPrompt = useRef(prompt);
  const files = useAttachments({
    // A drop puts the cursor in the box, so the person can type at once.
    onDrop: () => {
      window.focus();
      textRef.current?.focus();
    },
    onImage: (n) => {
      const ta = textRef.current;
      const at = ta && document.activeElement === ta ? ta.selectionStart : null;
      let caret = -1;
      setPrompt((cur) => {
        const r = insertRef(cur, at ?? cur.length, n);
        caret = r.caret;
        return r.text;
      });
      requestAnimationFrame(() => {
        const el = textRef.current;
        if (el && caret >= 0 && document.activeElement === el) el.setSelectionRange(caret, caret);
      });
    },
    onImageRemoved: (n) => {
      // The labels after it move down by one: no deletion by hand, so the baseline moves with them.
      prevPrompt.current = dropRef(prevPrompt.current, n);
      setPrompt((cur) => dropRef(cur, n));
    },
  }, NEW_FILES);
  // A label deleted from the text (select and delete, cut) takes its image out too, like its X does.
  useEffect(() => {
    const gone = goneRefs(prevPrompt.current, prompt);
    prevPrompt.current = prompt;
    if (gone.length) files.removeImages(gone);
  }, [prompt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Instant: the task shows and opens at once; uploads still running and the create call go on in the background.
  // Dictation (voicetext.ts): stopping the mic puts the text into the box at the cursor; Start while recording or
  // transcribing starts the task at once and its text follows when it is written down.
  const voice = useVoice((rec) => {
    if (rec) dictate('new', rec, around(textRef.current, document.activeElement === textRef.current));
  });
  const dictation = useDictationBox('new', textRef, setPrompt);
  const liveText = [dictation.preview, voice.live].map((s) => s.trim()).filter(Boolean).join(' ');
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const v = voiceRef.current;
      if (v.recording && (e.key === 'Enter' || e.key === 'Escape') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        // ↵ is the pill's ✓: the text comes into the box.
        if (e.key === 'Enter') v.toggle();
        else v.cancel();
        return;
      }
      if (!isVoiceKey(e) || !v.available) return;
      e.preventDefault();
      e.stopPropagation();
      v.toggle();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, []);

  const submit = async () => {
    if (voice.recording) {
      const rec = await voice.stop();
      if (rec) dictate('new', rec, around(textRef.current, document.activeElement === textRef.current));
    }
    const said = dictation.working > 0 || voice.recording;
    const text = plainRefs(prompt).trim();
    if (privateOn && canPrivate()) {
      if (!text) return;
      // Files are uploaded to the server; a private task must not take that way.
      if (files.items.length > 0) return setPrivateError(tr('A private task cannot take attachments yet: remove them, or turn Private off.'));
      // The Mac app starts it in the Mac's own Taskdesk (a folder of the same name under ~/Source there) and opens the private window.
      const pm = picked ?? defaultModel;
      const task = { prompt: text, cwd, model: pm ? (pm.provider === 'claude' || isAutoPick(pm) ? pm.model : 'opus') : '' };
      const app = (window as Window & { taskdeskApp?: { privateTask?: (t: typeof task) => Promise<boolean> } }).taskdeskApp;
      // The desktop app's own call; an app from before it still takes the link.
      if (app?.privateTask) void app.privateTask(task);
      else window.open(`taskdesk://private-task?d=${encodeURIComponent(JSON.stringify(task))}`);
      saveDraft();
      setPrompt('');
      onCancel();
      return;
    }
    if ((!text && !said) || (!incognito && cwd !== AUTO_FOLDER && !info?.exists)) return;
    const cron = !incognito ? toCron(repeat) : null;
    if (cron && said) return setPrivateError(tr('A task that repeats needs written words: wait for the dictated text, or turn Repeat off.'));
    const take = takeWorking('new');
    // Incognito runs on a provider whose engine has a box (caps.incognito).
    const useModel = resolveSessionModel(picked, defaultModel, incognito, incognitoOk);
    const id = newTaskId();
    const compose = files.settled();
    const now = Date.now();
    const firstLine = promptFirstLine(text);
    const task: Task = {
      id,
      title: cutLine(firstLine, 80) || tr('New task'),
      prompt: text,
      cwd: incognito || cwd === AUTO_FOLDER ? '~' : cwd,
      model: useModel?.model ?? '',
      ...(useModel && useModel.provider !== 'claude' && !isAutoPick(useModel) ? { provider: useModel.provider } : {}),
      ...(isAutoPick(useModel) ? { route: { pick: 'pending' } } : {}),
      ...(incognito ? { incognito: true } : placeId !== 'mac' ? { place: placeId } : {}),
      ...(myId() ? { owner: myId()! } : {}),
      status: 'working',
      busy: true,
      pending: null,
      sessionId: null,
      autoTurns: 0,
      costUsd: 0,
      createdAt: now,
      updatedAt: now,
      queue: [],
    };
    const modelFields = createModelFields(picked, defaultModel, incognito, incognitoOk);
    const pickedTraits = shownModel && !isAutoPick(shownModel) ? validTraits(optionsOf(models, providers, shownModel), traits ?? stickyTraits(shownModel)) : {};
    if (Object.keys(pickedTraits).length) Object.assign(modelFields, { traits: pickedTraits });
    const about = cutLine(firstLine, 120);
    const projectId = projects.find((p) => p.name === project)?.id;
    const body = incognito ? { cwd: '', ...modelFields, incognito: true, id } : { cwd, ...modelFields, place: placeId, id, ...(projectId ? { projectId } : {}), ...(cron ? { repeat: { cron, about }, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}) };
    setRepeat(REPEAT_OFF);
    files.clear();
    if (!incognito) {
      write('last-place', placeId);
    }
    saveDraft();
    const start = { task, text, folder, ...(project && !incognito ? { project, projectId } : {}) };
    if (take) {
      setPrompt('');
      onStart({
        ...start,
        voice: { id: 'local', seconds: take?.seconds ?? 0, state: 'pending', asText: true },
        // With Taskdesk transcribing, the service waits for the text (voiceText); with Apple Speech here, the app does.
        create: async () => {
          const rec = await take.rec;
          if (rec) return api.create({ ...body, prompt: await compose(text), voice: rec, voiceText: true });
          const all = joinSaid(text, await take.text());
          if (!all) throw new Error(tr('Nothing heard'));
          return api.create({ ...body, prompt: await compose(all) });
        },
      });
      return;
    }
    onStart({ ...start, create: async () => api.create({ ...body, prompt: await compose(text) }) });
  };

  const submitRef = useRef(submit);
  submitRef.current = submit;

  const togglePrivate = () => {
    setPrivateOn((v) => !v);
    setIncognitoOn(false);
    setPrivateError(null);
    textRef.current?.focus();
  };
  const toggleIncognito = () => {
    setIncognitoOn((v) => !v);
    setPrivateOn(false);
    setPrivateError(null);
    setPicker(null);
    textRef.current?.focus();
  };
  type Starter = { id: string; icon: () => ReactElement; title: string; sub: string; on?: boolean; run: () => void };
  const starters: Starter[] = [
    ...(!incognito && !privateOn && cwd !== AUTO_FOLDER && info?.exists && info.instructions === false
      ? [{ id: 'instructions', icon: I.pencil, title: tr('Add instructions'), sub: tr('The agent writes a CLAUDE.md it reads every time'), run: () => { setPrompt(INSTRUCTIONS_PROMPT); textRef.current?.focus(); } }]
      : []),
    ...(canIncognito ? [{ id: 'incognito', icon: I.incognito, title: tr('Incognito'), sub: tr('An agent that knows nothing of you · ⇧⌘U'), on: incognito, run: toggleIncognito }] : []),
    ...(canPrivate() ? [{ id: 'private', icon: I.eyeOff, title: tr('Private'), sub: tr('Only on this computer · ⇧⌘I'), on: privateOn, run: togglePrivate }] : []),
    ...(getCaps().bots && !incognito && !privateOn ? [{ id: 'bot', icon: I.user, title: tr('Hire a Bot'), sub: tr('A teammate with a job and its own schedule · ⇧N'), run: () => { location.hash = '#/bots/new'; } }] : []),
  ];

  const shownModel = resolveSessionModel(picked, defaultModel, incognito, incognitoOk);
  const shownTraits = shownModel && !isAutoPick(shownModel) ? traits ?? stickyTraits(shownModel) : {};
  const shownDetail = shownModel ? triggerDetail(optionsOf(models, providers, shownModel), shownTraits) : '';
  const modelLabel = shownModel ? `${modelLabelOf(shownModel)}${shownDetail ? ` · ${tr(shownDetail)}` : ''}` : tr('Model');

  // Repeat (web/repeat.ts): a chip in both rows, folders (Developer) and projects.
  const repeatChip = !privateOn && (
                <PickPopover
                  open={picker === 'repeat'}
                  onOpenChange={(o) => (o ? setPicker('repeat') : closePicker())}
                  label={tr('Repeat')}
                  align="center"
                  returnFocus={false}
                  trigger={
                    <Chip on={repeat.kind !== 'off'} data-tip={repeat.kind === 'off' ? tr('Repeat: run this task again on a schedule · ⇧⌘E') : tr('Repeats: the first run is now · ⇧⌘E')}>
                      <I.repeat />
                      <span>{repeatWords(repeat, tr)}</span>
                      <span className="caret" />
                    </Chip>
                  }
                >
                  <RepeatPicker
                    value={repeat}
                    onClose={closePicker}
                    onDone={(r) => {
                      setRepeat(r);
                      setPrivateError(null);
                      closePicker();
                    }}
                  />
                </PickPopover>
  );

  return (
    <div
      className="new ns"
      {...files.dropProps}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          if (picker) closePicker();
          else onCancel();
        } else if (modKey(e) && e.key.toLowerCase() === 'o') {
          e.preventDefault();
          e.stopPropagation();
          if (developer) setPicker('folder');
        } else if (modKey(e) && e.shiftKey && e.key.toLowerCase() === 'm') {
          e.preventDefault();
          e.stopPropagation();
          if (developer) setPicker('model');
        } else if (modKey(e) && e.shiftKey && e.key.toLowerCase() === 'i' && canPrivate()) {
          e.preventDefault();
          e.stopPropagation();
          setPrivateOn((v) => !v);
          setIncognitoOn(false);
          setPrivateError(null);
        } else if (modKey(e) && e.shiftKey && e.key.toLowerCase() === 'u' && canIncognito) {
          e.preventDefault();
          e.stopPropagation();
          setIncognitoOn((v) => !v);
          setPrivateOn(false);
        } else if (modKey(e) && e.shiftKey && e.key.toLowerCase() === 'e' && !incognito && !privateOn) {
          e.preventDefault();
          e.stopPropagation();
          setPicker(picker === 'repeat' ? null : 'repeat');
        } else if (modKey(e) && e.shiftKey && e.key.toLowerCase() === 'p') {
          e.preventDefault();
          e.stopPropagation();
          if (developer && places && places.length > 1) setPicker('place');
        }
      }}
    >
      {files.overlay}
      <div className="drag-strip" />
      <div className="ns-head">{incognito ? tr('Incognito task') : privateOn ? tr('Private task') : project ? tr('New task in {project}', { project }) : tr('New task')}</div>
      <div className="ns-center">
        <div className="ns-stack">
          <h2 className="ns-title">{incognito ? tr('What should the incognito agent do?') : tr('What should the agent do?')}</h2>
          {(!incognito || starters.length > 0) && (
            <div className="ns-chips" role="group" aria-label={tr('Options')}>
              {!incognito && !developer && (<>
              {/* The project: one chip with the pick and a list behind it (like Repeat), not a chip per project, so
                  the row stays one line however many projects there are. Its last row makes a new project. */}
              {newProject === null ? (
                <PickPopover
                  open={picker === 'project'}
                  onOpenChange={(o) => (o ? setPicker('project') : closePicker())}
                  label={tr('Project')}
                  returnFocus={false}
                  trigger={
                    <Chip on={project !== null} data-tip={project ? tr('Put the task into {project} in the sidebar', { project }) : tr('No project: the task stays in the main list')}>
                      {project ? <I.folder /> : <I.tray />}
                      <span>{project ?? tr('No project')}</span>
                      <span className="caret" />
                    </Chip>
                  }
                >
                  <div className="pick-list" role="radiogroup" aria-label={tr('Project')}>
                    {[null, ...projects.map((p) => p.name), ...(project && !projects.some((p) => p.name === project) ? [project] : [])].map((p) => (
                      <button /* design-lint: allow the shared row of a PickPopover list, as in Repeat.tsx */
                        key={p ?? ''}
                        type="button"
                        role="radio"
                        aria-checked={project === p}
                        className={`pick-row ${project === p ? 'on' : ''}`}
                        onClick={() => {
                          setProject(p);
                          closePicker();
                        }}
                      >
                        {p ? <I.folder /> : <I.tray />}
                        <span className="pick-name">{p ?? tr('No project')}</span>
                        {project === p && (
                          <span className="pick-check">
                            <I.check />
                          </span>
                        )}
                      </button>
                    ))}
                    <button /* design-lint: allow the shared row of a PickPopover list, as in Repeat.tsx */
                      type="button"
                      className="pick-row"
                      onClick={() => {
                        // The name input takes focus next, not the task description.
                        setPicker(null);
                        setNewProject('');
                      }}
                    >
                      <I.plus />
                      <span className="pick-name">{tr('New project…')}</span>
                    </button>
                  </div>
                </PickPopover>
              ) : (
                <Input
                  className={chipClass(false, "md", false, "ns-chip-input")}
                  autoFocus
                  value={newProject}
                  maxLength={40}
                  placeholder={tr('Project name')}
                  aria-label={tr('New project name')}
                  onChange={(e) => setNewProject(e.target.value)}
                  onBlur={() => setNewProject(null)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Escape') setNewProject(null);
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const n = newProject.trim();
                      if (n) setProject(n);
                      setNewProject(null);
                      textRef.current?.focus();
                    }
                  }}
                />
              )}
              </>)}
              {!incognito && repeatChip}
              {starters.map((st) => (
                <Chip on={st.on} key={st.id} onClick={st.run} data-tip={st.sub}>
                  <st.icon />
                  <span>{st.title}</span>
                </Chip>
              ))}
            </div>
          )}
          <div className="new-inner ns-bottom">
            <div ref={composerRef} className={`composer big ${incognito ? 'incognito' : privateOn ? 'private' : ''}${voice.recording ? ' voicing' : ''}`}>
              {files.chips}
              {files.picker}
              {folderPick && (
                <FolderRefPicker
                  base={cwd === AUTO_FOLDER ? '' : cwd}
                  onPick={insertFolderRef}
                  onClose={() => {
                    setFolderPick(null);
                    requestAnimationFrame(() => textRef.current?.focus());
                  }}
                />
              )}
              <Textarea
                bare
                ref={textRef}
                className={liveText && !prompt ? 'has-live' : undefined}
                onPaste={files.onPaste}
                autoFocus
                value={prompt}
                rows={Math.min(14, Math.max(3, prompt.split('\n').length + 1))}
                placeholder={tr('Describe the task')}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  // "@" at the start of a word opens the folder picker (folderrefs.ts), as in the reply box.
                  const ne = e.nativeEvent as InputEvent;
                  const at = ne.inputType === 'insertText' && ne.data === '@' ? atTrigger(e.target.value, e.target.selectionStart) : -1;
                  if (at >= 0) setFolderPick({ from: at, to: at + 1 });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
              <VoiceLive text={liveText} onFocus={() => textRef.current?.focus()} />
              <RefChips
                target={textRef}
                text={prompt}
                images={files.previews}
                picks={files.pickNames}
                onMove={(text, caret) => {
                  setPrompt(text);
                  requestAnimationFrame(() => {
                    textRef.current?.focus();
                    textRef.current?.setSelectionRange(caret, caret);
                  });
                }}
              />
              <VoiceError voice={voice} />
              <div className="composer-bar">
                <span className="bar-left">
                  <IconButton size="sm" onClick={files.pick} tip={tr('Attach files (or drop or paste them)')} label={tr('Attach files')}>
                    <I.clip />
                  </IconButton>
                  {!incognito && developer && (
                    <PickPopover
                      open={picker === 'folder'}
                      onOpenChange={(o) => (o ? setPicker('folder') : closePicker())}
                      frame={frame}
                      label={tr('Choose a folder')}
                      returnFocus={false}
                      trigger={
                        <Button variant="ghost" size="sm" className={`pill ${picker === 'folder' ? 'on' : ''}`} tip={cwd === AUTO_FOLDER ? `${tr(AUTO_HINT)} · ⌘O` : tr('Folder · ⌘O')}>
                          <I.folder />
                          <span className="pill-text">{cwd === AUTO_FOLDER ? tr('Auto folder') : cwd ? folderName(cwd) : tr('Choose folder')}</span>
                          <span className="caret" />
                        </Button>
                      }
                    >
                      <FolderPicker
                        folders={folders}
                        current={cwd}
                        onClose={closePicker}
                        onPick={(p) => {
                          setCwd(p);
                          closePicker();
                        }}
                      />
                    </PickPopover>
                  )}
                  {!incognito && developer && info?.exists && info.branch && (
                    <span className="pill flat" title={tr('Current branch of this folder. The agent decides if it needs its own worktree.')}>
                      <I.branch />
                      <span className="pill-text">{info.branch}</span>
                      {info.changed > 0 && <span className="muted">· {tr('{n} changed', { n: info.changed })}</span>}
                    </span>
                  )}
                  {info && !info.exists && !privateOn && !incognito && <span className="pill flat bad">{tr('Folder not found')}</span>}
                </span>
                <span className="bar-right">
                  {!privateOn && !incognito && developer && places && places.length > 1 && (
                    <PickPopover
                      open={picker === 'place'}
                      onOpenChange={(o) => (o ? setPicker('place') : closePicker())}
                      frame={frame}
                      align="end"
                      label={tr('Where the agent runs')}
                      returnFocus={false}
                      trigger={
                        <Button variant="ghost" size="sm" className={`pill ${picker === 'place' ? 'on' : ''} ${places.find((p) => p.id === placeId)?.status.ok === false ? 'bad' : ''}`} tip={tr('Where the agent runs · ⇧⌘P')}>
                          <I.server />
                          <span className="pill-text">{placeName(places, placeId)}</span>
                          <span className="caret" />
                        </Button>
                      }
                    >
                      <PlacePicker
                        places={places}
                        current={placeId}
                        onClose={closePicker}
                        onPick={(id) => {
                          setPlace(id);
                          closePicker();
                        }}
                      />
                    </PickPopover>
                  )}
                  {/* Developer off: every task on the default (Automatic); the model picker is Developer detail. */}
                  {developer && (
                    <PickPopover
                      open={picker === 'model'}
                      onOpenChange={(o) => (o ? setPicker('model') : closePicker())}
                      frame={frame}
                      align="end"
                      label={tr('Choose a model')}
                      returnFocus={false}
                      trigger={
                        <Button variant="ghost" size="sm" className={`pill ${picker === 'model' ? 'on' : ''}`} tip={tr('Model · ⇧⌘M')}>
                          <span className="pill-text">{modelLabel}</span>
                          <span className="caret" />
                        </Button>
                      }
                    >
                      <ModelPicker
                        className=""
                        models={models}
                        providers={providers}
                        incognito={incognito}
                        place={place ?? undefined}
                        current={shownModel ?? AUTO_PICK}
                        auto
                        docked
                        traits={shownTraits}
                        onTraits={setTraits}
                        onClose={closePicker}
                        onPick={(p, t) => {
                          setPicked(p);
                          setTraits(t ?? {});
                        }}
                      />
                    </PickPopover>
                  )}
                  {/* Dictation as one pill next to Start: recording (× · time · wave · ✓), then "Transcribing…". */}
                  {voice.recording ? <VoiceBar voice={voice} /> : <DictationState box="new" />}
                  {!privateOn && !dictation.working && <VoiceMic voice={voice} />}
                  {!voice.recording && (
                    <Button variant="primary" className="send" disabled={(!prompt.trim() && !dictation.working) || (!privateOn && !incognito && cwd !== AUTO_FOLDER && !info?.exists)} onClick={() => void submit()} tip={dictation.working ? tr('Start: the dictated text follows once it is written down · ↵') : tr('Start · ↵')} aria-label={tr('Start##verb')}>
                      <I.arrowUp />
                    </Button>
                  )}
                </span>
              </div>
            </div>
            {error && <Notice tone="danger" inline className="new-error">{error}</Notice>}
            {nextDraft && (
              <Notice tone="info" inline className="new-error">
                {nextDraft.error && tr('An earlier task didn’t start.')} {prompt
                  ? tr('Send or clear this draft, then reopen New task to recover the previous one.')
                  : tr('Reopen New task to recover the saved draft.')}
              </Notice>
            )}
            <div className="composer-hint">
              <span className="hint-item"><Kbd>↵</Kbd> {tr('start')}</span>
              <span className="hint-item"><Kbd>⇧↵</Kbd> {tr('new line')}</span>
              <span className="hint-item"><Kbd>esc</Kbd> {tr('back')}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
