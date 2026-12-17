// Checks a value against the ChatItem contract (shared/contracts/chatitem.schema.json): the subset of JSON Schema the
// contract uses ($ref, allOf, oneOf by `type`, properties, required, enum, const, type, additionalProperties). Used by
// the engine replay suite (server/engines/replay.test.ts) on recorded streams and by the chat canary
// (scripts/chat-canary.mjs) on what real models produce today. Pure, no dependencies.
import { readFileSync } from 'node:fs';
import { CHAT_ITEM_TYPES } from './chatitem.gen.ts';

export type Schema = Record<string, unknown> & {
  $ref?: string;
  allOf?: Schema[];
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: string[];
  const?: string;
  type?: string | string[];
  additionalProperties?: Schema;
};

const schema = JSON.parse(readFileSync(new URL('./chatitem.schema.json', import.meta.url), 'utf8')) as { $defs: Record<string, Schema> };
export const defs = schema.$defs;
const deref = (s: Schema): Schema => (s.$ref ? deref(defs[s.$ref.replace('#/$defs/', '')]) : s);
/** The schema of each item type (`assistant_message`, `tool_call`, …). */
export const VARIANT: Record<string, Schema> = Object.fromEntries((defs.ChatItem.oneOf ?? []).map((r) => [String(deref(r).properties?.type?.const), deref(r)]));

/** Every place `v` breaks schema `s0`, as "path: what" lines (empty: valid). */
export function schemaProblems(v: unknown, s0: Schema, p: string): string[] {
  const s = deref(s0);
  const out: string[] = [];
  if (s.enum) return s.enum.includes(v as string) ? [] : [`${p}: ${JSON.stringify(v)} not in ${s.enum.join('|')}`];
  if (s.const !== undefined) return v === s.const ? [] : [`${p}: not ${s.const}`];
  const types = s.type ? (Array.isArray(s.type) ? s.type : [s.type]) : s.properties || s.allOf ? ['object'] : [];
  const is = (t: string) =>
    t === 'string'
      ? typeof v === 'string'
      : t === 'number'
        ? typeof v === 'number' && Number.isFinite(v)
        : t === 'integer'
          ? Number.isInteger(v)
          : t === 'boolean'
            ? typeof v === 'boolean'
            : t === 'null'
              ? v === null
              : t === 'object'
                ? !!v && typeof v === 'object' && !Array.isArray(v)
                : t === 'array'
                  ? Array.isArray(v)
                  : false;
  if (types.length && !types.some(is)) return [`${p}: ${JSON.stringify(v)?.slice(0, 40)} is not ${types.join('|')}`];
  if (!(v && typeof v === 'object' && !Array.isArray(v))) return out;
  const props: Record<string, Schema> = {};
  const required: string[] = [];
  for (const part of [...(s.allOf ?? []).map(deref), s]) {
    Object.assign(props, part.properties ?? {});
    required.push(...(part.required ?? []));
  }
  const o = v as Record<string, unknown>;
  for (const k of required) if (!(k in o)) out.push(`${p}.${k}: missing`);
  for (const [k, x] of Object.entries(o)) {
    if (x === undefined) out.push(`${p}.${k}: undefined`);
    else if (props[k]) out.push(...schemaProblems(x, props[k], `${p}.${k}`));
    else if (s.additionalProperties) out.push(...schemaProblems(x, s.additionalProperties, `${p}.${k}`));
    else if (s.properties || s.allOf) out.push(`${p}.${k}: not in contract`);
  }
  return out;
}

/** What is wrong with one ChatItem: an unknown type, a missing base field, a field against its type's schema. */
export function itemProblems(item: unknown): string[] {
  const type = (item as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || !(CHAT_ITEM_TYPES as readonly string[]).includes(type)) return [`unknown type ${JSON.stringify(type)}`];
  return [...schemaProblems(item, defs.ItemBase, 'base').filter((e) => e.includes('missing')), ...schemaProblems(item, VARIANT[type], type)];
}
