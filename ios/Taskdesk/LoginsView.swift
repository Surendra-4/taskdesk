import AuthenticationServices
import SwiftUI

/// Connectors (multiplayer; server/logins.ts): everything your agents use on the server, grouped by how it signs in,
/// so whatever broke can be fixed from the phone. Every row has the same menu (⋯) with what fits it: "Sign in again"
/// opens the provider's page in an in-app browser (ASWebAuthenticationSession; the server finishes the sign-in and
/// sends the browser to taskdesk://logins, which closes it); "Replace key" sends a new value straight into the key
/// store on the server. Values never show here. "Connectors that ask you" (the level "Asks you", from GET /api/vault) has
/// its own section here, also on a computer for one person; their approvals are on Settings › Passwords and keys (VaultView).
struct LoginsView: View {
    @EnvironmentObject var store: Store
    @Environment(\.webAuthenticationSession) private var webAuth
    @State private var page: LoginsPage?
    @State private var error: String?
    @State private var note: (ok: Bool, text: String)?
    @State private var busy: String?
    @State private var replacing: LoginSecret?
    @State private var value = ""
    /// The connectors at "Asks you" (GET /api/vault); nil: not loaded or the server has none to tell.
    @State private var vault: VaultPage?
    @State private var confirmRemove: VaultAccount?
    /// A Microsoft account's sign-in with a code (POST /api/logins/device): whose, its id, and the code once it is there.
    @State private var codeSignIn: (name: String, id: String, state: CodeSignIn?)?
    @State private var codePoll: Task<Void, Never>?
    @State private var codeCopied = false

    private typealias C = SettingsTree.Connectors
    /// Keys and tokens (pushed from Connected): every stored key with Replace key.
    @State private var keysOpen = false

    var body: some View {
        // The spec's blocks (SettingsTree.Connectors, web/settings.cases.json): Needs you, Connected (with Keys and
        // tokens), Connect a service, then the phone's own: the requests of connectors at "Asks you", the accesses now
        // and earlier (ConnectorGrantSections in VaultView.swift).
        List {
            if let note {
                Section { Label(note.text, systemImage: note.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill").foregroundStyle(note.ok ? Color.green : Color.red).font(.subheadline) }
            }
            if let error {
                Section { Text(error).foregroundStyle(.red).font(.subheadline) }
            }
            if let s = codeSignIn { codeSection(s.name, s.state) }
            if let page, !page.available {
                Section { Text(tr("Connectors are per person on a shared server. This Taskdesk uses the computer's own sign-ins.")).foregroundStyle(.secondary) }
            } else if let page {
                if !page.broken.isEmpty { needsYouSection(page) }
                connectedSection(page)
                if let catalog = page.catalog, !catalog.isEmpty { connectSection(catalog) }
            } else {
                Section { ProgressView() }
            }
            if let vault { ConnectorGrantSections(page: vault, reload: { await load() }) { asksSection(vault) } }
        }
        .navigationTitle(tr(SettingsTree.entry("connectors").key))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        // The code's poll stops while the page is away (Keys pushed on top, or closed) and goes on when it shows again.
        .onDisappear { codePoll?.cancel() }
        .onAppear {
            if let s = codeSignIn, let api = store.api, codePoll?.isCancelled ?? true {
                codePoll = Task { await pollCode(api, s.name, s.id) }
            }
        }
        .sheet(item: $replacing) { s in replaceSheet(s) }
        .navigationDestination(isPresented: $keysOpen) { keysPage }
        .confirmationDialog(tr("Remove {name}?", ["name": confirmRemove?.email ?? ""]), isPresented: Binding(get: { confirmRemove != nil }, set: { if !$0 { confirmRemove = nil } }), titleVisibility: .visible) {
            Button(tr("Remove"), role: .destructive) { if let a = confirmRemove { Task { await remove(a) } } }
        } message: { Text(tr("The sign-in is deleted from this phone and agents can no longer ask for it. To revoke it at the provider too, remove Taskdesk in the account's app permissions.")) }
    }

    /// Connected: every connector that works now, by name, each row saying how it gets in, and Keys and tokens.
    @ViewBuilder private func connectedSection(_ page: LoginsPage?) -> some View {
        let broken = Set((page?.broken ?? []).map(\.id))
        let rows = (page?.connectors ?? []).filter { !broken.contains("connector:\($0.name)") }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        Section {
            if let page {
                ForEach(rows) { c in connectorRow(c, page) }
            }
            if rows.isEmpty { Text(tr("None yet")).foregroundStyle(.secondary) }
            if let page, !page.secrets.isEmpty {
                Button { keysOpen = true } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(tr(C.keysAndTokens)).foregroundStyle(Palette.ink)
                            Text(tr("Every key, with its level and what uses it")).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                }
            }
        } header: { Text(tr(C.connected)) } footer: {
            Text(tr("Connectors give your agents access to services: mail, payments, code, files. Each row says how it signs in."))
        }
    }

    /// Connectors that ask you: the connectors at the level "Asks you"; every task needs the person's approval first
    /// (the blocks around it). A Google or Microsoft account an older version kept on this phone still works until
    /// PHONE_ACCOUNTS_UNTIL in server/vault.ts (2027-06-30); its row says to sign it in again on the server.
    @ViewBuilder private func asksSection(_ v: VaultPage) -> some View {
        if !v.accounts.isEmpty { Section {
            ForEach(v.accounts) { a in
                HStack {
                    let ok = a.isServerConnector || (VaultKeychain.has(a) && a.connector != nil)
                    Image(systemName: ok ? "lock.fill" : "lock.slash").foregroundStyle(ok ? Color.green : Color.red)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.connector ?? a.email).font(.subheadline.weight(.medium))
                        Text(accountLine(a)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                .swipeActions { if !a.isServerConnector { Button(tr("Remove"), role: .destructive) { confirmRemove = a } } }
            }
        } header: { Text(tr(C.asksYou)) } footer: {
            Text(tr("A lock: every task needs your approval first ({biometry}), on this page. Their sign-in stays on the server.", ["biometry": Biometry.name]))
        } }
    }

    /// Keys and tokens: every key the person stored (connectors' and the ones agents use in scripts), names only; a new
    /// value goes straight into the key store on the server.
    private var keysPage: some View {
        List {
            if let page {
                Section {
                    ForEach(page.secrets) { s in secretRow(s, page) }
                } footer: {
                    Text(tr("Keys your agents use in connectors, scripts and deploys. Only names show; a new value goes straight into your key store on the server."))
                }
            }
        }
        .navigationTitle(tr(C.keysAndTokens))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func accountLine(_ a: VaultAccount) -> String {
        // A connector whose key or sign-in stays on the server: only the approval happens on the phone.
        if a.isServerConnector { return tr("Key or sign-in on the server · asks you here") }
        // Its sign-in on this phone works until 2027-06-30 (server/vault.ts PHONE_ACCOUNTS_UNTIL); then only the server's.
        // One without a connector (from before connector names) has no row above to move it from.
        return a.connector == nil ? a.email : "\(a.email) · " + tr("sign in again on the server (Needs you above)")
    }

    private func remove(_ a: VaultAccount) async {
        guard let api = store.api else { return }
        VaultKeychain.delete(a)
        do {
            _ = try await api.send("/api/vault/accounts/remove", method: "POST", body: ["id": a.id], timeout: 20)
        } catch { note = (false, error.localizedDescription) }
        confirmRemove = nil
        await load()
    }

    // MARK: - Sections

    /// A Microsoft account's sign-in: the code from the server (a copy line) and Microsoft's page, until it ends.
    @ViewBuilder private func codeSection(_ name: String, _ s: CodeSignIn?) -> some View {
        Section {
            if let s, let code = s.code {
                Text(tr("Enter this code at Microsoft:")).font(.footnote).foregroundStyle(.secondary)
                HStack(spacing: 10) {
                    Text(code).font(.body.monospaced().weight(.semibold)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        UIPasteboard.general.string = code
                        codeCopied = true
                    } label: { Label(codeCopied ? tr("Copied") : tr("Copy"), systemImage: codeCopied ? "checkmark" : "doc.on.doc") }
                        .buttonStyle(.borderless)
                }
                if let u = URL(string: s.url), u.scheme == "https" {
                    Button(tr("Open Microsoft")) { UIApplication.shared.open(u) }.buttonStyle(InkButtonStyle(small: true))
                }
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text(tr("Waiting for Microsoft…")).font(.footnote).foregroundStyle(.secondary) }
            } else {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text(tr("Getting a code from Microsoft…")).font(.footnote).foregroundStyle(.secondary) }
            }
        } header: { Text(name) }
    }

    /// Needs you: what does not work now, each with the one button that fixes it (the badge on Settings counts these).
    @ViewBuilder private func needsYouSection(_ page: LoginsPage) -> some View {
        Section {
            ForEach(page.broken, id: \.id) { b in
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(b.name).font(.subheadline.weight(.semibold))
                        Text(b.reason).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    fixButton(b, page)
                }
            }
        } header: { Text(tr(C.needsYou)) }
    }

    /// Connect a service (the same words as the web's Connectors page): a Taskdesk task connects it with you and opens.
    @ViewBuilder private func connectSection(_ catalog: [LoginCatalogItem]) -> some View {
        Section {
            ForEach(catalog) { e in
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(e.title).font(.subheadline.weight(.medium))
                        Text(tr(e.about)).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if e.connected != nil {
                        Text(tr("Connected")).font(.caption).foregroundStyle(.green)
                    } else if busy == "connect:\(e.id)" {
                        ProgressView()
                    } else {
                        Button(tr("Connect")) { Task { await connect(e) } }
                            .buttonStyle(InkButtonStyle(small: true))
                            .disabled(busy != nil)
                    }
                }
            }
        } header: { Text(tr(C.connectService)) } footer: {
            Text(tr("A Taskdesk task connects it with you and opens right away. Every other service: Settings › Connectors on the web or in the desktop app."))
        }
    }

    /// The one button that fixes a broken item, right in "Needs you".
    @ViewBuilder private func fixButton(_ b: LoginBroken, _ page: LoginsPage) -> some View {
        if busy == b.id || busy == b.name {
            ProgressView()
        } else if b.kind == "secret", let s = page.secrets.first(where: { "secret:\($0.id)" == b.id }) {
            Button(tr("Replace")) { value = ""; replacing = s }.buttonStyle(InkButtonStyle(small: true))
        } else if let c = page.connectors.first(where: { "connector:\($0.name)" == b.id }) {
            if c.codeLogin == true {
                Button(tr("Sign in again on the server")) { Task { await codeLogin(c.name) } }.buttonStyle(InkButtonStyle(small: true)).disabled(codeSignIn != nil)
            } else if c.canLogin {
                Button(tr("Sign in again")) { Task { await loginAgain(c.name) } }.buttonStyle(InkButtonStyle(small: true))
            } else if let k = keysOf(c, page).first(where: { stored($0, page) == nil }) {
                Button(tr("Add key")) { value = ""; replacing = missingSecret(k) }.buttonStyle(InkButtonStyle(small: true))
            } else if let s = keysOf(c, page).compactMap({ stored($0, page) }).first {
                Button(tr("Replace")) { value = ""; replacing = s }.buttonStyle(InkButtonStyle(small: true))
            }
        }
    }

    @ViewBuilder private func connectorRow(_ c: LoginConnector, _ page: LoginsPage) -> some View {
        let bad = !c.ok || page.broken.contains { $0.id == "connector:\(c.name)" } || keysOf(c, page).contains { stored($0, page)?.check?.ok == false }
        HStack(spacing: 10) {
            Dot(tone: bad ? .bad : .ok)
            VStack(alignment: .leading, spacing: 2) {
                Text(c.name).font(.subheadline.weight(.medium))
                Text(sub(c, page)).font(.caption).foregroundStyle(bad ? Color.red : Color.secondary).lineLimit(2)
            }
            Spacer()
            if busy == c.name {
                ProgressView()
            } else if c.codeLogin == true {
                Button(tr("Sign in again on the server")) { Task { await codeLogin(c.name) } }
                    .font(.caption.weight(.semibold)).buttonStyle(.borderless).tint(bad ? .accentColor : .secondary).disabled(codeSignIn != nil)
            } else if c.canLogin || (c.how == "key" && !keysOf(c, page).isEmpty) {
                let keys = c.how == "key" ? keysOf(c, page) : []
                // One action: the button itself, no menu with one row. "Sign in again" on a broken connector signs in
                // on the first tap; its other actions (keys) are a long press away.
                if keys.isEmpty {
                    Button(tr("Sign in again")) { Task { await loginAgain(c.name) } }
                        .font(.caption.weight(.semibold)).buttonStyle(.borderless).tint(bad ? .accentColor : .secondary)
                } else if !c.canLogin && keys.count == 1 {
                    Button(tr("Replace key")) { value = ""; replacing = stored(keys[0], page) ?? missingSecret(keys[0]) }
                        .font(.caption.weight(.semibold)).buttonStyle(.borderless).tint(bad ? .accentColor : .secondary)
                } else if bad && c.canLogin {
                    Menu { keyButtons(keys, page) } label: { Text(tr("Sign in again")).font(.caption.weight(.semibold)) } primaryAction: {
                        Task { await loginAgain(c.name) }
                    }
                    .buttonStyle(.borderless).tint(.accentColor)
                } else {
                    Menu {
                        if c.canLogin { Button(tr("Sign in again"), systemImage: "person.badge.key") { Task { await loginAgain(c.name) } } }
                        keyButtons(keys, page)
                    } label: { Image(systemName: "ellipsis.circle").font(.title3) }
                    .buttonStyle(.borderless).tint(.secondary)
                }
            }
        }
    }

    @ViewBuilder private func keyButtons(_ keys: [String], _ page: LoginsPage) -> some View {
        ForEach(keys, id: \.self) { k in
            Button(keys.count > 1 ? tr("Replace {name}", ["name": keyName(k)]) : tr("Replace key"), systemImage: "key") {
                value = ""
                replacing = stored(k, page) ?? missingSecret(k)
            }
        }
    }

    @ViewBuilder private func secretRow(_ s: LoginSecret, _ page: LoginsPage) -> some View {
        let bad = page.broken.contains { $0.id == "secret:\(s.id)" }
        let gateway = s.service == "taskdesk" && s.name == "TASKDESK_KIT_GATEWAY_TOKEN"
        HStack(spacing: 10) {
            Dot(tone: bad ? .bad : s.check?.ok == true ? .ok : .muted)
            VStack(alignment: .leading, spacing: 2) {
                Text(s.label).font(.footnote.monospaced())
                Text(gateway ? tr("Taskdesk's own key to your connectors") : sub(s)).font(.caption).foregroundStyle(bad ? Color.red : Color.secondary).lineLimit(2)
            }
            Spacer()
            if busy == s.id {
                ProgressView()
            } else if !gateway {
                // One action: the button itself, not a menu with one row.
                Button(tr("Replace key")) { value = ""; replacing = s }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.borderless)
            }
        }
    }

    private func replaceSheet(_ s: LoginSecret) -> some View {
        NavigationStack {
            Form {
                Section {
                    SecureField(tr("New value"), text: $value).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Text(s.label) } footer: {
                    Text(tr("Paste the new key from the service. It is stored on the server and checked; it never shows again. Agents use it from their next step."))
                }
            }
            .navigationTitle(s.updatedAt == nil && s.check == nil ? tr("Add key") : tr("Replace key"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { replacing = nil } }
                ToolbarItem(placement: .confirmationAction) { Button(tr("Save")) { Task { await replace(s) } }.disabled(value.isEmpty) }
            }
        }
        .presentationDetents([.medium])
    }

    // MARK: - Data

    /// The keys a connector uses (secret ids).
    private func keysOf(_ c: LoginConnector, _ page: LoginsPage) -> [String] { c.keys ?? [] }
    private func stored(_ id: String, _ page: LoginsPage) -> LoginSecret? { page.secrets.first { $0.id == id } }
    private func keyName(_ id: String) -> String { id.hasPrefix("taskdesk/") ? String(id.dropFirst("taskdesk/".count)) : id }
    /// A key the connector needs that is not stored yet: "Add key" stores it under that name.
    private func missingSecret(_ id: String) -> LoginSecret {
        let parts = id.split(separator: "/", maxSplits: 1).map(String.init)
        return LoginSecret(service: parts.count == 2 ? parts[0] : "taskdesk", name: parts.last ?? id, updatedAt: nil, check: nil)
    }

    // MARK: - Text

    private func sub(_ c: LoginConnector, _ page: LoginsPage) -> String {
        if let b = page.broken.first(where: { $0.id == "connector:\(c.name)" }), c.ok { return b.reason }
        switch c.state {
        case "error": return tr("Sign-in broken: {error}", ["error": c.error.map { $0.replacingOccurrences(of: #"^[^:]*: "#, with: "", options: .regularExpression) } ?? tr("the last renewal failed")])
        case "expired": return tr("Sign-in expired")
        case "needs-login": return tr("Not signed in on the server")
        default: break
        }
        switch c.how {
        case "login": return c.refreshedAt.map { tr("Renews itself · renewed {when}", ["when": ago($0)]) } ?? tr("Logged in · renews itself")
        case "key":
            let keys = keysOf(c, page)
            if keys.isEmpty { return tr("Uses a key") }
            return keys.map { k in
                guard let s = stored(k, page) else { return "\(keyName(k)): " + tr("missing") }
                guard let ch = s.check, let ok = ch.ok else { return keyName(k) }
                return "\(keyName(k)) · " + (ok ? tr("works {when}", ["when": ago(ch.at)]) : tr("failed {when}", ["when": ago(ch.at)]))
            }.joined(separator: ", ")
        case "account": return c.email ?? tr("Account on the server")
        default: return tr("Runs on the server")
        }
    }

    private func sub(_ s: LoginSecret) -> String {
        let stored = s.updatedAt.map { tr("Stored {when}", ["when": ago($0)]) } ?? tr("Stored")
        guard let c = s.check else { return stored }
        let r = c.ok == true ? tr("works") : c.ok == false ? tr("failed") + (c.detail.map { " (\($0))" } ?? "") : tr("not checked")
        return "\(stored) · " + tr("checked {when}: {result}", ["when": ago(c.at), "result": r])
    }

    private func ago(_ iso: String) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return "" }
        let rf = RelativeDateTimeFormatter()
        rf.locale = L10n.shared.locale
        return rf.localizedString(for: d, relativeTo: Date())
    }

    // MARK: - Actions

    private func load() async {
        guard let api = store.api else { return }
        do {
            let p = try await api.logins()
            page = p
            store.brokenLogins = p.broken.count
            error = nil
        } catch { self.error = error.localizedDescription }
        // Connectors that ask you: an older server or one without them answers with an error, then the section stays away.
        if let d = try? await api.send("/api/vault", timeout: 20), let v = try? JSONDecoder().decode(VaultPage.self, from: d) { vault = v }
    }

    /// Starts the same task as the web's Connect and opens it (the task list closes Settings, like a tapped notification).
    private func connect(_ e: LoginCatalogItem) async {
        guard let api = store.api else { return }
        busy = "connect:\(e.id)"
        defer { busy = nil }
        do {
            let t = try await api.newTask(prompt: try await api.connectPrompt(e.id), cwd: "~")
            store.add(t)
            Push.shared.openTask = t.id
        } catch {
            note = (false, "\(e.title): \(error.localizedDescription)")
        }
    }

    private func loginAgain(_ name: String) async {
        guard let api = store.api else { return }
        busy = name
        defer { busy = nil }
        do {
            let start = try await api.loginAgain(name)
            guard let url = URL(string: start.url) else { throw APIError.http(0, tr("No sign-in address")) }
            let back = try await webAuth.authenticate(using: url, callbackURLScheme: start.callbackScheme ?? "taskdesk", preferredBrowserSession: .shared)
            let q = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems ?? []
            if q.first(where: { $0.name == "ok" })?.value == "1" {
                note = (true, "\(name): " + tr("signed in again. Your chats use it from their next turn."))
            } else {
                note = (false, "\(name): \(q.first(where: { $0.name == "error" })?.value ?? tr("the sign-in did not finish"))")
            }
        } catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin {
            return
        } catch {
            note = (false, "\(name): \(error.localizedDescription)")
        }
        await load()
    }

    /// A Microsoft account: the server gets a code; it shows above until the sign-in ends (every 2 s), then the list again.
    private func codeLogin(_ name: String) async {
        guard let api = store.api, codeSignIn == nil else { return }
        busy = name
        defer { busy = nil }
        do {
            let id = try await api.loginDevice(name)
            codeCopied = false
            codeSignIn = (name, id, nil)
            codePoll?.cancel()
            codePoll = Task { await pollCode(api, name, id) }
        } catch {
            note = (false, "\(name): \(error.localizedDescription)")
        }
    }

    private func pollCode(_ api: API, _ name: String, _ id: String) async {
        // A failed read is tried again (a moment offline); five in a row (the sign-in is gone) end it.
        var misses = 0
        while !Task.isCancelled {
            let s = try? await api.loginDeviceState(id)
            if Task.isCancelled { return }
            misses = s == nil ? misses + 1 : 0
            if let s, !s.done {
                codeSignIn = (name, id, s)
            } else if s != nil || misses >= 5 {
                codeSignIn = nil
                if s?.ok == true {
                    note = (true, "\(name): " + tr("signed in again. Your chats use it from their next turn."))
                } else {
                    note = (false, "\(name): \(s?.error ?? tr("the sign-in did not finish"))")
                }
                await load()
                return
            }
            try? await Task.sleep(nanoseconds: 2_000_000_000)
        }
    }

    private func replace(_ s: LoginSecret) async {
        guard let api = store.api, !value.isEmpty else { return }
        let v = value
        replacing = nil
        value = ""
        busy = s.id
        defer { busy = nil }
        do {
            let (r, p) = try await api.replaceSecret(service: s.service, name: s.name, value: v)
            page = p
            store.brokenLogins = p.broken.count
            note = (r?.ok != false, r?.ok == true ? tr("{name} replaced and checked: works.", ["name": s.label]) : r?.ok == false ? tr("{name} replaced, but the check failed: {error}", ["name": s.label, "error": r?.detail ?? ""]) : tr("{name} replaced.", ["name": s.label]))
        } catch { note = (false, "\(s.label): \(error.localizedDescription)") }
    }
}
