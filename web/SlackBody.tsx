// One Slack message in the Inbox's thread view, like Slack itself (docs/inbox.md, "Reading Slack"): the author's
// avatar and name, Slack's formatting (rules in slackview.ts), mentions and channels by name, emoji (Slack's
// standard set from slackemoji.json, the workspace's own through the image proxy), "(edited)", files (images inline,
// read by the server with the person's token), app attachments and reactions, with a link to the message in Slack.
import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { SlackView, SlackViewMessage } from "../kit/lib/slackview.mjs";
import { I } from "./icons.tsx";
import { useT } from "./i18n.ts";
import { Lightbox } from "./Lightbox.tsx";
import { fileSize } from "./mailview.ts";
import { emojiChar, onlyEmoji, parseMrkdwn, placeOf, type Block, type Inline } from "./slackview.ts";
import { IconButton } from "./ui.tsx";
import { Toggle } from "./components/ui/toggle.tsx";
import { SlackReactPicker } from "./SlackReact.tsx";

// Slack's standard emoji (about 45 KB), loaded once when the first Slack conversation opens.
let emojiMap: Record<string, string> | null = null;
let emojiLoad: Promise<Record<string, string>> | null = null;
export function useSlackEmoji(on = true): Record<string, string> | null {
  const [map, setMap] = useState(emojiMap);
  useEffect(() => {
    if (map || !on) return;
    emojiLoad ??= import("./slackemoji.json").then((m) => (emojiMap = (m.default ?? m) as Record<string, string>));
    let live = true;
    emojiLoad.then((m) => live && setMap(m), () => {});
    return () => {
      live = false;
    };
  }, [map, on]);
  return map;
}

type Ctx = { view: SlackView; emoji: Record<string, string> | null; big?: boolean };

/** A person's name in this workspace (their display name, as Slack shows it). */
export const slackName = (view: SlackView, id: string) => view.people?.[id]?.name ?? id;

function Emoji({ name, skin, text = `:${name}:`, ctx }: { name: string; skin?: number; text?: string; ctx: Ctx }) {
  const ch = emojiChar(ctx.emoji, name, skin);
  if (ch)
    return (
      <span className="sl-emoji" title={`:${name}:`}>
        {ch}
      </span>
    );
  const custom = ctx.view.emoji?.[name];
  if (custom) return <CustomEmoji name={name} src={custom} text={text} />;
  // Not an emoji ("Foo::Bar::Baz", "Config:Prod:EU"): the text as written, case and all.
  return <>{text}</>;
}

/** A workspace's own emoji; the text as written when the picture does not load. */
function CustomEmoji({ name, src, text }: { name: string; src: string; text: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <>{text}</>;
  return <img className="sl-emoji-img" src={src} alt={`:${name}:`} title={`:${name}:`} loading="lazy" onError={() => setBroken(true)} />;
}

function Inlines({ kids, ctx }: { kids: Inline[]; ctx: Ctx }): ReactNode {
  return kids.map((x, i) => {
    switch (x.k) {
      case "text":
        return <Fragment key={i}>{x.text}</Fragment>;
      case "b":
        return (
          <b key={i}>
            <Inlines kids={x.kids} ctx={ctx} />
          </b>
        );
      case "i":
        return (
          <i key={i}>
            <Inlines kids={x.kids} ctx={ctx} />
          </i>
        );
      case "s":
        return (
          <s key={i}>
            <Inlines kids={x.kids} ctx={ctx} />
          </s>
        );
      case "code":
        return (
          <code key={i} className="sl-code">
            {x.text}
          </code>
        );
      case "link":
        return (
          <a key={i} href={x.href} target="_blank" rel="noreferrer noopener">
            <Inlines kids={x.kids} ctx={ctx} />
          </a>
        );
      case "user":
        return (
          <span key={i} className={`sl-mention${x.id === ctx.view.me ? " me" : ""}`}>
            @{ctx.view.people?.[x.id]?.name ?? x.label ?? x.id}
          </span>
        );
      case "channel":
        return (
          <span key={i} className="sl-mention">
            #{x.name ?? x.id}
          </span>
        );
      case "special":
        return (
          <span key={i} className="sl-mention me">
            {x.label}
          </span>
        );
      case "emoji":
        return <Emoji key={i} name={x.name} skin={x.skin} text={x.text} ctx={ctx} />;
    }
  });
}

function Blocks({ blocks, ctx }: { blocks: Block[]; ctx: Ctx }): ReactNode {
  return blocks.map((b, i) =>
    b.k === "pre" ? (
      <pre key={i} className="sl-pre">
        {b.text}
      </pre>
    ) : b.k === "quote" ? (
      <blockquote key={i} className="sl-quote">
        <Blocks blocks={b.kids} ctx={ctx} />
      </blockquote>
    ) : (
      <p key={i} className="sl-p">
        <Inlines kids={b.kids} ctx={ctx} />
      </p>
    ),
  );
}

/** Slack's formatted text. */
export function SlackText({ text, view, emoji, className, after }: { text: string; view: SlackView; emoji: Record<string, string> | null; className?: string; /** shown at the end of the last line ("(edited)") */ after?: ReactNode }) {
  const blocks = parseMrkdwn(text);
  const big = onlyEmoji(blocks);
  // Like Slack, "(edited)" sits at the end of the last paragraph.
  const last = blocks.at(-1);
  const tail = after && last?.k === "p" ? blocks.length - 1 : -1;
  return (
    <div className={`sl-text${big ? " big" : ""}${className ? ` ${className}` : ""}`}>
      <Blocks blocks={tail >= 0 ? blocks.slice(0, tail) : blocks} ctx={{ view, emoji, big }} />
      {tail >= 0 && last?.k === "p" ? (
        <p className="sl-p">
          <Inlines kids={last.kids} ctx={{ view, emoji, big }} /> {after}
        </p>
      ) : (
        after
      )}
    </div>
  );
}

/** Where the conversation is in Slack: "#general · thread", "Direct message with Ana", "Group DM with Ana, Bo". */
export function SlackPlace({ view, thread }: { view: SlackView; thread: boolean }) {
  const tr = useT();
  const c = view.channel;
  if (!c) return null;
  const others = [...new Set((view.messages ?? []).filter((m) => !m.mine && m.user).map((m) => slackName(view, m.user!)))];
  const where = placeOf(c, (id) => slackName(view, id), others);
  const label = c.kind === "dm" ? tr("Direct message with {who}", { who: where }) : c.kind === "group" ? tr("Group DM with {who}", { who: where }) : where;
  return (
    <div className="sl-place">
      {c.kind === "private" ? <I.lock /> : null}
      <span className="sl-place-name">{label}</span>
      {thread && <span className="muted">· {tr("Thread")}</span>}
      {view.team?.name && <span className="muted">· {view.team.name}</span>}
    </div>
  );
}

function Avatar({ view, m }: { view: SlackView; m: SlackViewMessage }) {
  const src = (m.user && view.people?.[m.user]?.avatar) || m.icon;
  if (src) return <img className="ib-av sl-av" src={src} alt="" aria-hidden loading="lazy" />;
  return null;
}

/** One message as Slack shows it. `fallback` is the Inbox's own avatar (initials) when Slack has no picture. */
export function SlackMessage(props: { m: SlackViewMessage; view: SlackView; emoji: Record<string, string> | null; className: string; time: string; title: string; fallback: ReactNode; youLabel?: boolean; /** the person's own reaction, added (on) or taken away; none: reactions only show */ onReact?: (name: string, on: boolean) => void }) {
  const { m, view, emoji } = props;
  const tr = useT();
  const [lightbox, setLightbox] = useState<number | null>(null);
  const name = m.user ? (m.mine && props.youLabel ? tr("You") : slackName(view, m.user)) : (m.name ?? tr("App"));
  const bot = m.user ? view.people?.[m.user]?.bot : true;
  const images = m.files.filter((f) => f.image);
  const system = m.subtype && /^(channel|group)_(join|leave|topic|purpose|name|archive|unarchive)$/.test(m.subtype);
  return (
    <article className={`${props.className} sl-msg${system ? " sl-system" : ""}`}>
      {(m.user && view.people?.[m.user]?.avatar) || m.icon ? <Avatar view={view} m={m} /> : props.fallback}
      <div className="ib-msg-main">
        <header>
          <b title={m.user ? view.people?.[m.user]?.full : undefined}>{name}</b>
          {bot && <span className="sl-app">{tr("App")}</span>}
          {m.broadcast && <span className="muted sl-small">{tr("also sent to the channel")}</span>}
          <span className="ib-sp" />
          {m.url ? (
            <>
              <span className="ib-macts">
                {props.onReact && <SlackReactPicker map={emoji} custom={view.emoji ?? {}} onPick={(n) => props.onReact!(n, !m.reactions.some((r) => r.name === n && r.mine))} />}
                <IconButton size="sm" label={tr("Open in Slack")} tip={tr("Open in Slack")} onClick={() => window.open(m.url, "_blank", "noopener,noreferrer")}>
                  <I.external />
                </IconButton>
              </span>
              <a className="ib-at" href={m.url} target="_blank" rel="noreferrer" title={props.title}>
                {props.time}
              </a>
            </>
          ) : (
            <span className="ib-at" title={props.title}>
              {props.time}
            </span>
          )}
        </header>
        {m.text ? <SlackText text={m.text} view={view} emoji={emoji} className={system ? "muted" : undefined} after={m.edited ? <span className="sl-edited">{tr("(edited)")}</span> : undefined} /> : m.edited ? <span className="sl-edited">{tr("(edited)")}</span> : null}
        {m.attachments.map((a, i) => (
          <div key={i} className="sl-att" style={a.color ? { borderLeftColor: a.color } : undefined}>
            {a.pretext && <SlackText text={a.pretext} view={view} emoji={emoji} />}
            {a.author && <div className="sl-small muted">{a.author}</div>}
            {a.title && (a.link ? <a className="sl-att-title" href={a.link} target="_blank" rel="noreferrer noopener">{a.title}</a> : <div className="sl-att-title">{a.title}</div>)}
            {a.text && <SlackText text={a.text} view={view} emoji={emoji} />}
            {a.footer && <div className="sl-small muted">{a.footer}</div>}
          </div>
        ))}
        {images.length > 0 && (
          <div className="sl-images">
            {images.map((f, i) => (
              <button /* design-lint: allow an image of the message opens it full screen, like Slack */ key={f.id} type="button" className="sl-image" onClick={() => setLightbox(i)} aria-label={tr("Open {name}", { name: f.name })}>
                <img src={f.image} alt={f.name} width={f.w} height={f.h} loading="lazy" />
              </button>
            ))}
          </div>
        )}
        {m.files.some((f) => !f.image) && (
          <div className="ib-files">
            {m.files
              .filter((f) => !f.image)
              .map((f) =>
                f.gone ? (
                  <span key={f.id} className="ib-file muted">
                    <I.clip /> {tr("{name} is no longer there", { name: f.name })}
                  </span>
                ) : (
                  <a key={f.id} className="ib-file" href={f.url} target="_blank" rel="noreferrer noopener" title={tr("Open in Slack")}>
                    <I.clip /> {f.name}
                    <span className="muted">{[f.type, f.size ? fileSize(f.size) : ""].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
                  </a>
                ),
              )}
          </div>
        )}
        {m.reactions.length > 0 && (
          <div className="react-chips sl-reactions">
            {m.reactions.map((r) => (
              <Toggle
                key={r.name}
                className={`react-chip${r.mine ? " mine" : ""}`}
                disabled={!props.onReact}
                pressed={r.mine}
                data-tip={tr("{who} reacted with {emoji}", { who: r.users.map((u) => (u === view.me ? tr("You") : slackName(view, u))).join(", "), emoji: `:${r.name}:` })}
                onPressedChange={(on) => props.onReact?.(r.name, on)}
              >
                <span className="react-emoji">
                  <Emoji name={r.name.split("::")[0]} skin={Number(/::skin-tone-([2-6])/.exec(r.name)?.[1]) || undefined} ctx={{ view, emoji }} />
                </span>
                <span className="react-n">{r.count}</span>
              </Toggle>
            ))}
            {props.onReact && <SlackReactPicker small map={emoji} custom={view.emoji ?? {}} onPick={(n) => props.onReact!(n, !m.reactions.some((r) => r.name === n && r.mine))} />}
          </div>
        )}
        {m.replies && !m.reply ? <div className="sl-small muted sl-replies">{m.replies === 1 ? tr("1 reply") : tr("{n} replies", { n: m.replies })}</div> : null}
      </div>
      {lightbox !== null && <Lightbox paths={images.map((f) => f.image!)} names={images.map((f) => f.name)} start={lightbox} onClose={() => setLightbox(null)} />}
    </article>
  );
}
