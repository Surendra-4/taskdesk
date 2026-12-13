import SwiftUI

/// Settings › Agent browser on a server, as the web's (web/AgentBrowser.tsx): the Chrome on the server that agents use
/// for websites. Its live view (the phone's own `LiveBrowserView`), one row that opens Network exit per site (its own page,
/// `BrowserSitesView`, like the web's `browser-sites`: GET/POST /api/browser/routes, server/browsernet.ts; an admin
/// changes it) and the sites whose sign-ins are wiped after each task (GET/POST /api/browser/sensitive,
/// server/sensitive.ts; only who may edit that list changes it). A single computer has
/// no server browser (its agents use the computer's own Chrome profile, set up there), so the row shows on a server only.

struct BrowserRoutes: Decodable, Equatable {
    var defaultExit: String
    var exits: [String]
    var sites: [String: String]
}
struct SensitiveSites: Decodable, Equatable {
    var sites: [String]
    var canEditSites: Bool
}

extension API {
    func browserRoutes() async throws -> BrowserRoutes { try JSONDecoder().decode(BrowserRoutes.self, from: await send("/api/browser/routes", timeout: 20)) }
    /// `exit` "default" puts the site back on the default exit.
    func browserRoute(_ site: String, _ exit: String) async throws -> BrowserRoutes {
        try JSONDecoder().decode(BrowserRoutes.self, from: await send("/api/browser/routes", method: "POST", body: ["site": site, "exit": exit], timeout: 20))
    }
    func sensitiveSites() async throws -> SensitiveSites { try JSONDecoder().decode(SensitiveSites.self, from: await send("/api/browser/sensitive", timeout: 20)) }
    func setSensitiveSites(_ sites: [String]) async throws -> SensitiveSites {
        try JSONDecoder().decode(SensitiveSites.self, from: await send("/api/browser/sensitive", method: "POST", body: ["sites": sites], timeout: 20))
    }
}

enum BrowserSites {
    /// A site as people type it: a host name without scheme, path or "www." (web siteOf). Empty when it is none.
    static func site(_ text: String) -> String {
        var h = text.trimmingCharacters(in: .whitespaces).lowercased()
        h = h.replacingOccurrences(of: "^[a-z]+://", with: "", options: .regularExpression)
        h = h.replacingOccurrences(of: "[/?#].*$", with: "", options: .regularExpression)
        h = h.replacingOccurrences(of: ":\\d+$", with: "", options: .regularExpression)
        h = h.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
        return h.range(of: "^[a-z0-9-]+(\\.[a-z0-9-]+)+$", options: .regularExpression) != nil ? h : ""
    }

    /// An exit's name as people read it (the web's useExitName); `short` in a sentence ("3 sites through Careful").
    static func exitName(_ x: String, short: Bool = false) -> String {
        x == "careful" ? (short ? tr("Careful") : tr("Careful: home internet address, paced like a person")) : x == "default" ? tr("Default") : x // i18n-ignore: ids
    }
}

struct AgentBrowserView: View {
    @EnvironmentObject var store: Store
    @State private var routes: BrowserRoutes?
    @State private var sensitive: SensitiveSites?
    @State private var error: String?
    @State private var newSensitive = ""
    @State private var busy = ""
    @State private var live = false
    private typealias B = SettingsTree.Browser

    /// One line for the sites page's row: how many sites go out another way, by exit (the web's summary).
    private var summary: String {
        guard let routes else { return tr("Loading…") }
        var counts: [String: Int] = [:]
        for x in routes.sites.values { counts[x, default: 0] += 1 }
        if counts.isEmpty { return tr("Every site uses the default exit") }
        return counts.sorted { $0.key < $1.key }.map { tr("{n} sites through {exit}", ["n": $0.value, "exit": BrowserSites.exitName($0.key, short: true)]) }.joined(separator: " · ")
    }

    var body: some View {
        Form {
            Section {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr(B.liveView))
                        Text(tr("Watch the agents, sign in to a site yourself, paste a key")).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(tr("Open")) { live = true }.buttonStyle(.borderedProminent).tint(Palette.live).controlSize(.small)
                }
                NavigationLink {
                    BrowserSitesView(routes: $routes)
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr(B.exits))
                        Text(summary).font(.caption).foregroundStyle(.secondary)
                    }
                }
            } footer: {
                Text(tr("The Chrome on this server that agents use for websites. Sign-ins made there stay for later tasks."))
            }
            if let error {
                Section {
                    Text(error).foregroundStyle(.red)
                    Button(tr("Try again")) { Task { await load() } }
                }
            }
            Section {
                if let sensitive {
                    if sensitive.sites.isEmpty { Text(tr("No sites yet")).foregroundStyle(.secondary) }
                    ForEach(sensitive.sites, id: \.self) { site in
                        HStack {
                            Text(site)
                            Spacer()
                            if sensitive.canEditSites {
                                Button(tr("Remove")) { Task { await saveSensitive(sensitive.sites.filter { $0 != site }) } }
                                    .buttonStyle(.bordered).controlSize(.small).disabled(busy == "sensitive")
                            }
                        }
                    }
                    if sensitive.canEditSites {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(tr(B.addSite)).font(.subheadline)
                            HStack {
                                TextField("dashboard.example.com", text: $newSensitive) // i18n-ignore: an example address
                                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                                    .accessibilityLabel(tr("Site address"))
                                Button(tr("Add")) { Task { await addSensitive() } }.disabled(newSensitive.trimmingCharacters(in: .whitespaces).isEmpty || busy == "sensitive")
                            }
                        }
                    }
                } else {
                    Text(tr("Loading…")).foregroundStyle(.secondary)
                }
            } header: { Text(tr(B.signOut)) } footer: {
                Text(tr("Production dashboards and other sensitive sites: their sign-ins are deleted when a task's turn ends, so no agent stays signed in.") + (sensitive.map { $0.canEditSites ? "" : " " + tr("Only an admin changes this list.") } ?? ""))
            }
        }
        .navigationTitle(tr(SettingsTree.entry("browser").key))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .fullScreenCover(isPresented: $live) { if let api = store.api { LiveBrowserView(api: api, url: nil) } }
    }

    private func load() async {
        guard let api = store.api else { return }
        error = nil
        do { routes = try await api.browserRoutes() } catch { self.error = error.localizedDescription }
        sensitive = (try? await api.sensitiveSites()) ?? SensitiveSites(sites: [], canEditSites: false)
    }

    @discardableResult private func saveSensitive(_ sites: [String]) async -> Bool {
        guard let api = store.api else { return false }
        busy = "sensitive"
        defer { busy = "" }
        do {
            sensitive = try await api.setSensitiveSites(sites)
            return true
        } catch {
            store.show(error.localizedDescription, undo: nil, reopen: nil, icon: "exclamationmark.triangle")
            return false
        }
    }

    private func addSensitive() async {
        let site = BrowserSites.site(newSensitive)
        guard !site.isEmpty, let s = sensitive else { store.show(tr("Type a site such as example.com"), undo: nil, reopen: nil, icon: "exclamationmark.triangle"); return }
        if s.sites.contains(site) { newSensitive = ""; return }
        if await saveSensitive(s.sites + [site]) { newSensitive = "" }
    }
}

/// Settings › Agent browser › Network exit per site (the web's `browser-sites` page): All other sites, Add a site (an
/// admin), a search once the list is long, then one block per exit with its sites; a swipe puts a site back on the
/// default exit, and where the server has more than one exit of its own a menu moves it to another.
struct BrowserSitesView: View {
    @EnvironmentObject var store: Store
    @Binding var routes: BrowserRoutes?
    @State private var error: String?
    @State private var newSite = ""
    @State private var newExit = "careful" // i18n-ignore: id
    @State private var query = ""
    @State private var busy = ""
    private typealias B = SettingsTree.Browser

    private var admin: Bool { !store.multiplayer || store.me?.admin == true }
    /// The server's exits besides the default.
    private var own: [String] { (routes?.exits ?? []).filter { $0 != "default" } } // i18n-ignore: id

    var body: some View {
        let all = (routes?.sites ?? [:]).sorted { $0.key < $1.key }
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = q.isEmpty ? all : all.filter { $0.key.contains(q) }
        let exits = Set(all.map(\.value)).sorted { a, b in a == "careful" ? true : b == "careful" ? false : a < b } // i18n-ignore: id
        Form {
            if let error {
                Section {
                    Text(error).foregroundStyle(.red)
                    Button(tr("Try again")) { Task { await load() } }
                }
            }
            Section {
                LabeledContent(tr(B.otherSites)) {
                    Text(routes.map { $0.defaultExit.hasPrefix("direct") ? tr("The server's own internet address") : tr("The server's default proxy") } ?? tr("Loading…")).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
                }
                if admin, routes != nil, !own.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(tr(B.addSite)).font(.subheadline)
                        TextField("example.com", text: $newSite) // i18n-ignore: an example address
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .accessibilityLabel(tr("Site address"))
                        if own.count > 1 {
                            Picker(tr("Exit"), selection: $newExit) {
                                ForEach(own, id: \.self) { x in Text(BrowserSites.exitName(x)).tag(x) }
                            }
                        }
                        Button(tr("Add")) { Task { await addRoute() } }.disabled(newSite.trimmingCharacters(in: .whitespaces).isEmpty || !busy.isEmpty)
                    }
                }
            } footer: {
                Text(tr("A site with a hard bot check (Cloudflare and similar) works better through the careful exit. Agents may move a site there themselves when they hit a check.") + (admin ? "" : " " + tr("Only an admin changes this list.")))
            }
            ForEach(exits, id: \.self) { exit in
                let sites = shown.filter { $0.value == exit }
                if !sites.isEmpty {
                    Section {
                        ForEach(sites, id: \.key) { site, _ in siteRow(site, exit) }
                    } header: { Text("\(BrowserSites.exitName(exit)) · \(sites.count)") } // i18n-ignore: its parts go through tr()
                }
            }
            if !q.isEmpty && shown.isEmpty {
                Section { Text(tr("No site matches “{q}”", ["q": query.trimmingCharacters(in: .whitespaces)])).foregroundStyle(.secondary) }
            }
        }
        .navigationTitle(tr(B.exits))
        .navigationBarTitleDisplayMode(.inline)
        .modifier(SiteSearch(on: all.count > 12, query: $query, prompt: tr("Search {n} sites", ["n": all.count])))
        .task { await load() }
        .refreshable { await load() }
    }

    @ViewBuilder private func siteRow(_ site: String, _ exit: String) -> some View {
        if admin {
            HStack {
                if own.count > 1 {
                    Picker(site, selection: Binding(get: { exit }, set: { x in Task { await route(site, x) } })) {
                        ForEach(own.contains(exit) ? own : own + [exit], id: \.self) { x in Text(BrowserSites.exitName(x)).tag(x) }
                    }
                    .accessibilityLabel(tr("Exit for {site}", ["site": site]))
                    .disabled(busy == site)
                } else {
                    Text(site)
                }
            }
            .swipeActions { Button(tr("Remove"), role: .destructive) { Task { await route(site, "default") } } } // i18n-ignore: id
            .contextMenu { Button(tr("Back to the default exit"), systemImage: "arrow.uturn.backward") { Task { await route(site, "default") } } } // i18n-ignore: id
        } else {
            Text(site)
        }
    }

    private func load() async {
        guard let api = store.api else { return }
        error = nil
        do {
            let r = try await api.browserRoutes()
            routes = r
            let mine = r.exits.filter { $0 != "default" } // i18n-ignore: id
            if !mine.contains(newExit) { newExit = mine.contains("careful") ? "careful" : mine.first ?? "" } // i18n-ignore: id
        } catch {
            self.error = error.localizedDescription
        }
    }

    @discardableResult private func route(_ site: String, _ exit: String) async -> Bool {
        guard let api = store.api else { return false }
        busy = site
        defer { busy = "" }
        do {
            routes = try await api.browserRoute(site, exit)
            store.show(exit == "default" ? tr("{site} uses the default exit again", ["site": site]) : tr("{site} goes out through {exit}", ["site": site, "exit": BrowserSites.exitName(exit, short: true)]), undo: nil, reopen: nil)
            return true
        } catch {
            store.show(error.localizedDescription, undo: nil, reopen: nil, icon: "exclamationmark.triangle")
            return false
        }
    }

    private func addRoute() async {
        let site = BrowserSites.site(newSite)
        guard !site.isEmpty else { store.show(tr("Type a site such as example.com"), undo: nil, reopen: nil, icon: "exclamationmark.triangle"); return }
        if await route(site, newExit) { newSite = "" }
    }
}

/// Find a site: the search field once the list is long (the web shows it from 13 sites on).
private struct SiteSearch: ViewModifier {
    let on: Bool
    @Binding var query: String
    let prompt: String
    @ViewBuilder func body(content: Content) -> some View {
        if on { content.searchable(text: $query, prompt: prompt) } else { content }
    }
}
