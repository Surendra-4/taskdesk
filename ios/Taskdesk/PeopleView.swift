import SwiftUI

/// Settings › Team, admins of a shared server only, as the web's (web/People.tsx): who is on this server, and adding a
/// person. The service cannot create Linux users, so Add leaves a request a root unit carries out (server/addperson.ts);
/// the page polls until it is done and then shows the new person's first invite link (Taskdesk network) to send them.
/// GET/POST /api/people-admin, admins only, never agents.

struct PeopleAdmin: Decodable, Equatable {
    struct Person: Decodable, Equatable, Identifiable { var id: String; var name: String; var admin: Bool; var login: String }
    struct Status: Decodable, Equatable {
        var installed: Bool
        var rid: String?
        var state: String?
        var id: String?
        var name: String?
        var code: String?
        var message: String?
    }
    var people: [Person]
    var mesh: Bool
    var status: Status
}
private struct PersonAdded: Decodable { var rid: String }

extension API {
    func peopleAdmin() async throws -> PeopleAdmin { try JSONDecoder().decode(PeopleAdmin.self, from: await send("/api/people-admin", timeout: 20)) }
    /// The request id to wait for.
    func addPerson(name: String, login: String?, admin: Bool) async throws -> String {
        var b: [String: Any] = ["name": name, "admin": admin]
        if let login { b["login"] = login }
        return try JSONDecoder().decode(PersonAdded.self, from: await send("/api/people-admin", method: "POST", body: b, timeout: 30)).rid
    }
}

struct PeopleView: View {
    @EnvironmentObject var store: Store
    @State private var data: PeopleAdmin?
    @State private var error: String?
    @State private var name = ""
    @State private var login = ""
    @State private var admin = false
    @State private var busy = false
    @State private var waiting: String?
    @State private var shown: (name: String, code: String?)?
    private let timer = Timer.publish(every: 2.5, on: .main, in: .common).autoconnect()
    private typealias P = SettingsTree.People

    var body: some View {
        Form {
            Section {
                EmptyView()
            } footer: {
                Text(tr("Everyone who can sign in to this server. Each person has their own tasks, keys and connectors."))
            }
            if let error { Section { Text(error).foregroundStyle(.red) } }
            if let data, !data.status.installed {
                Section { Text(tr("This server cannot add people from the app yet. An admin runs scripts/install-server.sh once, with TASKDESK_MULTIPLAYER=1.")).foregroundStyle(.orange) }
            }
            if let shown {
                Section(tr("{name} is on this server", ["name": shown.name])) {
                    if let code = shown.code {
                        Text(tr("Send this invite link to {name} (valid once, for 30 minutes). They paste it into the Taskdesk desktop app on their computer. Keep it private: whoever uses it acts as {name}.", ["name": shown.name]))
                            .font(.subheadline).foregroundStyle(.secondary)
                        Text(code).font(.caption.monospaced()).textSelection(.enabled).lineLimit(3)
                        HStack {
                            Button(tr("Copy")) {
                                UIPasteboard.general.string = code
                                store.show(tr("Code copied"), undo: nil, reopen: nil)
                            }
                            Spacer()
                            ShareLink(item: code) { Image(systemName: "square.and.arrow.up") }.accessibilityLabel(tr("Share"))
                        }
                    } else {
                        Text(tr("They open this server with their Tailscale login and see their own Taskdesk.")).foregroundStyle(.secondary)
                    }
                }
            }
            if let data, data.status.state == "failed", !busy {
                Section {
                    Text(tr("{name} could not be added.", ["name": data.status.name ?? ""])).font(.subheadline.weight(.semibold)).foregroundStyle(.red)
                    if let m = data.status.message { Text(m).font(.caption.monospaced()).foregroundStyle(.secondary) }
                }
            }
            Section(tr(P.onServer)) {
                if let data {
                    ForEach(data.people) { p in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name)
                                if !data.mesh { Text(p.login).font(.caption).foregroundStyle(.secondary) }
                            }
                            Spacer()
                            if p.admin { Text(tr("admin")).foregroundStyle(.secondary) }
                        }
                    }
                } else if error == nil {
                    ProgressView()
                }
            }
            Section {
                TextField(tr(P.name), text: Binding(get: { name }, set: { name = String($0.prefix(40)) }))
                    .autocorrectionDisabled().disabled(busy)
                if let data, !data.mesh {
                    TextField(tr(P.login), text: $login).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled().disabled(busy)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Toggle(tr(P.admin), isOn: $admin).tint(Palette.live).disabled(busy)
                    Text(tr("May add people, manage accounts and see other people's tasks")).font(.caption).foregroundStyle(.secondary)
                }
                if busy {
                    Text(tr("Setting up {name}… this takes a minute, and Taskdesk restarts once.", ["name": data?.status.name ?? tr("the person")])).font(.caption).foregroundStyle(.secondary)
                }
                Button(tr("Add person")) { Task { await add() } }.disabled(!canAdd)
            } header: { Text(tr(P.add)) } footer: {
                Text(data?.mesh == true ? tr("They connect with a one-time invite link. No account of theirs is needed.") : tr("They sign in with their own Tailscale login."))
            }
        }
        .navigationTitle(tr(SettingsTree.entry("people").key))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .onReceive(timer) { _ in if busy { Task { await load() } } }
    }

    private var canAdd: Bool {
        guard let data else { return false }
        return data.status.installed && !name.trimmingCharacters(in: .whitespaces).isEmpty && (data.mesh || !login.trimmingCharacters(in: .whitespaces).isEmpty) && !busy
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            let r = try await api.peopleAdmin()
            data = r
            error = nil
            let st = r.status
            if let w = waiting, st.rid == w, st.state == "done" {
                waiting = nil
                busy = false
                shown = (st.name ?? "", st.code)
                store.show(tr("{name} added", ["name": st.name ?? ""]), undo: nil, reopen: nil)
            } else if let w = waiting, st.rid == w, st.state == "failed" {
                waiting = nil
                busy = false
            }
        } catch {
            // The service restarts once while the new person is set up: keep waiting, the next try gets through.
            if waiting == nil { self.error = error.localizedDescription }
        }
    }

    private func add() async {
        guard let api = store.api, let data else { return }
        error = nil
        shown = nil
        busy = true
        do {
            waiting = try await api.addPerson(name: name.trimmingCharacters(in: .whitespaces), login: data.mesh ? nil : login.trimmingCharacters(in: .whitespaces), admin: admin)
            name = ""
            login = ""
            admin = false
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}
