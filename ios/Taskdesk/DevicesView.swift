import CoreImage.CIFilterBuiltins
import SwiftUI

/// Settings › Environments, as the web's Settings › Environments and the spec's blocks (SettingsTree.Places): Map or List with Add
/// environment, in the list the server (one per Taskdesk network) and My devices, then Taskdesk network (Add a phone, Add a
/// computer) and Shared links. My devices shows each machine once: the person's devices on the server's own Taskdesk network (server/mesh.ts, docs/mesh.md; a one-time code to add one,
/// removing one) and the computers and SSH machines that run tasks (an admin adds an SSH machine, removes one and picks the default, as on the
/// web). A computer that is both is one row (DeviceGroups.swift). Android's DevicesScreen is the same page.
/// Like the web's Settings › Taskdesk network: a computer's code is text to paste into the desktop app, a phone's is a
/// QR code the other phone's app scans. Only the person makes a code (the phone is theirs; agents get 403 in mesh.ts).
struct DevicesView: View {
    @EnvironmentObject var store: Store
    @State private var mesh: MeshPage?
    @State private var places: [PlaceItem]?
    @State private var join: (kind: String, code: String, expires: Date?)?
    @State private var removing: MeshDevice?
    @State private var error: String?
    @State private var busy = false
    @State private var copied = false
    @State private var addingPlace = false
    @State private var placeName = ""
    @State private var placeSSH = ""
    @State private var removingPlace: PlaceItem?
    @State private var checking = false
    /// Map (the default) or List, kept like the web's `taskdesk-environments-view`.
    @AppStorage("taskdesk-environments-view") private var viewMode = "map"
    /// Shared links (GET /api/mesh/shares): local ports of the server shared on its network; nil: not loaded.
    @State private var shares: [MeshShareItem]?
    @Environment(\.openURL) private var openURL
    private typealias P = SettingsTree.Places
    private var admin: Bool { !store.multiplayer || store.me?.admin == true }
    private let timer = Timer.publish(every: 4, on: .main, in: .common).autoconnect()

    var body: some View {
        // The code (or an error) shows at the top, while Add a phone / Add a computer sit further down: scroll up to it, or
        // the tap looks like it did nothing.
        ScrollViewReader { proxy in
            List {
                if let error { Section { Text(error).foregroundStyle(.red).font(.subheadline) }.id("top-error") }
                if let join { joinSection(join).id("top-join") }
                Section {
                    Picker(tr("Environments"), selection: $viewMode) {
                        Text(tr("Map")).tag("map")
                        Text(tr("List")).tag("list")
                    }.pickerStyle(.segmented)
                    if admin {
                        Button { placeName = ""; placeSSH = ""; addingPlace = true } label: { Label(tr(P.addEnvironment), systemImage: "plus") }
                    }
                }
                if viewMode == "list" {
                    serverSection
                    devicesSection
                } else {
                    mapSection
                }
                networkSection
                sharesSection
            }
            .onChange(of: join?.code) { _, code in if code != nil { withAnimation { proxy.scrollTo("top-join", anchor: .top) } } }
            .onChange(of: error) { _, e in if e != nil { withAnimation { proxy.scrollTo("top-error", anchor: .top) } } }
        }
        .navigationTitle(tr("Environments"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        // A new device shows up here once it joined.
        .onReceive(timer) { _ in if join != nil { Task { await loadMesh() } } }
        .confirmationDialog(removing.map { tr("Remove {name}?", ["name": $0.name]) } ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { d in
            Button(tr("Remove"), role: .destructive) { Task { await remove(d) } }
        } message: { _ in
            Text(tr("It can no longer reach this server until you add it again."))
        }
        .confirmationDialog(removingPlace.map { tr("Remove {name}?", ["name": $0.name]) } ?? "", isPresented: Binding(get: { removingPlace != nil }, set: { if !$0 { removingPlace = nil } }), titleVisibility: .visible, presenting: removingPlace) { p in
            Button(tr("Remove"), role: .destructive) { Task { await removePlace(p) } }
        } message: { _ in
            Text(tr("New tasks no longer run there. Add it again any time."))
        }
        .sheet(isPresented: $addingPlace) { addPlaceSheet }
    }

    /// The server (one per Taskdesk network), then My devices: every machine once, a computer that is both a device of the network and a
    /// place for tasks as one row (DeviceGroups.swift, web/devicegroups.cases.json).
    private var groups: (server: [PlaceItem], rows: [DeviceGroups.Row])? {
        places.map { DeviceGroups.group(places: $0, devices: mesh?.devices ?? []) }
    }

    /// The route the phone takes to the server, as the line between the two says: Taskdesk network, Tailscale or Internet.
    private var route: String {
        guard let p = store.pairing else { return "Internet" }
        if p.mesh != nil { return "Taskdesk network" }
        return EnvMap.routeOf(p.host) == "tailscale" ? "Tailscale" : "Internet"
    }

    @ViewBuilder private var mapSection: some View {
        Section {
            EnvMapView(places: places, admin: admin, route: route, onDefault: { p in Task { await makeDefault(p) } }, onRemove: { p in Task { await removePlace(p) } })
                .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
        } footer: {
            Text(admin ? tr("Tap a machine for its details. An admin makes one the default for new tasks or removes one no task runs on.") : tr("An admin of the server adds machines and picks the default."))
        }
    }

    /// Taskdesk network: a one-time code for a phone (QR code) or a computer (pasted into the desktop app), as the web's.
    @ViewBuilder private var networkSection: some View {
        Section {
            if let m = mesh {
                if m.on {
                    Button { Task { await add("phone") } } label: { Label(tr(P.addPhone), systemImage: "iphone") }.disabled(busy)
                    Button { Task { await add("desktop") } } label: { Label(tr(P.addComputer), systemImage: "laptopcomputer") }.disabled(busy)
                } else {
                    Text(tr("The Taskdesk network is off on this server. Devices reach it through Tailscale.")).foregroundStyle(.secondary).font(.subheadline)
                }
            } else {
                ProgressView()
            }
        } header: { Text(tr(P.network)) }
    }

    /// Shared links: local ports of the server shared only on its network (an agent's share_port, a preview), as on
    /// the web (web/Network.tsx): Open (in the app's preview, NetLinks), Copy link, Stop.
    @ViewBuilder private var sharesSection: some View {
        Section {
            if let shares {
                if shares.isEmpty { Text(tr("No shared links open.")).foregroundStyle(.secondary) }
                ForEach(shares) { s in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(s.label)
                        Text(s.people.isEmpty ? tr("Port {port} · Only you", ["port": s.port]) : tr("Port {port} · {people}", ["port": s.port, "people": s.people.joined(separator: ", ")]))
                            .font(.caption).foregroundStyle(.secondary)
                        HStack(spacing: 16) {
                            Button(tr("Open")) { if let u = URL(string: s.link) { openURL(u) } }
                            Button(tr("Copy link")) { UIPasteboard.general.string = s.link }
                            Button(tr("Stop"), role: .destructive) { Task { await stopShare(s) } }
                        }
                        .buttonStyle(.borderless).font(.subheadline)
                    }
                }
            } else {
                ProgressView()
            }
        } header: { Text(tr(P.sharedLinks)) } footer: {
            Text(tr("Local ports shared only on this server's network. They do not work outside the network."))
        }
    }

    @ViewBuilder private var serverSection: some View {
        Section {
            if let g = groups {
                ForEach(g.server) { p in machineRow(place: p, device: nil, name: p.name) }
            } else {
                ProgressView()
            }
        } header: { Text(tr(P.server)) }
    }

    @ViewBuilder private var devicesSection: some View {
        Section {
            if let g = groups, mesh != nil {
                if g.rows.isEmpty {
                    Text(mesh?.on == true ? tr("No device yet. Add your computer or a phone.") : tr("The Taskdesk network is off on this server. Devices reach it through Tailscale."))
                        .foregroundStyle(.secondary).font(.subheadline)
                }
                ForEach(g.rows) { r in machineRow(place: r.place, device: r.device, name: r.name) }
                Button { Task { await checkAll() } } label: {
                    HStack { Label(tr("Check again"), systemImage: "arrow.clockwise"); Spacer(); if checking { ProgressView() } }
                }.disabled(checking)
            } else {
                ProgressView()
            }
        } header: { Text(tr(P.myDevices)) } footer: {
            Text(admin
                ? tr("Swipe left on a machine to make it the default for new tasks, or to remove it. Each device reaches only this server, never another person's devices.")
                : tr("An admin of the server adds machines and picks the default. Each device reaches only this server, never another person's devices."))
        }
    }

    /// One machine: the server, a device of the network, a computer or SSH machine that runs tasks, or a computer that is both.
    private func machineRow(place p: PlaceItem?, device d: MeshDevice?, name: String) -> some View {
        let own = p != nil && (p?.mac == true || p?.ssh != nil)
        let line: String? = d.map { state($0) } ?? (p?.status?.ok == false ? (p?.status?.error ?? tr("Not reachable")) : nil)
        let sub = [line, (p?.status?.ok == false ? nil : p?.subtitle).flatMap { $0.isEmpty ? nil : $0 }, p?.ssh.map { "ssh \($0)" }].compactMap { $0 }.joined(separator: " · ")
        return HStack {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(name)
                    if p?.default == true { Text(tr("New tasks")).font(.caption2.weight(.semibold)).foregroundStyle(.secondary) }
                    if own && p?.status?.ok != false { Text(tr("Runs agents")).font(.caption2.weight(.semibold)).foregroundStyle(.secondary) }
                }
                if !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(p?.status?.ok == false ? Color.red : (d?.online == false ? Color.secondary : Color.green)) }
            }
            Spacer()
            if let n = p?.tasks, n > 0 { Text(n == 1 ? tr("1 task") : tr("{n} tasks", ["n": n])).font(.caption).foregroundStyle(.secondary) }
        }
        .swipeActions {
            if let p, canRemove(p) { Button(tr("Remove"), role: .destructive) { removingPlace = p } }
            if let d { Button(tr("Remove from the network"), role: .destructive) { removing = d } }
            if let p, canDefault(p) { Button(tr("Default")) { Task { await makeDefault(p) } }.tint(Palette.live) }
        }
        .contextMenu {
            if let p, canDefault(p) { Button(tr("Default for new tasks"), systemImage: "star") { Task { await makeDefault(p) } } }
            if let p, canRemove(p) { Button(tr("Remove"), systemImage: "trash", role: .destructive) { removingPlace = p } }
            if let d { Button(tr("Remove from the network"), systemImage: "trash", role: .destructive) { removing = d } }
        }
    }

    private func canDefault(_ p: PlaceItem) -> Bool { admin && !p.default && p.mac != true }
    private func canRemove(_ p: PlaceItem) -> Bool { admin && p.ssh != nil && (p.tasks ?? 0) == 0 }

    private var addPlaceSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(tr("Name"), text: $placeName, prompt: Text(tr("Build server"))).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField(tr("SSH host"), text: $placeSSH, prompt: Text(tr("my-server or user@host"))).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                } footer: {
                    Text(tr("A machine the server reaches with SSH (key login, an alias from its ~/.ssh/config or user@host), with an AI CLI installed and signed in. Taskdesk checks it right away."))
                }
                if let error { Section { Text(error).foregroundStyle(.red).font(.subheadline) } }
            }
            .navigationTitle(tr("Add a place"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { addingPlace = false } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(tr("Add and check")) { Task { await addPlace() } }
                            .disabled(placeName.trimmingCharacters(in: .whitespaces).isEmpty || placeSSH.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func joinSection(_ j: (kind: String, code: String, expires: Date?)) -> some View {
        Section {
            if j.kind == "phone" {
                if let img = qr(j.code) {
                    Image(uiImage: img).interpolation(.none).resizable().scaledToFit().frame(maxWidth: 240).frame(maxWidth: .infinity)
                }
            } else {
                Text(j.code).font(.caption.monospaced()).textSelection(.enabled).lineLimit(4)
                Button(copied ? tr("Copied") : tr("Copy the code"), systemImage: copied ? "checkmark" : "doc.on.doc") {
                    UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: j.code]], options: [.expirationDate: j.expires ?? Date().addingTimeInterval(1800), .localOnly: false])
                    copied = true
                }
                ShareLink(item: j.code) { Label(tr("Send it to the computer"), systemImage: "square.and.arrow.up") }
            }
            Button(tr("Done"), role: .cancel) { join = nil; copied = false }
        } header: {
            Text(j.kind == "phone" ? tr("Scan it with the other phone's Taskdesk app") : tr("Paste it into the desktop app on the computer"))
        } footer: {
            Text(joinFooter(j))
        }
    }

    /// Under the invite link: how long it holds, keep it private, and where it goes on a computer.
    private func joinFooter(_ j: (kind: String, code: String, expires: Date?)) -> String {
        var parts: [String] = []
        if let e = j.expires {
            let time: String = e.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(L10n.shared.locale))
            parts.append(tr("Valid once, until {time}.", ["time": time]))
        } else {
            parts.append(tr("Valid once."))
        }
        parts.append(tr("Keep it private: whoever uses it acts as you."))
        if j.kind != "phone" { parts.append(tr("On the computer: the desktop app's start page, or its menu File › Server › Add Server…")) }
        return parts.joined(separator: " ")
    }

    private func state(_ d: MeshDevice) -> String {
        if d.online { return tr("Online") }
        if let s = d.lastSeen, let at = ISO8601DateFormatter().date(from: s) ?? { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f.date(from: s) }() {
            return tr("Seen {when}", ["when": at.formatted(Date.RelativeFormatStyle(presentation: .named, locale: L10n.shared.locale))])
        }
        return tr("Offline")
    }

    private func qr(_ text: String) -> UIImage? { QRImage.make(text) }

    private func load() async {
        async let a: Void = loadMesh()
        async let b: Void = loadPlaces()
        async let c: Void = loadShares()
        _ = await (a, b, c)
    }

    private func loadShares() async {
        guard let api = store.api else { return }
        if let r = try? await api.meshShares() { shares = r } else if shares == nil { shares = [] }
    }

    private func stopShare(_ s: MeshShareItem) async {
        guard let api = store.api else { return }
        do {
            try await api.stopMeshShare(s.id)
            shares?.removeAll { $0.id == s.id }
            error = nil
        } catch { self.error = error.localizedDescription }
        await loadShares()
    }

    private func loadMesh() async {
        guard let api = store.api else { return }
        do { mesh = try await api.mesh(); error = nil } catch { self.error = error.localizedDescription }
    }

    private func checkAll() async {
        checking = true
        defer { checking = false }
        async let a: Void = loadMesh()
        async let b: Void = checkPlaces()
        _ = await (a, b)
    }

    private func loadPlaces() async {
        guard let api = store.api else { return }
        if let p = try? await api.places() { places = p }
    }

    private func checkPlaces() async {
        guard let api = store.api else { return }
        checking = true
        defer { checking = false }
        if let p = try? await api.places(fresh: true) { places = p }
    }

    private func addPlace() async {
        guard let api = store.api else { return }
        busy = true
        defer { busy = false }
        do {
            let p = try await api.addPlace(name: placeName.trimmingCharacters(in: .whitespaces), ssh: placeSSH.trimmingCharacters(in: .whitespaces))
            addingPlace = false
            await loadPlaces()
            error = p.status?.ok == false ? "\(p.name): \(p.status?.error ?? tr("not reachable"))" : nil
        } catch { self.error = error.localizedDescription }
    }

    private func removePlace(_ p: PlaceItem) async {
        guard let api = store.api else { return }
        do {
            try await api.removePlace(p.id)
            places?.removeAll { $0.id == p.id }
            error = nil
        } catch { self.error = error.localizedDescription }
        removingPlace = nil
        await loadPlaces()
    }

    private func makeDefault(_ p: PlaceItem) async {
        guard let api = store.api else { return }
        do {
            try await api.defaultPlace(p.id)
            error = nil
        } catch { self.error = error.localizedDescription }
        await loadPlaces()
    }

    private func add(_ kind: String) async {
        guard let api = store.api else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.meshJoin(kind)
            let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            join = (kind, r.code, f.date(from: r.expires) ?? ISO8601DateFormatter().date(from: r.expires))
            copied = false
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func remove(_ d: MeshDevice) async {
        guard let api = store.api else { return }
        do {
            try await api.meshRemove(d.id)
            mesh?.devices.removeAll { $0.id == d.id }
            await loadMesh()
        } catch { self.error = error.localizedDescription }
        removing = nil
    }
}

/// A QR code of a text (a join code), sharp at any size (draw it with `.interpolation(.none)`). Also the setup
/// checklist's computer code (OnboardingChecklist.swift).
enum QRImage {
    static func make(_ text: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)), let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
