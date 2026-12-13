import SwiftUI

/// Settings › Passwords and keys, the blocks the web shows above the connected password managers (web/PasswordVaults.tsx):
/// Your vaults (each vault, New vault, Import), Your devices (the phone and the computers that hold the vaults' keys) and
/// Copy a connected vault in. The vaults themselves open with this phone's sealed copy (PwSession, PasswordVaults.swift);
/// the list of devices, the new vault, the import and the copy go through the web's own calls (server/routes/passwords.ts,
/// allowed for the phone in server/mobile.ts).

/// GET /api/passwords: the person's vaults as the web lists them (no secrets), the import formats, the devices and the
/// connected password managers. `available` false: not a server.
struct PwOverview: Decodable {
    struct Vault: Decodable, Identifiable { var slug: String; var name: String; var level: String; var from: PwSyncFrom?; var id: String { slug } }
    struct Format: Decodable, Identifiable { var id: String; var label: String; var how: String }
    struct Computer: Decodable, Identifiable {
        var publicKey: String
        var host: String
        var online: Bool
        var linked: Bool
        var toShare: Int
        var platform: String?
        var id: String { publicKey }
    }
    struct ToSetUp: Decodable, Identifiable { var mac: String; var name: String; var platform: String?; var id: String { mac } }
    struct Connected: Decodable, Identifiable { var slug: String; var name: String; var manager: String; var tier: String; var items: Int?; var id: String { slug } }
    var available: Bool
    var vaults: [Vault]?
    var formats: [Format]?
    var phone: Bool?
    var computers: [Computer]?
    var toSetUp: [ToSetUp]?
    var anyComputer: Bool?
    var connected: [Connected]?
}

/// What an export file holds before it goes in (POST /api/passwords/preview).
struct PwImportPreview: Decodable { var format: String; var label: String; var logins: Int; var cards: Int; var notes: Int; var skipped: Int; var warnings: [String] }
struct PwImportResult: Decodable { var added: Int; var updated: Int; var failed: Int; var skipped: Int }
struct PwCopyResult: Decodable { var added: Int; var updated: Int; var failed: Int }

extension API {
    func passwordsOverview() async throws -> PwOverview { try JSONDecoder().decode(PwOverview.self, from: await send("/api/passwords", timeout: 20)) }
    /// A new vault (`level`: free, approval or never; the last two need a device that holds the key: this phone does).
    func newVault(name: String, level: String) async throws { _ = try await send("/api/passwords/vault", method: "POST", body: ["name": name, "level": level], timeout: 20) }
    /// `data`: the export file in base64, as the web sends it.
    func passwordPreview(fileName: String, data: String) async throws -> PwImportPreview {
        try JSONDecoder().decode(PwImportPreview.self, from: await send("/api/passwords/preview", method: "POST", body: ["fileName": fileName, "data": data], timeout: 60))
    }
    func passwordImport(slug: String, fileName: String, data: String) async throws -> PwImportResult {
        try JSONDecoder().decode(PwImportResult.self, from: await send("/api/passwords/import", method: "POST", body: ["slug": slug, "fileName": fileName, "data": data], timeout: 120))
    }
    func passwordCopy(from: String, to: String, sync: Bool) async throws -> PwCopyResult {
        try JSONDecoder().decode(PwCopyResult.self, from: await send("/api/passwords/copy", method: "POST", body: ["from": from, "to": to, "sync": sync], timeout: 120))
    }
    func passwordStopSync(_ slug: String) async throws { _ = try await send("/api/passwords/stop-sync", method: "POST", body: ["slug": slug], timeout: 20) }
}

/// Your vaults: each of the person's vaults (opens with this phone's copy of its key), Open with Face ID or Lock, New
/// vault and Import.
struct OwnVaultsSection: View {
    @EnvironmentObject var store: Store
    @ObservedObject var s: PwSession
    let overview: PwOverview?
    let reload: () async -> Void
    @State private var making = false
    private typealias P = SettingsTree.Passwords

    var body: some View {
        Section {
            if let page = s.page {
                if page.vaults.isEmpty { Text(tr("No vault yet")).foregroundStyle(.secondary) }
                ForEach(page.vaults) { v in
                    NavigationLink { PwVaultView(s: s, slug: v.slug) } label: {
                        HStack {
                            Image(systemName: PwLevel.icon(v.level)).frame(width: 24).foregroundStyle(v.level == "free" ? Color.secondary : Color.green)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(v.name).font(.subheadline.weight(.medium))
                                Text("\(PwLevel.name(v.level)) · " + tr("{n} items", ["n": v.items.filter { !$0.archived }.count]) + (v.from?.sync == true ? " · " + tr("synced") : "")).font(.caption).foregroundStyle(.secondary) // i18n-ignore
                            }
                        }
                    }
                }
                if !page.vaults.isEmpty {
                    if s.unlocked {
                        Button(tr("Lock")) { s.lock() }
                    } else {
                        Button { Task { await s.unlock() } } label: { Label(tr("Open with {biometry}", ["biometry": Biometry.name]), systemImage: "faceid") }
                    }
                }
            } else if let e = s.error {
                Text(e).foregroundStyle(.red).font(.subheadline)
            } else {
                ProgressView()
            }
            Button { making = true } label: { Label(tr(P.newVault), systemImage: "plus") }
            if let vaults = s.page?.vaults, !vaults.isEmpty {
                NavigationLink { PwImportView(vaults: vaults, formats: overview?.formats ?? [], reload: reload) } label: { Label(tr(P.importItems), systemImage: "square.and.arrow.down") }
            }
        } header: { Text(tr(P.vaults)) } footer: {
            Text(s.unlocked ? tr("Open until you leave this page.") : tr("To fill passwords in Safari and other apps: iOS Settings › General › AutoFill & Passwords › turn on Taskdesk."))
        }
        .sheet(isPresented: $making) { NewVaultSheet(done: { Task { await reload() } }).environmentObject(store) }
    }
}

/// New vault: a name and how much agents may use it (the web's NewVault). This phone holds the key, so every level works.
struct NewVaultSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let done: () -> Void
    @State private var name = ""
    @State private var level = "approval"
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(tr("Vault name, e.g. Work"), text: $name)
                }
                Section {
                    Picker(tr("Level"), selection: $level) {
                        ForEach(PwLevel.all, id: \.self) { l in Label(PwLevel.name(l), systemImage: PwLevel.icon(l)).tag(l) }
                    }
                } footer: { Text(PwLevel.detail(level)) }
                if let error { Section { Text(error).foregroundStyle(.red).font(.subheadline) } }
            }
            .navigationTitle(tr(SettingsTree.Passwords.newVault))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Make vault")) { Task { await make() } }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func make() async {
        guard let api = store.api else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.newVault(name: name.trimmingCharacters(in: .whitespaces), level: level)
            done()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

/// Import: an export file of another password manager (1Password, Bitwarden, Chrome, Apple, …) into one of the vaults.
/// The server reads the file (POST /api/passwords/preview), says what it holds, and imports it after the person's OK.
struct PwImportView: View {
    @EnvironmentObject var store: Store
    let vaults: [PwVault]
    let formats: [PwOverview.Format]
    let reload: () async -> Void
    @State private var picking = false
    @State private var file: (name: String, data: String)?
    @State private var preview: PwImportPreview?
    @State private var into = ""
    @State private var busy = false
    @State private var error: String?
    @State private var result: String?

    var body: some View {
        List {
            if let result { Section { Label(result, systemImage: "checkmark.circle.fill").foregroundStyle(.green).font(.subheadline) } }
            if let error { Section { Text(error).foregroundStyle(.red).font(.subheadline) } }
            Section {
                Button { picking = true } label: {
                    if busy && preview == nil { ProgressView() } else { Label(file == nil ? tr("Pick the export file") : file!.name, systemImage: "doc") }
                }
                .disabled(busy)
            } footer: { Text(tr("Export your passwords from the other app as a file, then pick it here. It goes to your server only and is deleted after the import.")) }
            if let p = preview {
                Section {
                    LabeledContent(tr("Format"), value: p.label)
                    LabeledContent(tr("Logins"), value: "\(p.logins)") // i18n-ignore
                    if p.cards > 0 { LabeledContent(tr("Cards"), value: "\(p.cards)") } // i18n-ignore
                    if p.notes > 0 { LabeledContent(tr("Notes"), value: "\(p.notes)") } // i18n-ignore
                    if p.skipped > 0 { LabeledContent(tr("Skipped"), value: "\(p.skipped)") } // i18n-ignore
                    ForEach(p.warnings, id: \.self) { w in Text(w).font(.caption).foregroundStyle(.orange) }
                    Picker(tr("Into"), selection: $into) {
                        ForEach(vaults) { v in Text(v.name).tag(v.slug) }
                    }
                    Button { Task { await run() } } label: {
                        if busy { ProgressView() } else { Text(tr("Import")) }
                    }
                    .disabled(busy || into.isEmpty)
                }
            }
            if !formats.isEmpty {
                Section(tr("Where each app exports")) {
                    ForEach(formats) { f in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(f.label).font(.subheadline.weight(.medium))
                            Text(f.how).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle(tr(SettingsTree.Passwords.importItems))
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { if into.isEmpty { into = vaults.first?.slug ?? "" } }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item], allowsMultipleSelection: false) { r in
            if case let .success(urls) = r, let url = urls.first { Task { await read(url) } }
        }
    }

    private func read(_ url: URL) async {
        guard let api = store.api else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        error = nil
        result = nil
        preview = nil
        busy = true
        defer { busy = false }
        do {
            let data = try Data(contentsOf: url).base64EncodedString()
            file = (url.lastPathComponent, data)
            preview = try await api.passwordPreview(fileName: url.lastPathComponent, data: data)
        } catch {
            file = nil
            self.error = error.localizedDescription
        }
    }

    private func run() async {
        guard let api = store.api, let f = file else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.passwordImport(slug: into, fileName: f.name, data: f.data)
            result = tr("Imported: {added} new, {updated} updated.", ["added": r.added, "updated": r.updated]) + (r.failed > 0 ? " " + tr("{n} could not be read.", ["n": r.failed]) : "")
            file = nil
            preview = nil
            await reload()
        } catch { self.error = error.localizedDescription }
    }
}

/// Your devices: the devices that hold the vaults' keys (the web's Your devices). Setting a computer up, giving the
/// phone its vaults and removing one happen in Taskdesk on that computer.
struct PwDevicesSection: View {
    let overview: PwOverview
    private typealias P = SettingsTree.Passwords

    var body: some View {
        Section {
            LabeledContent(tr(P.phone), value: overview.phone == true ? tr("Ready") : tr("Not set up"))
            let computers = overview.computers ?? []
            let toSetUp = overview.toSetUp ?? []
            ForEach(computers) { c in
                VStack(alignment: .leading, spacing: 2) {
                    Text(c.host).font(.subheadline.weight(.medium))
                    Text([c.online ? tr("Online") : tr("Offline"), c.linked ? tr("Linked with your phone") : tr("Not linked with your phone"), c.toShare > 0 ? tr("{n} vaults only there", ["n": c.toShare]) : ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) // i18n-ignore
                }
            }
            ForEach(toSetUp) { t in
                LabeledContent(t.name, value: tr("Set it up in Taskdesk on this computer"))
            }
            if computers.isEmpty && toSetUp.isEmpty {
                LabeledContent(tr(P.computers), value: overview.anyComputer == true ? tr("Open Taskdesk on your computer to set it up") : tr("Connect a computer first"))
            }
        } header: { Text(tr(P.devices)) } footer: {
            Text(tr("Each device keeps its own key for the vaults that ask you, and works on its own. Set up as many computers as you like; link your phone with each and they show the same vaults. A request goes to all of them, and any one decides."))
        }
    }
}

/// Copy a connected vault in: every login of a connected vault that fills at once into one of the person's vaults, kept
/// in sync every 6 hours (the web's CopyConnected).
struct PwCopyInSection: View {
    @EnvironmentObject var store: Store
    let overview: PwOverview
    let reload: () async -> Void
    @State private var from = ""
    @State private var to = ""
    @State private var sync = true
    @State private var busy = false
    @State private var note: (ok: Bool, text: String)?

    var body: some View {
        let free = (overview.connected ?? []).filter { $0.tier == "free" }
        let vaults = overview.vaults ?? []
        let syncing = vaults.filter { $0.from?.sync == true }
        Section {
            if let note { Label(note.text, systemImage: note.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill").foregroundStyle(note.ok ? Color.green : Color.red).font(.subheadline) }
            if free.isEmpty || vaults.isEmpty {
                Text(free.isEmpty ? tr("No connected vault that fills at once.") : tr("No vault yet")).foregroundStyle(.secondary)
            } else {
                Picker(tr("From"), selection: $from) { ForEach(free) { c in Text("\(c.name) (\(c.manager))").tag(c.slug) } } // i18n-ignore
                Picker(tr("Into"), selection: $to) { ForEach(vaults) { v in Text(v.name).tag(v.slug) } }
                Toggle(tr("Keep in sync"), isOn: $sync).tint(Palette.live)
                Button { Task { await copy() } } label: { if busy { ProgressView() } else { Text(tr("Copy")) } }
                    .disabled(busy || from.isEmpty || to.isEmpty)
            }
            ForEach(syncing) { v in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(v.name) ← \(free.first { $0.slug == v.from?.vault }?.name ?? v.from?.vault ?? "")").font(.subheadline) // i18n-ignore
                        if let e = v.from?.error { Text(e).font(.caption).foregroundStyle(.red) } else if let at = v.from?.at {
                            Text(tr("last copied {when}", ["when": Date(timeIntervalSince1970: at / 1000).formatted(Date.FormatStyle(date: .abbreviated, time: .shortened).locale(L10n.shared.locale))])).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Button(tr("Stop syncing")) { Task { await stop(v.slug) } }.font(.caption.weight(.semibold)).buttonStyle(.borderless)
                }
            }
        } header: { Text(tr(SettingsTree.Passwords.copyIn)) } footer: {
            Text(tr("Reads every login of a connected vault that fills at once and stores it in one of your vaults. Kept in sync: copied again every 6 hours. Vaults that ask you each time cannot be read by the server: export them from the app and import the file."))
        }
        .onAppear {
            if from.isEmpty { from = free.first?.slug ?? "" }
            if to.isEmpty { to = vaults.first?.slug ?? "" }
        }
    }

    private func copy() async {
        guard let api = store.api else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.passwordCopy(from: from, to: to, sync: sync)
            note = (true, r.failed > 0 ? tr("Copied: {added} new, {updated} updated, {failed} could not be read.", ["added": r.added, "updated": r.updated, "failed": r.failed]) : tr("Copied: {added} new, {updated} updated.", ["added": r.added, "updated": r.updated]))
            await reload()
        } catch { note = (false, error.localizedDescription) }
    }

    private func stop(_ slug: String) async {
        guard let api = store.api else { return }
        do {
            try await api.passwordStopSync(slug)
            await reload()
        } catch { note = (false, error.localizedDescription) }
    }
}
