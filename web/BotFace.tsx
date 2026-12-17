// Bot avatars: round Taskdesk-logo ring Bots in onboarding mint by default, with optional pastel colors
// editable in Bot settings ("g:smile:<color>" or legacy "g:<glyph>:<color>"). BotFaceEdit opens the picker on hover or focus.
import type { Expression } from "./botface.ts";
import { useEffect, useRef, useState, type AnimationEvent, type PointerEvent } from "react";
import { statusShape } from "./icons.tsx";
import type { StatusState } from "./ui/classes.ts";
import { Button, Chip } from "./ui.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover.tsx";
import { useT } from "./i18n.ts";

const KNOWN_GLYPHS = new Set([
  "flask", "coffee", "bell", "calendar", "checklist", "timer", "note", "heart",
  "bolt", "star", "inbox", "smile", "ghost", "owl", "sun", "moon", "cloud",
  "home", "gift", "ticket", "book", "cap", "atom", "dna", "planet", "bulb",
  "palette", "brush",
]);

const companions = ["rim", "doctor", "banker", "developer", "builder", "gardener"] as const;
const isCompanion = (glyph: string): glyph is typeof companions[number] => companions.some((name) => name === glyph);

/** Pastel color options for Bot settings ("" is the default onboarding mint). */
export const BOT_COLORS: { id: string; accent: string }[] = [
  { id: "", accent: "var(--live)" },
  { id: "teal", accent: "var(--tile-green)" },
  { id: "blue", accent: "var(--tile-blue)" },
  { id: "purple", accent: "var(--tile-purple)" },
  { id: "pink", accent: "var(--tile-purple)" },
  { id: "red", accent: "var(--danger)" },
  { id: "orange", accent: "var(--tile-orange)" },
  { id: "yellow", accent: "var(--prio)" },
];

export function botColorIdOf(face: string): string {
  const c = parseFace(face)?.color ?? "";
  if (!c || c === "mint" || c === "green") return "";
  return BOT_COLORS.some((x) => x.id === c) ? c : "";
}

export function botAccentCss(face: string): string {
  const id = botColorIdOf(face);
  return BOT_COLORS.find((x) => x.id === id)?.accent ?? "var(--live)";
}

function pointerFace(target: Element) {
  return target instanceof SVGSVGElement ? target : target.querySelector<SVGSVGElement>(".srow-face .rim, .rim");
}

export function followBotPointer({ currentTarget, pointerType, clientX, clientY }: PointerEvent<Element>) {
  if (pointerType === "touch") return;
  const face = pointerFace(currentTarget);
  if (!face) return;
  // Measure the stable SVG so the eyes keep looking at the pointer during a hop.
  const box = face.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const x = (clientX - box.left) / box.width - 0.5;
  const y = (clientY - box.top) / box.height - 0.5;
  const scale = 1 / Math.max(0.45, Math.hypot(x, y));
  face.style.setProperty("--look-x", `${x * scale * 9}px`);
  face.style.setProperty("--look-y", `${y * scale * 7}px`);
  face.dataset.looking = "";
}

function rowHop(face: SVGSVGElement) {
  return face.querySelector(".rim-head")?.getAnimations().find(
    (animation) => animation instanceof CSSAnimation && animation.animationName === "rim-hop",
  );
}

export function startBotRowHover(event: PointerEvent<Element>) {
  followBotPointer(event);
  if (event.pointerType === "touch") return;
  const face = pointerFace(event.currentTarget);
  if (!face) return;
  face.dataset.hopping = "";
  const animation = rowHop(face);
  if (animation) {
    animation.effect?.updateTiming({ iterations: 2 });
    animation.currentTime = 0;
  }
}

export function stopBotPointer({ currentTarget }: PointerEvent<Element>) {
  const face = pointerFace(currentTarget);
  if (face) delete face.dataset.looking;
}

export function stopBotRowHover(event: PointerEvent<Element>) {
  stopBotPointer(event);
  const face = pointerFace(event.currentTarget);
  if (!face) return;
  const animation = rowHop(face);
  const duration = animation?.effect?.getComputedTiming().duration;
  const time = animation?.currentTime;
  if (animation && typeof time === "number" && typeof duration === "number" && duration > 0) {
    animation.effect?.updateTiming({ iterations: Math.min(2, Math.floor(time / duration) + 1) });
  } else {
    delete face.dataset.hopping;
  }
}

export type BotAlert = "question" | "error" | "limit" | "passkey" | null;

export function botAlertOf(t: {
  approval?: string | null;
  pending?: string | null;
  limitFailed?: string | null;
  asking?: boolean;
  needsYou?: boolean;
}): BotAlert {
  if (t.approval) return "passkey";
  if (t.pending === "error") return "error";
  if (t.pending === "limit") return t.limitFailed ? "error" : "limit";
  if (t.asking || t.needsYou) return "question";
  return null;
}

/** On-Bot status icon placed in the 10 o'clock ring gap — reuses the exact outline shapes and colors
 *  from StatusMark in the main layout. Working uses animation + pulsing green dot only (no badge). */
function StateBadge({ state, alert, cx = 12.4, cy = 22.6, scale = 0.94 }: { state: Expression; alert?: BotAlert; cx?: number; cy?: number; scale?: number }) {
  const statusState: StatusState | null =
    alert === "question" ? "question"
      : alert === "passkey" ? "passkey"
        : alert === "error" ? "error"
          : alert === "limit" ? "limit"
            : state === "Happy" ? "done"
              : null;

  if (statusState) {
    const color =
      statusState === "question" ? "var(--info)"
        : statusState === "error" ? "var(--danger)"
          : statusState === "passkey" ? "var(--ink)"
            : statusState === "limit" ? "var(--ink-muted)"
              : "var(--ink-faint)";
    const s = scale * 1.48;
    return (
      <g transform={`translate(${cx} ${cy}) scale(${s}) translate(-12 -12)`}>
        <g
          className={`bot-state-badge bot-state-${statusState}`}
          style={{ color }}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.25}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="11.8" fill="var(--badge-bg, var(--bg))" stroke="none" />
          {statusShape(statusState)}
        </g>
      </g>
    );
  }

  if (state === "Asleep") {
    return (
      <g transform={`translate(${cx} ${cy}) scale(${scale})`}>
        <g className="bot-state-badge bot-state-sleep">
          <g className="bot-zzz-1">
            <path d="M-10 2h8.5l-8.5 9h8.5" fill="none" stroke="var(--badge-bg, var(--bg))" strokeWidth="6.8" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M-10 2h8.5l-8.5 9h8.5" fill="none" stroke="var(--ink-muted)" strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <g className="bot-zzz-2">
            <path d="M0.5 -10h10l-10 10.5h10" fill="none" stroke="var(--badge-bg, var(--bg))" strokeWidth="6.8" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M0.5 -10h10l-10 10.5h10" fill="none" stroke="var(--ink-muted)" strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </g>
      </g>
    );
  }

  return null;
}

function Rim({
  colorId,
  size,
  state,
  rowHover,
  alert,
  showStateBadge = true,
  mascot = false,
}: {
  colorId?: string;
  size?: number;
  state: Expression;
  rowHover: boolean;
  alert?: BotAlert;
  showStateBadge?: boolean;
  mascot?: boolean;
}) {
  const alertClass = alert ? ` rim-alert-${alert}` : "";
  const hasBadge = !mascot && showStateBadge && (alert != null || state === "Happy" || state === "Asleep");
  const cColor = mascot || !colorId ? undefined : colorId;
  return (
    <svg
      className={`bot-glyph rim rim-${state} rim-v-c${alertClass}`}
      data-c-color={cColor}
      onPointerEnter={rowHover ? undefined : followBotPointer}
      onPointerMove={rowHover ? undefined : followBotPointer}
      onPointerLeave={rowHover ? undefined : stopBotPointer}
      onPointerCancel={rowHover ? undefined : stopBotPointer}
      onAnimationEnd={rowHover ? (event: AnimationEvent<SVGSVGElement>) => {
        if (event.animationName === "rim-hop") delete event.currentTarget.dataset.hopping;
      } : undefined}
      width={size ?? "1em"}
      height={size ?? "1em"}
      viewBox="0 0 64 64"
      aria-hidden="true"
    >
      <g className="rim-head">
        <circle cx="35" cy="33" r="22.5" fill="var(--rim-c-face)" />
        <circle
          cx="35" cy="33" r="22.5"
          fill="none"
          className="rim-c-ring"
          stroke="var(--rim-c-ring)"
          strokeWidth="4.1"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray="66 34"
          transform="rotate(-98 35 33)"
        />
        <g className="rim-eyes">
          {!mascot && state === "Asleep" ? (
            <path d="M24.6 32.5q3.4 3.8 6.8 0M38.6 32.5q3.4 3.8 6.8 0" fill="none" stroke="var(--rim-c-ink)" strokeWidth="3.8" strokeLinecap="round" />
          ) : !mascot && state === "Happy" ? (
            <path d="M24.6 32.5q3.4-5.8 6.8 0M38.6 32.5q3.4-5.8 6.8 0" fill="none" stroke="var(--rim-c-ink)" strokeWidth="3.8" strokeLinecap="round" />
          ) : (
            <>
              <rect x="26.5" y="24.6" width="5.5" height="10" rx="2.75" fill="var(--rim-c-ink)" />
              <rect x="38" y="24.6" width="5.5" height="10" rx="2.75" fill="var(--rim-c-ink)" />
            </>
          )}
        </g>
        <g className="rim-gaze">
          <rect x="26.5" y="24.6" width="5.5" height="10" rx="2.75" fill="var(--rim-c-ink)" />
          <rect x="38" y="24.6" width="5.5" height="10" rx="2.75" fill="var(--rim-c-ink)" />
        </g>
        {!mascot && state === "Asleep" ? (
          <path d="M31.4 42h7.2" stroke="var(--rim-c-ink)" fill="none" strokeWidth="3.3" strokeLinecap="round" />
        ) : !mascot && (alert === "error" || alert === "limit") ? (
          <path d="M30.2 43.4q4.8-4.2 9.6 0" stroke="var(--rim-c-ink)" fill="none" strokeWidth="3.6" strokeLinecap="round" />
        ) : !mascot && (alert === "question" || alert === "passkey") ? (
          <circle cx="35" cy="42" r="2.9" fill="var(--rim-c-ink)" />
        ) : (
          <path d="M30 40.4q5 5.2 10 0" stroke="var(--rim-c-ink)" fill="none" strokeWidth="3.6" strokeLinecap="round" />
        )}
        {!hasBadge && (
          <>
            {!mascot && state === "Working" && !alert && (
              <circle cx="13.8" cy="24" r="5.8" className="rim-c-halo" fill="none" stroke="var(--live)" strokeWidth="2.1" />
            )}
            <circle cx="13.8" cy="24" r="5.6" fill="var(--live)" stroke="var(--badge-bg, var(--bg))" strokeWidth="1.7" />
          </>
        )}
      </g>
      {hasBadge && <StateBadge state={state} alert={alert} />}
    </svg>
  );
}

export const GLYPH_NAMES = [...KNOWN_GLYPHS];

/** Legacy color IDs kept for saved face strings and cross-client compatibility. */
export const FACE_COLORS: { id: string; css: string }[] = [
  { id: "red", css: "#d65a55" },
  { id: "orange", css: "#d9784a" },
  { id: "yellow", css: "#e5a840" },
  { id: "green", css: "#669f4f" },
  { id: "teal", css: "#54998a" },
  { id: "blue", css: "#5b8fd9" },
  { id: "purple", css: "#7a67cc" },
  { id: "pink", css: "#c25a85" },
];

export function parseFace(face: string): { glyph: string; color: string } | null {
  // Clients that only know glyphs still get a smile in the chosen colour.
  const rim = /^g:smile:([a-z]*):([a-z]+)$/.exec(face);
  if (rim && isCompanion(rim[2])) return { glyph: rim[2], color: rim[1] };
  const m = /^g:([a-z]+)(?::([a-z]*))?$/.exec(face);
  if (!m) return null;
  // A glyph this build does not know (a newer one, or a typo from an agent) still draws an icon, never the raw "g:…" text.
  return { glyph: isCompanion(m[1]) || KNOWN_GLYPHS.has(m[1]) ? m[1] : "star", color: m[2] ?? "" };
}

export const makeFace = (glyph: string, color: string) =>
  isCompanion(glyph) ? `g:smile:${color}:${glyph}` : `g:${glyph}${color ? `:${color}` : ""}`;

/** The text form of a face for sentences ("Take over ... ?", titles): empty for a drawn glyph. */
export const faceText = (face: string) => (parseFace(face) ? "" : face);

export function BotFace({
  face,
  size,
  state = "Idle",
  rowHover = false,
  alert = null,
  showStateBadge = true,
  mascot = false,
}: {
  state?: Expression;
  face: string;
  size?: number;
  rowHover?: boolean;
  alert?: BotAlert;
  showStateBadge?: boolean;
  mascot?: boolean;
}) {
  const colorId = botColorIdOf(face);
  return <Rim colorId={colorId} state={state} size={size} rowHover={rowHover} alert={alert} showStateBadge={showStateBadge} mascot={mascot} />;
}

/** Color picker for Bot settings and the inline avatar popover (circle-only, onboarding mint default). */
export function FacePicker({ face, onPick }: { face: string; onPick: (f: string) => void }) {
  const tr = useT();
  const activeColor = botColorIdOf(face);
  return (
    <div className="face-picker">
      <div className="face-colors" role="radiogroup" aria-label={tr("Color")}>
        {BOT_COLORS.map((c) => {
          const preview = makeFace("smile", c.id);
          return (
            <Chip
              key={c.id || "mint"}
              radio
              square
              on={activeColor === c.id}
              aria-label={c.id || tr("Default")}
              onClick={() => onPick(preview)}
            >
              <BotFace face={preview} size={32} />
            </Chip>
          );
        })}
      </div>
    </div>
  );
}

/** The icon with the inline picker: hover the icon (or click it, or Enter on it) and the picker opens below it in a
 *  Popover; a pick is saved at once. Radix keeps it on screen, closes it on Esc or a click outside, and a click or key
 *  open moves the focus into it (a hover open leaves the focus where it is). */
export function BotFaceEdit({
  face,
  onPick,
  size,
  className,
  state,
}: {
  state?: Expression;
  face: string;
  onPick: (f: string) => void;
  size?: number;
  className?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  // The face picked here shows at once and is the base of the next pick: the Bot list catches up only after the save.
  const [shown, setShown] = useState(face);
  useEffect(() => setShown(face), [face]);
  const pick = (f: string) => {
    setShown(f);
    onPick(f);
  };
  const t = useRef<number>(0);
  const byHover = useRef(false);
  const show = () => {
    window.clearTimeout(t.current);
    if (!open) byHover.current = true;
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(t.current);
    if (byHover.current) t.current = window.setTimeout(() => setOpen(false), 180);
  };
  useEffect(() => () => window.clearTimeout(t.current), []);
  return (
    <span className="face-edit" onMouseEnter={show} onMouseLeave={hide}>
      <Popover
        open={open}
        onOpenChange={(o) => {
          window.clearTimeout(t.current);
          byHover.current = false;
          setOpen(o);
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="ghost" className={`face-edit-btn ${className ?? ""}`} aria-label={tr("Change the icon")}>
            <BotFace face={shown} size={size} state={state} />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="face-pop"
          aria-label={tr("Change the icon")}
          onMouseEnter={show}
          onMouseLeave={hide}
          onClick={(e) => e.stopPropagation()}
          onOpenAutoFocus={(e) => byHover.current && e.preventDefault()}
        >
          <FacePicker face={shown} onPick={pick} />
        </PopoverContent>
      </Popover>
    </span>
  );
}
