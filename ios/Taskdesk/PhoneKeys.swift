import GameController
import SwiftUI
import UIKit

/// Keyboard shortcuts with a hardware keyboard (an iPad's, an iPhone's over Bluetooth): the web's main keys
/// (web/keymap.data.ts), the same list as Android's PhoneKeys.kt. web/phonekeys.cases.json is the source; PhoneKeysTests
/// checks this table and the rules below against it. ⌘ is Command here (Ctrl on Android). A key without ⌘ never works
/// while a text field has the focus (that is typing); a key with ⌘ works there too. Holding ⌘ on an iPad lists them
/// (the hidden buttons' titles, `KeyCommands`); Settings › Keybindings lists them too.
enum PhoneKeys {
    struct Key: Equatable {
        let id: String
        /// The web keymap's English label (a tr() key).
        let label: String
        let keys: [String]
    }

    static let all: [Key] = [
        Key(id: "tasks.new", label: "New chat", keys: ["⌘N", "C"]), // i18n-ignore
        Key(id: "tasks.next", label: "Next chat", keys: ["J"]), // i18n-ignore
        Key(id: "tasks.previous", label: "Previous chat", keys: ["K"]), // i18n-ignore
        Key(id: "reply.open", label: "Write a reply", keys: ["↵", "R"]), // i18n-ignore
        Key(id: "reply.send", label: "Send", keys: ["⌘↵"]), // i18n-ignore
        Key(id: "cards.pick", label: "Pick an option, next step or command", keys: (1 ... 9).map(String.init)), // i18n-ignore
        Key(id: "task.archive", label: "Archive / unarchive", keys: ["E"]), // i18n-ignore
        Key(id: "task.remind", label: "Remind me later…", keys: ["H"]), // i18n-ignore
        Key(id: "task.undo", label: "Undo archive or reminder", keys: ["Z"]), // i18n-ignore
        Key(id: "taskdesk.settings", label: "Settings", keys: ["⌘,"]), // i18n-ignore
    ]

    /// The action of a key press ("J", "⌘N", "↵"), or nil. While typing only keys with ⌘ count.
    static func match(_ press: String, typing: Bool) -> String? {
        if typing && !press.hasPrefix("⌘") { return nil }
        return all.first { $0.keys.contains(press) }?.id
    }

    /// J/K: the next (`by` 1) or previous (-1) task of the list. Nothing open, or the open task is not in the list: the
    /// first; at an end: nil (nothing moves).
    static func step(_ list: [String], open: String?, by: Int) -> String? {
        guard !list.isEmpty else { return nil }
        guard let open, let i = list.firstIndex(of: open) else { return list[0] }
        let j = i + by
        return list.indices.contains(j) ? list[j] : nil
    }

    /// SwiftUI's shortcut of a press: "⌘N" → n with Command, "↵" → Return, "E" → e alone.
    static func shortcut(_ press: String) -> KeyboardShortcut {
        var rest = press
        var mods: EventModifiers = []
        if rest.hasPrefix("⌘") { mods = .command; rest.removeFirst() }
        let key: KeyEquivalent = rest == "↵" ? .return : KeyEquivalent(Character(rest.lowercased()))
        return KeyboardShortcut(key, modifiers: mods)
    }

    /// The shortcut hint of an action (web/keyhints.ts): its id there.
    static let hintOf = ["task.archive": "archive", "task.remind": "later", "tasks.new": "new", "cards.pick": "option", "task.undo": "undo"] // i18n-ignore
}

/// Shortcut hints (web/keyhints.ts, the same rules and the cases of web/phonekeys.cases.json): a tap on a main action
/// while a keyboard is connected may show its key for a moment ("Next time: E to archive"). Rarely: one hint at most
/// every 5 min, the same one at most once a day and five times in all, never again once its key was used 3 times.
/// Settings › Keybindings › Shortcut hints turns them off (this device).
enum KeyHints {
    static let offKey = "keyHints"
    static let stateKey = "keyHints:state"
    static let gap = 5 * 60_000.0, same = 24 * 3_600_000.0, shows = 5, learned = 3
    /// The key and what it does, per hint (HINTS in web/keyhints.ts).
    static let hints: [String: (key: String, say: String)] = [
        "archive": ("E", "to archive"), "later": ("H", "for Later"), "new": ("C", "for a new chat"), // i18n-ignore
        "option": ("1", "to pick it"), "undo": ("Z", "to undo"), // i18n-ignore
    ]

    struct Per: Codable, Equatable { var shown = 0; var last: Double?; var used = 0 }
    struct State: Codable, Equatable { var last: Double?; var per: [String: Per] = [:] }

    /// A tap on `id`: true when its hint shows now (and counts it).
    static func tap(_ st: inout State, _ id: String, now: Double) -> Bool {
        var p = st.per[id] ?? Per()
        if p.used >= learned || p.shown >= shows { return false }
        if let l = st.last, now - l < gap { return false }
        if let l = p.last, now - l < same { return false }
        p.shown += 1
        p.last = now
        st.per[id] = p
        st.last = now
        return true
    }

    /// The key of `id` was used: after `learned` uses its hint never shows again.
    static func key(_ st: inout State, _ id: String) {
        var p = st.per[id] ?? Per()
        guard p.used < learned else { return }
        p.used += 1
        st.per[id] = p
    }
}

/// Whether a hardware keyboard is connected and a text field has the focus, and the shortcut hint on screen.
@MainActor final class HardwareKeyboard: ObservableObject {
    static let shared = HardwareKeyboard()
    @Published private(set) var connected = GCKeyboard.coalesced != nil
    @Published private(set) var typing = false
    /// The hint on screen ("E", "to archive"), shown for 2.6 s.
    @Published private(set) var hint: (key: String, say: String, at: Date)?
    private var observers: [NSObjectProtocol] = []

    private init() {
        let nc = NotificationCenter.default
        let watch: (Notification.Name, @escaping @MainActor () -> Void) -> Void = { [weak self] name, run in
            self?.observers.append(nc.addObserver(forName: name, object: nil, queue: .main) { _ in MainActor.assumeIsolated { run() } })
        }
        watch(.GCKeyboardDidConnect) { [weak self] in self?.connected = true }
        watch(.GCKeyboardDidDisconnect) { [weak self] in self?.connected = GCKeyboard.coalesced != nil }
        // SwiftUI's text fields are UITextFields and UITextViews (a search field too).
        for n in [UITextField.textDidBeginEditingNotification, UITextView.textDidBeginEditingNotification] { watch(n) { [weak self] in self?.typing = true } }
        for n in [UITextField.textDidEndEditingNotification, UITextView.textDidEndEditingNotification] { watch(n) { [weak self] in self?.typing = false } }
    }

    private var state: KeyHints.State {
        get { UserDefaults.standard.data(forKey: KeyHints.stateKey).flatMap { try? JSONDecoder().decode(KeyHints.State.self, from: $0) } ?? .init() }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: KeyHints.stateKey) }
    }
    private var hintsOn: Bool { UserDefaults.standard.object(forKey: KeyHints.offKey) as? Bool ?? true }

    /// A tap on a main action (a hint id of KeyHints): with a keyboard connected its key may show.
    func tapped(_ id: String) {
        guard connected, hintsOn, let h = KeyHints.hints[id] else { return }
        var st = state
        guard KeyHints.tap(&st, id, now: Date().timeIntervalSince1970 * 1000) else { return }
        state = st
        let shown = (key: h.key, say: h.say, at: Date())
        hint = shown
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(2600))
            if self?.hint?.at == shown.at { self?.hint = nil }
        }
    }

    /// An action done with its key (a keymap id): counts toward its hint being learned.
    func used(_ action: String) {
        guard let id = PhoneKeys.hintOf[action] else { return }
        var st = state
        KeyHints.key(&st, id)
        state = st
    }
}

/// Invisible buttons that carry the keys of some actions (`ids`) and name them in the iPad's ⌘ list. `except`: presses
/// another button of the screen carries already (the list's New task ⌘N, the reply box's Send ⌘↵). `run` gets the
/// action and, for a card's number, the number.
struct KeyCommands: View {
    let ids: [String]
    var except: Set<String> = []
    let run: (String, Int) -> Void
    @ObservedObject private var kb = HardwareKeyboard.shared

    private struct Entry: Identifiable {
        let id: String
        let action: String
        let title: String
        let press: String
    }

    private var entries: [Entry] {
        PhoneKeys.all
            .filter { ids.contains($0.id) }
            .flatMap { k in
                let label = tr(k.label)
                return k.keys
                    .filter { !except.contains($0) }
                    .map { press in
                        let title = k.id == "cards.pick" ? "\(label) \(press)" : label
                        return Entry(id: "\(k.id):\(press)", action: k.id, title: title, press: press)
                    }
            }
    }

    var body: some View {
        Group {
            ForEach(entries) { entry in
                keyButton(entry)
            }
        }
        .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
    }

    private func keyButton(_ entry: Entry) -> some View {
        Button(entry.title) {
            guard PhoneKeys.match(entry.press, typing: kb.typing) == entry.action else { return }
            kb.used(entry.action)
            run(entry.action, Int(entry.press) ?? 0)
        }
        .keyboardShortcut(PhoneKeys.shortcut(entry.press))
        // Typing: a plain key is a letter for the text field, never ours.
        .disabled(kb.typing && !entry.press.hasPrefix("⌘"))
    }
}

/// The shortcut hint's pill (web/KeyHint.tsx): "Next time: E to archive".
struct KeyHintPill: View {
    @ObservedObject private var kb = HardwareKeyboard.shared
    var body: some View {
        ZStack {
            if let h = kb.hint {
                Text(tr("Next time: {key} {say}", ["key": h.key, "say": tr(h.say)]))
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    .background(.thinMaterial, in: Capsule())
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .animation(.snappy, value: kb.hint?.at)
        .allowsHitTesting(false)
    }
}

struct KeybindingAction: Codable, Identifiable, Equatable {
    let id: String
    let group: String
    let label: String
    let note: String?
    let `default`: [String]
    let keys: [String]
    let changed: Bool
    let fixed: String?
    let clashes: [String]?
}

struct KeybindingList: Codable, Equatable {
    let keybindings: [String: String]
    let actions: [KeybindingAction]
}

/// Settings › Keybindings: Shortcut hints (this device), search, and the person's own keys synced across every device.
struct KeybindingsView: View {
    @EnvironmentObject private var store: Store
    @AppStorage(KeyHints.offKey) private var hintsOn = true
    @State private var query = ""
    @State private var actions: [KeybindingAction] = []
    @State private var loaded = false
    @State private var error: String? = nil
    @State private var editing: KeybindingAction? = nil
    @State private var draft = ""
    @State private var saving = false

    private var hasChanged: Bool { actions.contains(where: \.changed) }

    private var filtered: [KeybindingAction] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return actions }
        return actions.filter { a in
            tr(a.label).lowercased().contains(q)
                || a.label.lowercased().contains(q)
                || tr(a.group).lowercased().contains(q)
                || (a.note.map { tr($0).lowercased().contains(q) } ?? false)
                || a.keys.joined(separator: " ").lowercased().contains(q)
                || (a.fixed?.lowercased().contains(q) ?? false)
        }
    }

    private var grouped: [(String, [KeybindingAction])] {
        var order: [String] = []
        var map: [String: [KeybindingAction]] = [:]
        for a in filtered {
            if map[a.group] == nil { order.append(a.group) }
            map[a.group, default: []].append(a)
        }
        return order.map { ($0, map[$0] ?? []) }
    }

    private var fallbackRows: [PhoneKeys.Key] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return PhoneKeys.all }
        return PhoneKeys.all.filter { k in
            tr(k.label).lowercased().contains(q) || k.label.lowercased().contains(q) || k.keys.joined(separator: " ").lowercased().contains(q)
        }
    }

    var body: some View {
        Form {
            Section {
                Toggle(tr(SettingsTree.Keys.hints), isOn: $hintsOn)
            } footer: {
                Text(tr("After a tap on a main action (Archive, Later, New chat, …) with a keyboard connected, its key shows for a moment; rarely, and no more once you use the key; this device"))
            }
            if let error {
                Section {
                    Text(error).font(.footnote).foregroundStyle(Palette.danger)
                }
            }
            if loaded && !actions.isEmpty {
                if grouped.isEmpty {
                    Section {
                        Text(tr("No matching keys")).foregroundStyle(Palette.inkMuted)
                    }
                } else {
                    ForEach(grouped, id: \.0) { group, rows in
                        Section(tr(group)) {
                            ForEach(rows) { a in
                                keybindingRow(a)
                            }
                        }
                    }
                }
            } else {
                Section {
                    ForEach(fallbackRows, id: \.id) { k in
                        LabeledContent(tr(k.label), value: k.id == "cards.pick" ? "1 – 9" : k.keys.joined(separator: "  ")) // i18n-ignore: keys
                    }
                } footer: {
                    Text(tr("A key without ⌘ does nothing while you type in a text field. On an iPad, hold ⌘ to see the keys of the screen you are on."))
                }
            }
        }
        .searchable(text: $query, prompt: Text(tr("Search keys")))
        .navigationTitle(tr(SettingsTree.entry("keybindings").key))
        .toolbar {
            if hasChanged && !store.offline {
                ToolbarItem(placement: .primaryAction) {
                    Button(tr("Reset all")) {
                        Task { await resetAll() }
                    }
                    .disabled(saving)
                }
            }
        }
        .task { await load() }
        .sheet(item: $editing) { a in
            NavigationStack {
                Form {
                    Section {
                        TextField(tr("Key shortcut (e.g. ⇧⌘J or G X)"), text: $draft)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                    } header: {
                        Text(tr(a.label))
                    } footer: {
                        Text(tr("Write keys with ⌃ ⌥ ⇧ ⌘ and one key, or two letters like G X. Leave empty for no key."))
                    }
                    Section {
                        Button(tr("No key")) {
                            Task { await save(id: a.id, keys: "") }
                        }
                        .disabled(saving)
                        if a.changed {
                            Button(tr("Back to default")) {
                                Task { await save(id: a.id, keys: nil) }
                            }
                            .disabled(saving)
                        }
                    }
                }
                .navigationTitle(tr("Change the key"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("Cancel")) { editing = nil }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(tr("Save")) {
                            let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                            Task { await save(id: a.id, keys: trimmed) }
                        }
                        .disabled(saving)
                    }
                }
            }
            .presentationDetents([.medium])
        }
    }

    @ViewBuilder
    private func keybindingRow(_ a: KeybindingAction) -> some View {
        let value = a.fixed ?? (a.keys.isEmpty ? tr("No key") : a.keys.joined(separator: "  "))
        let content = HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(tr(a.label)).foregroundStyle(Palette.ink)
                if let note = a.note, !note.isEmpty {
                    Text(tr(note)).font(.caption).foregroundStyle(Palette.inkMuted)
                }
            }
            Spacer(minLength: 8)
            Text(value)
                .font(.subheadline.monospaced())
                .fontWeight(a.changed ? .semibold : .regular)
                .foregroundStyle(a.changed ? Palette.ink : Palette.inkMuted)
        }
        if a.fixed == nil && !store.offline {
            Button {
                draft = a.keys.first ?? ""
                error = nil
                editing = a
            } label: { content }
            .buttonStyle(.plain)
        } else {
            content
        }
    }

    @MainActor private func load() async {
        guard let api = store.api, store.pairing?.isDemo != true else { return }
        do {
            let resp = try await api.keybindings()
            actions = resp.actions
            loaded = true
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func save(id: String, keys: String?) async {
        guard let api = store.api else { return }
        saving = true
        defer { saving = false }
        do {
            let resp = try await api.setKeybinding(id: id, keys: keys)
            actions = resp.actions
            loaded = true
            error = nil
            editing = nil
        } catch {
            self.error = error.localizedDescription
            editing = nil
        }
    }

    @MainActor private func resetAll() async {
        guard let api = store.api else { return }
        saving = true
        defer { saving = false }
        do {
            let resp = try await api.resetKeybindings()
            actions = resp.actions
            loaded = true
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
