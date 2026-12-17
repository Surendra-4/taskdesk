// people.json: parsing, validation, lookup, reload. Runs against a fresh data directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-people-'));
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_MESH_CONTROL = 'https://mesh.example.com';
const people = await import('./people.ts');
const mode = await import('./mode.ts');
const file = path.join(data, 'people.json');
process.on('exit', () => fs.rmSync(data, { recursive: true, force: true }));

const ana = {
  id: 'ana',
  name: 'Ana',
  linuxUser: 'td-ana',
  admin: true,
  color: '#3b82f6',
  git: { name: 'Ana', email: 'ana@example.com' },
  gateway: { port: 7400 },
  accountOrder: ['work', 'private'],
  allowAgentWake: 'notify',
};
const ben = {
  id: 'ben',
  name: 'Ben',
  linuxUser: 'td-ben',
  admin: false,
  git: { name: 'Ben', email: 'ben@example.com' },
  gateway: { port: 7401 },
  accountOrder: [],
  allowAgentWake: 'no',
};

/** Writes people.json (or removes it for null), reloads, and returns what was logged. */
function write(content: unknown): string[] {
  if (content === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return reload();
}

/** Reloads people.json and returns what was logged. */
function reload(): string[] {
  const logged: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.join(' '));
  try {
    people.reloadPeople();
  } finally {
    console.error = orig;
  }
  return logged;
}

test('without people.json Taskdesk is single-user', () => {
  assert.deepEqual(write(null), []);
  assert.equal(people.isMultiplayer(), false);
  assert.equal(mode.isMultiplayer(), false);
  assert.deepEqual(people.listPeople(), []);
  assert.equal(people.personByLogin('ana@taskdesk.invalid'), undefined);
});

test('a valid file: lookup by id and by Taskdesk network login (case-insensitive), nothing else', () => {
  assert.deepEqual(write({ people: [ana, ben] }), []);
  assert.equal(people.isMultiplayer(), true);
  assert.equal(mode.isMultiplayer(), true);
  assert.deepEqual(people.listPeople().map((p) => p.id), ['ana', 'ben']);
  assert.deepEqual(people.getPerson('ana'), ana);
  assert.equal(people.getPerson('ben')?.color, undefined);
  assert.ok(!('color' in people.getPerson('ben')!));
  assert.equal(people.getPerson('nobody'), undefined);
  assert.equal(people.personByLogin('ana@taskdesk.invalid')?.id, 'ana');
  assert.equal(people.personByLogin('ANA@TASKDESK.INVALID')?.id, 'ana');
  assert.equal(people.personByLogin('BEN@taskdesk.invalid')?.id, 'ben');
  for (const bad of ['ana', 'ana@example.com', 'ana@github', 'ana@taskdesk.invalid ', ' ana@taskdesk.invalid', 'ana@taskdesk.invalid, ben@taskdesk.invalid', '', 'x@ana@taskdesk.invalid', 'carol@taskdesk.invalid']) // private-scan: allow lookalike test value
    assert.equal(people.personByLogin(bad), undefined, bad);
  assert.equal(people.personByLogin(undefined as unknown as string), undefined);
});

test('an old file with the logins field still loads; the field is ignored', () => {
  assert.deepEqual(write({ people: [{ ...ana, logins: ['ana@example.com'] }] }), []);
  assert.equal(people.getPerson('ana')?.name, 'Ana');
  assert.ok(!('logins' in people.getPerson('ana')!));
  assert.equal(people.personByLogin('ana@example.com'), undefined);
  assert.equal(people.personByLogin('ana@taskdesk.invalid')?.id, 'ana');
});

test('people are read-only copies', () => {
  write({ people: [ana] });
  const p = people.getPerson('ana')!;
  assert.throws(() => ((p as { admin: boolean }).admin = false));
  assert.throws(() => (p.accountOrder as string[]).push('evil'));
  assert.throws(() => ((p.git as { email: string }).email = 'x@example.com'));
  const list = people.listPeople();
  list.pop();
  assert.equal(people.listPeople().length, 1);
});

test('invalid entries are dropped with a clear log line, the valid ones stay', () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ ...ben, id: 'Ben' }, /id must be/],
    [{ ...ben, id: '' }, /id must be/],
    [{ ...ben, name: ' ' }, /name must be/],
    [{ ...ben, linuxUser: 'ben' }, /linuxUser must match/],
    [{ ...ben, linuxUser: 'td-Ben' }, /linuxUser must match/],
    [{ ...ben, linuxUser: 'td-' }, /linuxUser must match/],
    [{ ...ben, linuxUser: 'root' }, /linuxUser must match/],
    [{ ...ben, linuxUser: 'td-ben\n' }, /linuxUser must match/],
    [{ ...ben, admin: 'yes' }, /admin must be/],
    [{ ...ben, color: 'red' }, /color must be/],
    [{ ...ben, git: undefined }, /git must be/],
    [{ ...ben, git: { name: 'Ben', email: 'ben@example.com', key: 'x' } }, /git must be/],
    [{ ...ben, git: { name: '', email: 'ben@example.com' } }, /git\.name/],
    [{ ...ben, git: { name: 'Ben', email: 'nope' } }, /git\.email/],
    [{ ...ben, gateway: { port: 0 } }, /gateway\.port/],
    [{ ...ben, gateway: { port: 70000 } }, /gateway\.port/],
    [{ ...ben, gateway: { port: '7401' } }, /gateway\.port/],
    [{ ...ben, gateway: { port: 1.5 } }, /gateway\.port/],
    [{ ...ben, gateway: {} }, /gateway\.port/],
    [{ ...ben, accountOrder: 'work' }, /accountOrder/],
    [{ ...ben, accountOrder: [1] }, /accountOrder/],
    [{ ...ben, allowAgentWake: 'always' }, /allowAgentWake/],
    [{ ...ben, password: 'x' }, /unknown field password/],
  ];
  for (const [entry, why] of cases) {
    const log = write({ people: [ana, entry] });
    assert.equal(log.length, 1, JSON.stringify(entry));
    assert.match(log[0], /^taskdesk: people\.json entry 1/);
    assert.match(log[0], why);
    assert.deepEqual(people.listPeople().map((p) => p.id), ['ana']);
    assert.equal(people.personByLogin('ben@taskdesk.invalid'), undefined);
  }
  const log = write({ people: [ana, null, 'ben', [ben]] });
  assert.equal(log.length, 3);
  assert.ok(log.every((l) => /not an object/.test(l)));
});

test('ids and Linux users are unique: a later duplicate is dropped', () => {
  let log = write({ people: [ana, { ...ben, id: 'ana' }] });
  assert.match(log.join('\n'), /entry 1 \("ana"\): duplicate id/);
  assert.equal(people.getPerson('ana')?.linuxUser, 'td-ana');
  log = write({ people: [ana, { ...ben, linuxUser: 'td-ana' }] });
  assert.match(log.join('\n'), /linuxUser td-ana is already used/);
  assert.equal(people.getPerson('ben'), undefined);
});

test('a broken file keeps multiplayer on with nobody (fail closed), never throws', () => {
  for (const bad of ['{', '', '[]', '{"people": {}}', 'null', '{"persons": []}']) {
    const log = write(bad);
    assert.ok(log.length >= 1, bad);
    assert.match(log.join('\n'), /taskdesk: people\.json/);
    assert.equal(people.isMultiplayer(), true, bad);
    assert.deepEqual(people.listPeople(), []);
  }
  const log = write({ people: [] });
  assert.match(log.join('\n'), /no valid person/);
  assert.equal(people.isMultiplayer(), true);
});

test('unknown top-level fields are logged and ignored', () => {
  const log = write({ people: [ana], version: 2 });
  assert.match(log.join('\n'), /ignored unknown field version/);
  assert.equal(people.listPeople().length, 1);
});

test('an unreadable people.json is multiplayer with nobody', { skip: process.getuid?.() === 0 }, () => {
  write({ people: [ana] });
  fs.chmodSync(file, 0o000);
  try {
    const log = reload();
    assert.match(log.join('\n'), /could not read .*people\.json/);
    assert.equal(people.isMultiplayer(), true);
    assert.deepEqual(people.listPeople(), []);
    assert.equal(people.personByLogin('ana@taskdesk.invalid'), undefined);
  } finally {
    fs.chmodSync(file, 0o600);
  }
});

test('the file is only read again on reloadPeople', () => {
  write({ people: [ana] });
  fs.writeFileSync(file, JSON.stringify({ people: [ana, ben] }));
  assert.equal(people.listPeople().length, 1);
  people.reloadPeople();
  assert.equal(people.listPeople().length, 2);
});

test('parsePeople is pure', () => {
  const r = people.parsePeople(JSON.stringify({ people: [ben, { id: 'x' }] }));
  assert.deepEqual(r.people.map((p) => p.id), ['ben']);
  assert.equal(r.errors.length, 1);
});

test('publicPeople gives the app names, colours and admin only (no logins, Linux users, git or ports)', () => {
  write({ people: [ana, ben] });
  assert.deepEqual(people.publicPeople(), [
    { id: 'ana', name: 'Ana', color: '#3b82f6', admin: true },
    { id: 'ben', name: 'Ben', admin: false },
  ]);
  write(null);
  assert.deepEqual(people.publicPeople(), []);
});

test('renamePerson writes the new name into people.json, keeps the rest and follows the git name', () => {
  write({ people: [{ ...ana, name: 'Admin', git: { name: 'Admin', email: 'ana@example.com' } }, ben], extra: 1 });
  fs.chmodSync(file, 0o640);
  const p = people.renamePerson('ana', '  Sina  ');
  assert.equal(p?.name, 'Sina');
  assert.equal(people.getPerson('ana')?.git.name, 'Sina');
  assert.equal(people.getPerson('ben')?.name, 'Ben');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.extra, 1);
  assert.equal(raw.people[0].name, 'Sina');
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  // A git name of its own stays; unknown people and empty names change nothing.
  write({ people: [{ ...ana, git: { name: 'Ana Dev', email: 'ana@example.com' } }] });
  assert.equal(people.renamePerson('ana', 'Anna')?.git.name, 'Ana Dev');
  assert.equal(people.renamePerson('nobody', 'X'), null);
  assert.equal(people.renamePerson('ana', '  '), null);
  assert.equal(people.renamePerson('ana', 'a\nb'), null);
  assert.equal(people.getPerson('ana')?.name, 'Anna');
  write(null);
});

test('names: one clean form, unique without case or invisible characters, none that reads like Taskdesk', () => {
  assert.equal(people.cleanName('  Ｓｉｎａ​ '), 'Sina', 'NFKC, zero-width gone');
  assert.equal(people.cleanName('a‮b'), 'ab', 'no direction marks');
  assert.equal(people.cleanName('two\nlines'), '');
  assert.equal(people.cleanName('​'), '');
  const here = [{ id: 'ann', name: 'Ann' }, { id: 'bob', name: 'Bob' }];
  assert.equal(people.nameFree('bob', 'ANN', here), false);
  assert.equal(people.nameFree('bob', 'A‍nn', here), false);
  assert.equal(people.nameFree('ann', 'Ann', here), true, 'one\'s own name again');
  for (const n of ['admin', 'Taskdesk', 'SYSTEM', 'ａｄｍｉｎ']) assert.equal(people.nameFree('bob', n, here), false, n);
  assert.equal(people.nameFree('bob', 'Robert', here), true);
});
