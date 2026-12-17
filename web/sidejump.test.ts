import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBotSidebar, isModHoldEnd, isModHoldKey, jumpDigit, jumpIndexMap, jumpLabel } from "./sidejump.ts";

const ev = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; code: string }> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

test("isModHoldKey and isModHoldEnd: Meta on Mac, Control on Windows/Linux", () => {
  assert.equal(isModHoldKey(ev("Meta", { metaKey: true }), true), true);
  assert.equal(isModHoldKey(ev("Control", { ctrlKey: true }), true), false);
  assert.equal(isModHoldKey(ev("Meta", { metaKey: true, shiftKey: true }), true), false);
  assert.equal(isModHoldKey(ev("Meta", { metaKey: true, altKey: true }), true), false);
  assert.equal(isModHoldKey(ev("Meta", { metaKey: true, ctrlKey: true }), true), false);

  assert.equal(isModHoldKey(ev("Control", { ctrlKey: true }), false), true);
  assert.equal(isModHoldKey(ev("Meta", { metaKey: true }), false), false);
  assert.equal(isModHoldKey(ev("Control", { ctrlKey: true, shiftKey: true }), false), false);
  assert.equal(isModHoldKey(ev("Control", { ctrlKey: true, altKey: true }), false), false);

  assert.equal(isModHoldEnd(ev("Meta", { metaKey: false }), true), true);
  assert.equal(isModHoldEnd(ev("1", { metaKey: true }), true), false);
  assert.equal(isModHoldEnd(ev("Control", { ctrlKey: false }), false), true);
  assert.equal(isModHoldEnd(ev("1", { ctrlKey: true }), false), false);
});

test("jumpDigit: matches ⌘1–⌘9 on Mac and Ctrl+1–Ctrl+9 on Windows/Linux", () => {
  assert.equal(jumpDigit(ev("1", { metaKey: true, code: "Digit1" }), true), 0);
  assert.equal(jumpDigit(ev("9", { metaKey: true, code: "Digit9" }), true), 8);
  assert.equal(jumpDigit(ev("0", { metaKey: true, code: "Digit0" }), true), null);
  assert.equal(jumpDigit(ev("&", { metaKey: true, code: "Digit1" }), true), 0, "international layout via e.code");
  assert.equal(jumpDigit(ev("3", { metaKey: true }), true), 2, "fallback to e.key when code is absent");

  assert.equal(jumpDigit(ev("2", { ctrlKey: true, code: "Digit2" }), false), 1);
  assert.equal(jumpDigit(ev("2", { metaKey: true, code: "Digit2" }), false), null);
  assert.equal(jumpDigit(ev("2", { ctrlKey: true, code: "Digit2" }), true), null);

  // Reject other modifier combinations (e.g. ⌥⌘1 server switch, ⇧⌘1)
  assert.equal(jumpDigit(ev("1", { metaKey: true, altKey: true, code: "Digit1" }), true), null);
  assert.equal(jumpDigit(ev("1", { metaKey: true, shiftKey: true, code: "Digit1" }), true), null);
  assert.equal(jumpDigit(ev("1", { ctrlKey: true, altKey: true, code: "Digit1" }), false), null);
  assert.equal(jumpDigit(ev("1", { ctrlKey: true, shiftKey: true, code: "Digit1" }), false), null);
});

test("jumpLabel: Mac uses ⌘N, Windows/Linux uses Ctrl+N", () => {
  assert.equal(jumpLabel(0, true), "⌘1");
  assert.equal(jumpLabel(8, true), "⌘9");
  assert.equal(jumpLabel(0, false), "Ctrl+1");
  assert.equal(jumpLabel(8, false), "Ctrl+9");
});

test("jumpIndexMap: assigns 1..9 to first nine unique rows", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: `t${i + 1}` }));
  const m = jumpIndexMap(rows);
  assert.equal(m.size, 9);
  assert.equal(m.get("t1"), 1);
  assert.equal(m.get("t9"), 9);
  assert.equal(m.get("t10"), undefined);
});

test("buildBotSidebar: list mode and folder tree mode exclude collapsed folders", () => {
  type B = { id: string; pinned?: boolean; path: string };
  const activeBots: B[] = [
    { id: "b-pin", pinned: true, path: "Acme" },
    { id: "b-acme-1", path: "Acme" },
    { id: "b-acme-sub", path: "Acme / Ops" },
    { id: "b-beta", path: "Beta" },
    { id: "b-none", path: "No folder" },
  ];
  const fixedBots: B[] = [{ id: "b-wa", path: "Personal" }];

  const list = buildBotSidebar({
    activeBots,
    fixedBots,
    botOrder: [],
    isPinned: (b) => !!b.pinned,
    botSort: "list",
    botPathOf: (b) => b.path,
    botFolders: [],
    projectNames: ["Acme", "Beta"],
    shutBotProjects: ["Beta"],
    personalProject: "Personal",
    noFolder: "No folder",
  });
  assert.deepEqual(list.visible.map((b) => b.id), ["b-pin", "b-wa", "b-acme-1", "b-acme-sub", "b-beta", "b-none"]);

  const tree = buildBotSidebar({
    activeBots,
    fixedBots,
    botOrder: [],
    isPinned: (b) => !!b.pinned,
    botSort: "folders",
    botPathOf: (b) => b.path,
    botFolders: [],
    projectNames: ["Acme", "Beta"],
    shutBotProjects: ["Beta"],
    personalProject: "Personal",
    noFolder: "No folder",
  });
  // Pinned first, then Personal (open), then Acme + Acme / Ops (open), Beta is collapsed (excluded), then No folder
  assert.deepEqual(tree.visible.map((b) => b.id), ["b-pin", "b-wa", "b-acme-1", "b-acme-sub", "b-none"]);
});
