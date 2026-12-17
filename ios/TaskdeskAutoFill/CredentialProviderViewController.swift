import AuthenticationServices
import LocalAuthentication
import SwiftUI

/// Taskdesk as an iOS password manager (AutoFill credential provider, docs/passwords.md "On the phone"). It reads the
/// vaults the app last saw (PwShared: sealed fields only, no network) and opens the one login picked with Face ID:
/// this phone's Secure Enclave key opens the vault's keep copy, its key the username, password or one-time code.
/// Nothing is cached in the clear. It fills passwords, verification codes (iOS 18+, `ProvidesOneTimeCodes`) and text
/// from the AutoFill menu (iOS 18+, `ProvidesTextToInsert`), and from iOS 26.2 saves new logins (SaveView). It is a
/// passkey provider too (`ProvidesPasskeys`, docs/passwords.md "Passkeys"): a site's new passkey is made and sealed
/// here (RegisterView), and a sign-in opens the passkey with Face ID and signs here (Passkeys.swift).
///
/// A fill never closes the sheet on a failure: the list stays with the reason on top (`FillModel.error`), so a
/// cancelled Face ID or a vault that does not open here can be seen and tried again. Face ID starts only once the
/// sheet is on screen (`viewDidAppear`): asked earlier, iOS refuses it and the sheet closed at once.
final class CredentialProviderViewController: ASCredentialProviderViewController {
    private var host: UIHostingController<AnyView>?
    private let model = FillModel()
    private var onScreen = false
    private var queued: (() -> Void)?
    /// The passkey sign-in iOS asks for: the site (checked by iOS against the page), the client data hash to sign
    /// and the passkeys the site allows (empty: any of its own).
    private struct PasskeyAsk { var rpId: String; var clientDataHash: Data; var allowed: [Data] }
    private var passkeyAsk: PasskeyAsk?

    // MARK: Lists

    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        show(.password, sites: serviceIdentifiers.map(\.identifier))
    }

    /// iOS 17+ asks this way when the page could also take a passkey: Taskdesk offers the site's passkeys and its
    /// passwords.
    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier], requestParameters: ASPasskeyCredentialRequestParameters) {
        passkeyAsk = PasskeyAsk(rpId: requestParameters.relyingPartyIdentifier, clientDataHash: requestParameters.clientDataHash, allowed: requestParameters.allowedCredentials)
        show(.passkey, sites: [requestParameters.relyingPartyIdentifier] + serviceIdentifiers.map(\.identifier))
    }

    @available(iOS 18.0, *)
    override func prepareOneTimeCodeCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        show(.code, sites: serviceIdentifiers.map(\.identifier))
    }

    /// Long-press a field › AutoFill › Passwords: pick a login, then its username, password or code to insert.
    @available(iOS 18.0, *)
    override func prepareInterfaceForUserChoosingTextToInsert() {
        show(.text, sites: [])
    }

    override func prepareInterfaceForExtensionConfiguration() {
        show(.configure, sites: [])
    }

    // MARK: A suggestion above the keyboard

    override func provideCredentialWithoutUserInteraction(for credentialRequest: ASCredentialRequest) {
        // Every fill needs Face ID.
        extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userInteractionRequired.rawValue))
    }

    override func prepareInterfaceToProvideCredential(for credentialRequest: ASCredentialRequest) {
        let identity = credentialRequest.credentialIdentity
        var mode = Mode.password
        if #available(iOS 18.0, *), credentialRequest.type == .oneTimeCode { mode = .code }
        else if credentialRequest.type == .passkeyAssertion, let r = credentialRequest as? ASPasskeyCredentialRequest, let pk = r.credentialIdentity as? ASPasskeyCredentialIdentity {
            passkeyAsk = PasskeyAsk(rpId: pk.relyingPartyIdentifier, clientDataHash: r.clientDataHash, allowed: [pk.credentialID])
            mode = .passkey
        } else if credentialRequest.type != .password {
            extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.credentialIdentityNotFound.rawValue))
            return
        }
        show(mode, sites: [identity.serviceIdentifier.identifier])
        let parts = (identity.recordIdentifier ?? "").split(separator: "/").map(String.init)
        guard parts.count == 2 else { return }
        whenOnScreen { [weak self] in Task { @MainActor in await self?.fill(mode, vault: parts[0], item: parts[1]) } }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        onScreen = true
        let q = queued
        queued = nil
        q?()
    }

    private func whenOnScreen(_ f: @escaping () -> Void) {
        if onScreen { f() } else { queued = f }
    }

    // MARK: A new passkey

    // A site asks for a new passkey and the person picked Taskdesk: the sheet shows the site, the account and the
    // vault; Save asks Face ID, makes the key here, seals it to the vault and answers iOS. The sealed item waits on
    // the phone (PwShared.pending) until it reaches the server, and signs in at once from the phone's copy.
    override func prepareInterface(forPasskeyRegistration registrationRequest: ASCredentialRequest) {
        guard let r = registrationRequest as? ASPasskeyCredentialRequest, let id = r.credentialIdentity as? ASPasskeyCredentialIdentity else { return cancel() }
        guard r.supportedAlgorithms.isEmpty || r.supportedAlgorithms.contains(.ES256) else {
            extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.failed.rawValue, userInfo: [NSLocalizedDescriptionKey: PwWebAuthn.Failure.unsupported.localizedDescription]))
            return
        }
        let rp = id.relyingPartyIdentifier
        let v = RegisterView(page: PwShared.page(), rpId: rp, user: id.userName, save: { [weak self] slug in
            await self?.register(vault: slug, rpId: rp, user: id.userName, userHandle: id.userHandle, clientDataHash: r.clientDataHash)
        }, cancel: { [weak self] in self?.cancel() })
        mount(AnyView(v))
    }

    @MainActor private func register(vault slug: String, rpId: String, user: String, userHandle: Data, clientDataHash: Data) async -> String? {
        guard let page = PwShared.page(), let v = page.vaults.first(where: { $0.slug == slug }) else { return tr("This vault is not on this phone yet. Open Taskdesk once.") }
        let ctx = LAContext()
        do { try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: tr("Save a passkey for {site} to {vault}", ["site": rpId, "vault": v.name])) } catch { return nil }
        do {
            let pk = PwPasskey.make(rpId: rpId, userName: user, userHandle: userHandle)
            let reg = try PwWebAuthn.register(pk)
            let body = try PwPasskeySave.body(person: page.person, vault: v, passkey: pk)
            PwShared.addLocally(body, user: user, passkey: pk)
            PwShared.queue(body)
            extensionContext.completeRegistrationRequest(using: ASPasskeyRegistrationCredential(relyingParty: pk.rpId, clientDataHash: clientDataHash, credentialID: pk.credentialIdData, attestationObject: reg.attestationObject), completionHandler: nil)
            return nil
        } catch { return error.localizedDescription }
    }

    // MARK: Saving (iOS 26.2+)

    // iOS hands over a login typed into Safari or an app. Saving needs the person: the sheet shows the login and the
    // vault, Face ID approves, then the fields are sealed here to the vault's key.
    @available(iOS 26.2, *)
    override func performWithoutUserInteractionIfPossible(savePasswordRequest: ASSavePasswordRequest) {
        // A generated password filled into a form not sent yet: no question now, the save after the form comes next.
        let code: ASExtensionError.Code = savePasswordRequest.event == .generatedPasswordFilled ? .userCanceled : .userInteractionRequired
        extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: code.rawValue))
    }

    @available(iOS 26.2, *)
    override func prepareInterface(for savePasswordRequest: ASSavePasswordRequest) {
        let site = savePasswordRequest.serviceIdentifier.identifier
        let c = savePasswordRequest.credential
        let v = SaveView(page: PwShared.page(), site: site, title: savePasswordRequest.title ?? PwShared.hostOf(site), user: c.user, password: c.password, save: { [weak self] slug, title, user in
            await self?.save(vault: slug, site: site, title: title, user: user, password: c.password)
        }, cancel: { [weak self] in self?.cancel() })
        mount(AnyView(v))
    }

    /// Face ID, then the sealed save: a login already in that vault for the site and username gets the new password.
    @available(iOS 26.2, *)
    @MainActor private func save(vault slug: String, site: String, title: String, user: String, password: String) async -> String? {
        guard let page = PwShared.page(), let v = page.vaults.first(where: { $0.slug == slug }) else { return tr("This vault is not on this phone yet. Open Taskdesk once.") }
        let ctx = LAContext()
        do { try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: tr("Save {name} to {vault}", ["name": title.isEmpty ? user : title, "vault": v.name])) } catch { return nil }
        do {
            var existing: PwItem?
            if v.keep != nil, let blob = PwShared.keyBlob(), let token = try? PwCrypto.openKeep(v, person: page.person, blob: blob, context: ctx),
               let key = try? PwCrypto.key(fromToken: token, person: page.person, vault: v) {
                let open = { (it: PwItem, f: String) in it.fields[f].flatMap { try? PwCrypto.open($0, key: key, person: page.person, vault: v.slug, item: it.id, field: f) } }
                existing = PwSave.existing(v, site: site, user: user) { open($0, "username") }
                if let e = existing, open(e, "password") == password { extensionContext.completeSavePasswordRequest(completionHandler: nil); return nil }
            }
            let body = try PwSave.body(person: page.person, vault: v, title: title, url: PwSave.url(for: site), user: user, password: password, existing: existing)
            PwShared.addLocally(body, user: user)
            PwShared.queue(body)
            extensionContext.completeSavePasswordRequest(completionHandler: nil)
            return nil
        } catch { return error.localizedDescription }
    }

    // MARK: The sheet

    /// The hosting view is pinned to the sheet with constraints: iOS may size the sheet after this call, and a frame
    /// copied from a still empty view left the sheet blank.
    private func mount(_ root: AnyView) {
        let h = UIHostingController(rootView: root)
        host?.willMove(toParent: nil)
        host?.view.removeFromSuperview()
        host?.removeFromParent()
        addChild(h)
        h.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(h.view)
        NSLayoutConstraint.activate([
            h.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            h.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            h.view.topAnchor.constraint(equalTo: view.topAnchor),
            h.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        h.didMove(toParent: self)
        host = h
    }

    private func show(_ mode: Mode, sites: [String]) {
        let v = PickView(model: model, page: PwShared.page(), sites: sites, mode: mode, pick: { [weak self] slug, id in
            Task { @MainActor in await self?.fill(mode, vault: slug, item: id) }
        }, insert: { [weak self] text in
            if #available(iOS 18.0, *) { self?.extensionContext.completeRequest(withTextToInsert: text, completionHandler: nil) }
        }, cancel: { [weak self] in
            if mode == .configure { self?.extensionContext.completeExtensionConfigurationRequest() } else { self?.cancel() }
        })
        mount(AnyView(v))
    }

    private func cancel() {
        extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userCanceled.rawValue))
    }

    // MARK: Filling

    @MainActor private func fill(_ mode: Mode, vault slug: String, item id: String) async {
        guard !model.busy else { return }
        guard let page = PwShared.page(), let blob = PwShared.keyBlob(),
              let v = page.vaults.first(where: { $0.slug == slug }), let it = v.items.first(where: { $0.id == id }) else {
            model.error = tr("This login is not on this phone yet. Open Taskdesk › Settings › Passwords and keys › Your vaults once.")
            return
        }
        model.busy = true
        defer { model.busy = false }
        let ctx = LAContext()
        do {
            try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: it.kind == "passkey" ? tr("Sign in to {site}", ["site": it.hosts.first ?? it.title]) : tr("Fill {name}", ["name": it.title]))
        } catch let e as LAError where [.userCancel, .systemCancel, .appCancel].contains(e.code) {
            return // the list stays; pick again or Cancel
        } catch {
            model.error = error.localizedDescription
            return
        }
        do {
            let token = try PwCrypto.openKeep(v, person: page.person, blob: blob, context: ctx)
            let key = try PwCrypto.key(fromToken: token, person: page.person, vault: v)
            let open = { (f: String) throws -> String? in try it.fields[f].map { try PwCrypto.open($0, key: key, person: page.person, vault: v.slug, item: it.id, field: f) } }
            if it.kind == "passkey" {
                guard let ask = passkeyAsk, let raw = try open("passkey") else { model.error = tr("This site did not ask for a passkey."); return }
                let pk = try PwPasskey.parse(raw)
                let a = try PwWebAuthn.assert(pk, rpId: ask.rpId, clientDataHash: ask.clientDataHash, allowed: ask.allowed)
                extensionContext.completeAssertionRequest(using: ASPasskeyAssertionCredential(userHandle: pk.userHandleData, relyingParty: pk.rpId, signature: a.signature, clientDataHash: ask.clientDataHash, authenticatorData: a.authenticatorData, credentialID: pk.credentialIdData), completionHandler: nil)
                return
            }
            switch mode {
            case .password, .passkey:
                guard let password = try open("password") else { model.error = tr("“{name}” has no password.", ["name": it.title]); return }
                extensionContext.completeRequest(withSelectedCredential: ASPasswordCredential(user: try open("username") ?? "", password: password), completionHandler: nil)
            case .code:
                guard let otp = try open("otp") else { model.error = tr("“{name}” has no one-time code.", ["name": it.title]); return }
                let code = try PwTotp.code(otp)
                if #available(iOS 18.0, *) { extensionContext.completeOneTimeCodeRequest(using: ASOneTimeCodeCredential(code: code), completionHandler: nil) }
            case .text:
                var choices: [FillModel.Choice] = []
                if let u = try open("username"), !u.isEmpty { choices.append(.init(label: tr("Username"), text: u, shown: u)) }
                if let p = try open("password"), !p.isEmpty { choices.append(.init(label: tr("Password"), text: p, shown: String(repeating: "•", count: min(p.count, 12)))) }
                if let o = try open("otp"), let c = try? PwTotp.code(o) { choices.append(.init(label: tr("One-time code"), text: c, shown: c)) }
                if choices.isEmpty { model.error = tr("“{name}” has nothing to insert.", ["name": it.title]) } else { model.error = nil; model.choices = (it.title, choices) }
            case .configure:
                break
            }
        } catch {
            model.error = error.localizedDescription
        }
    }
}

enum Mode { case password, passkey, code, text, configure }

@MainActor final class FillModel: ObservableObject {
    struct Choice: Identifiable { var label: String; var text: String; var shown: String; var id: String { label } }
    @Published var error: String?
    @Published var busy = false
    @Published var choices: (title: String, list: [Choice])?
}

/// The list iOS shows: the logins for the site first, then a search over all of them.
struct PickView: View {
    @ObservedObject var model: FillModel
    let page: PwPage?
    let sites: [String]
    let mode: Mode
    let pick: (String, String) -> Void
    let insert: (String) -> Void
    let cancel: () -> Void
    @State private var query = ""
    /// Usernames the app saw when it last opened the vaults (sealed in the page itself, so not readable here).
    private let users = PwShared.users()

    private struct Row: Identifiable { var vault: PwVault; var item: PwItem; var user: String?; var id: String { "\(vault.slug)/\(item.id)" } }

    private var rows: [Row] {
        (page?.vaults ?? []).flatMap { v in
            v.items.filter { it in
                switch mode {
                case .password: return it.kind == "login" && it.fields["password"] != nil
                case .passkey: return (it.kind == "login" && it.fields["password"] != nil) || (it.kind == "passkey" && sites.first.map { s in it.hosts.contains { $0.lowercased() == s.lowercased() } } == true)
                case .code: return it.kind == "login" && it.fields["otp"] != nil
                case .text: return it.kind == "login"
                default: return true
                }
            }.map { Row(vault: v, item: $0, user: users["\(v.slug)/\($0.id)"].flatMap { $0.isEmpty ? nil : $0 }) }
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if let c = model.choices { choose(c.title, c.list) } else { list }
            }
            .navigationTitle(mode == .code ? tr("Verification code") : "Taskdesk")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(mode == .configure ? tr("Done") : tr("Cancel"), action: cancel) }
                if model.busy { ToolbarItem(placement: .confirmationAction) { ShimmerMark() } }
            }
        }
    }

    private var list: some View {
        List {
            if let e = model.error { Section { Label(e, systemImage: "exclamationmark.triangle").foregroundStyle(.red) } }
            if mode == .configure {
                Section { Text(tr("Taskdesk fills your passwords and verification codes. Open Taskdesk › Settings › Passwords and keys › Your vaults once with Face ID so iOS knows your logins.")) }
            } else if page == nil {
                Section { Text(tr("Open Taskdesk › Settings › Passwords and keys › Your vaults once, then try again.")).foregroundStyle(.secondary) }
            } else if rows.isEmpty {
                Section { Text(mode == .code ? tr("No login in your vaults has a one-time code yet. Add one in Taskdesk › Settings › Passwords and keys › Your vaults.") : tr("No logins on this phone yet. Open Taskdesk › Settings › Passwords and keys › Your vaults once.")).foregroundStyle(.secondary) }
            } else {
                let fit = rows.filter { r in sites.contains { PwShared.fits(r.item.hosts, $0) } }
                if !fit.isEmpty, query.isEmpty {
                    Section(tr("For this site")) { ForEach(fit.sorted(by: inOrder)) { row($0) } }
                }
                let all = rows.filter { query.isEmpty || $0.item.title.localizedCaseInsensitiveContains(query) || ($0.user?.localizedCaseInsensitiveContains(query) ?? false) || $0.item.hosts.contains { $0.localizedCaseInsensitiveContains(query) } }
                Section {
                    ForEach(all.sorted(by: inOrder)) { row($0) }
                } header: { Text(query.isEmpty ? tr("All logins") : tr("Found")) } footer: {
                    if rows.contains(where: { $0.user == nil }) { Text(tr("Open Taskdesk › Settings › Passwords and keys › Your vaults once with Face ID to show every username here.")) }
                }
            }
        }
        .searchable(text: $query)
    }

    private func choose(_ title: String, _ list: [FillModel.Choice]) -> some View {
        List {
            Section(title) {
                ForEach(list) { c in
                    Button { insert(c.text) } label: {
                        LabeledContent(c.label) { Text(c.shown).font(.body.monospaced()) }
                    }
                }
            }
            Section { Button(tr("Back to the list")) { model.choices = nil } }
        }
    }

    private func row(_ r: Row) -> some View {
        Button { pick(r.vault.slug, r.item.id) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(r.item.title).foregroundStyle(.primary)
                if let user = r.user { Text(user).font(.subheadline).foregroundStyle(.primary).lineLimit(1).truncationMode(.middle) }
                Text(place(r)).font(.caption).foregroundStyle(.secondary)
            }
        }
        .disabled(model.busy)
    }

    /// By title, then by username (several accounts of one site).
    private func inOrder(_ a: Row, _ b: Row) -> Bool {
        let t = a.item.title.localizedCaseInsensitiveCompare(b.item.title)
        return t != .orderedSame ? t == .orderedAscending : (a.user ?? "").localizedCaseInsensitiveCompare(b.user ?? "") == .orderedAscending
    }

    /// Site and vault, without the site again when the title already is it.
    private func place(_ r: Row) -> String {
        let host = r.item.hosts.first ?? ""
        let site = host.isEmpty || host.caseInsensitiveCompare(r.item.title) == .orderedSame ? r.vault.name : "\(host) · \(r.vault.name)"
        return r.item.kind == "passkey" ? "Passkey · \(site)" : site // i18n-ignore
    }
}

/// "Save to Taskdesk": the login iOS hands over, its title and username, and the vault. Save asks for Face ID.
struct SaveView: View {
    let page: PwPage?
    let site: String
    @State var title: String
    @State var user: String
    let password: String
    let save: (String, String, String) async -> String?
    let cancel: () -> Void
    @State private var vault = ""
    @State private var show = false
    @State private var busy = false
    @State private var error: String?

    init(page: PwPage?, site: String, title: String, user: String, password: String, save: @escaping (String, String, String) async -> String?, cancel: @escaping () -> Void) {
        self.page = page
        self.site = site
        _title = State(initialValue: title)
        _user = State(initialValue: user)
        self.password = password
        self.save = save
        self.cancel = cancel
        _vault = State(initialValue: page.flatMap { PwSave.suggested($0, site: site)?.slug } ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let page, !page.vaults.isEmpty {
                    Section {
                        LabeledContent(tr("Website"), value: PwShared.hostOf(site))
                        TextField(tr("Title"), text: $title)
                        TextField(tr("Username"), text: $user).textInputAutocapitalization(.never).autocorrectionDisabled()
                        HStack {
                            Text(tr("Password"))
                            Spacer()
                            Text(show ? password : String(repeating: "•", count: min(password.count, 12))).foregroundStyle(.secondary).font(.body.monospaced())
                            Button(show ? tr("Hide") : tr("Show")) { show.toggle() }.buttonStyle(.borderless)
                        }
                    }
                    Section {
                        Picker(tr("Vault"), selection: $vault) { ForEach(page.vaults) { Text($0.name).tag($0.slug) } }
                    } footer: {
                        if page.vaults.first(where: { $0.slug == vault })?.keep == nil { Text(tr("This vault does not open on this phone, so the login is added as a new one.")) }
                        else { Text(tr("Sealed on this phone to the vault's key. A login already there for this site and username gets the new password.")) }
                    }
                    if let error { Section { Text(error).foregroundStyle(.red) } }
                } else {
                    Section { Text(tr("Open Taskdesk › Settings › Passwords and keys › Your vaults once, then save again.")).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle(tr("Save to Taskdesk"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Not now"), action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save")) {
                        busy = true
                        Task { error = await save(vault, title, user); busy = false }
                    }.disabled(vault.isEmpty || page == nil).busy(busy)
                }
            }
        }
    }
}

/// "Save passkey to Taskdesk": the site, the account and the vault (only vaults this phone opens, so the passkey signs
/// in here). Save asks for Face ID, then the key is made and sealed on this phone.
struct RegisterView: View {
    let page: PwPage?
    let rpId: String
    let user: String
    let save: (String) async -> String?
    let cancel: () -> Void
    @State private var vault = ""
    @State private var busy = false
    @State private var error: String?

    init(page: PwPage?, rpId: String, user: String, save: @escaping (String) async -> String?, cancel: @escaping () -> Void) {
        self.page = page
        self.rpId = rpId
        self.user = user
        self.save = save
        self.cancel = cancel
        _vault = State(initialValue: page.flatMap { PwPasskeySave.suggested($0, rpId: rpId)?.slug } ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let page, !PwPasskeySave.vaults(page).isEmpty {
                    Section {
                        LabeledContent(tr("Website"), value: rpId)
                        LabeledContent(tr("Account"), value: user)
                    }
                    Section {
                        Picker(tr("Vault"), selection: $vault) { ForEach(PwPasskeySave.vaults(page)) { Text($0.name).tag($0.slug) } }
                    } footer: { Text(tr("The passkey is made and sealed on this phone to the vault's key. Signing in with it asks for Face ID each time. Agents never use it.")) }
                    if let error { Section { Text(error).foregroundStyle(.red) } }
                } else {
                    Section { Text(tr("Open Taskdesk › Settings › Passwords and keys › Your vaults once with Face ID, then try again.")).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle(tr("Save passkey"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel"), action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save")) {
                        busy = true
                        Task { error = await save(vault); busy = false }
                    }.disabled(vault.isEmpty).busy(busy)
                }
            }
        }
    }
}
