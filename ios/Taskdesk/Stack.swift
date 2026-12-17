import SwiftUI

// The decision stack on the phone (docs/cards.md "Decision stack"): many prepared decisions, one card at a time. The
// rules are web/stack.ts ported one to one; StackTests runs every case of web/stack.cases.json (change them together).
// The card: tap an option to pick (the next card shows at once), Skip marks the card done without an option, swipe or
// the arrows only move back and forth between cards, Undo reopens the last skipped or decided card, and the header's
// Overview lists every card with its state. Custom Instructions on a waiting card count as its answer (done, does not
// come back); "?" next to an option sends a question that waits at the end of the queue.

struct StackItem: Codable, Equatable { var label: String; var url: String? }
struct StackDecision: Codable, Equatable {
    var option: Int; var label: String; var reply: String?; var note: String?; var skip: [Int]?; var by: String?; var at: Double?; var sent: Bool?
}
struct StackCard: Codable, Equatable, Identifiable {
    var id: String
    var question: String
    var context: String?
    var links: [LinkItem]?
    var options: [Option]
    var explain: String?
    var risks: [String]?
    /// Screenshots or videos (a UI change: before and after) with a caption each, in the same order ("" for none).
    var media: [String]?
    var captions: [String]?
    /// The person's questions on the card and the agent's answers (CardQA.swift); an open one moves it to the end of
    /// the queue.
    var qa: [CardQuestion]?
    var after: [String]?
    var items: [StackItem]?
    var rev: Int
    /// open, back, decided, running, done, failed, withdrawn
    var state: String
    var decision: StackDecision?
    var note: String?
    var link: LinkItem?
    var changed: Changed?
    struct Changed: Codable, Equatable { var at: Double?; var why: String? }
}

enum Stacks {
    /// The option of a pick without an option (server/stack.ts SKIP): Skip, or the person's instructions alone.
    static let skip = -1
    /// Grace window before queued picks go to the agent (matches server/stack.ts GRACE_MS / BUNDLE_MAX_MS).
    static let graceMs: Double = 5_000
    static let bundleMaxMs: Double = 15_000

    struct Counts: Equatable { var total = 0, waiting = 0, decided = 0, running = 0, done = 0, failed = 0, withdrawn = 0 }
    struct FilterCounts: Equatable { var all = 0, open = 0, active = 0, done = 0 }

    /// A card that waits for the person: open, or brought back by the agent.
    static func waiting(_ c: StackCard) -> Bool { c.state == "open" || c.state == "back" }
    static func shown(_ cards: [StackCard]) -> [StackCard] { cards.filter { $0.state != "withdrawn" } }

    /// Key for an in-flight question on a card (card id, option index, trimmed text) so rapid taps never send duplicates.
    static func askKey(cardId: String, text: String, index: Int?) -> String {
        "\(cardId)|\(index.map(String.init) ?? "")|\(text.trimmingCharacters(in: .whitespacesAndNewlines))"
    }

    /// True when the question is the whole-card "Ask the agent to explain more" request (no option, empty text).
    static func isCardExplain(text: String, index: Int?) -> Bool {
        index == nil && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The stack that waits: the newest one not closed, with a card that waits (rewound ones never reach the phone).
    static func openStack(_ events: [ChatEvent]) -> ChatEvent? {
        events.last { $0.kind == "stack" && ($0.closed ?? "").isEmpty && ($0.cards ?? []).contains(where: waiting) }
    }

    /// A stack whose cards are all decided yet still in flight (queued in grace, sent, or running) and not superseded
    /// by a newer done card: stays in the dock as a live progress monitor (web/stack.ts `monitorStackOf`).
    static func monitorStack(_ events: [ChatEvent]) -> ChatEvent? {
        for e in events.reversed() {
            if e.kind == "done" { return nil }
            if e.kind == "stack", (e.closed ?? "").isEmpty {
                let cards = e.cards ?? []
                if cards.contains(where: waiting) { return nil }
                if cards.contains(where: { $0.state == "decided" || $0.state == "running" }) { return e }
            }
        }
        return nil
    }

    /// Decided cards still inside the 5 s grace window (not yet handed to the agent).
    static func unsent(_ cards: [StackCard]) -> [StackCard] {
        cards.filter { $0.state == "decided" && $0.decision != nil && $0.decision?.sent != true }
    }

    /// When queued picks flush to the agent (matches server/stack.ts `flushAt`), or nil when none wait in grace.
    static func graceDueAt(_ cards: [StackCard]) -> Double? {
        let times = unsent(cards).compactMap { $0.decision?.at }.filter { $0.isFinite }
        guard let earliest = times.min(), let latest = times.max() else { return nil }
        return min(latest + graceMs, earliest + bundleMaxMs)
    }

    /// Remaining whole seconds for the grace countdown bar (clamped to 0..bundleMaxMs/1000).
    static func graceCountdownSec(_ dueAt: Double?, now: Double) -> Int {
        guard let dueAt else { return 0 }
        let rem = min(bundleMaxMs, max(0, dueAt - now))
        return Int(ceil(rem / 1000.0))
    }

    /// Overview & live-monitor filter buckets ("all", "open", "active", "done").
    static func filterCards(_ cards: [StackCard], filter: String, allowWithdrawn: Bool = false) -> [StackCard] {
        let base = allowWithdrawn ? cards : shown(cards)
        switch filter {
        case "open": return base.filter(waiting)
        case "active": return base.filter { $0.state == "decided" || $0.state == "running" }
        case "done": return base.filter { $0.state == "done" || $0.state == "failed" }
        default: return base
        }
    }

    static func filterCounts(_ cards: [StackCard], allowWithdrawn: Bool = false) -> FilterCounts {
        let base = allowWithdrawn ? cards : shown(cards)
        return FilterCounts(
            all: base.count,
            open: base.filter(waiting).count,
            active: base.filter { $0.state == "decided" || $0.state == "running" }.count,
            done: base.filter { $0.state == "done" || $0.state == "failed" }.count
        )
    }

    /// Applies optimistic local closes so a closed stack leaves the dock at once, before the server confirms.
    static func applyingClosed(_ events: [ChatEvent], closed: [String: String]) -> [ChatEvent] {
        guard !closed.isEmpty else { return events }
        return events.map { e in
            guard e.kind == "stack", (e.closed ?? "").isEmpty, let reason = closed[e.id] else { return e }
            var copy = e
            copy.closed = reason
            return copy
        }
    }

    /// A card with a question the agent has not answered yet (server/cardqa.ts): it waits at the end of the queue and
    /// comes back with the answer.
    static func asking(_ c: StackCard) -> Bool { CardQA.hasOpen(c.qa) }

    /// The waiting cards in the order the person goes through them: the stack's order, the skipped ones after them (in
    /// skip order), and last the ones with an open question (in the stack's order).
    static func queue(_ cards: [StackCard], skipped: [String] = []) -> [String] {
        let waitCards = cards.filter(waiting)
        let askingIds = waitCards.filter(asking).map(\.id)
        let wait = waitCards.map(\.id).filter { !askingIds.contains($0) }
        let later = skipped.filter { wait.contains($0) }
        return wait.filter { !later.contains($0) } + later + askingIds
    }

    static func current(_ cards: [StackCard], skipped: [String] = [], at: String? = nil) -> StackCard? {
        let s = shown(cards)
        if let at, let c = s.first(where: { $0.id == at }) { return c }
        guard let first = queue(cards, skipped: skipped).first else { return nil }
        return s.first { $0.id == first }
    }

    static func next(_ cards: [StackCard], skipped: [String], from: String?) -> String? {
        let q = queue(cards, skipped: skipped).filter { $0 != from }
        guard !q.isEmpty else { return nil }
        let order = shown(cards).map(\.id)
        let at = from.flatMap { order.firstIndex(of: $0) } ?? -1
        return q.first { (order.firstIndex(of: $0) ?? -1) > at && !skipped.contains($0) } ?? q[0]
    }

    static func previous(_ cards: [StackCard], from: String?) -> String? {
        let order = shown(cards).map(\.id)
        let i = from.flatMap { order.firstIndex(of: $0) } ?? order.count
        return i > 0 ? order[i - 1] : nil
    }

    /// Move back or forth along the shown cards (wrapping), without deciding or deferring anything.
    static func navigate(_ cards: [StackCard], from: String?, direction: Int) -> String? {
        let order = shown(cards).map(\.id)
        guard order.count >= 2 else { return from ?? order.first }
        let i = from.flatMap { order.firstIndex(of: $0) } ?? 0
        return order[(i + direction + order.count) % order.count]
    }

    static func waitsFor(_ cards: [StackCard], _ c: StackCard) -> [String] {
        (c.after ?? []).filter { id in cards.first { $0.id == id }.map(waiting) ?? false }
    }

    static func counts(_ cards: [StackCard]) -> Counts {
        let n = { (f: (StackCard) -> Bool) in cards.filter(f).count }
        return Counts(total: shown(cards).count, waiting: n(waiting),
                      decided: n { ["decided", "running", "done", "failed"].contains($0.state) },
                      running: n { $0.state == "running" }, done: n { $0.state == "done" }, failed: n { $0.state == "failed" },
                      withdrawn: n { $0.state == "withdrawn" })
    }

    static func position(_ cards: [StackCard], _ id: String) -> (n: Int, of: Int) {
        let s = shown(cards)
        return ((s.firstIndex { $0.id == id } ?? -1) + 1, s.count)
    }

    /// The word for a state (English, the key for tr()).
    static func word(_ state: String) -> String { state == "back" ? "came back" : state }

    /// "1 done · 1 running · 3 wait · 1 withdrawn" (English, like web/stack.ts stackLine; the cases check it).
    static func line(_ cards: [StackCard]) -> String {
        let c = counts(cards)
        var parts: [String] = []
        if c.done > 0 { parts.append("\(c.done) done") }
        if c.running > 0 { parts.append("\(c.running) running") }
        let decidedOnly = c.decided - c.running - c.done - c.failed
        if decidedOnly > 0 { parts.append("\(decidedOnly) decided") }
        if c.failed > 0 { parts.append("\(c.failed) failed") }
        if c.waiting > 0 { parts.append("\(c.waiting) wait\(c.waiting == 1 ? "s" : "")") }
        if c.withdrawn > 0 { parts.append("\(c.withdrawn) withdrawn") }
        return parts.isEmpty ? "empty" : parts.joined(separator: " · ")
    }

    /// The same line in the app's language.
    static func shownLine(_ cards: [StackCard]) -> String {
        let c = counts(cards)
        var parts: [String] = []
        if c.done > 0 { parts.append(tr("{n} done", ["n": c.done])) }
        if c.running > 0 { parts.append(tr("{n} running", ["n": c.running])) }
        let decidedOnly = c.decided - c.running - c.done - c.failed
        if decidedOnly > 0 { parts.append(tr("{n} decided", ["n": decidedOnly])) }
        if c.failed > 0 { parts.append(tr("{n} failed", ["n": c.failed])) }
        if c.waiting > 0 { parts.append(tr("{n} wait", ["n": c.waiting])) }
        if c.withdrawn > 0 { parts.append(tr("{n} withdrawn", ["n": c.withdrawn])) }
        return parts.joined(separator: " · ")
    }

    /// "undo" while the agent has not started it, "ask" once it runs or is done, nil without a decision.
    static func undoKind(_ c: StackCard) -> String? {
        guard c.decision != nil else { return nil }
        return c.state == "decided" ? "undo" : c.state == "withdrawn" ? nil : "ask"
    }

    /// An optimistic local pick held while `stack-pick` is in flight or before the server's update arrives (web/stack.ts).
    struct PendingPick: Codable, Equatable {
        var option: Int
        var label: String
        var note: String?
        var skip: [Int]?
        var rev: Int
        var at: Double
    }

    /// Applies pending local picks onto a stack's cards so a quick next pick or stale load never bounces back.
    static func applyPendingPicks(_ cards: [StackCard], pending: [String: PendingPick]) -> [StackCard] {
        guard !pending.isEmpty else { return cards }
        var changed = false
        let out = cards.map { c -> StackCard in
            guard let p = pending[c.id], waiting(c), c.rev == p.rev else { return c }
            changed = true
            var copy = c
            copy.state = "decided"
            copy.decision = StackDecision(option: p.option, label: p.label, reply: p.label, note: p.note, skip: p.skip, by: nil, at: p.at, sent: false)
            return copy
        }
        return changed ? out : cards
    }

    /// Applies optimistic local picks per stack id onto a chat's events (ChatModel.compute).
    static func applyingPendingPicks(_ events: [ChatEvent], pending: [String: [String: PendingPick]]) -> [ChatEvent] {
        guard !pending.isEmpty else { return events }
        return events.map { e in
            guard e.kind == "stack", let map = pending[e.id], !map.isEmpty, let cards = e.cards else { return e }
            let next = applyPendingPicks(cards, pending: map)
            guard next != cards else { return e }
            var copy = e
            copy.cards = next
            return copy
        }
    }

    /// Drops pending local picks that the server has caught up with (left waiting, disappeared, or rev changed).
    static func prunePendingPicks(_ cards: [StackCard], pending: [String: PendingPick]) -> [String: PendingPick] {
        guard !pending.isEmpty else { return pending }
        var byId: [String: StackCard] = [:]
        for c in cards { byId[c.id] = c }
        var out: [String: PendingPick] = [:]
        for (id, p) in pending {
            if let c = byId[id], waiting(c), c.rev == p.rev { out[id] = p }
        }
        return out
    }

    /// Processing phase of a card (web/stack.ts `decisionPhase`): saving, queued, sent, running, done, failed, or nil.
    static func decisionPhase(_ c: StackCard, inFlight: Set<String> = []) -> String? {
        if inFlight.contains(c.id) { return "saving" }
        if c.state == "running" || c.state == "done" || c.state == "failed" { return c.state }
        if c.state == "decided" { return c.decision?.sent == true ? "sent" : "queued" }
        return nil
    }

    /// Reconciles an HTTP 409 conflict on `stack-pick` given the authoritative server card (web/stack.ts `resolvePickConflict`).
    static func resolvePickConflict(_ serverCard: StackCard, attemptedOption: Int, actorId: String? = nil) -> String {
        if serverCard.state == "withdrawn" { return "withdrawn" }
        if waiting(serverCard) { return "changed" }
        if let d = serverCard.decision {
            let sameActor = d.by == nil || actorId == nil || d.by == actorId
            if sameActor && d.option == attemptedOption { return "same" }
        }
        return "other"
    }

    static func color(_ state: String) -> Color {
        switch state {
        case "back": return Palette.warn
        case "decided": return Palette.inkMuted
        case "running": return Palette.info
        case "done": return Palette.live
        case "failed": return Palette.danger
        default: return Palette.surfaceStrong
        }
    }
}

/// Outcome of a `stack-pick` call after reconciling authoritative 200/409 server snapshots.
enum StackPickOutcome: Equatable {
    case ok
    case reconciledSame
    case withdrawn(String)
    case decidedOther(String)
    case changed(String)
}

/// The stack's waiting card in the dock. `pick` sends the pick (with its note and the items left out) and returns the
/// reconciled outcome (200 or self-healed 409) or throws on network/server failure; `undo` takes a decision back or asks the agent to.
struct StackDockCard: View {
    let event: ChatEvent
    let pick: (StackCard, Int, String?, [Int]) async throws -> StackPickOutcome
    let undo: (StackCard) async throws -> String
    /// A question on a card (the text; the option's index, nil for the whole card): the agent answers into the card.
    let ask: (StackCard, String, Int?) async throws -> Void
    /// Flush queued picks inside the 5 s grace window immediately (`stack-flush`).
    var flush: () async throws -> Void = {}
    /// Close the stack without deciding the rest (optimistic: leaves the dock at once, rolls back on refusal).
    let close: () -> Void
    /// Hardware keyboard 1–9 pick trigger from `TaskChat` (iPad).
    var keyPickSeq: Int = 0
    var keyPickIndex: Int? = nil

    /// Where the question field is open: the whole card or one option.
    enum AskOn: Equatable { case card, option(Int) }

    @State private var at: String?
    /// Cards decided or skipped in this stack (newest last), so Undo reopens the most recent one.
    @State private var undoIds: [String] = []
    /// The card on screen stays there while the stack changes under it (an answer brings another card back to its
    /// place in the queue): the waiting card shown last, until the person moves on.
    @State private var pin: String?
    @State private var askOn: AskOn?
    /// In-flight stack-ask keys so rapid taps do not send duplicate questions before the server update arrives.
    @State private var askingKeys: Set<String> = []
    /// Cards currently requesting the whole-card explanation ("Ask the agent to explain more").
    @State private var explaining: Set<String> = []
    /// Notice shown on the next card (e.g. after asking a question or a card being withdrawn).
    @State private var info: (card: String, text: String)?
    @State private var plain = false
    @State private var overview = false
    @State private var overviewFilter = "all"
    @State private var monitorFilter = "all"
    @State private var flushing = false
    @State private var clock = Date().timeIntervalSince1970 * 1000
    @State private var note = ""
    @State private var noteOpen = false
    @State private var leftOut: [Int] = []
    @State private var error: String?
    /// Optimistic local picks held while `stack-pick` is in flight so rapid sequential taps never bounce back.
    @State private var pending: [String: Stacks.PendingPick] = [:]
    @State private var inFlight: Set<String> = []
    @State private var undoing: String?
    private var askingBusy: Bool { !askingKeys.isEmpty }

    private var rawCards: [StackCard] { event.cards ?? [] }
    private var cards: [StackCard] { Stacks.applyPendingPicks(rawCards, pending: pending) }
    private var allDecided: Bool { !cards.contains(where: Stacks.waiting) }
    private var monitorMode: Bool { allDecided && at == nil }
    private var unsent: [StackCard] { Stacks.unsent(cards) }
    private var dueAt: Double? { Stacks.graceDueAt(cards) }
    private var graceSec: Int { Stacks.graceCountdownSec(dueAt, now: clock) }
    private var gracePct: Double {
        guard let dueAt else { return 0 }
        return max(0, min(1, (dueAt - clock) / Stacks.graceMs))
    }
    private var latestUnsent: StackCard? {
        unsent.max { ($0.decision?.at ?? 0) < ($1.decision?.at ?? 0) }
    }
    private var pinned: String? { pin.flatMap { p in (cards.contains { $0.id == p && Stacks.waiting($0) }) ? p : nil } }
    private var card: StackCard? { Stacks.current(cards, skipped: [], at: at ?? pinned) }
    private var canUndo: Bool { cards.contains { Stacks.undoKind($0) != nil } }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if !unsent.isEmpty { graceBar }
            dots
            if overview {
                StackOverview(cards: cards, filter: $overviewFilter, inFlight: inFlight) { id in go(id); overview = false }
            } else if monitorMode {
                liveMonitor
            } else if let c = card {
                cardBody(c)
            } else {
                Text(tr("Every card is decided. The agent works on them; their state shows in the overview.")).font(.callout).foregroundStyle(Palette.inkMuted)
            }
        }
        .padding(14)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
        .gesture(DragGesture(minimumDistance: 30).onEnded { v in
            guard !overview, !monitorMode, Stacks.shown(cards).count > 1 else { return }
            guard abs(v.translation.width) > abs(v.translation.height) * 1.4 else { return }
            if v.translation.width < -60 { navigate(1) } else if v.translation.width > 60 { navigate(-1) }
        })
        .onChange(of: card?.id) { _, _ in note = ""; noteOpen = false; leftOut = []; plain = false; askOn = nil; error = nil; pinShown() }
        .onChange(of: card?.rev) { _, _ in leftOut = [] }
        .onChange(of: rawCards) { _, updated in
            let pruned = Stacks.prunePendingPicks(updated, pending: pending)
            if pruned != pending { pending = pruned }
        }
        .onChange(of: keyPickSeq) { _, _ in
            guard !overview, !monitorMode, let idx = keyPickIndex, let c = card, Stacks.waiting(c), c.options.indices.contains(idx) else { return }
            choose(c, idx)
        }
        .task(id: dueAt) {
            guard dueAt != nil else { return }
            clock = Date().timeIntervalSince1970 * 1000
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                if Task.isCancelled { break }
                clock = Date().timeIntervalSince1970 * 1000
            }
        }
        .onAppear { pinShown() }
    }

    private var header: some View {
        let cCounts = Stacks.counts(cards)
        return HStack(spacing: 8) {
            Text(event.title ?? tr("Decisions")).font(.subheadline.weight(.semibold)).lineLimit(1)
            if monitorMode {
                let doneCount = cCounts.done + cCounts.failed
                let runPart = cCounts.running > 0 ? " · " + tr("{n} running", ["n": cCounts.running]) : ""
                let queuedPart = !unsent.isEmpty ? " · " + tr("{n} queued", ["n": unsent.count]) : ""
                Text(tr("{done} of {total} done", ["done": doneCount, "total": cCounts.total]) + runPart + queuedPart)
                    .font(.caption).foregroundStyle(Palette.inkFaint).lineLimit(1)
            } else if let c = card {
                let p = Stacks.position(cards, c.id)
                HStack(spacing: 4) {
                    Text(tr("{n} of {of}", ["n": p.n, "of": p.of]) + " ·").font(.caption).foregroundStyle(Palette.inkFaint)
                    Button(tr("{n} wait", ["n": cCounts.waiting])) {
                        withAnimation(Motion.tap) { overviewFilter = "open"; overview = true }
                    }
                    .font(.caption).buttonStyle(.plain).foregroundStyle(Palette.inkMuted).underline()
                    if cCounts.running > 0 {
                        Text("·").font(.caption).foregroundStyle(Palette.inkFaint)
                        Button(tr("{n} running", ["n": cCounts.running])) {
                            withAnimation(Motion.tap) { overviewFilter = "active"; overview = true }
                        }
                        .font(.caption).buttonStyle(.plain).foregroundStyle(Palette.inkMuted).underline()
                    }
                }
                .lineLimit(1)
            }
            Spacer(minLength: 4)
            if !monitorMode {
                Button(overview ? tr("Back to the card") : tr("Overview")) {
                    withAnimation(Motion.tap) {
                        if !overview { overviewFilter = "all" }
                        overview.toggle()
                    }
                }
                .font(.caption.weight(.semibold)).foregroundStyle(Palette.ink)
            }
            if inFlight.isEmpty {
                Button { close() } label: {
                    Image(systemName: "xmark")
                }
                .buttonStyle(IconButtonStyle(tint: Palette.inkFaint))
                .accessibilityLabel(tr("Close decision stack"))
            }
        }
    }

    private var graceBar: some View {
        let busy = flushing || !inFlight.isEmpty
        let text: String = (busy || graceSec <= 0)
            ? tr("Sending to the agent…")
            : unsent.count == 1
                ? tr("Sending 1 decision in {s}s", ["s": graceSec])
                : tr("Sending {n} decisions in {s}s", ["n": unsent.count, "s": graceSec])
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if busy || graceSec <= 0 {
                    ShimmerText(text, font: .caption)
                } else {
                    Text(text).font(.caption.weight(.medium)).foregroundStyle(Palette.ink)
                }
                Spacer(minLength: 4)
                Button(tr("Send now")) { flushNow() }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(ChipButtonStyle(size: .sm))
                    .disabled(busy)
                if let latest = latestUnsent {
                    Button(tr("Undo")) { Task { _ = await takeBack(latest) } }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.plain)
                        .foregroundStyle(Palette.inkMuted)
                        .disabled(busy || undoing != nil)
                }
            }
            .padding(.horizontal, 10)
            .padding(.top, 8)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(Palette.line)
                    Rectangle().fill(Palette.ink).frame(width: geo.size.width * (busy ? 0 : gracePct))
                }
            }
            .frame(height: 2)
        }
        .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var liveMonitor: some View {
        let visible = Stacks.filterCards(cards, filter: monitorFilter, allowWithdrawn: false)
        let rows = visible.isEmpty ? Stacks.filterCards(cards, filter: "all", allowWithdrawn: false) : visible
        return VStack(alignment: .leading, spacing: 8) {
            if let error { banner(error, Palette.dangerSoft) }
            StackProgressBar(cards: cards)
            StackFilterBar(cards: cards, filter: $monitorFilter)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(rows) { c in
                    let ph = Stacks.decisionPhase(c, inFlight: inFlight)
                    HStack(spacing: 6) {
                        Button { withAnimation(Motion.tap) { go(c.id) } } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    phaseBadge(c, phase: ph)
                                    Text(c.id).font(.caption2.monospaced()).foregroundStyle(Palette.inkFaint)
                                    Text(c.question).font(.callout.weight(.medium)).foregroundStyle(Palette.ink).lineLimit(1)
                                }
                                HStack(spacing: 4) {
                                    if let d = c.decision {
                                        Text("→ " + d.label).font(.caption).foregroundStyle(Palette.ink).lineLimit(1)
                                    }
                                    if let n = c.note, !n.isEmpty {
                                        Text("· " + n).font(.caption).foregroundStyle(Palette.inkMuted).lineLimit(1)
                                    }
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 6)
                            .padding(.leading, 8)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if ph == "queued" {
                            Button(tr("Undo")) { Task { _ = await takeBack(c) } }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.plain)
                                .foregroundStyle(Palette.inkMuted)
                                .padding(.trailing, 8)
                                .disabled(undoing == c.id)
                        }
                    }
                    .background(Palette.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
                }
            }
        }
    }

    @ViewBuilder private func phaseBadge(_ c: StackCard, phase: String?) -> some View {
        switch phase {
        case "saving": ShimmerText(tr("Saving…"), font: .caption2)
        case "running": ShimmerText(tr("Running"), font: .caption2)
        case "queued": Badge(tr("Queued"), tone: .neutral, size: .sm)
        case "sent": Badge(tr("Sent"), tone: .now, size: .sm)
        default: StackStateTag(state: c.state)
        }
    }

    private func flushNow() {
        guard !flushing, inFlight.isEmpty, !unsent.isEmpty else { return }
        flushing = true
        error = nil
        Task {
            defer { flushing = false }
            do {
                try await flush()
            } catch {
                Haptics.error()
                self.error = error.localizedDescription
            }
        }
    }

    private var dots: some View {
        FlowLayout(spacing: 2) {
            ForEach(Stacks.shown(cards)) { c in
                let isCur = !monitorMode && c.id == card?.id
                let phase = Stacks.decisionPhase(c, inFlight: inFlight)
                let fill: Color = phase == "sent" ? Palette.info.opacity(0.72) : phase == "saving" ? Palette.inkMuted.opacity(0.55) : Stacks.color(c.state)
                RoundedRectangle(cornerRadius: 2).fill(fill)
                    .frame(width: 12, height: 12)
                    .overlay(RoundedRectangle(cornerRadius: 2).strokeBorder(isCur ? Palette.ink : Palette.line, lineWidth: isCur ? 2 : 0.5))
                    .padding(4)
                    .contentShape(Rectangle())
                    .onTapGesture { overview = false; go(c.id) }
                    .accessibilityLabel(c.id + ": " + tr(Stacks.word(c.state)))
            }
        }
    }

    private func phaseText(_ phase: String?) -> String? {
        switch phase {
        case "saving": return tr("Saving your answer…")
        case "queued": return tr("Queued for the agent · Undo is instant")
        case "sent": return tr("Sent to the agent · processing")
        case "running": return tr("Agent is working on this")
        default: return nil
        }
    }

    @ViewBuilder private func cardBody(_ c: StackCard) -> some View {
        let waits = Stacks.waiting(c)
        let phase = Stacks.decisionPhase(c, inFlight: inFlight)
        let isBusy = inFlight.contains(c.id)
        HStack(spacing: 6) {
            Text(c.id).font(.caption.monospaced()).foregroundStyle(Palette.inkFaint)
            if !waits { StackStateTag(state: c.state) }
            if phase == "saving" { Text(tr("Saving…")).font(.caption2).foregroundStyle(Palette.inkMuted).shimmer(true) }
        }
        if c.state == "back", let n = c.note { banner("↩ " + tr("Came back") + ": " + n, Palette.warn.opacity(0.14)) }
        if waits, let ch = c.changed { banner("↻ " + tr("Changed by the agent") + (ch.why.map { ": " + $0 } ?? ""), Palette.infoSoft) }
        let blocked = Stacks.waitsFor(cards, c)
        if !blocked.isEmpty { banner("⏸ " + tr("Waits for {ids}. You can still decide it now.", ["ids": blocked.joined(separator: ", ")]), Palette.surfaceHover) }
        if Stacks.asking(c) { banner("? " + tr("Your question is with the agent. The answer shows here; decide the other cards meanwhile."), Palette.infoSoft) }
        if let info, info.card != c.id { banner(info.text, Palette.surfaceHover) }
        if let error { banner(error, Palette.dangerSoft) }
        Markdown(text: c.question).font(.callout.weight(.semibold))
        if let ctx = c.context, !ctx.isEmpty { Markdown(text: ctx).font(.callout).foregroundStyle(Palette.inkMuted) }
        if let media = c.media, !media.isEmpty { MediaList(paths: media, captions: c.captions) }
        if let links = c.links, !links.isEmpty { LinkChips(links: links) }
        QuestionThread(qa: c.qa, option: nil)
        if let items = c.items, !items.isEmpty {
            let skippedItems = waits ? leftOut : (c.decision?.skip ?? [])
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, it in
                    HStack {
                        Button {
                            if leftOut.contains(i) { leftOut.removeAll { $0 == i } } else { leftOut.append(i) }
                        } label: {
                            Label { Text(it.label) } icon: { Checkbox(on: !skippedItems.contains(i), style: .callout) }.font(.callout)
                        }
                        .disabled(!waits).foregroundStyle(Palette.ink)
                        if let raw = it.url, let url = URL(string: raw), ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil {
                            Spacer()
                            Link(destination: url) {
                                Image(systemName: "arrow.up.right.square").frame(width: 44, height: 44)
                            }.accessibilityLabel(tr("Open") + " " + it.label)
                        }
                    }
                }
            }
        }
        if plain { plainWords(c) }
        if waits {
            VStack(spacing: 0) {
                ForEach(Array(c.options.enumerated()), id: \.offset) { k, o in
                    let recTag = (k == 0 && o.label.range(of: "recommend", options: .caseInsensitive) == nil) ? tr("Recommended") : nil
                    HStack(spacing: 4) {
                        DockOption(label: o.label, description: o.description, primary: k == 0, tag: recTag, note: noteOpen && !noteText.isEmpty,
                                   noteLabel: tr("{label} + instructions", ["label": o.label])) {
                            choose(c, k)
                        }
                        .disabled(isBusy)
                        ExplainButton(onDark: k == 0, asked: !CardQA.questions(c.qa, option: k).isEmpty) {
                            withAnimation(Motion.tap) { askOn = askOn == .option(k) ? nil : .option(k) }
                        }
                    }
                    .background(k == 0 ? Palette.ink : Color.clear)
                    if askOn == .option(k) {
                        AskField(onSend: { text in askNow(c, text, k) }, onClose: { askOn = nil })
                    }
                    QuestionThread(qa: c.qa, option: k)
                    if k < c.options.count - 1 { Divider() }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
        } else {
            VStack(alignment: .leading, spacing: 6) {
                let answerText = c.decision.map { d in
                    tr("Your answer: {label}", ["label": d.label]) + ((d.note?.isEmpty == false) ? " · " + (d.note ?? "") : "")
                } ?? tr(Stacks.word(c.state))
                Text(answerText).font(.callout)
                if let pt = phaseText(phase) {
                    Text(pt).font(.caption).foregroundStyle(Palette.inkMuted).shimmer(phase == "saving")
                }
                if let n = c.note { Text(n).font(.caption).foregroundStyle(Palette.inkMuted) }
                if let l = c.link { LinkChips(links: [l]) }
                HStack(spacing: 8) {
                    if let k = Stacks.undoKind(c) {
                        Button(k == "undo" ? tr("Change answer") : tr("Ask to undo")) { Task { _ = await takeBack(c) } }
                            .font(.callout.weight(.semibold)).buttonStyle(.bordered)
                            .disabled(undoing == c.id || phase == "saving")
                    }
                    if Stacks.counts(cards).waiting > 0 {
                        Button(tr("Back to next open")) { withAnimation(Motion.tap) { go(nil) } }
                            .font(.callout).buttonStyle(.plain).foregroundStyle(Palette.inkMuted)
                    } else if allDecided {
                        Button(tr("Back to live monitor")) { withAnimation(Motion.tap) { go(nil) } }
                            .font(.callout).buttonStyle(.plain).foregroundStyle(Palette.inkMuted)
                    }
                }
            }
        }
        if noteOpen { instructions(c, waits: waits) }
        HStack(alignment: .center, spacing: 8) {
            // Small chips, each its own shape (ChipButtonStyle; on while open): four plain words in a row read as one line.
            FlowLayout(spacing: 6) {
                Button(plain ? tr("Hide plain words") : tr("Plain words")) { withAnimation(Motion.tap) { plain.toggle() } }
                    .buttonStyle(ChipButtonStyle(on: plain, size: .sm))
                // Custom Instructions (web Stack.tsx): closing empties the field, so no hidden text goes with a pick.
                Button(tr("Custom Instructions")) { withAnimation(Motion.tap) { if noteOpen { note = "" }; noteOpen.toggle() } }
                    .buttonStyle(ChipButtonStyle(on: noteOpen, size: .sm))
                if waits {
                    Button(tr("Skip")) { skip() }.buttonStyle(ChipButtonStyle(size: .sm)).disabled(isBusy)
                }
                if canUndo {
                    Button(tr("Undo")) { undoLast() }.buttonStyle(ChipButtonStyle(size: .sm)).disabled(undoing != nil)
                }
            }
            Spacer(minLength: 0)
            if Stacks.shown(cards).count > 1 {
                HStack(spacing: 12) {
                    Button { navigate(-1) } label: { Image(systemName: "chevron.left") }
                        .accessibilityLabel(tr("Previous card"))
                    Button { navigate(1) } label: { Image(systemName: "chevron.right") }
                        .accessibilityLabel(tr("Next card"))
                }
            }
        }
        .font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
    }

    private var noteText: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The Custom Instructions field: on a waiting card, Send counts as the card's answer (done, does not come back);
    /// on a decided card it asks the agent; a pick takes the text along. Closing the field empties it.
    @ViewBuilder private func instructions(_ c: StackCard, waits: Bool) -> some View {
        VStack(alignment: .trailing, spacing: 6) {
            TextField(waits ? tr("Send instructions or pick an option to attach them") : tr("Write instructions"), text: $note, axis: .vertical)
                .lineLimit(1...4).textFieldStyle(.roundedBorder).font(.callout)
                .accessibilityLabel(tr("Custom Instructions"))
            Button(tr("Send instructions")) {
                let text = noteText
                guard !text.isEmpty else { return }
                if waits {
                    note = ""; noteOpen = false
                    choose(c, Stacks.skip, instructions: text)
                } else {
                    askNow(c, text, nil, clearNote: true)
                }
            }
            .font(.callout.weight(.semibold)).buttonStyle(.bordered).disabled(noteText.isEmpty || inFlight.contains(c.id) || askingBusy)
        }
    }

    @ViewBuilder private func plainWords(_ c: StackCard) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(c.explain == nil ? tr("The agent wrote no plain words for this card.") : tr("In plain words")).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
            if let e = c.explain { Markdown(text: e).font(.callout) }
            if c.qa?.contains(where: { $0.option == nil && $0.q == "Explain this card before I decide." }) != true {
                if explaining.contains(c.id) {
                    ShimmerText(tr("Asking the agent to explain…"), font: .caption)
                } else {
                    Button(tr("Ask the agent to explain more")) { askNow(c, "", nil) }
                        .disabled(Stacks.asking(c) || askingBusy)
                }
            }
            if let r = c.risks, !r.isEmpty {
                Text(tr("Risks")).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted).padding(.top, 4)
                ForEach(r, id: \.self) { Text("• " + $0).font(.callout) }
            }
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func banner(_ text: String, _ fill: Color) -> some View {
        Text(text).font(.footnote).padding(.horizontal, 10).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(fill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func go(_ id: String?) {
        error = nil
        info = nil
        at = id
        if id == nil { pin = nil }
    }
    private func advanceTo(_ nextId: String?) {
        error = nil
        at = nil
        pin = nextId
    }
    /// Keeps the waiting card on screen as the pinned one (web Stack.tsx `pin`).
    private func pinShown() {
        if let c = card, Stacks.waiting(c), c.id != pin { pin = c.id }
    }

    /// A question on the card or one of its options: it goes to the agent and the person goes on with the next card;
    /// this one comes back with the answer (Stacks.queue).
    private func askNow(_ c: StackCard, _ text: String, _ index: Int?, clearNote: Bool = false) {
        let key = Stacks.askKey(cardId: c.id, text: text, index: index)
        guard !askingKeys.contains(key) else { return }
        let isCardExplain = Stacks.isCardExplain(text: text, index: index)
        askingKeys.insert(key)
        if isCardExplain { explaining.insert(c.id) }
        error = nil
        let askedId = c.id
        let next = Stacks.waiting(c) ? Stacks.next(cards, skipped: [], from: askedId) : nil
        Task {
            defer {
                askingKeys.remove(key)
                if isCardExplain { explaining.remove(c.id) }
            }
            do {
                try await ask(c, text, index)
                if clearNote, card?.id == askedId { note = ""; noteOpen = false }
                guard card?.id == askedId else { return }
                if let next, next != askedId {
                    info = (askedId, tr("Asked about {card}. It comes back with the answer.", ["card": askedId]))
                    withAnimation(Motion.tap) { advanceTo(next) }
                } else {
                    info = nil
                }
            } catch {
                Haptics.error()
                if card?.id == askedId { self.error = error.localizedDescription }
            }
        }
    }
    private func skip() {
        guard let c = card, Stacks.waiting(c) else { return }
        choose(c, Stacks.skip)
    }
    private func navigate(_ direction: Int) {
        guard let next = Stacks.navigate(cards, from: card?.id, direction: direction) else { return }
        withAnimation(Motion.tap) { go(next) }
    }

    private func choose(_ c: StackCard, _ k: Int, instructions: String? = nil) {
        guard Stacks.waiting(c), !inFlight.contains(c.id) else { return }
        let n = instructions ?? (noteOpen ? noteText : "")
        let out = leftOut
        let label = k == Stacks.skip ? (n.isEmpty ? tr("Skipped") : tr("Instructions only")) : (c.options[safe: k]?.label ?? "")
        let entry = Stacks.PendingPick(option: k, label: label, note: n.isEmpty ? nil : n, skip: out.isEmpty ? nil : out, rev: c.rev, at: Date().timeIntervalSince1970 * 1000)
        var nextPending = pending
        nextPending[c.id] = entry
        let nextCards = Stacks.applyPendingPicks(rawCards, pending: nextPending)
        let next = Stacks.next(nextCards, skipped: [], from: c.id)
        Haptics.decide()
        withAnimation(Motion.tap) {
            pending = nextPending
            inFlight.insert(c.id)
            info = nil
            advanceTo(next)
        }
        Task {
            defer { inFlight.remove(c.id) }
            do {
                let outcome = try await pick(c, k, n.isEmpty ? nil : n, out)
                pending.removeValue(forKey: c.id)
                switch outcome {
                case .ok:
                    undoIds.removeAll { $0 == c.id }
                    undoIds.append(c.id)
                case .reconciledSame:
                    // Already decided by the same person with the same option: reconcile silently, never bounce back.
                    break
                case let .withdrawn(msg):
                    info = (c.id, msg)
                case let .decidedOther(msg):
                    at = c.id
                    info = ("", msg)
                case let .changed(msg):
                    Haptics.error()
                    at = c.id
                    if !n.isEmpty { note = n; noteOpen = true }
                    if !out.isEmpty { leftOut = out }
                    self.error = msg
                }
            } catch {
                Haptics.error()
                pending.removeValue(forKey: c.id)
                at = c.id
                if !n.isEmpty { note = n; noteOpen = true }
                if !out.isEmpty { leftOut = out }
                self.error = error.localizedDescription
            }
        }
    }

    private func undoLast() {
        let target = undoIds.reversed().compactMap { id in cards.first { $0.id == id && Stacks.undoKind($0) != nil } }.first
            ?? card.flatMap { Stacks.undoKind($0) != nil ? $0 : nil }
            ?? cards.last { Stacks.undoKind($0) != nil }
        guard let target else { return }
        Task {
            let kind = await takeBack(target)
            guard let kind else { return }
            undoIds.removeAll { $0 == target.id }
            if kind != "ask" {
                withAnimation(Motion.tap) {
                    overview = false
                    advanceTo(target.id)
                }
            }
        }
    }

    @discardableResult
    private func takeBack(_ c: StackCard) async -> String? {
        guard undoing != c.id, !inFlight.contains(c.id) else { return nil }
        undoing = c.id
        error = nil
        defer { if undoing == c.id { undoing = nil } }
        do {
            let kind = try await undo(c)
            pending.removeValue(forKey: c.id)
            if kind != "ask" {
                withAnimation(Motion.tap) {
                    overview = false
                    advanceTo(c.id)
                }
            }
            return kind
        } catch {
            Haptics.error()
            self.error = error.localizedDescription
            return nil
        }
    }
}

struct StackStateTag: View {
    let state: String
    var body: some View {
        Badge(tr(Stacks.word(state)), tone: StackStateTag.tone(state), size: .sm)
    }

    /// The badge tone of a card's state: done ok, failed bad, back warn, running now, the rest neutral.
    static func tone(_ state: String) -> BadgeTone {
        switch state {
        case "done": .ok
        case "failed": .bad
        case "back": .warn
        case "running": .now
        default: .neutral
        }
    }
}

/// Segmented progress bar across done, failed, active (running/sent), queued, and open cards.
struct StackProgressBar: View {
    let cards: [StackCard]
    var body: some View {
        let shown = Stacks.shown(cards)
        if shown.count >= 2 {
            let total = Double(shown.count)
            let done = Double(shown.filter { $0.state == "done" }.count)
            let failed = Double(shown.filter { $0.state == "failed" }.count)
            let active = Double(shown.filter { $0.state == "running" || ($0.state == "decided" && $0.decision?.sent == true) }.count)
            let queued = Double(shown.filter { $0.state == "decided" && $0.decision?.sent != true }.count)
            GeometryReader { geo in
                HStack(spacing: 1) {
                    if done > 0 { Rectangle().fill(Palette.live).frame(width: geo.size.width * (done / total)) }
                    if failed > 0 { Rectangle().fill(Palette.danger).frame(width: geo.size.width * (failed / total)) }
                    if active > 0 { Rectangle().fill(Palette.info).frame(width: geo.size.width * (active / total)) }
                    if queued > 0 { Rectangle().fill(Palette.inkMuted).frame(width: geo.size.width * (queued / total)) }
                    Spacer(minLength: 0)
                }
            }
            .frame(height: 4)
            .background(Palette.line)
            .clipShape(Capsule())
        }
    }
}

/// Horizontally scrollable state filter chips for Overview and Live Monitor.
struct StackFilterBar: View {
    let cards: [StackCard]
    @Binding var filter: String
    var allowWithdrawn: Bool = false
    var body: some View {
        let fc = Stacks.filterCounts(cards, allowWithdrawn: allowWithdrawn)
        let buckets: [(id: String, label: String, count: Int)] = [
            ("all", tr("All"), fc.all),
            ("open", tr("Open"), fc.open),
            ("active", tr("Active"), fc.active),
            ("done", tr("Done"), fc.done),
        ].filter { $0.id == "all" || $0.count > 0 }
        if buckets.count > 2 {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(buckets, id: \.id) { b in
                        let on = filter == b.id
                        Button {
                            withAnimation(Motion.tap) { filter = b.id }
                        } label: {
                            HStack(spacing: 4) {
                                Text(b.label)
                                Text("\(b.count)").font(.caption2.monospaced()).opacity(0.78)
                            }
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .foregroundStyle(on ? Palette.onInk : Palette.inkMuted)
                            .background(on ? Palette.ink : Color.clear, in: Capsule())
                            .overlay(Capsule().strokeBorder(on ? Palette.ink : Palette.line, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }
}

/// Every card with its state and answer: the dock's overview and, folded in the chat, the stack's row.
struct StackOverview: View {
    let cards: [StackCard]
    var filter: Binding<String>? = nil
    var inFlight: Set<String> = []
    var onGo: ((String) -> Void)? = nil
    var allowWithdrawn: Bool = false
    @State private var localFilter = "all"

    private var activeFilter: Binding<String> { filter ?? $localFilter }

    var body: some View {
        let filtered = Stacks.filterCards(cards, filter: activeFilter.wrappedValue, allowWithdrawn: allowWithdrawn)
        let rows = filtered.isEmpty ? Stacks.filterCards(cards, filter: "all", allowWithdrawn: allowWithdrawn) : filtered
        VStack(alignment: .leading, spacing: 8) {
            StackProgressBar(cards: cards)
            StackFilterBar(cards: cards, filter: activeFilter, allowWithdrawn: allowWithdrawn)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(rows) { c in
                    let clickable = onGo != nil && (allowWithdrawn || c.state != "withdrawn")
                    let ph = inFlight.isEmpty && c.state != "decided" ? nil : Stacks.decisionPhase(c, inFlight: inFlight)
                    Button { onGo?(c.id) } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            if ph == "saving" {
                                ShimmerText(tr("Saving…"), font: .caption2)
                            } else if ph == "queued" {
                                Badge(tr("Queued"), tone: .neutral, size: .sm)
                            } else if ph == "sent" {
                                Badge(tr("Sent"), tone: .now, size: .sm)
                            } else {
                                StackStateTag(state: c.state)
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.question).font(.callout).multilineTextAlignment(.leading).foregroundStyle(Palette.ink)
                                if let n = c.note { Text(n).font(.caption).foregroundStyle(Palette.inkMuted) }
                            }
                            Spacer(minLength: 4)
                            if let d = c.decision {
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text(d.label).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                                    if let n = d.note, !n.isEmpty {
                                        Text(n).font(.caption2).foregroundStyle(Palette.inkFaint).multilineTextAlignment(.trailing)
                                    }
                                }
                            }
                        }
                        .padding(.vertical, 7).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!clickable)
                    Divider()
                }
            }
        }
    }
}

/// One card of a past decision stack, opened read-only from StackRow so every detail stays inspectable afterwards.
private struct PastStackCard: View {
    let cards: [StackCard]
    let card: StackCard
    let onBack: () -> Void
    let onGo: (String) -> Void

    private var index: Int { cards.firstIndex { $0.id == card.id } ?? 0 }
    private func step(_ dir: Int) {
        guard cards.count > 1 else { return }
        onGo(cards[(index + dir + cards.count) % cards.count].id)
    }

    var body: some View {
        let skipped = Set(card.decision?.skip ?? [])
        VStack(alignment: .leading, spacing: 10) {
            Divider()
            HStack(spacing: 8) {
                Button { withAnimation(Motion.tap) { onBack() } } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").font(.caption2.weight(.semibold))
                        Text(tr("Overview")).font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(Palette.inkMuted)
                }
                .buttonStyle(.plain)
                Spacer(minLength: 4)
                Text(tr("{n} of {of}", ["n": index + 1, "of": cards.count])).font(.caption).foregroundStyle(Palette.inkFaint)
                if cards.count > 1 {
                    Button { withAnimation(Motion.tap) { step(-1) } } label: {
                        Image(systemName: "chevron.left").font(.caption.weight(.semibold)).frame(width: 28, height: 28)
                    }.buttonStyle(.plain).foregroundStyle(Palette.inkMuted).accessibilityLabel(tr("Previous card"))
                    Button { withAnimation(Motion.tap) { step(1) } } label: {
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).frame(width: 28, height: 28)
                    }.buttonStyle(.plain).foregroundStyle(Palette.inkMuted).accessibilityLabel(tr("Next card"))
                }
            }
            HStack(spacing: 6) {
                Text(card.id).font(.caption.monospaced()).foregroundStyle(Palette.inkFaint)
                StackStateTag(state: card.state)
            }
            Markdown(text: card.question).font(.callout.weight(.semibold))
            if let ctx = card.context, !ctx.isEmpty { Markdown(text: ctx).font(.callout).foregroundStyle(Palette.inkMuted) }
            if let media = card.media, !media.isEmpty { MediaList(paths: media, captions: card.captions) }
            if let links = card.links, !links.isEmpty { LinkChips(links: links) }
            QuestionThread(qa: card.qa, option: nil)
            if let items = card.items, !items.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(items.enumerated()), id: \.offset) { i, it in
                        let leftOut = skipped.contains(i)
                        HStack(spacing: 8) {
                            Image(systemName: leftOut ? "circle.fill" : "checkmark").font(.system(size: leftOut ? 5 : 11, weight: .bold))
                                .frame(width: 14).foregroundStyle(leftOut ? Palette.line : Palette.ink)
                            Text(it.label).font(.subheadline).strikethrough(leftOut).foregroundStyle(leftOut ? Palette.inkFaint : Palette.ink)
                        }
                    }
                }
            }
            if !card.options.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(card.options.enumerated()), id: \.offset) { k, o in
                        let picked = card.decision?.option == k
                        HStack(spacing: 8) {
                            Image(systemName: picked ? "checkmark" : "circle.fill").font(.system(size: picked ? 11 : 5, weight: .bold))
                                .frame(width: 14).foregroundStyle(picked ? Palette.ink : Palette.line)
                            Text(o.label + (o.description.map { $0.isEmpty ? "" : " · " + $0 } ?? ""))
                                .font(.subheadline.weight(picked ? .semibold : .regular)).foregroundStyle(picked ? Palette.ink : Palette.inkFaint)
                        }
                        QuestionThread(qa: card.qa, option: k)
                    }
                }
            }
            if card.decision?.option == Stacks.skip || !(card.decision?.note ?? "").isEmpty || !(card.note ?? "").isEmpty || card.link != nil {
                VStack(alignment: .leading, spacing: 4) {
                    if let d = card.decision, d.option == Stacks.skip {
                        Text(tr("Your answer: {label}", ["label": d.label])).font(.subheadline.weight(.medium)).foregroundStyle(Palette.ink)
                    }
                    if let dn = card.decision?.note, !dn.isEmpty {
                        Text(dn).font(.subheadline).foregroundStyle(Palette.inkMuted)
                            .padding(.leading, 10).overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 2) }
                    }
                    if let n = card.note, !n.isEmpty { Text(n).font(.caption).foregroundStyle(Palette.inkMuted) }
                    if let l = card.link { LinkChips(links: [l]) }
                }
            }
            if !(card.explain ?? "").isEmpty || !(card.risks ?? []).isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    if let ex = card.explain, !ex.isEmpty {
                        Text(tr("In plain words")).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                        Markdown(text: ex).font(.callout)
                    }
                    if let r = card.risks, !r.isEmpty {
                        Text(tr("Risks")).font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                        ForEach(r, id: \.self) { Text("• " + $0).font(.callout) }
                    }
                }
                .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
    }
}

/// Where the stack stays in the chat once finished or closed: one line with the counts; a tap shows every card and lets
/// the person inspect each card in full.
struct StackRow: View {
    let event: ChatEvent
    @State private var open = false
    @State private var selectedId: String? = nil
    private var cards: [StackCard] { event.cards ?? [] }
    private var selected: StackCard? { selectedId.flatMap { id in cards.first { $0.id == id } } }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(Motion.tap) {
                    if open { selectedId = nil }
                    open.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    Text(tr("Decisions") + " · " + (event.title ?? "")).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 4)
                    Text(Stacks.shownLine(cards) + ((event.closed ?? "").isEmpty ? "" : " · " + (event.closed ?? ""))).font(.caption).foregroundStyle(Palette.inkFaint).lineLimit(1)
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(Palette.inkFaint)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(Palette.ink)
            if open {
                if let card = selected {
                    PastStackCard(cards: cards, card: card, onBack: { selectedId = nil }, onGo: { selectedId = $0 })
                } else {
                    StackOverview(cards: cards, onGo: { id in withAnimation(Motion.tap) { selectedId = id } }, allowWithdrawn: true)
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
    }
}
