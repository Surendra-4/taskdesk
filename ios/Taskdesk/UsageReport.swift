import SwiftUI

/// Settings › Usage and costs of the web (web/Usage.tsx) on the phone: list price, actually paid, the subscriptions per vendor and
/// the breakdowns, from GET /api/usage?days=N (read only; admins see everyone, others their own tasks). Picking an
/// account's plan stays on the web. The pure parts (`UsageReport`) are tested in UsageReportTests.swift.
struct UsageSummary: Codable {
    struct Share: Codable, Identifiable, Equatable { var id: String; var label: String; var cost: Double; var share: Double; var calls: Double }
    struct Total: Codable { var cost: Double; var paid: Double; var perUse: Double?; var subscriptions: Double?; var calls: Double; var tokens: Double? }
    struct Fee: Codable, Identifiable {
        var id: String
        var vendor: String?
        var label: String
        var owner: String?
        var plan: String?
        var planName: String?
        /// api: the vendor says so; manual: picked by hand (maybe out of date).
        var source: String?
        var setAt: Double?
        var setBy: String?
        var monthly: Double?
        var inPeriod: Double
    }
    /// `stale`: the list is older than 3 days (every refresh failed); its last prices still count, with a note.
    struct PlanList: Codable { var source: String; var fetched: Double?; var error: String?; var stale: Bool? }
    struct Prices: Codable { var fetched: Double; var source: String? }
    struct Day: Codable, Identifiable { var day: String; var cost: Double; var paid: Double; var byPerson: [String: Double]; var id: String { day } }
    struct Top: Codable, Identifiable { var id: String; var title: String; var person: String?; var category: String; var cost: Double; var calls: Double; var model: String?; var avgContext: Double; var cacheHit: Double; var why: String }
    struct Context: Codable { var label: String; var calls: Double; var cost: Double; var perCall: Double }
    struct Parts: Codable { var input: Double; var output: Double; var cacheRead: Double; var cacheWrite: Double }
    struct Stats: Codable { var cacheHit: Double; var over400k: Double; var over400kCalls: Double; var opusShare: Double; var avgContext: Double; var contexts: [Context]; var parts: Parts?; var night: Double? }
    struct Change: Codable { var at: Double; var beforePerDay: Double; var afterPerDay: Double; var afterHours: Double }

    var days: Int
    var scope: String?
    var total: Total
    var fees: [Fee]?
    var feesEditable: Bool?
    var plans: [String: PlanList]?
    var paid: [Share]?
    var prices: Prices?
    var people: [Share]
    var kinds: [Share]
    var categories: [Share]
    var daily: [Day]
    var top: [Top]
    var stats: Stats
    var change: Change?
    var classifying: Bool?
}

/// The page's words and numbers, the same rules as web/Usage.tsx.
enum UsageReport {
    static let vendorName: [String: String] = ["claude": "Anthropic", "openai": "OpenAI", "google": "Google"]

    static func money(_ x: Double) -> String {
        if x >= 100 { return "$" + Int(x.rounded()).formatted(.number.locale(Locale(identifier: "en_US"))) }
        return x >= 10 ? String(format: "$%.0f", x) : String(format: "$%.2f", x)
    }
    static func pct(_ x: Double) -> String { "\(Int((x * 100).rounded())) %" }
    static func kTok(_ x: Double) -> String { "\(Int((x / 1000).rounded()))k" }
    static func ago(_ t: Double, now: Double = Date().timeIntervalSince1970 * 1000) -> String {
        let h = (now - t) / 3_600_000
        return h < 1 ? tr("less than an hour ago") : h < 48 ? tr("{n} h ago", ["n": Int(h.rounded())]) : tr("{n} days ago", ["n": Int((h / 24).rounded())])
    }

    /// A day in the app's language, like the web's `toLocaleDateString(uiLocale())`.
    static func dateText(_ ms: Double) -> String {
        Date(timeIntervalSince1970: ms / 1000).formatted(Date.FormatStyle(date: .numeric, time: .omitted).locale(L10n.shared.locale))
    }

    /// The oldest out-of-date price list a subscription counts with (web `staleDate`), else nil.
    static func staleDate(_ s: UsageSummary) -> Double? {
        (s.fees ?? []).compactMap { f -> Double? in
            guard let p = s.plans?[f.vendor ?? "claude"], p.stale == true else { return nil }
            return p.fetched
        }.min()
    }

    /// The note under "actually paid": plan prices that can't be read or are out of date, or plans nobody knows.
    static func paidNote(_ s: UsageSummary) -> String {
        let fees = s.fees ?? []
        if fees.contains(where: { s.plans?[$0.vendor ?? "claude"]?.error != nil }) { return tr("actually paid · plan prices unavailable") }
        if let at = staleDate(s) { return tr("actually paid · plan prices from {date}", ["date": dateText(at)]) }
        if fees.contains(where: { $0.plan == nil }) { return tr("actually paid · some plans unknown") }
        return tr("actually paid")
    }

    /// The Subscriptions group's note (web `Subscriptions`): broken or out-of-date price sources, unknown Claude plans, else the total.
    static func subscriptionNotes(_ s: UsageSummary) -> String {
        let fees = s.fees ?? []
        var used: [String] = []
        for f in fees where !used.contains(f.vendor ?? "claude") { used.append(f.vendor ?? "claude") }
        let broken = used.filter { s.plans?[$0]?.error != nil }
        let unknown = fees.contains { ($0.vendor ?? "claude") == "claude" && $0.plan == nil && s.plans?["claude"]?.error == nil }
        var notes = broken.map { v in
            tr("Plan prices can't be read from {source} right now ({error}). {vendor} subscriptions don't count until an update fixes it.", ["source": s.plans?[v]?.source ?? v, "error": s.plans?[v]?.error ?? "", "vendor": vendorName[v] ?? v])
        }
        for v in used {
            guard let p = s.plans?[v], p.stale == true, let at = p.fetched else { continue }
            notes.append(tr("Prices from {date}, the pricing page could not be read ({source}). {vendor} subscriptions count at the last known prices.", ["date": dateText(at), "source": p.source, "vendor": vendorName[v] ?? v]))
        }
        if unknown {
            notes.append(s.feesEditable == true
                ? tr("Anthropic doesn't tell Taskdesk the plan of some Claude accounts. Pick it in Settings › Usage and costs on the web.")
                : tr("Anthropic doesn't tell Taskdesk the plan of some Claude accounts. An admin can pick it on the web."))
        }
        if broken.isEmpty && !unknown { notes.append(tr("{cost} a month in total.", ["cost": money(fees.reduce(0) { $0 + ($1.monthly ?? 0) })])) }
        notes.append(tr("List prices: discounts and vouchers are not included."))
        return notes.joined(separator: " ")
    }

    /// The cost split (the four add up to the total), in the order a reader expects.
    static func costParts(_ s: UsageSummary) -> [UsageSummary.Share] {
        guard let p = s.stats.parts else { return [] }
        let t = s.total.cost
        return [("cacheRead", tr("Reading the prompt cache"), p.cacheRead), ("cacheWrite", tr("Writing the prompt cache"), p.cacheWrite), ("output", tr("The answers"), p.output), ("input", tr("New input"), p.input)]
            .map { .init(id: $0.0, label: $0.1, cost: $0.2, share: t > 0 ? $0.2 / t : 0, calls: 0) }
    }

    /// The context-size rows with calls, as bars.
    static func contextRows(_ s: UsageSummary) -> [UsageSummary.Share] {
        s.stats.contexts.filter { $0.calls > 0 }.map { c in
            .init(id: c.label, label: tr("{label} · {cost}/call", ["label": c.label, "cost": money(c.perCall)]), cost: c.cost, share: s.total.cost > 0 ? c.cost / s.total.cost : 0, calls: c.calls)
        }
    }

    /// The web's person colors (web/team.ts `personColor`, without a color the person picked).
    static func personColor(_ id: String) -> Color {
        let palette: [UInt32] = [0x6366f1, 0x0ea5e9, 0x10b981, 0xf59e0b, 0xec4899, 0x8b5cf6, 0x14b8a6, 0xef4444]
        var h: UInt32 = 0
        for ch in id.utf16 { h = h &* 31 &+ UInt32(ch) }
        let c = palette[Int(h % UInt32(palette.count))]
        return Color(hex: c, dark: c)
    }
}

struct UsageReportView: View {
    @EnvironmentObject var store: Store
    @State private var days = 7
    @State private var summary: UsageSummary?
    @State private var error: String?
    /// The Claude accounts with usage (GET /api/accounts) for the Limits block, read every minute like the web's.
    @State private var accounts: [AccountUsage] = []
    @State private var details = false
    private typealias U = SettingsTree.Usage

    /// The accounts the Limits block shows (web/Usage.tsx `Limits`: with usage, not expired).
    private var limited: [AccountUsage] { accounts.filter { $0.usage != nil && $0.expired != true && ($0.mayUse ?? true) } }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                Picker(tr("Days"), selection: $days) {
                    ForEach([7, 14, 30], id: \.self) { Text(tr("{n} days", ["n": $0])).tag($0) }
                }
                .pickerStyle(.segmented)
                if let error {
                    Label(error, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(Palette.danger)
                }
                if let s = summary {
                    content(s)
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(16)
        }
        .background(Palette.bg)
        .refreshable { await load() }
        .task(id: days) { await load() }
        .task {
            while !Task.isCancelled {
                if let api = store.api, let list = try? await api.accounts() { withAnimation(.snappy) { accounts = list } }
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .navigationTitle(tr(SettingsTree.entry("usage").key))
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private func content(_ s: UsageSummary) -> some View {
        let priceNote = (s.prices?.fetched ?? 0) > 0 ? tr("Prices from OpenRouter's model list, updated {ago}.", ["ago": UsageReport.ago(s.prices!.fetched)]) : tr("Built-in Claude prices: the price list was not fetched yet.")
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            Figure(value: UsageReport.money(s.total.cost), label: s.scope == "all" ? tr("list price · everyone") : tr("list price · your tasks"))
            Figure(value: UsageReport.money(s.total.paid), label: UsageReport.paidNote(s))
            Figure(value: Int(s.total.calls).formatted(), label: tr("model calls"))
            if let c = s.change, c.afterHours >= 6 {
                Figure(value: "\(UsageReport.money(c.beforePerDay)) → \(UsageReport.money(c.afterPerDay))", label: tr("a day, before → since 3 Dec"))
            }
        }
        Text(tr("List price: what the tokens cost at list price; for Claude accounts it shows how fast the limits fill, not money. Actually paid: the subscriptions ({subs}, spread over the days) + calls paid per use ({perUse}).", ["subs": UsageReport.money(s.total.subscriptions ?? 0), "perUse": UsageReport.money(s.total.perUse ?? 0)]) + " " + priceNote)
            .font(.caption).foregroundStyle(Palette.inkFaint)

        // The blocks in the spec's order (SettingsTree.Usage, web/settings.cases.json): Limits, Per day, Per person,
        // Subscriptions, Pay-per-use costs, Most expensive tasks, then the Details fold.
        if !limited.isEmpty {
            ReportGroup(title: tr(U.limits), note: tr("Claude has no daily limit: a 5-hour window that starts with your first message, and a weekly one. Until the time shown you can use all of it; then it starts again.")) {
                ForEach(limited) { a in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(a.email).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1).truncationMode(.middle)
                        LimitBars(account: a)
                    }
                }
            }
        }
        ReportGroup(title: tr(U.perDay)) { DailyChart(s: s) }
        if s.scope == "all" && s.people.count > 1 {
            ReportGroup(title: tr(U.perPerson)) { Bars(rows: s.people, color: { UsageReport.personColor($0) }) }
        }
        if let fees = s.fees, !fees.isEmpty {
            ReportGroup(title: tr(U.subscriptions), note: UsageReport.subscriptionNotes(s)) {
                ForEach(fees) { f in FeeRow(fee: f, days: s.days) }
            }
        }
        if let paid = s.paid, !paid.isEmpty {
            ReportGroup(title: tr(U.paidPerUse)) { Bars(rows: paid) }
        }
        if !s.top.isEmpty {
            ReportGroup(title: tr(U.topTasks)) {
                ForEach(s.top) { t in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            if s.scope == "all", let p = t.person { Circle().fill(UsageReport.personColor(p)).frame(width: 7, height: 7) }
                            Text(t.title).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(2)
                            Spacer(minLength: 4)
                            Text(UsageReport.money(t.cost)).font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(Palette.ink)
                        }
                        Text("\(s.categories.first { $0.id == t.category }?.label ?? t.category) · \(t.why) · " + tr("{n} calls · {ctx} avg · {hits} cache hits", ["n": Int(t.calls).formatted(), "ctx": UsageReport.kTok(t.avgContext), "hits": UsageReport.pct(t.cacheHit)]))
                            .font(.caption).foregroundStyle(Palette.inkFaint)
                    }
                    .padding(.vertical, 2)
                }
            }
        }
        // Details: folded by default, like the web's.
        DisclosureGroup(isExpanded: $details) {
            VStack(alignment: .leading, spacing: 18) {
                ReportGroup(title: tr(U.perKind), note: tr("Task turns: your tasks' own sessions. Workflow runs: scheduled runs.")) { Bars(rows: s.kinds) }
                ReportGroup(title: tr(U.perCategory), note: s.classifying == true ? tr("Sorting new tasks…") : tr("A small model on OpenRouter sorts each task once.")) { Bars(rows: s.categories) }
                ReportGroup(title: tr(U.whyFast)) {
                    Line(label: tr("Opus and Fable"), value: tr("{share} of cost", ["share": UsageReport.pct(s.stats.opusShare)]))
                    Line(label: tr("Calls above 400k context"), value: tr("{calls} of calls · {cost} of cost", ["calls": UsageReport.pct(s.stats.over400kCalls), "cost": UsageReport.pct(s.stats.over400k)]))
                    Line(label: tr("Average context per call"), value: UsageReport.kTok(s.stats.avgContext))
                    Line(label: tr("Cache hits"), value: UsageReport.pct(s.stats.cacheHit))
                    Bars(rows: UsageReport.contextRows(s))
                }
                if s.stats.parts != nil {
                    ReportGroup(title: tr(U.costParts), note: tr("A long session pays mostly for reading and writing its prompt cache, not for the answers.")) {
                        Bars(rows: UsageReport.costParts(s))
                        if let night = s.stats.night { Line(label: tr("Night work (00:00–07:00)"), value: UsageReport.pct(night)) }
                    }
                }
            }
            .padding(.top, 10)
        } label: {
            Text(tr(U.details)).font(.footnote.weight(.semibold)).foregroundStyle(Palette.inkMuted)
        }
        .tint(Palette.inkMuted)
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            let s = try await api.usage(days: days)
            withAnimation(.snappy) { summary = s; error = nil }
            // The classifier sorts new tasks in the background: look again shortly (like the web page).
            if s.classifying == true {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                if !Task.isCancelled { await load() }
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct Figure: View {
    let value: String
    let label: String
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(Palette.ink).lineLimit(1).minimumScaleFactor(0.6)
            Text(label).font(.caption).foregroundStyle(Palette.inkFaint).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .raisedCard()
    }
}

private struct ReportGroup<Content: View>: View {
    let title: String
    var note: String? = nil
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Palette.inkMuted)
            VStack(alignment: .leading, spacing: 10) { content }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .raisedCard()
            if let note { Text(note).font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true) }
        }
    }
}

private struct Line: View {
    let label: String
    let value: String
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).font(.subheadline).foregroundStyle(Palette.ink)
            Spacer(minLength: 8)
            Text(value).font(.subheadline.monospacedDigit()).foregroundStyle(Palette.inkMuted).multilineTextAlignment(.trailing)
        }
    }
}

private struct Bars: View {
    let rows: [UsageSummary.Share]
    var color: ((String) -> Color)? = nil
    var body: some View {
        let max = rows.map(\.cost).max().flatMap { $0 > 0 ? $0 : nil } ?? 1
        ForEach(rows) { r in
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(r.label).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1)
                    Spacer(minLength: 8)
                    Text("\(UsageReport.pct(r.share)) · \(UsageReport.money(r.cost))").font(.caption.monospacedDigit()).foregroundStyle(Palette.inkMuted)
                }
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Palette.surfaceStrong)
                        Capsule().fill(color?(r.id) ?? Palette.ink).frame(width: g.size.width * r.cost / max)
                    }
                }
                .frame(height: 5)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct DailyChart: View {
    let s: UsageSummary
    var body: some View {
        let max = s.daily.map(\.cost).max().flatMap { $0 > 0 ? $0 : nil } ?? 1
        let people = Array(Set(s.daily.flatMap { $0.byPerson.keys })).sorted()
        HStack(alignment: .bottom, spacing: s.daily.count > 14 ? 2 : 5) {
            ForEach(s.daily) { d in
                VStack(spacing: 4) {
                    GeometryReader { g in
                        VStack(spacing: 0) {
                            Spacer(minLength: 0)
                            VStack(spacing: 0) {
                                if people.count > 1 {
                                    ForEach(people, id: \.self) { p in
                                        let v = d.byPerson[p] ?? 0
                                        Rectangle().fill(UsageReport.personColor(p)).frame(height: d.cost > 0 ? g.size.height * (d.cost / max) * (v / d.cost) : 0)
                                    }
                                } else {
                                    Rectangle().fill(Palette.ink).frame(height: g.size.height * d.cost / max)
                                }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 2))
                        }
                    }
                    .frame(height: 90)
                    Text(String(d.day.suffix(2))).font(.system(size: 9).monospacedDigit()).foregroundStyle(Palette.inkFaint)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tr("{day}: {cost} list price, {paid} paid", ["day": d.day, "cost": UsageReport.money(d.cost), "paid": UsageReport.money(d.paid)]))
            }
        }
    }
}

private struct FeeRow: View {
    let fee: UsageSummary.Fee
    let days: Int
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(fee.label).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1)
                Spacer(minLength: 8)
                Text(fee.monthly == nil ? "–" : UsageReport.money(fee.inPeriod)).font(.subheadline.monospacedDigit()).foregroundStyle(Palette.ink)
            }
            HStack(spacing: 6) {
                Text(fee.planName ?? fee.plan ?? tr("Plan unknown")).font(.caption).foregroundStyle(Palette.inkMuted)
                if let m = fee.monthly { Text(tr("· {cost} a month", ["cost": UsageReport.money(m)])).font(.caption).foregroundStyle(Palette.inkFaint) }
                if fee.source == "manual" { Text(tr("· set by hand, may have changed")).font(.caption).foregroundStyle(Palette.inkFaint) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
