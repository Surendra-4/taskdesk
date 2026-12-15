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
    /// A shared server: who owns it (a person's id or "company") and who shares it ("*" = everyone).
    var owner: String?
    var sharedWith: [String]?
    /// Up to how much of each window its tasks use (percent); then they go on with the next account.
    var cap: Cap?
    /// A full login of its owner: their tasks get their claude.ai connectors (server/claudelogin.ts).
    var connectors: Bool?
    var org: String?

    /// `noFiveHour`: the account has only a weekly limit (e.g. Claude Ultra), so there is no 5-hour bar. `extra`:
    /// claude.ai's extra usage, when known.
    struct UsageInfo: Codable { var fiveHour: Window?; var sevenDay: Window?; var at: Double?; var noFiveHour: Bool?; var extra: Extra? }
    struct Window: Codable, Equatable { var pct: Double; var resetsAt: Double? }
    struct TaskRef: Codable { var id: String; var title: String }
    struct Cap: Codable, Equatable { var fiveHour: Int?; var sevenDay: Int? }
    /// Money in minor units (cents) of `currency`; `usedMinor` nil: on, the amount not known.
    struct Extra: Codable, Equatable { var enabled: Bool; var usedMinor: Double?; var limitMinor: Double?; var currency: String? }

    enum CodingKeys: String, CodingKey {
        case accountId = "id", email, name, plan, active, expired, usage, limitedUntil, state, checkedAt, problem, mayUse, hasToken, rank, tasks
        case owner, sharedWith, cap, connectors, org
    }

    var id: String { accountId ?? email }
    /// The card's title: its name, else its email (the web's `name`).
    var displayName: String {
        guard let name, !name.isEmpty else { return email }
        return name
    }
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
    /// A shared server: the people's own accounts of this provider and who may use each (an admin's Sharing editor).
    var accountGrants: [AccountGrant]?
    var accountOrder: [String]?
    /// The person uses another person's account of it.
    var sharedFrom: String?

    /// One person's own account of a provider (its `source`) and who it is shared with.
    struct AccountGrant: Codable, Equatable, Identifiable {
        var id: String
        var source: String
        var owner: String
        var sharedWith: [String]
        var email: String?
    }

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

/// Settings › AI providers: every AI provider the person's tasks may use, all as equals (Claude accounts, Google
/// Antigravity, OpenAI Codex, OpenRouter, …): where each stands at its usage limits, when they reset, and whether tasks
/// can use it now. On top, in the spec's order (SettingsTree.Accounts, web/settings.cases.json): Add provider, Preferred
/// AI model (POST /api/use, as the web's ⇧A), Automatic choice prefers (while Automatic is the default) and Priority of
/// usage of subscriptions (web/SubscriptionOrder.tsx; with 2 or more ready subscriptions), the last two saved through
/// /api/settings/personal; at the end Advanced (Compact long chats at, `fullContext`). What the work cost is Settings ›
/// AI cost (UsageReportView).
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
    /// Compact long chats at 1M (true) or 400k (false); nil: not read yet.
    @State private var fullContext: Bool?
    @State private var models: [ModelItem] = []
    @State private var picking = false
    /// A Claude account's ⋯ menu (AccountMenu.swift): the open cap form, the open Sharing editor (an account id, or
    /// "provider:<id>" for a provider's grants), the account asked to be removed, the sign-in sheet.
    @State private var capFor: String?
    @State private var sharingFor: String?
    @State private var removing: AccountUsage?
    @State private var signIn: SignInSheet?
    @State private var switching = false
    @State private var note: String?
    /// The sections folded on this device (the web's `models-folded`: the same ids, claude, google, openai, open, …).
    @State private var folded: Set<String> = Set(UserDefaults.standard.stringArray(forKey: AIModelsView.foldedKey) ?? [])
    @Environment(\.openURL) private var openURL
    private typealias A = SettingsTree.Accounts
    static let foldedKey = "models-folded" // i18n-ignore: a defaults key

    /// The Claude sign-in of a menu entry (Sign in again, Bring my claude.ai connectors) and the note when it is done.
    private struct SignInSheet: Identifiable {
        var id: String
        var mode: AddClaudeCard.Mode
        var note: (AddClaudeCard.Done) -> String
    }

    private var viewer: AccountMenu.Viewer {
        AccountMenu.Viewer(multiplayer: store.multiplayer, me: store.me?.person, admin: store.me?.admin == true)
    }

    /// The people of a shared server by name (the Sharing editor's owner list and chips).
    private var people: [PersonItem] {
        store.people.values.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    private func personName(_ id: String) -> String {
        id == "company" ? tr("Company") : (store.personName(id) ?? id)
    }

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
                if let note {
                    Label(note, systemImage: "checkmark.circle").font(.footnote).foregroundStyle(Palette.inkMuted)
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
                    // Each heading folds its section on this device.
                    ForEach(sections) { section in
                        let shut = folded.contains(section.id)
                        switch section {
                        case .claude:
                            SectionHeading(title: tr(A.claude), folded: shut) { fold(section.id) }.padding(.top, 6)
                            if !shut {
                                ForEach(Array(shown.enumerated()), id: \.element.id) { i, a in accountCard(a, pos: i) }
                                if shown.count > 1 {
                                    Button { switching = true } label: {
                                        HStack(spacing: 10) {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(tr("Switch account")).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink)
                                                Text(tr("Put another account first for new tasks; tasks that wait on a usage limit go on with it"))
                                                    .font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true)
                                            }
                                            Spacer(minLength: 4)
                                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.inkFaint)
                                        }
                                        .padding(14).frame(maxWidth: .infinity, alignment: .leading).raisedCard()
                                    }
                                    .buttonStyle(PressableStyle())
                                }
                                Text(tr("Your tasks use the first account in your order that has room. Pull down to check every account now."))
                                    .font(.caption).foregroundStyle(Palette.inkFaint)
                                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4).padding(.top, 4)
                            }
                        case .vendor(let v):
                            SectionHeading(title: v.label, folded: shut) { fold(section.id) }.padding(.top, 6)
                            if !shut {
                                ForEach(v.providers) { p in providerCard(p) }
                            }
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
                    // A Developer detail, as on the web (`devOn &&` around Compact long chats at).
                    if fullContext != nil, ListSettings.developer(store.personal) { advancedBlock }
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
        .sheet(isPresented: $switching, onDismiss: { Task { await load(refresh: false) } }) {
            AccountSwitchView(login: false)
        }
        .sheet(item: $signIn, onDismiss: { Task { await load(refresh: false) } }) { s in
            NavigationStack {
                ScrollView {
                    AddClaudeCard(mode: s.mode) { done in
                        note = s.note(done)
                        error = nil
                        signIn = nil
                    }
                    .padding(16)
                }
                .background(Palette.bg)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { signIn = nil } } }
            }
        }
        .confirmationDialog(tr("Remove {name}?", ["name": removing?.displayName ?? ""]),
                            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { a in
            Button(tr("Remove"), role: .destructive) { remove(a) }
            Button(tr("Cancel"), role: .cancel) { removing = nil }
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

    /// Advanced: when a task's conversation gets compacted (the person's own setting, on all their devices).
    @ViewBuilder private var advancedBlock: some View {
        SectionHeading(title: tr(A.advanced)).padding(.top, 6)
        VStack(alignment: .leading, spacing: 8) {
            Text(tr(A.compactAt)).font(.subheadline).foregroundStyle(Palette.ink)
            Picker(tr(A.compactAt), selection: Binding(get: { fullContext ?? false }, set: { v in Task { await pickFullContext(v) } })) {
                Text("400k").tag(false) // i18n-ignore: a size
                Text("1M").tag(true) // i18n-ignore: a size
            }
            .pickerStyle(.segmented)
            Text(tr("400k is cheaper and faster per request, 1M keeps more context and uses more of the limits. On all your devices."))
                .font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .raisedCard()
    }

    // MARK: - Folding and the cards' ⋯ menus

    private func fold(_ id: String) {
        withAnimation(.snappy) {
            if folded.contains(id) { folded.remove(id) } else { folded.insert(id) }
        }
        UserDefaults.standard.set(Array(folded).sorted(), forKey: Self.foldedKey)
    }

    /// One Claude account with its ⋯ menu (the web's `accountRow`), the cap form and the Sharing editor below it.
    @ViewBuilder private func accountCard(_ a: AccountUsage, pos: Int) -> some View {
        let v = viewer
        let items = AccountMenu.items(a, pos: pos, usable: shown.count, all: accounts ?? [], viewer: v)
        let below: AnyView? = capFor == a.id
            ? AnyView(CapForm(cap: a.cap, onCancel: { capFor = nil }, onSave: { five, week in saveCap(a, five, week) }))
            : (v.admin && sharingFor == a.id)
                ? AnyView(SharingEditor(shares: AccountMenu.Shares(owner: a.owner ?? "company", sharedWith: a.sharedWith ?? []), people: people, name: personName,
                                        onChange: { c in share(a, c) }, onClose: { sharingFor = nil }))
                : nil
        UsageCard(account: a, menu: items, onMenu: { act($0, a) }, below: below)
    }

    /// A provider's card; an admin's ⋯ menu has Sharing for the people's own accounts of it (`accountGrants`).
    @ViewBuilder private func providerCard(_ p: ProviderUsage) -> some View {
        let grants = p.accountGrants ?? []
        let canShare = viewer.admin && !grants.isEmpty
        let key = "provider:\(p.id)" // i18n-ignore: an id
        let below: AnyView? = canShare && sharingFor == key ? AnyView(VStack(alignment: .leading, spacing: 14) {
            ForEach(grants) { g in
                VStack(alignment: .leading, spacing: 6) {
                    if grants.count > 1 {
                        Text("\(g.email.flatMap { $0.isEmpty ? nil : $0 } ?? personName(g.source)) · \(personName(g.owner))")
                            .font(.caption.weight(.semibold)).foregroundStyle(Palette.inkMuted)
                    }
                    SharingEditor(shares: AccountMenu.Shares(owner: g.owner, sharedWith: g.sharedWith), people: people, name: personName,
                                  onChange: { c in shareGrant(p, g, c) }, onClose: { sharingFor = nil })
                }
            }
        }) : nil
        ProviderUsageCard(provider: p, onSharing: canShare ? { sharingFor = sharingFor == key ? nil : key } : nil, below: below)
    }

    private func act(_ item: AccountMenu.Item, _ a: AccountUsage) {
        switch item {
        case .moveUp: reorder(a, -1)
        case .moveDown: reorder(a, 1)
        case .check:
            guard let api = store.api else { return }
            Task {
                do { try await api.accountCheck(a.id); error = nil } catch { self.error = error.localizedDescription }
                await load(refresh: false)
            }
        case .signInAgain:
            let name = a.displayName
            signIn = SignInSheet(id: "again:\(a.id)", mode: .again(id: a.id, name: name)) { _ in tr("{name} is signed in again.", ["name": name]) } // i18n-ignore: an id
        case .bringConnectors:
            let alone = a.owner != nil && a.owner == store.me?.person && (a.sharedWith ?? []).isEmpty
            signIn = SignInSheet(id: "upgrade:\(a.id)", mode: .upgrade(id: a.id, email: a.email, name: a.displayName, alone: alone)) { done in // i18n-ignore: an id
                tr("{email} added. Your tasks now get your claude.ai connectors.", ["email": done.email])
            }
        case .cap: withAnimation(.snappy) { capFor = capFor == a.id ? nil : a.id; sharingFor = nil }
        case .sharing: withAnimation(.snappy) { sharingFor = sharingFor == a.id ? nil : a.id; capFor = nil }
        case .moreUsage: openURL(AccountMenu.claudeUsageURL)
        case .remove: removing = a
        }
    }

    /// Move up / Move down: instant (the ranks change here), then saved; a failure shows the error and loads again.
    private func reorder(_ a: AccountUsage, _ delta: Int) {
        guard let api = store.api else { return }
        let before = shown.map(\.id)
        let ids = AccountMenu.moveInOrder(before, a.id, delta)
        guard ids != before else { return }
        withAnimation(.snappy) {
            accounts = accounts?.map { x in
                var x = x
                if let i = ids.firstIndex(of: x.id) { x.rank = i }
                return x
            }
        }
        Task {
            do { try await api.accountOrder(ids); error = nil } catch { self.error = error.localizedDescription }
            await load(refresh: false)
        }
    }

    private func saveCap(_ a: AccountUsage, _ five: Int?, _ week: Int?) {
        guard let api = store.api else { return }
        capFor = nil
        Task {
            do {
                let cap = try await api.accountCap(a.id, fiveHour: five, sevenDay: week)
                let text = AccountMenu.capText(cap)
                note = text.isEmpty ? tr("{name}: no usage cap", ["name": a.displayName]) : tr("{name}: tasks stop using it at {cap}", ["name": a.displayName, "cap": text])
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
            await load(refresh: false)
        }
    }

    /// Sharing: instant (the editor changes here), then saved; a failure shows the error and loads the real state.
    private func share(_ a: AccountUsage, _ c: AccountMenu.SharingChange) {
        guard let api = store.api else { return }
        accounts = accounts?.map { x in
            guard x.id == a.id else { return x }
            var x = x
            let next = AccountMenu.Shares(owner: x.owner ?? "company", sharedWith: x.sharedWith ?? []).applying(c)
            x.owner = next.owner
            x.sharedWith = next.sharedWith
            return x
        }
        Task {
            do { try await api.accountSharing(a.id, c); error = nil } catch { self.error = error.localizedDescription }
            await load(refresh: false)
        }
    }

    private func shareGrant(_ p: ProviderUsage, _ g: ProviderUsage.AccountGrant, _ c: AccountMenu.SharingChange) {
        guard let api = store.api else { return }
        providers = providers?.map { x in
            guard x.id == p.id else { return x }
            var x = x
            x.accountGrants = x.accountGrants?.map { y in
                guard y.id == g.id else { return y }
                var y = y
                let next = AccountMenu.Shares(owner: y.owner, sharedWith: y.sharedWith).applying(c)
                y.owner = next.owner
                y.sharedWith = next.sharedWith
                return y
            }
            return x
        }
        Task {
            do { try await api.providerAccountSharing(p.id, accountId: g.id, c); error = nil } catch { self.error = error.localizedDescription }
            await load(refresh: false)
        }
    }

    /// Remove: the card goes at once; a failure shows the error, and the list loads again either way.
    private func remove(_ a: AccountUsage) {
        removing = nil
        guard let api = store.api else { return }
        withAnimation(.snappy) { accounts = accounts?.filter { $0.id != a.id } }
        Task {
            do {
                try await api.accountRemove(a.id)
                note = tr("{name} removed.", ["name": a.displayName])
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
            await load(refresh: false)
        }
    }

    private func pickFullContext(_ v: Bool) async {
        guard let api = store.api, v != fullContext else { return }
        let was = fullContext
        fullContext = v
        do { fullContext = try await api.setPersonal("fullContext", v).fullContext; error = nil } catch {
            fullContext = was
            self.error = error.localizedDescription
        }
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

    /// `record`: offer Undo in the toast, as the web's (ModelsPage.tsx), not for the Undo itself.
    private func pickMode(_ m: String, record: Bool = true) async {
        guard let api = store.api, m != (routeMode ?? "balanced") else { return }
        let was = routeMode
        routeMode = m
        do {
            routeMode = try await api.setPersonal("routeMode", m).routeMode ?? m
            error = nil
            if record, let label = Self.routeModes.first(where: { $0.id == m })?.label {
                let back = was ?? "balanced"
                store.show(tr("Automatic: {mode}", ["mode": tr(label)]), undo: { Task { await pickMode(back, record: false) } }, reopen: nil)
            }
        } catch {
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
                        fullContext = personal.fullContext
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
    /// Settings › AI providers › Preferred AI model: the model new tasks start on (POST /api/use, routes/accounts.ts);
    /// provider "auto" is Automatic. Tasks that wait on a usage limit go on with it.
    func setDefaultModel(provider: String, model: String) async throws {
        _ = try await send("/api/use", method: "POST", body: ["provider": provider, "model": model], timeout: 20)
    }

    // A Claude account's ⋯ menu (routes/accounts.ts), as the web's api.ts.
    /// The person's own order of the Claude accounts (a shared server).
    func accountOrder(_ order: [String]) async throws {
        _ = try await send("/api/accounts/order", method: "POST", body: ["order": order], timeout: 20)
    }
    /// Checks the account again now (a skipped one may be fine again).
    func accountCheck(_ id: String) async throws {
        _ = try await send("/api/accounts/\(API.pathPart(id))/check", method: "POST", body: [:], timeout: 30)
    }
    /// The usage cap in percent of each window; nil: no cap there. Answers the cap as saved.
    func accountCap(_ id: String, fiveHour: Int?, sevenDay: Int?) async throws -> AccountUsage.Cap? {
        struct R: Decodable { var cap: AccountUsage.Cap? }
        let body: [String: Any] = ["fiveHour": fiveHour.map { $0 as Any } ?? (NSNull() as Any), "sevenDay": sevenDay.map { $0 as Any } ?? (NSNull() as Any)]
        let data = try await send("/api/accounts/\(API.pathPart(id))/cap", method: "POST", body: body, timeout: 20)
        return (try? JSONDecoder().decode(R.self, from: data))?.cap
    }
    /// Owner and who shares the account (admins).
    func accountSharing(_ id: String, _ change: AccountMenu.SharingChange) async throws {
        _ = try await send("/api/accounts/\(API.pathPart(id))/sharing", method: "POST", body: change.body, timeout: 20)
    }
    /// Removes the account (on a single computer its id is its email).
    func accountRemove(_ id: String) async throws {
        _ = try await send("/api/accounts/\(API.pathPart(id))/delete", method: "POST", body: [:], timeout: 20)
    }
    /// Owner and who shares one person's account of a provider (admins).
    func providerAccountSharing(_ provider: String, accountId: String, _ change: AccountMenu.SharingChange) async throws {
        var body = change.body
        body["accountId"] = accountId
        _ = try await send("/api/providers/\(API.pathPart(provider))/sharing", method: "POST", body: body, timeout: 20)
    }
}

private struct SectionHeading: View {
    let title: String
    /// With `onFold`: a button with a chevron that folds the section on this device (the web's section title).
    var folded = false
    var onFold: (() -> Void)? = nil
    var body: some View {
        if let onFold {
            Button(action: onFold) {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(folded ? -90 : 0))
                    Text(title).font(.footnote.weight(.semibold))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Palette.inkMuted)
                .padding(.horizontal, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(folded ? tr("Show") : tr("Fold"))
            .accessibilityValue(title)
            .accessibilityAddTraits(.isHeader)
        } else {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.inkMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
        }
    }
}

private struct ProviderUsageCard: View {
    let provider: ProviderUsage
    /// An admin's ⋯ menu: Sharing of the people's own accounts of it; `below`: the open editor.
    var onSharing: (() -> Void)? = nil
    var below: AnyView? = nil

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
                if let onSharing {
                    Menu {
                        Button(action: onSharing) { Text(tr("Sharing")) }
                    } label: { MoreIcon() }
                    .accessibilityLabel(tr("More for {label}", ["label": provider.name]))
                }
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
            if let below { below }
        }
        .padding(14)
        .raisedCard()
        .accessibilityElement(children: onSharing == nil ? .combine : .contain)
    }
}

/// The ⋯ of a card's menu.
private struct MoreIcon: View {
    var body: some View {
        Image(systemName: "ellipsis.circle").font(.body).foregroundStyle(Palette.inkMuted)
            .frame(minWidth: 28, minHeight: 28).contentShape(Rectangle())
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
    /// Settings › AI providers: the account's ⋯ menu (AccountMenu.items), what a pick does, and the open cap form or
    /// Sharing editor below the card. With a menu the card reads like the web's: the name, then email, org, plan, ….
    var menu: [AccountMenu.Item]? = nil
    var onMenu: ((AccountMenu.Item) -> Void)? = nil
    var below: AnyView? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    if menu != nil {
                        Text(account.displayName).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1).truncationMode(.middle)
                        let sub = AccountMenu.sub(account)
                        if !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(Palette.inkFaint).fixedSize(horizontal: false, vertical: true) }
                    } else {
                        Text(account.title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1).truncationMode(.middle)
                        if let p = account.plan, !p.isEmpty { Text(p).font(.caption).foregroundStyle(Palette.inkFaint) }
                    }
                }
                Spacer(minLength: 4)
                StateBadge(account: account)
                if let menu, !menu.isEmpty {
                    Menu {
                        ForEach(menu, id: \.self) { item in
                            Button(role: item == .remove ? ButtonRole.destructive : nil) { onMenu?(item) } label: {
                                Text(AccountMenu.label(item, account))
                            }
                            .disabled(item.disabled)
                        }
                    } label: { MoreIcon() }
                    .accessibilityLabel(tr("More for {label}", ["label": account.displayName]))
                }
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
            if let below { below }
        }
        .padding(14)
        .raisedCard()
        .accessibilityElement(children: onUse == nil && onRelogin == nil && menu == nil ? .combine : .contain)
    }
}

/// The usage cap of a Claude account (the web's CapForm): up to how much of each window its tasks use; empty is no cap.
private struct CapForm: View {
    let cap: AccountUsage.Cap?
    let onCancel: () -> Void
    let onSave: (Int?, Int?) -> Void
    @State private var five = ""
    @State private var week = ""
    @State private var started = false

    private var invalid: Bool { !AccountMenu.capValid(five) || !AccountMenu.capValid(week) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Divider().overlay(Palette.line)
            Text(tr("Stop using this account at")).font(.caption).foregroundStyle(Palette.inkMuted)
            HStack(spacing: 8) {
                field($five, label: tr("5-hour cap in percent"))
                Text(tr("% of 5 h")).font(.subheadline).foregroundStyle(Palette.ink)
            }
            HStack(spacing: 8) {
                field($week, label: tr("Weekly cap in percent"))
                Text(tr("% of the week")).font(.subheadline).foregroundStyle(Palette.ink)
            }
            HStack(spacing: 10) {
                Spacer(minLength: 0)
                Button(action: onCancel) { CardButtonLabel(text: tr("Cancel"), primary: false) }.buttonStyle(PressableStyle())
                Button { onSave(AccountMenu.capValue(five), AccountMenu.capValue(week)) } label: { CardButtonLabel(text: tr("Save"), primary: true) }
                    .buttonStyle(PressableStyle()).disabled(invalid).opacity(invalid ? 0.5 : 1)
            }
            Text(tr("Empty: no cap, up to the limit")).font(.caption).foregroundStyle(Palette.inkFaint)
        }
        .onAppear {
            guard !started else { return }
            started = true
            five = cap?.fiveHour.map { String($0) } ?? ""
            week = cap?.sevenDay.map { String($0) } ?? ""
        }
    }

    private func field(_ text: Binding<String>, label: String) -> some View {
        TextField("–", text: text) // i18n-ignore: an empty value
            .keyboardType(.numberPad)
            .multilineTextAlignment(.trailing)
            .frame(width: 56)
            .padding(.horizontal, 8).frame(height: 34)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(AccountMenu.capValid(text.wrappedValue) ? Palette.line : Palette.danger))
            .accessibilityLabel(label)
    }
}

/// Who owns an account and who shares it (the web's Team.tsx `Sharing`), for a Claude account and for one person's
/// account of a provider. Every change is sent at once (`onChange`); the page applies it here and saves it.
private struct SharingEditor: View {
    let shares: AccountMenu.Shares
    let people: [PersonItem]
    let name: (String) -> String
    let onChange: (AccountMenu.SharingChange) -> Void
    var onClose: (() -> Void)? = nil

    var body: some View {
        let ids = people.map(\.id)
        let others = people.filter { $0.id != shares.owner }
        VStack(alignment: .leading, spacing: 10) {
            Divider().overlay(Palette.line)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(tr("Sharing")) · \(shares.summary(ids, name: name))").font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if let onClose {
                    Button(tr("Done"), action: onClose).font(.subheadline.weight(.semibold)).buttonStyle(.borderless)
                }
            }
            HStack(spacing: 8) {
                Text(tr("Owner")).font(.caption).foregroundStyle(Palette.inkMuted)
                Spacer(minLength: 4)
                Menu {
                    ForEach(["company"] + ids, id: \.self) { o in
                        Button {
                            if let c = shares.pickOwner(o) { onChange(c) }
                        } label: {
                            if o == shares.owner { Label(name(o), systemImage: "checkmark") } else { Text(name(o)) }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(name(shares.owner)).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1)
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(Palette.inkFaint)
                    }
                }
                .accessibilityLabel(tr("Owner"))
                .accessibilityValue(name(shares.owner))
            }
            Text(tr("Shared with")).font(.caption).foregroundStyle(Palette.inkMuted)
            FlowLayout(spacing: 6) {
                ShareChip(text: tr("Everyone"), on: shares.everyone) { onChange(shares.tapEveryone()) }
                if shares.owner != "company" {
                    ShareChip(text: tr("Private"), on: shares.none(ids)) { if let c = shares.tapPrivate(ids) { onChange(c) } }
                }
                ForEach(others) { p in
                    ShareChip(text: p.name, on: !shares.everyone && shares.sharedWith.contains(p.id)) { onChange(shares.toggle(p.id)) }
                }
            }
        }
    }
}

/// A chip of the Sharing editor, the look of Theme.swift's Chip.
private struct ShareChip: View {
    let text: String
    let on: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(text).font(.caption.weight(.medium)).lineLimit(1)
                .padding(.horizontal, 10).frame(height: 26)
                .foregroundStyle(on ? Palette.surface : Palette.inkMuted)
                .background(on ? Palette.ink : Palette.surface, in: Capsule())
                .overlay(Capsule().strokeBorder(on ? Palette.ink : Palette.line, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(PressableStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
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
