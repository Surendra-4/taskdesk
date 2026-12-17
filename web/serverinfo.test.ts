import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { appVersionLabel, behindLabel, serverSummary, serverVersionLabel, updateLabel } from "./serverinfo.ts";

const cases = JSON.parse(fs.readFileSync(new URL("./serverinfo.cases.json", import.meta.url), "utf8"));

for (const c of cases.update) test(`updateLabel: ${c.name}`, () => assert.deepEqual(updateLabel(c.in), c.out));
for (const c of cases.behind) test(`behindLabel: ${c.name}`, () => assert.equal(behindLabel(c.in), c.out));
for (const c of cases.summary) test(`serverSummary: ${c.name}`, () => assert.equal(serverSummary(c.in), c.out));
for (const c of cases.appVersion) test(`appVersionLabel: ${c.name}`, () => assert.equal(appVersionLabel(c.in.version, c.in.build), c.out));
for (const c of cases.serverVersion) test(`serverVersionLabel: ${c.name}`, () => assert.equal(serverVersionLabel(c.in.version, c.in.commit), c.out));
