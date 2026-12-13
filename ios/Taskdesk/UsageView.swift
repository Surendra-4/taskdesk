import SwiftUI

/// One Claude account with its usage (GET /api/accounts). A shared server sends all fields; a single-user Mac only
/// the email, plan and usage, so everything else is optional.
struct AccountUsage: Codable, Identifiable {
    var accountId: String?
    var email: String
    var name: String?
    var plan: String?
    var active: Bool?
    var expired: Bool?
    var usage: UsageInfo?
    var limitedUntil: Double?
    /// ok | limited | problem | rejected | no-token
    var state: String?
    var checkedAt: Double?
    var problem: String?
    var mayUse: Bool?
    var hasToken: Bool?
    var rank: Int?
    var tasks: [TaskRef]?

    /// `noFiveHour`: the account has only a weekly limit (e.g. Claude Ultra), so there is no 5-hour bar.
    struct UsageInfo: Codable { var fiveHour: Window?; var sevenDay: Window?; var at: Double?; var noFiveHour: Bool? }
    struct Window: Codable, Equatable { var pct: Double; var resetsAt: Double? }
    struct TaskRef: Codable { var id: String; var title: String }

    enum CodingKeys: String, CodingKey {
        case accountId = "id", email, name, plan, active, expired, usage, limitedUntil, state, checkedAt, problem, mayUse, hasToken, rank, tasks
    }

    var id: String { accountId ?? email }
    var title: String {
        guard let name, !name.isEmpty else { return email }
        return email.isEmpty || name == email ? name : "\(name) · \(email)"
    }
    /// The state as a shared server says it; a single-user Mac (no `state`): from the other fields.
    var effectiveState: String {
        if let state { return state }
        if expired == true { return "rejected" }
        if let l = limitedUntil, l > Date().timeIntervalSince1970 * 1000 { return "limited" }
        return "ok"
    }
    /// When the numbers were last checked; a single-user Mac (no `checkedAt`): when the usage was read.
    var checked: Date? { (checkedAt ?? usage?.at).map { Date(timeIntervalSince1970: $0 / 1000) } }
}

/// One non-Claude provider with its usage windows and optional runtime limit (GET /api/providers).
/// Mirrors the web's vendor grouping and limit rules (web/vendors.ts), tested in ProviderUsageTests.swift.
struct ProviderUsage: Codable, Identifiable {
    var id: String
    var kind: String
    var name: String
    /// An ACP provider's agent (its own logo in the model picker).
    var agent: String?
    var email: String?
    var ready: Bool
    var status: String
    var usage: [UsageWindow]?
    var limitedUntil: Double?
    /// The name of its key (OpenRouter, an API key); nil: it needs none.
    var key: String?
    /// Signs in with an account of its own ("ChatGPT", "Google") instead of a key: done in a terminal, not on the phone.
    var signIn: String?

    struct UsageWindow: Codable, Equatable {
        var group: String
        var window: String
        var pct: Double
        var resetsAt: Double?
    }

    struct NamedWindow: Identifiable, Equatable {
        var id: String { label }
        var label: String
        var window: AccountUsage.Window
    }

    struct Group: Identifiable, Equatable {
        var id: String { name }
        var name: String
        var windows: [NamedWindow]
        var limited: Bool
        var limitedUntil: Double?
    }

    struct VendorSection: Identifiable {
        var id: String
        var label: String
        var providers: [ProviderUsage]
        /// Something in it is ready to use now.
        var ready: Bool { providers.contains { $0.ready } }
    }

    struct LimitState: Equatable {
        var resetsAt: Double?
    }

    static func vendorId(for kind: String) -> String {
        switch kind {
        case "antigravity": return "google"
        case "codex": return "openai"
        default: return "open"
        }
    }

    static func windowLabel(_ window: String) -> String {
        switch window {
        case "5h": return tr("5 hours")
        case "day": return tr("Day")
        case "week": return tr("Week")
        case "month": return tr("Month")
        default: return window
        }
    }

    /// Groups the providers other than the Claude accounts (which have a list of their own) by vendor (Google, OpenAI, Open source), preserving order; empty sections omitted.
    static func byVendor(_ list: [ProviderUsage]) -> [VendorSection] {
        let others = list.filter { $0.id != "claude" && $0.kind != "claude" }
        let vendors: [(String, String)] = [("google", "Google"), ("openai", "OpenAI"), ("open", tr("Open source"))]
        return vendors.compactMap { id, label in
            let matches = others.filter { vendorId(for: $0.kind) == id }
            return matches.isEmpty ? nil : VendorSection(id: id, label: label, providers: matches)
        }
    }

    /// The order of the sections (web/vendors.ts `vendorOrder`): Claude always first (ready or not), then sections
    /// with something ready to use, then the rest, each part by name. Empty sections are left out by the caller.
    static func vendorOrder<S>(_ sections: [S], label: (S) -> String, ready: (S) -> Bool) -> [S] {
        func rank(_ s: S) -> Int { label(s) == "Claude" ? 0 : ready(s) ? 1 : 2 }
        return sections.enumerated().sorted { a, b in
            let ra = rank(a.element), rb = rank(b.element)
            if ra != rb { return ra < rb }
            // The same name key as web/vendors.ts `nameKey`: lower case, no spaces ("OpenAI" before "Open source").
            let ka = label(a.element).lowercased().filter { !$0.isWhitespace }, kb = label(b.element).lowercased().filter { !$0.isWhitespace }
            if ka != kb { return ka < kb }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// The text a list shows while no AI provider is set up (web/vendors.ts `NO_PROVIDER`): every provider named, none first.
    static var noProvider: String { tr("No AI provider yet. Add one: Claude, Google Antigravity, OpenAI Codex, OpenRouter, Ollama, LM Studio or any endpoint.") }

    /// The provider's usage grouped by model group (e.g. Antigravity's Gemini vs Claude and GPT), preserving order.
    func groups(now: Double = Date().timeIntervalSince1970 * 1000) -> [Group] {
        guard let usage, !usage.isEmpty else { return [] }
        var order: [String] = []
        var byGroup: [String: [NamedWindow]] = [:]
        for u in usage {
            if byGroup[u.group] == nil {
                order.append(u.group)
                byGroup[u.group] = []
            }
            byGroup[u.group]?.append(NamedWindow(label: Self.windowLabel(u.window), window: AccountUsage.Window(pct: u.pct, resetsAt: u.resetsAt)))
        }
        return order.map { name in
            let wins = byGroup[name] ?? []
            let full = wins.filter { $0.window.pct >= 100 && ($0.window.resetsAt == nil || $0.window.resetsAt! > now) }
            let resets = full.compactMap(\.window.resetsAt).filter { $0 > now }
            return Group(name: name, windows: wins, limited: !full.isEmpty, limitedUntil: resets.max())
        }
    }

    /// Provider-wide limit (runtime LimitBook, or every reported group at 100 %), and when it returns.
    func limit(now: Double = Date().timeIntervalSince1970 * 1000) -> LimitState? {
        if let until = limitedUntil, until > now { return LimitState(resetsAt: until) }
        let g = groups(now: now)
        guard !g.isEmpty, g.allSatisfy(\.limited) else { return nil }
        let resets = g.compactMap(\.limitedUntil).filter { $0 > now }
        return LimitState(resetsAt: resets.count == g.count ? resets.min() : nil)
    }
}

/// Settings › AI models: every AI provider the person's tasks may use, all as equals (Claude accounts, Google
/// Antigravity, OpenAI Codex, OpenRouter, …): where each stands at its usage limits, when they reset, and whether tasks
/// can use it now. On top, in the spec's order (SettingsTree.Accounts, web/settings.cases.json): Add provider, Preferred
/// AI model (POST /api/use, as the web's ⇧A), Automatic choice prefers (while Automatic is the default) and Priority of
/// usage of subscriptions (web/SubscriptionOrder.tsx; with 2 or more ready subscriptions), the last two saved through
/// /api/settings/personal. What the work cost is Settings › Usage and costs (UsageReportView).
struct AIModelsView: View {
    @EnvironmentObject var store: Store
    @State private var accounts: [AccountUsage]?
    @State private var providers: [ProviderUsage]?
    @State private var loadingProviders = false
    @State private var error: String?
    @State private var adding = false
    /// GET /api/providers' other parts: the default model (`use`), the subscriptions and their order.
    @State private var use: ModelRows.Pick?
    @State private var subs: [String] = []
    @State private var fallback: PersonalSettings.Fallback?
    @State private var routeMode: String?
    @State private var models: [ModelItem] = []
    @State private var picking = false
    private typealias A = SettingsTree.Accounts

    /// Automatic's modes (server/modelroute.ts RouteMode), as web/ModelsPage.tsx `ROUTE_MODE_INFO`.
    private static let routeModes: [(id: String, label: String)] = [("economy", "Economy"), ("balanced", "Balanced"), ("quality", "Quality")] // i18n-ignore: translated where shown

    private var isAuto: Bool { use == nil || use?.provider == "auto" || use?.model == "auto" }

    /// The ready subscriptions in the server's order (web/SubscriptionOrder.tsx `readySubscriptions`): Claude by its accounts.
    private var readySubs: [String] {
        subs.filter { id in id == "claude" ? !shown.isEmpty : (providers ?? []).contains { $0.id == id && $0.ready } }
    }

    private var shown: [AccountUsage] {
        (accounts ?? []).filter { $0.mayUse ?? true }.sorted { ($0.rank ?? Int.max) < ($1.rank ?? Int.max) }
    }

    private var vendorSections: [ProviderUsage.VendorSection] {
        ProviderUsage.byVendor(providers ?? [])
    }

    /// One section of the page: the Claude accounts or a vendor of providers, all as equals.
    private enum UsageSection: Identifiable {
        case claude
        case vendor(ProviderUsage.VendorSection)
        var id: String { if case .vendor(let v) = self { return v.id }; return "claude" }
    }

    private var sections: [UsageSection] {
        var all: [UsageSection] = vendorSections.map { .vendor($0) }
        if !shown.isEmpty { all.append(.claude) }
        return ProviderUsage.vendorOrder(all, label: { s in
            if case .vendor(let v) = s { return v.label }
            return "Claude"
        }, ready: { s in
            if case .vendor(let v) = s { return v.ready }
            return shown.contains { $0.effectiveState == "ok" }
        })
    }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                if let error {
                    Label(error, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(Palette.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if accounts == nil && error == nil {
                    ProgressView().padding(.top, 40)
                } else {
                    topBlock
                    if shown.isEmpty && vendorSections.isEmpty && !loadingProviders {
                        Text(ProviderUsage.noProvider).font(.subheadline).foregroundStyle(Palette.inkFaint)
                            .multilineTextAlignment(.center).padding(.top, 24)
                    }
                    // Claude is a section like the others: shown only with accounts, in the same order (ready first, then by name).
                    ForEach(sections) { section in
                        switch section {
                        case .claude:
                            SectionHeading(title: tr(A.claude)).padding(.top, 6)
                            ForEach(shown) { a in UsageCard(account: a) }
                            Text(tr("Your tasks use the first account in your order that has room. Pull down to check every account now."))
                                .font(.caption).foregroundStyle(Palette.inkFaint)
                                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4).padding(.top, 4)
                        case .vendor(let v):
                            SectionHeading(title: v.label).padding(.top, 6)
                            ForEach(v.providers) { p in ProviderUsageCard(provider: p) }
                        }
                    }
                    if loadingProviders && vendorSections.isEmpty && accounts != nil {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(tr("Checking providers…")).font(.caption).foregroundStyle(Palette.inkFaint)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 4).padding(.top, 6)
                    }
                }
            }
            .padding(16)
        }
        .background(Palette.bg)
        .refreshable { await load(refresh: true) }
        .task { await load(refresh: false) }
        .navigationTitle(tr(SettingsTree.entry("accounts").key))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // Add an account or a provider key (AddAccountView.swift); a shared server or a single computer.
            if store.addsAccounts {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { adding = true } label: { Image(systemName: "plus") }.accessibilityLabel(tr("Add account"))
                }
            }
        }
        .sheet(isPresented: $adding) {
            AddAccountsView { Task { await load(refresh: false) } }
        }
        .sheet(isPresented: $picking) {
            if let api = store.api {
                ModelPicker(current: isAuto ? .init(provider: "auto", model: "auto") : (use ?? .init(provider: "auto", model: "auto")), api: api) { provider, model in
                    picking = false
                    Task { await pickDefault(provider: provider, model: model) }
                }
            }
        }
    }

    // MARK: - The top block: Add provider, Preferred AI model, Automatic choice prefers, Priority of usage of subscriptions

    @ViewBuilder private var topBlock: some View {
        VStack(alignment: .leading, spacing: 12) {
            if store.addsAccounts {
                Button { adding = true } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "plus.circle").foregroundStyle(Palette.inkMuted)
                        Text(tr(A.addProvider)).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink)
                        Spacer(minLength: 4)
                    }
                }
                .buttonStyle(.plain)
                Divider().overlay(Palette.line)
            }
            Button { picking = true } label: {
                HStack(spacing: 8) {
                    Text(tr(A.preferredModel)).font(.subheadline).foregroundStyle(Palette.ink)
                    Spacer(minLength: 4)
                    Text(defaultName).font(.subheadline).foregroundStyle(Palette.inkMuted).lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(Palette.inkFaint)
                }
            }
            .buttonStyle(.plain)
            .disabled(store.api == nil)
            Text(tr("The model new tasks start on. Automatic picks one for each task by how hard it looks. A model you pick in a task wins there."))
                .font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true)
            if isAuto {
                Divider().overlay(Palette.line)
                VStack(alignment: .leading, spacing: 8) {
                    Text(tr(A.automaticPrefers)).font(.subheadline).foregroundStyle(Palette.ink)
                    Picker(tr(A.automaticPrefers), selection: Binding(get: { routeMode ?? "balanced" }, set: { m in Task { await pickMode(m) } })) {
                        ForEach(Self.routeModes, id: \.id) { m in Text(tr(m.label)).tag(m.id) }
                    }
                    .pickerStyle(.segmented)
                    Text(tr("How often Automatic takes the strong model. Economy saves usage, Quality runs every task on the strong model."))
                        .font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true)
                }
            }
            if readySubs.count > 1 {
                Divider().overlay(Palette.line)
                subscriptionOrder
            }
        }
        .padding(14)
        .raisedCard()
    }

    /// The default model in words: Automatic, else the model's label (GET /api/models), else its id.
    private var defaultName: String {
        guard let use, !isAuto else { return tr("Automatic") }
        if let m = models.first(where: { $0.provider == use.provider && $0.id == use.model }) { return m.name }
        return use.model
    }

    @ViewBuilder private var subscriptionOrder: some View {
        let by = fallback?.by ?? "order"
        let ready = readySubs
        VStack(alignment: .leading, spacing: 8) {
            Text(tr(A.subscriptionOrder)).font(.subheadline).foregroundStyle(Palette.ink)
            Picker(tr("Which subscription goes next"), selection: Binding(get: { by }, set: { b in Task { await saveFallback(["by": b]) } })) {
                Text(tr("Your order")).tag("order")
                Text(tr("Most room left")).tag("room")
            }
            .pickerStyle(.segmented)
            ForEach(Array(ready.enumerated()), id: \.element) { i, id in
                HStack(spacing: 8) {
                    Text("\(i + 1)").font(.caption.monospacedDigit()).foregroundStyle(Palette.inkFaint) // i18n-ignore
                    Text(subName(id)).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1)
                    Spacer(minLength: 4)
                    Button { Task { await move(id, -1) } } label: { Image(systemName: "arrow.up") }
                        .buttonStyle(.borderless).disabled(i == 0).accessibilityLabel(tr("Move up"))
                    Button { Task { await move(id, 1) } } label: { Image(systemName: "arrow.down") }
                        .buttonStyle(.borderless).disabled(i == ready.count - 1).accessibilityLabel(tr("Move down"))
                }
            }
            Text(by == "room"
                 ? tr("Automatic picks among these, and when one runs out the next takes over: the one with the most usage left (your order breaks ties). Pay-per-use providers and local models only run when you pick them.")
                 : tr("Automatic picks among these, and when one runs out the next takes over: the first one in this order with room. Pay-per-use providers and local models only run when you pick them."))
                .font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func subName(_ id: String) -> String {
        id == "claude" ? "Claude" : ((providers ?? []).first { $0.id == id }?.name ?? id) // i18n-ignore: a product name
    }

    private func pickDefault(provider: String, model: String?) async {
        guard let api = store.api else { return }
        let was = use
        let next = ModelRows.Pick(provider: provider, model: model ?? (provider == "auto" ? "auto" : ""))
        withAnimation(.snappy) { use = next }
        do {
            try await api.setDefaultModel(provider: provider, model: model ?? "auto")
            error = nil
        } catch {
            withAnimation(.snappy) { use = was }
            self.error = error.localizedDescription
        }
    }

    private func pickMode(_ m: String) async {
        guard let api = store.api, m != (routeMode ?? "balanced") else { return }
        let was = routeMode
        routeMode = m
        do { routeMode = try await api.setPersonal("routeMode", m).routeMode ?? m; error = nil } catch {
            routeMode = was
            self.error = error.localizedDescription
        }
    }

    /// Moves a subscription one up or down among the ready ones; the others keep their place after them (web `reorder`).
    private func move(_ id: String, _ delta: Int) async {
        var ready = readySubs
        guard let i = ready.firstIndex(of: id), i + delta >= 0, i + delta < ready.count else { return }
        ready.swapAt(i, i + delta)
        let order = ready + subs.filter { !ready.contains($0) }
        let was = subs
        subs = order
        let ok = await saveFallback(["order": order])
        if !ok { subs = was }
    }

    @discardableResult private func saveFallback(_ change: [String: Any]) async -> Bool {
        guard let api = store.api else { return false }
        let was = fallback
        if let by = change["by"] as? String { fallback = .init(by: by, order: fallback?.order ?? []) }
        do {
            let r = try await api.setPersonal("fallback", change)
            if let f = r.fallback { fallback = f }
            error = nil
            return true
        } catch {
            fallback = was
            self.error = error.localizedDescription
            return false
        }
    }

    private func load(refresh: Bool) async {
        guard let api = store.api else { return }
        loadingProviders = true
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                do {
                    let list = try await api.accounts(refresh: refresh)
                    await MainActor.run {
                        withAnimation(.snappy) { accounts = list; error = nil }
                    }
                } catch {
                    await MainActor.run { self.error = error.localizedDescription }
                }
            }
            group.addTask {
                do {
                    let page = try await api.providersPage()
                    await MainActor.run {
                        withAnimation(.snappy) {
                            providers = page.providers
                            loadingProviders = false
                            use = page.use
                            if let s = page.subscriptions { subs = s }
                            if let f = page.fallback { fallback = f }
                        }
                    }
                } catch {
                    // Older servers do not expose GET /api/providers to the phone: keep Claude accounts working cleanly.
                    await MainActor.run {
                        if providers == nil { providers = [] }
                        loadingProviders = false
                    }
                }
            }
            group.addTask {
                // The default model's label; Automatic's mode (an older server: none, then Balanced shows).
                let list = (try? await api.models()) ?? []
                let personal = try? await api.personalSettings()
                await MainActor.run {
                    if !list.isEmpty { models = list }
                    if let personal {
                        routeMode = personal.routeMode
                        if fallback == nil, let f = personal.fallback { fallback = f }
                    }
                }
            }
        }
    }
}

/// GET /api/providers as a whole: the providers, the default model of new tasks (`use`; Automatic is provider "auto")
/// and the person's subscriptions in their order (server/fallback.ts).
struct ProvidersPage: Decodable {
    var providers: [ProviderUsage]
    var use: ModelRows.Pick?
    var subscriptions: [String]?
    var fallback: PersonalSettings.Fallback?
}

extension API {
    func providersPage() async throws -> ProvidersPage {
        try JSONDecoder().decode(ProvidersPage.self, from: await send("/api/providers", timeout: 35))
    }
    /// Settings › AI models › Preferred AI model: the model new tasks start on (POST /api/use, routes/accounts.ts);
    /// provider "auto" is Automatic. Tasks that wait on a usage limit go on with it.
    func setDefaultModel(provider: String, model: String) async throws {
        _ = try await send("/api/use", method: "POST", body: ["provider": provider, "model": model], timeout: 20)
    }
}

/// The 5-hour and weekly bars of one Claude account (Settings › Usage and costs › Limits).
struct LimitBars: View {
    let account: AccountUsage
    var body: some View {
        VStack(spacing: 10) {
            if account.usage?.noFiveHour == true {
                UsageBar(label: tr("Week"), window: account.usage?.sevenDay)
            } else {
                UsageBar(label: tr("5 hours"), window: account.usage?.fiveHour)
                UsageBar(label: tr("Week"), window: account.usage?.sevenDay)
            }
        }
    }
}

private struct SectionHeading: View {
    let title: String
    var body: some View {
        Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Palette.inkMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
    }
}

private struct ProviderUsageCard: View {
    let provider: ProviderUsage

    var body: some View {
        let now = Date().timeIntervalSince1970 * 1000
        let groups = provider.ready ? provider.groups(now: now) : []
        let limit = provider.ready ? provider.limit(now: now) : nil
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(provider.name).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1).truncationMode(.middle)
                    if let email = provider.email { Text(email).font(.caption).textSelection(.enabled) }
                    if !provider.status.isEmpty {
                        Text(provider.status).font(.caption).foregroundStyle(provider.ready ? Palette.inkFaint : Palette.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 4)
                ProviderStateBadge(ready: provider.ready, limited: limit != nil)
            }
            if let until = limit?.resetsAt {
                Text(tr("Usable again {when}", ["when": resetText(until)])).font(.footnote).foregroundStyle(Palette.inkMuted)
            }
            if groups.count == 1 {
                VStack(spacing: 10) {
                    ForEach(groups[0].windows) { w in
                        UsageBar(label: w.label, window: w.window)
                    }
                }
            } else if groups.count > 1 {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(groups.enumerated()), id: \.element.id) { idx, g in
                        if idx > 0 { Divider().overlay(Palette.line) }
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(g.name).font(.caption.weight(.semibold)).foregroundStyle(Palette.ink)
                                Spacer(minLength: 4)
                                if g.limited {
                                    Text(tr("Limited")).font(.caption.weight(.semibold))
                                        .padding(.horizontal, 8).frame(minHeight: 20)
                                        .background(Palette.dangerSoft, in: Capsule())
                                        .foregroundStyle(Palette.danger)
                                        .fixedSize()
                                }
                            }
                            if g.limited, let until = g.limitedUntil {
                                Text(tr("Usable again {when}", ["when": resetText(until)])).font(.caption).foregroundStyle(Palette.inkMuted)
                            }
                            VStack(spacing: 10) {
                                ForEach(g.windows) { w in
                                    UsageBar(label: w.label, window: w.window)
                                }
                            }
                        }
                    }
                }
            }
        }
        .padding(14)
        .raisedCard()
        .accessibilityElement(children: .combine)
    }
}

private struct ProviderStateBadge: View {
    let ready: Bool
    let limited: Bool

    var body: some View {
        let (text, bad): (String, Bool) = !ready ? (tr("Not ready"), true) : limited ? (tr("Limited"), true) : (tr("Ready"), false)
        Text(text).font(.caption.weight(.semibold))
            .padding(.horizontal, 8).frame(minHeight: 20)
            .background(bad ? Palette.dangerSoft : Palette.surfaceStrong, in: Capsule())
            .foregroundStyle(bad ? Palette.danger : Palette.inkMuted)
            .fixedSize()
    }
}

private struct UsageCard: View {
    let account: AccountUsage
    /// The account switch (a task's limit row): "Use this account" and, for a rejected login, "Sign in again".
    var onUse: (() -> Void)? = nil
    var onRelogin: (() -> Void)? = nil
    var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(account.title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1).truncationMode(.middle)
                    if let p = account.plan, !p.isEmpty { Text(p).font(.caption).foregroundStyle(Palette.inkFaint) }
                }
                Spacer(minLength: 4)
                StateBadge(account: account)
            }
            if let problem = account.problem, account.effectiveState == "problem" || account.effectiveState == "rejected" {
                Text(problem).font(.footnote).foregroundStyle(Palette.danger).fixedSize(horizontal: false, vertical: true)
            } else if account.effectiveState == "rejected" {
                Text(tr("Claude rejected its token. Sign it in again on the computer.")).font(.footnote).foregroundStyle(Palette.danger)
            }
            if let until = account.limitedUntil, account.effectiveState == "limited" {
                Text(tr("Usable again {when}", ["when": resetText(until)])).font(.footnote).foregroundStyle(Palette.inkMuted)
            }
            VStack(spacing: 10) {
                if account.usage?.noFiveHour == true {
                    UsageBar(label: tr("Week"), window: account.usage?.sevenDay)
                    Text(tr("Claude reports no 5-hour limit")).font(.caption).foregroundStyle(Palette.inkFaint)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    UsageBar(label: tr("5 hours"), window: account.usage?.fiveHour)
                    UsageBar(label: tr("Week"), window: account.usage?.sevenDay)
                }
            }
            HStack(spacing: 6) {
                let n = account.tasks?.count ?? 0
                if n > 0 {
                    Dot(tone: .ok, size: .sm)
                    Text(n == 1 ? tr("{n} task running", ["n": n]) : tr("{n} tasks running", ["n": n])).foregroundStyle(Palette.inkMuted)
                } else {
                    Text(tr("No task running")).foregroundStyle(Palette.inkFaint)
                }
                Spacer()
                if let d = account.checked {
                    Text(tr("checked {when}", ["when": d.formatted(Date.RelativeFormatStyle(presentation: .named, locale: L10n.shared.locale))])).foregroundStyle(Palette.inkFaint)
                } else {
                    Text(tr("not checked yet")).foregroundStyle(Palette.inkFaint)
                }
            }
            .font(.caption)
            if onUse != nil || onRelogin != nil {
                HStack(spacing: 10) {
                    if let onRelogin {
                        Button(action: onRelogin) { CardButtonLabel(text: tr("Sign in again"), primary: onUse == nil) }
                            .buttonStyle(PressableStyle()).disabled(busy)
                    }
                    if let onUse {
                        Button(action: onUse) { CardButtonLabel(text: busy ? tr("Switching…") : tr("Use this account"), primary: true) }
                            .buttonStyle(PressableStyle()).disabled(busy)
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(14)
        .raisedCard()
        .accessibilityElement(children: onUse == nil && onRelogin == nil ? .combine : .contain)
    }
}

private struct CardButtonLabel: View {
    let text: String
    let primary: Bool
    var body: some View {
        Text(text).font(.subheadline.weight(.semibold))
            .padding(.horizontal, 14).frame(height: 34)
            .background(primary ? Palette.ink : Color.clear, in: Capsule())
            .overlay(Capsule().strokeBorder(primary ? Color.clear : Palette.line, lineWidth: 1))
            .foregroundStyle(primary ? Palette.onInk : Palette.ink)
    }
}

/// A task's limit row (pending "limit"): the accounts the person may use, to put one first ("Use this account"; the
/// tasks that wait on a limit go on), and for a login Claude rejected "Sign in again" (Taskdesk's automatic re-login).
struct AccountSwitchView: View {
    /// The task waits for an expired login (else for a usage limit): the lede says so.
    let login: Bool
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var accounts: [AccountUsage]?
    @State private var error: String?
    @State private var note: String?
    @State private var busy: String?

    private var shown: [AccountUsage] {
        (accounts ?? []).filter { $0.mayUse ?? true }.sorted { ($0.rank ?? Int.max) < ($1.rank ?? Int.max) }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 12) {
                    Text(login
                         ? tr("The Claude login expired. Sign it in again or use another account, then reply to go on.")
                         : tr("The Claude account hit its usage limit. Use another account and the task goes on."))
                        .font(.footnote).foregroundStyle(Palette.inkMuted)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
                    if let note {
                        Label(note, systemImage: "checkmark.circle").font(.footnote).foregroundStyle(Palette.inkMuted)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
                    }
                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(Palette.danger)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
                    }
                    if accounts == nil && error == nil {
                        ProgressView().padding(.top, 40)
                    } else if accounts != nil && shown.isEmpty {
                        Text(tr("No Claude account yet.")).font(.subheadline).foregroundStyle(Palette.inkFaint).padding(.top, 40)
                    }
                    ForEach(shown) { a in
                        UsageCard(account: a,
                                  onUse: a.active == true || a.effectiveState == "rejected" || a.effectiveState == "no-token" ? nil : { use(a) },
                                  onRelogin: a.accountId != nil && (a.effectiveState == "rejected" || a.effectiveState == "no-token") ? { relogin(a) } : nil,
                                  busy: busy != nil)
                    }
                }
                .padding(16)
            }
            .background(Palette.bg)
            .refreshable { await load(refresh: true) }
            .task { await load(refresh: false) }
            .navigationTitle(login ? tr("Sign in again") : tr("Switch account"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(tr("Done")) { dismiss() } } }
        }
    }

    private func load(refresh: Bool) async {
        guard let api = store.api else { return }
        do {
            let list = try await api.accounts(refresh: refresh)
            withAnimation(.snappy) { accounts = list; error = nil }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func use(_ a: AccountUsage) {
        guard let api = store.api, busy == nil else { return }
        busy = a.id
        Task {
            do {
                try await api.switchAccount(a)
                _ = await store.refresh()
                busy = nil
                dismiss()
            } catch {
                busy = nil
                self.error = error.localizedDescription
            }
        }
    }

    private func relogin(_ a: AccountUsage) {
        guard let api = store.api, let id = a.accountId, busy == nil else { return }
        busy = a.id
        Task {
            do {
                try await api.reloginAccount(id)
                withAnimation(.snappy) { note = tr("Taskdesk signs {name} in again by itself; its own task shows how it goes.", ["name": a.title]); error = nil }
            } catch {
                self.error = error.localizedDescription
            }
            busy = nil
        }
    }
}

private struct StateBadge: View {
    let account: AccountUsage

    var body: some View {
        let (text, bad): (String, Bool) = {
            switch account.effectiveState {
            case "limited": return (tr("Limited"), true)
            case "capped": return (tr("At its cap"), true)
            case "problem": return (tr("Skipped"), true)
            case "rejected": return (tr("Token rejected"), true)
            case "no-token": return (tr("No token"), true)
            default: return (account.active == true ? tr("In use") : tr("OK"), false)
            }
        }()
        Text(text).font(.caption.weight(.semibold))
            .padding(.horizontal, 8).frame(minHeight: 20)
            .background(bad ? Palette.dangerSoft : (account.active == true ? Palette.ink : Palette.surfaceStrong), in: Capsule())
            .foregroundStyle(bad ? Palette.danger : (account.active == true ? Palette.onInk : Palette.inkMuted))
            .fixedSize()
    }
}

private struct UsageBar: View {
    let label: String
    let window: AccountUsage.Window?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).font(.caption.weight(.medium)).foregroundStyle(Palette.inkMuted)
                Spacer()
                if let w = window {
                    if let r = w.resetsAt, r > Date().timeIntervalSince1970 * 1000 {
                        Text(tr("resets {when}", ["when": resetText(r)])).font(.caption).foregroundStyle(Palette.inkFaint)
                    }
                    Text("\(Int(w.pct.rounded()))%").font(.caption.weight(.semibold).monospacedDigit()).foregroundStyle(w.pct >= 90 ? Palette.danger : Palette.ink)
                } else {
                    Text(tr("not checked yet")).font(.caption).foregroundStyle(Palette.inkFaint)
                }
            }
            PartProgress(value: window?.pct, tone: (window?.pct ?? 0) >= 90 ? .bad : .neutral)
        }
    }
}

/// "03:00" today, "Fri 03:00" within a week, else "21 Nov".
private func resetText(_ ms: Double) -> String {
    let d = Date(timeIntervalSince1970: ms / 1000)
    let cal = Calendar.current
    if cal.isDateInToday(d) { return d.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(L10n.shared.locale)) }
    if d.timeIntervalSinceNow < 6 * 86400 { return d.formatted(.dateTime.weekday(.abbreviated).hour().minute().locale(L10n.shared.locale)) }
    return d.formatted(.dateTime.day().month(.abbreviated).locale(L10n.shared.locale))
}
