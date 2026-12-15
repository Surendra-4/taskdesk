import assert from "node:assert/strict";
import { test } from "node:test";
import { cronText } from "./cron.ts";
import { setLang } from "./i18n.ts";

setLang("en");

const CASES: [string, string, string?][] = [
  ["*/5 * * * *", "Every 5 min"],
  ["0,30 * * * *", "Every 30 min"],
  ["0 * * * *", "Every hour"],
  ["20 * * * *", "Every hour", "Hourly at :20"],
  ["0 */2 * * *", "Every 2 hours"],
  ["0 8 * * *", "Every day at 8:00"],
  ["30 7 * * *", "Every day at 7:30"],
  ["0 8,13 * * *", "Every day at 8:00 and 13:00"],
  ["0 8,12,16 * * *", "Every day at 8:00, 12:00 and 16:00"],
  ["0 9 * * 1-5", "Every weekday at 9:00"],
  ["0 9 * * 6,0", "Every weekend day at 9:00"],
  ["0 9 * * 1", "Every Monday at 9:00"],
  ["0 9 * * 1,3,5", "Mon, Wed and Fri at 9:00"],
  ["0 9 1 * *", "Monthly on the 1st at 9:00"],
  ["0 9 15 * *", "Monthly on the 15th at 9:00"],
  ["0 9 22 * *", "Monthly on the 22nd at 9:00"],
  ["0 9 1 */3 *", "Every 3 months on the 1st at 9:00"],
  ["0 9 1 1 *", "Every year on Jan 1 at 9:00"],
  ["0 8-18 * * 1-5", "Every hour, 8:00–18:00, weekdays"],
  ["*/15 8-18 * * 1-5", "Every 15 min, 8:00–18:45, weekdays"],
  ["30 8-18 * * *", "Every hour, 8:30–18:30"],
  ["35,5,35 * * * *", "Every 30 min"],
];

test("cronText: plain words, a time only for a fixed day time", () => {
  for (const [cron, brief, full] of CASES) {
    assert.equal(cronText(cron, true), brief, cron);
    assert.equal(cronText(cron), full ?? brief, cron);
  }
});

test("cronText: what it cannot say plainly stays the cron line", () => {
  for (const cron of ["0 9 1,15 * *", "0 9 * * mon", "0 9 1 1-3 *", "*/7 */2 * * *x", "5 9", "garbage"]) assert.equal(cronText(cron), cron, cron);
});

test("cronText: an uneven schedule is never described as a fixed interval", () => {
  for (const cron of ["0,5 * * * *", "0-5 * * * *", "0,20,50 * * 1-5", "*/45 * * * *", "*/7 8-18 * * 1-5", "0 */5 * * *", "0 9 1 */5 *"]) {
    assert.equal(cronText(cron), cron);
    assert.equal(cronText(cron, true), cron);
  }
});
