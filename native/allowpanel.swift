// Taskdesk drag helper next to System Settings (macOS). Started by the desktop app (electron/main.cjs) when the person
// allows a permission (web/AllowMac.tsx): it opens the exact Privacy pane by deep link and shows a small floating panel
// beside the System Settings window: "Turn on Taskdesk" (drag it in when it is missing), a Taskdesk icon to drag into the list, the step and
// Cancel. The panel follows the Settings window, hides while Settings is not in front or a password sheet is up, and
// closes by itself once the switch is on. A permission that needs a restart (Screen Recording) ends with "Restart …".
//
//   taskdesk-allow --steps accessibility,screenRecording --app /Applications/CuaDriver.app --name "Cua Driver"
//                  [--listed accessibility] [--cua /path/to/cua-driver]
//   taskdesk-allow --probe screenRecording        prints 1 or 0 (a fresh process: macOS only tells a new one)
//   taskdesk-allow --selftest electron/allowpanel.cases.json     the shared cases (CI on macOS)
//
// Prints one JSON line per event: {"event":"shown"|"open"|"granted"|"done"|"cancelled"|"restart"|"error","kind":…}.
// The switches are read here: Accessibility (AXIsProcessTrusted), Input Monitoring (IOHIDCheckAccess) and Screen
// Recording (CGPreflightScreenCaptureAccess in a fresh `--probe` process) count for the app that started this helper
// (macOS attributes a child to its app); with --cua the switches are Cua Driver's own, read with
// `cua-driver permissions status --json`. The pure rules (Logic) mirror electron/allowpanel.cjs one to one.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import IOKit.hid

setvbuf(stdout, nil, _IOLBF, 0)

// MARK: - Pure rules (mirror of electron/allowpanel.cjs)

struct Frame { var x: Double; var y: Double; var w: Double; var h: Double }

enum Logic {
  static let kinds: [String: (pane: String, label: String, restart: Bool)] = [
    "accessibility": ("Privacy_Accessibility", "Accessibility", false),
    "screenRecording": ("Privacy_ScreenCapture", "Screen & System Audio Recording", true),
    "inputMonitoring": ("Privacy_ListenEvent", "Input Monitoring", false),
  ]
  static let panelW = 300.0
  static let panelH = 150.0
  static let gap = 12.0
  static let margin = 8.0
  static let missingMs = 20_000.0

  static func deepLink(_ kind: String) -> String? {
    guard let k = kinds[kind] else { return nil }
    return "x-apple.systempreferences:com.apple.preference.security?\(k.pane)"
  }

  static func orderSteps(_ list: [String]) -> [String] {
    var seen = Set<String>()
    var out: [String] = []
    for k in list where kinds[k] != nil && !seen.contains(k) {
      seen.insert(k)
      out.append(k)
    }
    return out.filter { !(kinds[$0]!.restart) } + out.filter { kinds[$0]!.restart }
  }

  static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { max(lo, min(v, hi)) }

  /// Top-left screen coordinates, like CGWindowList.
  static func place(win: Frame, screen: Frame, panelW: Double = Logic.panelW, panelH: Double = Logic.panelH) -> (x: Double, y: Double, side: String) {
    let top = clamp(win.y + 52, screen.y + margin, screen.y + screen.h - panelH - margin)
    let right = win.x + win.w + gap
    if right + panelW <= screen.x + screen.w - margin { return (right, top, "right") }
    let left = win.x - gap - panelW
    if left >= screen.x + margin { return (left, top, "left") }
    return (
      clamp(win.x + win.w - panelW - 16, screen.x + margin, screen.x + screen.w - panelW - margin),
      clamp(win.y + win.h - panelH - 16, screen.y + margin, screen.y + screen.h - panelH - margin),
      "inside"
    )
  }

  struct View: Equatable {
    var title: String
    var body: String
    var step: String
    var icon: Bool
    var primary: String?
    var secondary: String
  }

  static func view(phase: String, kind: String, index: Int, total: Int, listed: Bool, name: String) -> View {
    let label = kinds[kind]?.label ?? kind
    let step = total > 1 ? "Step \(index + 1) of \(total) · \(label)" : label
    if phase == "restart" {
      return View(title: "\(label) is on", body: "\(name) needs a restart to use it.", step: step, icon: false, primary: "Restart \(name)", secondary: "Later")
    }
    if listed {
      return View(title: "Turn on \(name)", body: "Find \(name) in the list and turn its switch on. This panel closes by itself.", step: step, icon: true, primary: nil, secondary: "Cancel")
    }
    // Not known to be listed: macOS may have put it there itself, so the text fits both (see allowpanel.cjs).
    return View(title: "Turn on \(name)", body: "Not in the list yet? Drag it in from here. Then turn its switch on. This panel closes by itself.", step: step, icon: true, primary: nil, secondary: "Cancel")
  }

  struct State {
    var steps: [String]
    var index = 0
    var phase = "working"
    var missingSince: Double? = nil
    var restart = false
  }

  struct Tick {
    var now: Double
    var found: Bool
    var front: Bool
    var sheet: Bool
    var granted: Set<String>
  }

  typealias Event = [String: String]

  static func next(_ state: State, _ t: Tick) -> (state: State, visible: Bool, events: [Event]) {
    var s = state
    var events: [Event] = []
    if s.phase == "working" {
      while s.phase == "working" && s.index < s.steps.count && t.granted.contains(s.steps[s.index]) {
        let kind = s.steps[s.index]
        events.append(["event": "granted", "kind": kind])
        if kinds[kind]!.restart { s.restart = true }
        if s.index + 1 < s.steps.count {
          s.index += 1
          events.append(["event": "open", "kind": s.steps[s.index]])
        } else if s.restart {
          s.phase = "restart"
        } else {
          s.phase = "done"
          events.append(["event": "done"])
        }
      }
      if s.phase == "working" {
        if t.found {
          s.missingSince = nil
        } else if let since = s.missingSince {
          if t.now - since > missingMs {
            s.phase = "cancelled"
            events.append(["event": "cancelled"])
          }
        } else {
          s.missingSince = t.now
        }
      }
    }
    let visible = s.phase == "restart" || (s.phase == "working" && t.found && t.front && !t.sheet)
    return (s, visible, events)
  }

  static func press(_ state: State, _ button: String) -> (state: State, events: [Event]) {
    var s = state
    if button == "restart" && s.phase == "restart" { s.phase = "done"; return (s, [["event": "restart"], ["event": "done"]]) }
    if button == "later" && s.phase == "restart" { s.phase = "done"; return (s, [["event": "done"]]) }
    if button == "cancel" && s.phase == "working" { s.phase = "cancelled"; return (s, [["event": "cancelled"]]) }
    return (s, [])
  }
}

// MARK: - Self test (the shared cases)

func selftest(_ file: String) -> Never {
  var fails: [String] = []
  func check(_ ok: Bool, _ what: @autoclosure () -> String) { if !ok { fails.append(what()) } }
  guard let data = FileManager.default.contents(atPath: file),
    let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  else {
    print("selftest: cannot read \(file)")
    exit(2)
  }
  func frame(_ any: Any?) -> Frame {
    let d = any as? [String: Any] ?? [:]
    func n(_ k: String) -> Double { (d[k] as? NSNumber)?.doubleValue ?? .nan }
    return Frame(x: n("x"), y: n("y"), w: n("w"), h: n("h"))
  }
  for c in root["deepLink"] as? [[String: Any]] ?? [] {
    let kind = c["kind"] as? String ?? ""
    check(Logic.deepLink(kind) == c["want"] as? String, "deepLink \(kind)")
  }
  for c in root["order"] as? [[String: Any]] ?? [] {
    check(Logic.orderSteps(c["kinds"] as? [String] ?? []) == c["want"] as? [String] ?? ["?"], "order \(c["kinds"] ?? "")")
  }
  for c in root["place"] as? [[String: Any]] ?? [] {
    let r = Logic.place(win: frame(c["win"]), screen: frame(c["screen"]))
    let w = c["want"] as? [String: Any] ?? [:]
    check(r.x == (w["x"] as? NSNumber)?.doubleValue && r.y == (w["y"] as? NSNumber)?.doubleValue && r.side == w["side"] as? String, "place \(c["name"] ?? ""): got \(r)")
  }
  for c in root["view"] as? [[String: Any]] ?? [] {
    let i = c["input"] as? [String: Any] ?? [:]
    let w = c["want"] as? [String: Any] ?? [:]
    let got = Logic.view(phase: i["phase"] as? String ?? "", kind: i["kind"] as? String ?? "", index: (i["index"] as? NSNumber)?.intValue ?? 0, total: (i["total"] as? NSNumber)?.intValue ?? 0, listed: i["listed"] as? Bool ?? false, name: i["name"] as? String ?? "")
    let want = Logic.View(title: w["title"] as? String ?? "", body: w["body"] as? String ?? "", step: w["step"] as? String ?? "", icon: w["icon"] as? Bool ?? false, primary: w["primary"] as? String, secondary: w["secondary"] as? String ?? "")
    check(got == want, "view \(i): got \(got)")
  }
  for c in root["run"] as? [[String: Any]] ?? [] {
    let name = c["name"] as? String ?? ""
    var s = Logic.State(steps: c["steps"] as? [String] ?? [])
    for (n, d) in (c["do"] as? [[String: Any]] ?? []).enumerated() {
      let wantEvents = (d["events"] as? [[String: String]]) ?? []
      if let t = d["tick"] as? [String: Any] {
        let granted = Set(((t["granted"] as? [String: Bool]) ?? [:]).filter { $0.value }.map { $0.key })
        let tick = Logic.Tick(now: (t["now"] as? NSNumber)?.doubleValue ?? 0, found: t["found"] as? Bool ?? false, front: t["front"] as? Bool ?? false, sheet: t["sheet"] as? Bool ?? false, granted: granted)
        let r = Logic.next(s, tick)
        check(r.visible == d["visible"] as? Bool, "\(name): step \(n) visible")
        check(r.events == wantEvents, "\(name): step \(n) events \(r.events)")
        s = r.state
      } else {
        let r = Logic.press(s, d["press"] as? String ?? "")
        check(r.events == wantEvents, "\(name): step \(n) press events \(r.events)")
        s = r.state
      }
    }
    check(s.phase == c["phase"] as? String, "\(name): phase \(s.phase)")
  }
  let calc = "/System/Applications/Calculator.app"
  for _ in 1...2 { // twice: an old link is replaced
    let link = dragURL(calc)
    check(link.path != calc && link.lastPathComponent == "Calculator.app", "drag: not a link with the app's name: \(link.path)")
    check(link.resolvingSymlinksInPath().path == calc, "drag: the link leads elsewhere: \(link.path)")
  }
  if fails.isEmpty {
    print("selftest: all cases pass")
    exit(0)
  }
  for f in fails { print("selftest FAIL: \(f)") }
  exit(1)
}

// MARK: - Arguments

var steps: [String] = []
var appPath = ""
var appName = "Taskdesk"
var listed = Set<String>()
var cuaBin: String?
var cli = CommandLine.arguments.dropFirst().makeIterator()
while let a = cli.next() {
  switch a {
  case "--steps": steps = Logic.orderSteps((cli.next() ?? "").split(separator: ",").map(String.init))
  case "--app": appPath = cli.next() ?? ""
  case "--name": appName = cli.next() ?? appName
  case "--listed": listed = Set((cli.next() ?? "").split(separator: ",").map(String.init))
  case "--cua": cuaBin = cli.next()
  case "--selftest": selftest(cli.next() ?? "")
  case "--probe":
    let kind = cli.next() ?? ""
    let on: Bool
    switch kind {
    case "screenRecording": on = CGPreflightScreenCaptureAccess()
    case "accessibility": on = AXIsProcessTrusted()
    case "inputMonitoring": on = IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeGranted
    default: on = false
    }
    print(on ? "1" : "0")
    exit(0)
  default: break
  }
}

func emit(_ e: Logic.Event) {
  if let d = try? JSONSerialization.data(withJSONObject: e), let s = String(data: d, encoding: .utf8) { print(s) }
}

guard !steps.isEmpty, !appPath.isEmpty, FileManager.default.fileExists(atPath: appPath) else {
  emit(["event": "error", "message": "usage: --steps <kinds> --app <bundle> --name <name>"])
  exit(2)
}

signal(SIGTERM) { _ in
  print("{\"event\":\"cancelled\"}")
  exit(0)
}

// MARK: - The switches

/// The last answer of each switch. Accessibility and Input Monitoring are read live; Screen Recording and every switch
/// of Cua Driver come from a fresh process once a second (in the background, never blocking the panel).
var granted = Set<String>()
var reading = false
let selfPath = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().path

func runQuiet(_ exe: String, _ args: [String], timeout: TimeInterval = 5) -> String {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: exe)
  p.arguments = args
  var env = ProcessInfo.processInfo.environment
  env["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "0"
  env["DO_NOT_TRACK"] = "1"
  p.environment = env
  let out = Pipe()
  p.standardOutput = out
  p.standardError = FileHandle.nullDevice
  do { try p.run() } catch { return "" }
  let deadline = Date().addingTimeInterval(timeout)
  while p.isRunning && Date() < deadline { usleep(50_000) }
  if p.isRunning { p.terminate() }
  return String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
}

func readSlowSwitches() {
  if reading { return }
  reading = true
  DispatchQueue.global(qos: .utility).async {
    var on = Set<String>()
    if let cua = cuaBin {
      let text = runQuiet(cua, ["permissions", "status", "--json"])
      if let d = text.data(using: .utf8), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
        if j["accessibility"] as? Bool == true { on.insert("accessibility") }
        if j["screen_recording"] as? Bool == true { on.insert("screenRecording") }
      }
    } else if steps.contains("screenRecording"), runQuiet(selfPath, ["--probe", "screenRecording"]).hasPrefix("1") {
      on.insert("screenRecording")
    }
    DispatchQueue.main.async {
      if cuaBin != nil { granted = on } else if on.contains("screenRecording") { granted.insert("screenRecording") }
      reading = false
    }
  }
}

func liveSwitches() -> Set<String> {
  var on = granted
  if cuaBin == nil {
    if AXIsProcessTrusted() { on.insert("accessibility") }
    if IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeGranted { on.insert("inputMonitoring") }
  }
  return on
}

// MARK: - System Settings' window

let settingsId = "com.apple.systempreferences"
/// Processes that show the password or Touch ID sheet for a change in Privacy & Security.
let sheetOwners: Set<String> = ["SecurityAgent", "coreautha"]

func settingsWindow() -> (frame: Frame?, sheet: Bool) {
  let pids = Set(NSRunningApplication.runningApplications(withBundleIdentifier: settingsId).map { $0.processIdentifier })
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return (nil, false) }
  var best: CGRect?
  var sheet = false
  for w in list {
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    if sheetOwners.contains(owner) { sheet = true }
    guard let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, pids.contains(pid),
      (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
      let b = w[kCGWindowBounds as String], let r = CGRect(dictionaryRepresentation: b as! CFDictionary)
    else { continue }
    if best == nil || r.width * r.height > best!.width * best!.height { best = r }
  }
  guard let r = best, r.width > 200, r.height > 200 else { return (nil, sheet) }
  return (Frame(x: r.origin.x, y: r.origin.y, w: r.width, h: r.height), sheet)
}

/// The visible frame of the screen that holds most of `f`, in top-left coordinates (the primary screen's top is 0).
func screenFor(_ f: Frame) -> Frame {
  let primaryH = NSScreen.screens.first?.frame.height ?? 0
  var best: (Frame, Double)?
  for s in NSScreen.screens {
    let v = s.visibleFrame
    let top = Frame(x: v.origin.x, y: primaryH - (v.origin.y + v.height), w: v.width, h: v.height)
    let ix = max(0, min(f.x + f.w, top.x + top.w) - max(f.x, top.x))
    let iy = max(0, min(f.y + f.h, top.y + top.h) - max(f.y, top.y))
    if best == nil || ix * iy > best!.1 { best = (top, ix * iy) }
  }
  return best?.0 ?? Frame(x: 0, y: 0, w: 1440, h: 900)
}

// MARK: - The panel

/// What the panel drags: a link to the app in the temp folder, with the app's own name. Putting another developer's bundle
/// itself on a pasteboard makes macOS ask for write access to it for this app (App Management), so the person saw "Taskdesk
/// was prevented from modifying apps on your Mac" (#1538). The link is not a bundle, and System Settings follows it.
func dragURL(_ app: String) -> URL {
  let target = URL(fileURLWithPath: app)
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent("taskdesk-allow", isDirectory: true)
  let link = dir.appendingPathComponent(target.lastPathComponent)
  try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  try? FileManager.default.removeItem(at: link)
  do { try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target) } catch { return target }
  return link
}

final class DragIcon: NSImageView, NSDraggingSource {
  var url: URL!
  var onDropped: (() -> Void)?
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
  override func mouseDown(with event: NSEvent) {
    // A file URL, as Finder drags it: the Privacy list takes it and adds the app.
    let item = NSDraggingItem(pasteboardWriter: url as NSURL)
    item.setDraggingFrame(bounds, contents: image)
    beginDraggingSession(with: [item], event: event, source: self)
  }
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
    context == .outsideApplication ? [.copy, .link, .generic] : []
  }
  func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
    if operation != [] { onDropped?() }
  }
}

final class Panel: NSObject {
  let window: NSPanel
  let icon = DragIcon()
  let title = NSTextField(labelWithString: "")
  let body = NSTextField(wrappingLabelWithString: "")
  let step = NSTextField(labelWithString: "")
  let primary = NSButton(title: "", target: nil, action: nil)
  let secondary = NSButton(title: "", target: nil, action: nil)
  var onPress: ((String) -> Void)?

  init(app: String) {
    window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: Logic.panelW, height: Logic.panelH), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    super.init()
    window.isFloatingPanel = true
    window.level = .floating
    window.hidesOnDeactivate = false
    window.becomesKeyOnlyIfNeeded = true
    window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = true

    let bg = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: Logic.panelW, height: Logic.panelH))
    bg.material = .popover
    bg.state = .active
    bg.wantsLayer = true
    bg.layer?.cornerRadius = 12
    bg.layer?.masksToBounds = true
    window.contentView = bg

    let H = Logic.panelH
    icon.frame = NSRect(x: 18, y: H - 20 - 64, width: 64, height: 64)
    icon.image = NSWorkspace.shared.icon(forFile: app)
    icon.imageScaling = .scaleProportionallyUpOrDown
    icon.isEditable = false
    icon.url = dragURL(app)
    icon.toolTip = "Drag into the list in System Settings"
    title.font = .systemFont(ofSize: 13, weight: .semibold)
    title.maximumNumberOfLines = 2
    title.lineBreakMode = .byWordWrapping
    title.cell?.wraps = true
    body.font = .systemFont(ofSize: 11.5)
    body.textColor = .secondaryLabelColor
    step.frame = NSRect(x: 18, y: 20, width: 170, height: 16)
    step.font = .systemFont(ofSize: 11)
    step.textColor = .tertiaryLabelColor
    step.lineBreakMode = .byTruncatingTail
    for b in [primary, secondary] {
      b.bezelStyle = .rounded
      b.controlSize = .small
      b.target = self
    }
    primary.action = #selector(pressPrimary)
    primary.keyEquivalent = "\r"
    secondary.action = #selector(pressSecondary)
    secondary.keyEquivalent = "\u{1b}"
    for v in [icon, title, body, step, primary, secondary] as [NSView] { bg.addSubview(v) }
  }

  var secondaryAction = "cancel"

  @objc func pressPrimary() { onPress?("restart") }
  @objc func pressSecondary() { onPress?(secondaryAction) }

  func show(_ v: Logic.View) {
    title.stringValue = v.title
    body.stringValue = v.body
    step.stringValue = v.step
    icon.isHidden = !v.icon
    // The title takes one or two lines; the body starts right below it.
    let textX: CGFloat = v.icon ? 96 : 18
    let textW: CGFloat = Logic.panelW - textX - 16
    let H: CGFloat = Logic.panelH
    let titleH = min(36, ceil(title.sizeThatFits(NSSize(width: textW, height: 100)).height))
    title.frame = NSRect(x: textX, y: H - 20 - titleH, width: textW, height: titleH)
    body.frame = NSRect(x: textX, y: H - 20 - titleH - 6 - 60, width: textW, height: 60)
    secondary.title = v.secondary
    secondaryAction = v.secondary == "Later" ? "later" : "cancel"
    secondary.sizeToFit()
    var right = CGFloat(Logic.panelW) - 16
    if let p = v.primary {
      primary.isHidden = false
      primary.title = p
      primary.sizeToFit()
      primary.frame.origin = NSPoint(x: right - primary.frame.width, y: 16)
      right -= primary.frame.width + 8
      step.isHidden = true
    } else {
      primary.isHidden = true
      step.isHidden = false
    }
    secondary.frame.origin = NSPoint(x: right - secondary.frame.width, y: 16)
  }

  /// `at`: top-left coordinates of the panel's top-left corner.
  func move(to at: (x: Double, y: Double)) {
    let primaryH = NSScreen.screens.first?.frame.height ?? 0
    window.setFrameOrigin(NSPoint(x: at.x, y: primaryH - at.y - Logic.panelH))
  }
}

// MARK: - The run

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let panel = Panel(app: appPath)
var state = Logic.State(steps: steps)
var openedIndex = -1
var shown = false
let started = Date()
var lastSlow = Date.distantPast

func finish(_ events: [Logic.Event]) {
  for e in events { emit(e) }
  if state.phase == "done" || state.phase == "cancelled" {
    panel.window.orderOut(nil)
    exit(0)
  }
}

func render() {
  let kind = state.steps[min(state.index, state.steps.count - 1)]
  panel.show(Logic.view(phase: state.phase, kind: kind, index: state.index, total: state.steps.count, listed: listed.contains(kind), name: appName))
}

panel.icon.onDropped = {
  // Dropped somewhere that took it: the app is in the list now, only its switch is left.
  listed.insert(state.steps[min(state.index, state.steps.count - 1)])
  render()
}
panel.onPress = { button in
  let r = Logic.press(state, button)
  state = r.state
  finish(r.events)
}

func tick() {
  if Date().timeIntervalSince(started) > 15 * 60 {
    state.phase = "cancelled"
    finish([["event": "cancelled"]])
  }
  if Date().timeIntervalSince(lastSlow) >= 1 && (cuaBin != nil || steps.contains("screenRecording")) {
    lastSlow = Date()
    readSlowSwitches()
  }
  let win = settingsWindow()
  let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier == settingsId
  let t = Logic.Tick(now: Date().timeIntervalSince(started) * 1000, found: win.frame != nil, front: front, sheet: win.sheet, granted: liveSwitches())
  let r = Logic.next(state, t)
  state = r.state
  for e in r.events where e["event"] == "open" {
    if let k = e["kind"], let link = Logic.deepLink(k), let url = URL(string: link) { NSWorkspace.shared.open(url) }
    openedIndex = state.index
  }
  finish(r.events)
  if state.phase == "working" && openedIndex != state.index {
    openedIndex = state.index
    if let link = Logic.deepLink(state.steps[state.index]), let url = URL(string: link) { NSWorkspace.shared.open(url) }
  }
  render()
  if let f = win.frame, state.phase == "working" {
    let at = Logic.place(win: f, screen: screenFor(f))
    panel.move(to: (at.x, at.y))
  }
  if r.visible {
    if !panel.window.isVisible { panel.window.orderFrontRegardless() }
    if !shown {
      shown = true
      emit(["event": "shown", "kind": state.steps[state.index]])
    }
  } else if panel.window.isVisible {
    panel.window.orderOut(nil)
  }
}

Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in tick() }
tick()
app.run()
