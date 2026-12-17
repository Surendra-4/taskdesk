import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLabel, computerLabel, computerName, normPlatform, osOf, prettyHost } from "./device.ts";

test("osOf: the viewer's OS from the user agent", () => {
  assert.equal(osOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Electron/33 Safari/537.36"), "windows");
  assert.equal(osOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"), "mac");
  assert.equal(osOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", true), "ios", "an iPad says Macintosh");
  assert.equal(osOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), "ios");
  assert.equal(osOf("Mozilla/5.0 (Linux; Android 15; Pixel 9)"), "android");
  assert.equal(osOf("Mozilla/5.0 (X11; Linux x86_64)"), "linux");
  assert.equal(osOf("curl/8"), "other");
});

test("the paired computer's platform and its word", () => {
  assert.equal(normPlatform("darwin"), "mac");
  assert.equal(normPlatform("win32"), "windows");
  assert.equal(normPlatform("linux"), "linux");
  assert.equal(normPlatform("freebsd"), undefined);
  assert.equal(normPlatform(3), undefined);
  assert.equal(computerName("mac"), "Mac");
  assert.equal(computerName("windows"), "PC");
  assert.equal(computerName("linux"), "Linux computer");
  assert.equal(computerName(null), "computer");
});

test("computerLabel: the name people see, never the raw hostname", () => {
  assert.equal(prettyHost("Alices-MacBook-Pro-2.fritz.box"), "Alices MacBook Pro");
  assert.equal(prettyHost("Alices-MacBook-Pro.local"), "Alices MacBook Pro");
  assert.equal(prettyHost("DESKTOP-7QK2F1M"), "DESKTOP-7QK2F1M");
  assert.equal(prettyHost("192.0.2.4"), "192.0.2.4");
  assert.equal(prettyHost("workstation"), "workstation");
  assert.equal(computerLabel({ label: "Alice's MacBook Pro", hostName: "Alices-MacBook-Pro-2.fritz.box" }), "Alice's MacBook Pro");
  assert.equal(computerLabel({ label: " ", host: "Alices-MacBook-Pro-2.fritz.box" }), "Alices MacBook Pro");
  assert.equal(computerLabel({ name: "alices-macbook-pro-2" }), "alices-macbook-pro-2");
  assert.equal(prettyHost("ip-10-0-131-212"), "ip-10-0-131-212");
  // Only a Mac's name loses the "-2" a name clash added; Ubuntu's <user>-<model> keeps the model's number.
  for (const [host, name] of [
    ["alice-Latitude-5420", "alice Latitude 5420"],
    ["alice-XPS-13-9310", "alice XPS 13 9310"],
    ["sam-HP-Pavilion-Laptop-15", "sam HP Pavilion Laptop 15"],
    ["Bobs-iMac-3.local", "Bobs iMac"],
    ["Janes-Mac-mini-2", "Janes Mac mini"],
    ["Alices-MacBook-Air-12.fritz.box", "Alices MacBook Air"],
  ]) assert.equal(prettyHost(host), name, host);
  assert.equal(cleanLabel("Alice's\nMacBook  Pro "), "Alice's MacBook Pro");
  assert.equal(cleanLabel(""), undefined);
  assert.equal(cleanLabel(3), undefined);
});
