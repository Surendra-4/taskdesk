import SwiftUI

struct NewTaskView: View {
    /// New task in a project (Projects.swift): the head says so and the task goes into it (`projectId`); the project's
    /// folder replaces Automatic on the server, a folder picked here wins.
    var project: ProjectsInfo.Project? = nil
    let onCreated: (String) -> Void
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var prompt = ""
    /// The id of a new task that did not start, with its text: the same text sent again keeps the id (and so the
    /// Idempotency-Key), so a try whose answer was lost never becomes a second task (#984).
    @State private var kept: (id: String, text: String)?
    @State private var folders: [Folder] = []
    /// "auto": Taskdesk picks the folder from the task, or makes a new one. The default for every new task.
    @State private var cwd = "auto"
    @State private var place = ""
    /// Incognito: the agent runs in an empty box and knows nothing of the person. No folder, no place.
    @State private var incognito = false
    /// The model picked here (nil: the default model; provider "auto": Automatic) and its options (reasoning, speed, …).
    @State private var model: ModelRows.Pick?
    @State private var traits: ModelOptions.Traits = [:]
    @State private var models: [ModelItem] = []
    @State private var providers: [ProviderUsage] = []
    @State private var pickingModel = false
    @State private var error: String?
    /// The project of a draft that did not start and came back here (when New task opened outside a project).
    @State private var draftProject: String?
    @FocusState private var focused: Bool
    // Held, not observed (see TaskDetailView): only the voice row below observes them.
    @State private var dictation = Dictation()
    @State private var voice = VoiceNote()
    @StateObject private var files = AttachmentDraft()
    /// Voice tasks whose start failed: their recordings wait here to be sent again.
    @ObservedObject private var voiceOutbox = VoiceOutbox.shared
    @ObservedObject private var dictationJobs = DictationJobs.shared

    var body: some View {
        NavigationStack {
            Form {
                if store.offline { Section { OfflineNote() }.listRowBackground(Color.clear).listRowInsets(EdgeInsets()) }
                Section(tr("Task")) {
                    // As in the reply box: tap the mic to speak the task, live grey text shows while recording and
                    // transcribing, ✓ puts the cleaned text into the box to edit, and Start sends it once ready.
                    VoiceObserving(voice: voice, dictation: dictation) {
                        let livePreview = [dictationJobs.preview(DictationJobs.newTask), voice.phase != .idle ? dictation.live : ""]
                            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                            .joined(separator: " ")
                        VStack(alignment: .leading, spacing: 4) {
                            ZStack(alignment: .topLeading) {
                                if prompt.isEmpty, !livePreview.isEmpty {
                                    Text(livePreview)
                                        .font(.body).foregroundStyle(Palette.inkFaint)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .allowsHitTesting(false)
                                }
                                TextField(livePreview.isEmpty ? tr("What should the agent do?") : "", text: $prompt, axis: .vertical)
                                    .lineLimit(4 ... 12).focused($focused)
                                    .pastesFiles(into: files, api: store.api, focused: focused)
                            }
                            if !prompt.isEmpty, !livePreview.isEmpty {
                                Text(livePreview)
                                    .font(.body).foregroundStyle(Palette.inkFaint)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .center, spacing: 8) {
                                if voice.phase == .idle {
                                    AttachButton(files: files, api: store.api).composerSlot()
                                    DictationStatus(dictation: dictation, quietWhileRecording: true)
                                    Spacer()
                                } else {
                                    VoiceRecordingBar(voice: voice, dictation: dictation, done: stopToBox)
                                }
                                if dictation.busy && voice.phase == .idle {
                                    ProgressView().frame(width: 34, height: 34)
                                } else if store.me?.micShown != false && voice.phase == .idle {
                                    VoiceMicButton(voice: voice, dictation: dictation, prepare: { focused = false; dictation.prefix = prompt },
                                                   stop: stopToBox)
                                    .composerSlot()
                                }
                            }
                            .animation(.easeOut(duration: 0.18), value: voice.phase)
                            DictationJobStatus(box: DictationJobs.newTask)
                        }
                    }
                    if !files.isEmpty { AttachmentChips(files: files) }
                }
                if !voiceOutbox.unsentNewTasks.isEmpty {
                    Section {
                        ForEach(voiceOutbox.unsentNewTasks) { it in unsentRow(it) }
                    } header: { Text(tr("Not started")) } footer: {
                        Text(tr("These voice tasks could not start. The recordings are kept on this {device} until you send or delete them.", ["device": Device.name]))
                    }
                }
                if store.me?.incognito == true {
                    Section {
                        Toggle(isOn: $incognito) { Label(tr("Incognito"), systemImage: "eyeglasses") }
                            .tint(Palette.live) // the global tint (ink) is near white in dark mode: the white knob would vanish
                    } footer: {
                        Text(incognito ? tr("The agent runs in an empty box. It knows nothing of you, your files, memory or connectors, and nothing of the server.") : tr("An agent that knows nothing of you."))
                    }
                }
                if !incognito {
                Section {
                    Picker(tr("Folder"), selection: $cwd) {
                        Text(tr("Automatic")).tag("auto")
                        ForEach(folders, id: \.path) { f in
                            Text((f.path as NSString).lastPathComponent + (f.recent ? "" : " ·")).tag(f.path)
                        }
                    }
                    .pickerStyle(.navigationLink)
                    if !cwd.isEmpty && cwd != "auto" { Text(cwd).font(.caption).foregroundStyle(.secondary) }
                } footer: {
                    if cwd == "auto", let f = project?.cwd, !f.isEmpty {
                        Text(tr("Default working folder: {folder}", ["folder": f]))
                    } else if cwd == "auto" { Text(tr("Taskdesk picks the folder from the task, or makes a new one.")) }
                }
                }
                if !incognito { Section { modelField } }
                if store.places.count > 1 && !incognito {
                    Section {
                        Picker(tr("Runs on"), selection: $place) {
                            ForEach(store.places) { p in
                                VStack(alignment: .leading) {
                                    Text(p.name)
                                    Text(p.subtitle).font(.caption).foregroundStyle(.secondary)
                                }.tag(p.id)
                            }
                        }
                        .pickerStyle(.navigationLink)
                    } header: { Text(tr("Place")) } footer: {
                        Text(tr("Every place has the same account, connectors and logins."))
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
                // More drafts that did not start wait: one comes back each time New task opens empty (web NewSession).
                if !store.waitingDrafts.isEmpty {
                    Text(prompt.isEmpty ? tr("Reopen New task to recover the saved draft.") : tr("Send or clear this draft, then reopen New task to recover the previous one."))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .sheet(isPresented: $pickingModel) {
                if let api = store.api {
                    ModelPicker(current: model ?? .init(provider: "", model: ""), picked: traits, api: api,
                                startTab: UserDefaults.standard.string(forKey: "demoModelTab"), onTraits: { traits = $0 }) { provider, m in
                        pickingModel = false
                        let next = ModelRows.Pick(provider: provider, model: m ?? (provider == "auto" ? "auto" : ""))
                        if next != model { traits = [:] }  // a new model starts with its defaults
                        model = next
                    }
                }
            }
            .navigationTitle(project.map { tr("New task in {project}", ["project": $0.name]) } ?? tr("New task"))
            .scrollDismissesKeyboard(.interactively)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Start##verb")) { start() }
                        .disabled((prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !dictationJobs.working(DictationJobs.newTask) && voice.phase == .idle) || cwd.isEmpty || store.offline)
                }
            }
            // A share that came while New task is open already.
            .onChange(of: store.shared) { _, _ in takeShared() }
            // A dictated text that is ready goes into the box while New task shows (DictationJobs).
            .onAppear { DictationJobs.shared.show(DictationJobs.newTask) { said in prompt = LiveSpeech.join(prompt, said) } }
            .onDisappear { DictationJobs.shared.hide(DictationJobs.newTask) }
            .task {
                // Chosen once, on opening: a start that fails later never changes the text being typed.
                if prompt.isEmpty {
                    if let d = store.newTaskDraft {
                        prompt = d
                        store.newTaskDraft = nil
                    } else if let w = WaitingDraft.take(&store.waitingDrafts, project: project?.id) {
                        prompt = w.text
                        kept = (w.id, w.text)
                        draftProject = w.projectId
                        error = w.error
                    }
                }
                takeShared()
                #if DEBUG
                // `-demoNewVoice holding|locked`: the voice states on this screen for screenshots (no microphone in the simulator).
                if let v = UserDefaults.standard.string(forKey: "demoNewVoice") {
                    voice.begin()
                    voice.started = Date().addingTimeInterval(-5)
                    for i in 0 ..< 80 { voice.push(Float(0.2 + 0.6 * abs(sin(Double(i) * 0.41)))) }
                    dictation.state = .recording
                    if v == "locked" { voice.phase = .locked }
                    return
                }
                // `-demoNewModel <provider>/<model>`: New task with that model picked; `-demoNewModels 1` opens the picker.
                if let m = UserDefaults.standard.string(forKey: "demoNewModel"), let slash = m.firstIndex(of: "/") {
                    model = .init(provider: String(m[..<slash]), model: String(m[m.index(after: slash)...]))
                    traits = ["effort": .choice("high"), "fastMode": .on(true)]
                }
                if UserDefaults.standard.bool(forKey: "demoNewModels") {
                    Task { try? await Task.sleep(for: .seconds(2)); pickingModel = true }
                }
                // The Model row's shots: no keyboard over it.
                focused = UserDefaults.standard.string(forKey: "demoNewModel") == nil
                #else
                focused = true
                #endif
                guard let api = store.api else { return }
                // For the Model field's name, logo and options; the picker loads its own.
                async let m = try? api.models()
                async let p = try? api.providers()
                models = await m ?? []
                providers = await p ?? []
                do {
                    folders = try await api.folders()
                } catch { self.error = error.localizedDescription }
                await store.loadPlaces()
                if place.isEmpty { place = store.places.first { $0.default }?.id ?? store.places.first?.id ?? "" }
            }
        }
    }

    /// The model as a row like Folder: "Default", or the provider's logo, the model and its options ("Opus 5.5 · High ·
    /// Fast"). A tap opens the model picker (ModelPicker, the same as a task's, with the options bar).
    private var modelField: some View {
        let pick = model
        let m = pick.flatMap { p in models.first { $0.provider == p.provider && $0.id == p.model } }
        let name = pick == nil ? tr("Default") : pick?.provider == "auto" ? tr("Automatic") : (m?.label.flatMap { $0.isEmpty ? nil : $0 } ?? pick?.model ?? "")
        let detail = pick.map { ModelOptions.detail(ModelPicker.options(models, $0), traits).split(separator: " · ").map { tr(String($0)) }.joined(separator: " · ") } ?? ""
        let provider = pick.flatMap { p in providers.first { $0.id == p.provider } }
        return Button { pickingModel = true } label: {
            HStack(spacing: 8) {
                Text(tr("Model")).foregroundStyle(Palette.ink)
                Spacer(minLength: 8)
                if pick?.provider == "auto" { Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(.secondary) }
                else if let provider {
                    ProviderLogo(key: ModelRows.logoKey(.init(id: provider.id, name: provider.name, kind: provider.kind, ready: provider.ready, agent: provider.agent)), size: 16)
                }
                Text(detail.isEmpty ? name : "\(name) · \(detail)").foregroundStyle(.secondary).lineLimit(1)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.inkFaint)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel([tr("Model"), name, detail].filter { !$0.isEmpty }.joined(separator: ", "))
    }

    /// What another app shared: its text goes into the box (after what is there), its files are attached and uploaded.
    private func takeShared() {
        guard let s = store.shared else { return }
        store.shared = nil
        if !s.text.isEmpty { prompt = prompt.isEmpty ? s.text : prompt + "\n\n" + s.text }
        if !s.files.isEmpty {
            files.addFiles(s.files, api: store.api)
            for f in s.files { try? FileManager.default.removeItem(at: f) }
        }
    }

    /// ✓ in the recording pill: the text comes into the box to edit (DictationJobs; with New task closed it waits as
    /// the next New task's text).
    private func stopToBox() {
        withAnimation { voice.reset() }
        guard let file = dictation.finishRecording() else { return }
        let st = store
        DictationJobs.shared.start(box: DictationJobs.newTask, file: file, heard: dictation.lastHeard, before: prompt, api: store.api) { said in
            st.newTaskDraft = LiveSpeech.join(st.newTaskDraft ?? "", said)
        }
    }

    /// Start: with dictated text still being written down (or a recording running), the task starts at once and its
    /// text follows when it is ready (VoiceOutbox with `asText`); else as typed.
    private func start() {
        if voice.phase != .idle || dictationJobs.working(DictationJobs.newTask) { return sendDictated() }
        create()
    }

    /// ↑ in the recording bar (or Start while "Transcribing…"): the task starts now with the typed text, and the
    /// dictated text follows once it is written down. Only silence: nothing starts, the box keeps its text.
    private func sendDictated() {
        withAnimation { voice.reset() }
        var recs = DictationJobs.shared.take(DictationJobs.newTask).map { (file: $0.file, heard: $0.heard, voiceId: $0.voiceId) }
        if dictation.state == .recording, let file = dictation.finishRecording() { recs.append((file, dictation.lastHeard, nil)) }
        guard let first = recs.first else { return }
        // A second recording still being written down at the same moment (rare): the task takes the first one.
        for r in recs.dropFirst() { try? FileManager.default.removeItem(at: r.file) }
        create(voice: first)
    }

    /// A voice task that did not start: Send tries it again (same task id, so it never starts twice), Delete drops it.
    private func unsentRow(_ it: VoiceOutbox.Item) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "waveform").font(.system(size: 12, weight: .bold)).foregroundStyle(Palette.info)
                .frame(width: 26, height: 26).background(Palette.info.opacity(0.14), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(it.typed.isEmpty ? tr("Voice message · {time}", ["time": VoiceBubble.clock(it.seconds)]) : it.typed).lineLimit(1)
                Text(it.failed ?? "").font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
            Button(tr("Delete")) { withAnimation { voiceOutbox.discard(it.id) } }.buttonStyle(.borderless).foregroundStyle(Palette.inkMuted)
            Button(tr("Send")) {
                guard let n = it.newTask else { return }
                store.add(pendingTask(id: it.taskId, text: it.typed, voice: true, cwd: n.cwd, place: n.place ?? "", incognito: n.incognito))
                voiceOutbox.retry(it.id, store: store)
                dismiss()
                onCreated(it.taskId)
            }
            .buttonStyle(.borderless).fontWeight(.semibold).disabled(store.offline)
        }
    }

    /// The task as the list shows it until Taskdesk has it.
    private func pendingTask(id: String, text: String, voice: Bool, cwd: String, place: String, incognito: Bool) -> TaskItem {
        let now = Date().timeIntervalSince1970 * 1000
        let cleaned = text.replacing(#/\[image[ \u{00A0}]#\d+\]/#, with: " ")
        let first = cleaned.split(separator: "\n", omittingEmptySubsequences: true)
            .map { $0.replacing(#/[ \t]+/#, with: " ").trimmingCharacters(in: .whitespaces) }
            .first(where: { !$0.isEmpty }) ?? ""
        // The server's title for a voice task until its transcript is in (routes/tasks.ts VOICE_TITLE).
        let title = first.count > 80 ? String(first.prefix(77)) + "…" : (first.isEmpty ? (voice ? "Voice message" : "New task") : first)
        return TaskItem(id: id, title: title, prompt: text, cwd: cwd == "auto" || incognito ? "~" : cwd, status: "working", busy: true, pending: nil, updatedAt: now, createdAt: now, place: place.isEmpty || incognito ? nil : place, owner: store.me?.person, incognito: incognito ? true : nil)
    }

    /// Instant: the task shows and opens at once; uploads still running and the create call go on in the background
    /// (the app picks the task id, like web/NewSession.tsx). A failure takes it out again and brings the text back.
    /// `voice`: a recording (Dictation.finishRecording) that goes with the task; VoiceOutbox sends it, and keeps it when
    /// the task cannot start.
    private func create(voice rec: (file: URL, heard: String, voiceId: String?)? = nil) {
        let file = rec?.file
        let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let id = kept.flatMap { $0.text == text ? $0.id : nil } ?? String(format: "%08x", UInt32.random(in: .min ... .max))
        let t = pendingTask(id: id, text: text, voice: file != nil, cwd: cwd, place: place, incognito: incognito)
        let files = self.files
        let cwd = self.cwd, place = self.place, incognito = self.incognito
        let pick = incognito ? nil : model, picks = incognito ? [:] : traits
        let projectId = project?.id ?? draftProject
        // The new task shows under its project at once (the projects are read again only every 20 s).
        if let projectId, !incognito { store.projects?.taskProjects[id] = projectId }
        if let file {
            let st = store
            store.add(t)
            dismiss()
            onCreated(id)
            Task {
                let full = await files.composeWhenReady(text)
                VoiceOutbox.shared.send(taskId: id, file: file, typed: full, newTask: .init(cwd: cwd, place: place.isEmpty ? nil : place, incognito: incognito,
                                                                                                provider: pick?.provider, model: pick?.model, traits: picks.isEmpty ? nil : picks,
                                                                                                projectId: incognito ? nil : projectId), store: st,
                                        asText: true, heard: rec?.heard ?? "", voiceId: rec?.voiceId)
            }
            return
        }
        guard let api = store.api else { return }
        store.add(t)
        dismiss()
        onCreated(id)
        Task {
            do {
                let full = await files.composeWhenReady(text)
                _ = try await api.newTask(prompt: full, cwd: incognito ? "" : cwd, place: place.isEmpty ? nil : place, id: id, incognito: incognito,
                                       provider: pick?.provider, model: pick?.model, traits: picks, projectId: projectId)
                if projectId != nil { store.projectsDue() }
                _ = await store.refresh()
            } catch {
                // The answer may be what got lost: when the server knows the id, the task did start.
                if await api.taskExists(id) == true {
                    _ = await store.refresh()
                    return
                }
                store.drop(id)
                let why = tr("The task did not start: {message}", ["message": error.localizedDescription])
                store.waitingDrafts.append(WaitingDraft(text: text, id: id, projectId: incognito ? nil : projectId, error: why))
                store.failure = why
            }
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject var store: Store
    @AppStorage(Store.autoNextKey) private var autoNext = false
    @AppStorage(LinkOpening.key) private var linksInApp = false
    /// Settings › Tasks and replies. `-demoBehavior 1` opens it (screenshots).
    @State private var showBehavior = UserDefaults.standard.bool(forKey: "demoBehavior")
    /// Settings › Environments (the map). `-demoEnvironments 1` opens it (screenshots).
    @State private var showEnvironments = UserDefaults.standard.bool(forKey: "demoEnvironments")
    /// Settings › Profile (name, language, notifications). `-demoNotifications 1` opens it (screenshots).
    @State private var showProfile = UserDefaults.standard.bool(forKey: "demoNotifications")
    /// Server mode: the computer's state for the Your computer row (the page itself is MacView).
    @State private var mac: MacPage?
    /// The server's updates, for the General row's short state (ServerInfo.summary).
    @State private var serverUpdate: ServerUpdate?
    /// SERVER = DESKTOP = MOBILE: set when this app is not on the server's channel (server/track.ts).
    @State private var track: TrackReport?
    /// The side products' switches and use: Chat apps shows while the personal assistant is on and a messenger is offered.
    @State private var facts: FeatureFacts?
    /// Keys that need the person (a missing value, a failed check), for the Keys row.
    @State private var keysNeed = 0
    @Environment(\.dismiss) private var dismiss

    /// In the Settings tab of the list (its own stack is the list's): a large title and no Done.
    var inTab = false

    var body: some View {
        if inTab { content } else { NavigationStack { content } }
    }

    private var isDemo: Bool { store.pairing?.isDemo == true }

    private var content: some View {
        // The same tree as the web's Settings (web/settings.cases.json, SettingsTree.swift): the profile on top, then
        // the groups Preferences, AI, Access, Devices and Taskdesk with their sections in order.
        Form {
            Section {
                Button { showProfile = true } label: { profileCard }
                    .foregroundStyle(Palette.ink)
            }
            ForEach(SettingsTree.groups, id: \.self) { group in
                let rows = SettingsTree.sections(in: group).filter { shows($0) }
                if !rows.isEmpty {
                    Section {
                        ForEach(rows, id: \.id) { e in row(e) }
                    } header: { Text(tr(group)) }
                }
            }
        }
        .navigationTitle(tr("Settings"))
        .task { if Host.isServer, let api = store.api { mac = try? await api.mac() } }
        .task { if Host.isServer, !isDemo, let api = store.api { serverUpdate = try? await api.serverUpdate() } }
        .task { if !isDemo, let api = store.api { track = try? await api.track() } }
        .task { if !isDemo, let api = store.api { facts = try? await FeatureFacts.load(api) } }
        .task { if !isDemo, let api = store.api { keysNeed = (try? await api.secretsNeeds()) ?? 0 } }
        .navigationDestination(isPresented: $showBehavior) { BehaviorView() }
        .navigationDestination(isPresented: $showEnvironments) { DevicesView() }
        .navigationDestination(isPresented: $showProfile) { ProfileView() }
        .navigationBarTitleDisplayMode(inTab ? .large : .inline)
        .toolbar { if !inTab { ToolbarItem(placement: .confirmationAction) { Button(tr("Done")) { dismiss() } } } }
    }

    /// Runtime conditions only hide a section, never move it (the spec's rule).
    private func shows(_ e: SettingsTree.Entry) -> Bool {
        switch e.id {
        // Only with a paired computer: pairing starts on the computer, and without one this row has nothing to do.
        case "mac": return Host.isServer && mac?.paired != nil
        case "connectors": return store.pairing != nil && !isDemo
        // Only when the server has protected connectors or website logins (older servers: always).
        case "passwords": return store.showProtected
        // The pages below talk to the server; the demo has none of their calls.
        case "features", "memory", "secrets", "webhooks": return store.pairing != nil && !isDemo
        // Like the web: only while the personal assistant is on and this server offers a messenger.
        case "chats": return !isDemo && facts.map { !ChatApp.list($0).isEmpty } == true
        // The server browser; a single computer's agents use that computer's own Chrome, set up there.
        case "browser": return Host.isServer && !isDemo
        // Admins of a shared server only (GET/POST /api/people-admin refuse everyone else).
        case "people": return store.multiplayer && store.me?.admin == true && !isDemo
        default: return true
        }
    }

    @ViewBuilder private func row(_ e: SettingsTree.Entry) -> some View {
        switch e.id {
        case "behavior":
            NavigationLink { BehaviorView() } label: { rowLabel(e, value: behaviorSummary) }
        case "voice":
            NavigationLink { VoiceView() } label: { rowLabel(e, value: store.me?.voice == false ? tr("Off") : nil) }
        case "accounts":
            NavigationLink { AIModelsView() } label: { rowLabel(e) }
        case "connectors":
            NavigationLink { LoginsView() } label: {
                HStack {
                    Label(tr(e.key), systemImage: e.icon)
                    Spacer()
                    if store.brokenLogins > 0 { Text(tr("{n} need you", ["n": store.brokenLogins])).font(.caption.weight(.semibold)).foregroundStyle(.red) }
                }
            }
        case "passwords":
            NavigationLink { VaultView() } label: { rowLabel(e) }
        case "mac":
            NavigationLink { MacView() } label: { rowLabel(e, value: mac?.online == true ? tr("Connected") : tr("Offline")) }
        case "places":
            NavigationLink { DevicesView() } label: { rowLabel(e) }
        case "general":
            NavigationLink { ServerView() } label: {
                HStack {
                    Label(tr(e.key), systemImage: e.icon)
                    Spacer()
                    if track?.mismatch == true {
                        Text(tr("Not on the server's channel")).font(.caption).foregroundStyle(Color.orange).lineLimit(1)
                    } else if !isDemo, store.pairing != nil {
                        Text(ServerInfo.summary(offline: store.offline, update: serverUpdate, behind: serverUpdate?.version?.behind))
                            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
        case "usage":
            NavigationLink { UsageReportView() } label: { rowLabel(e) }
        case "care":
            NavigationLink { CareView() } label: { rowLabel(e) }
        case "features":
            NavigationLink { FeaturesView() } label: { rowLabel(e) }
        case "memory":
            NavigationLink { MemoryView() } label: { rowLabel(e) }
        case "chats":
            NavigationLink { ChatAppsView() } label: {
                let apps = facts.map(ChatApp.list) ?? []
                let linked = apps.filter { $0.state == tr("Linked") }.count
                HStack {
                    Label(tr(e.key), systemImage: e.icon)
                    Spacer()
                    if apps.contains(where: \.warn) {
                        Text(tr("Needs you")).font(.caption.weight(.semibold)).foregroundStyle(.red)
                    } else if linked > 0 {
                        Text(tr("{n} linked", ["n": linked])).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        case "secrets":
            NavigationLink { SecretsView() } label: {
                HStack {
                    Label(tr(e.key), systemImage: e.icon)
                    Spacer()
                    if keysNeed > 0 { Text(tr("{n} need you", ["n": keysNeed])).font(.caption.weight(.semibold)).foregroundStyle(.red) }
                }
            }
        case "webhooks":
            NavigationLink { WebhooksView() } label: { rowLabel(e) }
        case "browser":
            NavigationLink { AgentBrowserView() } label: { rowLabel(e) }
        case "people":
            NavigationLink { PeopleView() } label: { rowLabel(e) }
        default:
            EmptyView()
        }
    }

    private func rowLabel(_ e: SettingsTree.Entry, value: String? = nil) -> some View {
        HStack {
            Label(tr(e.key), systemImage: e.icon)
            Spacer()
            if let value { Text(value).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
        }
    }

    /// The profile card at the top: the person's picture or initial, their name, and what the page holds.
    private var profileCard: some View {
        let name = store.me?.shownName
        return HStack(spacing: 12) {
            if let id = store.me?.person, let p = store.people[id] {
                PersonAvatar(person: p, size: 40)
            } else if let name {
                PersonAvatar(person: PersonItem(id: "me", name: name, color: nil, avatar: nil), size: 40)
            } else {
                Image(systemName: "person.crop.circle.fill").resizable().scaledToFit().frame(width: 40, height: 40).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(name ?? tr("Add your name")).font(.headline).lineLimit(1)
                Text(tr(SettingsTree.profileSub)).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(.vertical, 2)
    }

    /// The Behavior row's hint: what differs from the defaults, else "Default".
    private var behaviorSummary: String {
        var on: [String] = []
        if autoNext { on.append(tr("Next task")) }
        if store.me?.workingChip == true { on.append(tr("Working chip")) }
        if store.me?.voice == false { on.append(tr("Voice off")) }
        if linksInApp { on.append(tr("Links in app")) }
        return on.isEmpty ? tr("Default") : on.joined(separator: " · ")
    }
}

/// Settings › Profile: who you are (name, sign-in, language, task names) and this phone's notifications (the main
/// switch, then one switch per kind). The web's Settings › Profile is the same page (web/settings.cases.json).
struct ProfileView: View {
    @EnvironmentObject var store: Store
    @ObservedObject private var push = Push.shared
    @ObservedObject private var l10n = L10n.shared
    @State private var testResult: String?
    @State private var error: String?
    @State private var nameDraft = ""
    @FocusState private var nameFocused: Bool
    private typealias P = SettingsTree.Profile

    var body: some View {
        Form {
            Section {
                // The person's own name (POST /api/settings/name), saved when the field is left or on Return.
                LabeledContent(tr(P.name)) {
                    TextField(tr("Add your name"), text: $nameDraft)
                        .multilineTextAlignment(.trailing)
                        .textContentType(.name)
                        .submitLabel(.done)
                        .focused($nameFocused)
                        .onSubmit { Task { await saveName() } }
                        .disabled(store.api == nil)
                }
                // The person's picture, on a shared server only (the web's Profile picture row).
                if store.me?.multiplayer == true { ProfilePictureRow { error = $0 } }
                if let me = store.me, me.multiplayer, let who = me.person ?? me.name {
                    LabeledContent(tr(P.signedInAs), value: me.admin == true ? tr("{name} · admin", ["name": who]) : who)
                }
                Picker(tr(P.language), selection: Binding(get: { l10n.lang }, set: { l in Task { await setLanguage(l) } })) {
                    Text("English").tag(Lang.en) // i18n-ignore: a language's own name, the same in every language
                    Text("Deutsch").tag(Lang.de) // i18n-ignore
                }
                if let on = store.me?.namesInAppLanguage {
                    Toggle(tr(P.namesInAppLanguage), isOn: Binding(get: { on }, set: { v in Task { await setNamesInAppLanguage(v) } }))
                        .tint(Palette.live)
                }
            } footer: {
                Text(error ?? tr("Your name is what agents call you. Language and task names: on all your devices."))
            }
            Section {
                Toggle(tr(P.notifications), isOn: Binding(get: { push.enabled && push.permission != .denied }, set: { on in
                    if on && push.permission == .denied {
                        if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
                    } else {
                        testResult = nil
                        Task { await push.setEnabled(on) }
                    }
                }))
                .tint(Palette.live) // the global tint (ink) is near white in dark mode: the white knob would vanish
                if let problem = pushProblem { LabeledContent(tr("Status"), value: problem) }
                if push.permission == .denied {
                    Button(tr("Open iOS Settings")) { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }
                } else if push.enabled && !push.buildHasNoPush {
                    Button(tr("Send a test notification")) { Task { testResult = await push.test() } }
                }
            } header: { Text(tr(P.notifications)) } footer: {
                Text(testResult ?? (push.buildHasNoPush
                    ? tr("This build of the app has no push notifications (it was built without a paid Apple developer team). Everything else works: open the app to see what needs you. For push, build it with a paid team and give Taskdesk an Apple push key (docs/iphone.md).")
                    : push.serverReady == false && push.enabled
                    ? tr("Taskdesk cannot reach this phone: it has no Apple push key for this app and its push relay is off or not reachable. Its admin adds a key with scripts/push-key.sh or leaves TASKDESK_PUSH_RELAY on (docs/iphone.md). Open the app to see what needs you.")
                    : push.enabled ? tr("A tap opens the task or the request.") : tr("Off: Taskdesk sends this {device} no notifications. Requests for your computer and protected accounts still wait in the app.", ["device": Device.name])))
            }
            if push.enabled && push.permission != .denied && !push.buildHasNoPush {
                Section {
                    ForEach(Push.kinds) { k in
                        Toggle(isOn: Binding(get: { !push.off.contains(k.id) }, set: { on in Task { await push.setKind(k.id, on: on) } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(k.title)
                                Text(k.detail).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .tint(Palette.live)
                    }
                } header: { Text(tr(P.reaches)) } footer: {
                    Text(tr("What you turn off still waits in the app. This device only."))
                }
            }
        }
        .navigationTitle(tr(SettingsTree.profileLabel))
        .navigationBarTitleDisplayMode(.inline)
        .task { await push.refreshPermission() }
        .onAppear { nameDraft = store.me?.shownName ?? "" }
        // The page opened before the server said who the phone is (or the name changed elsewhere): the field follows,
        // unless the person is typing in it.
        .onChange(of: store.me?.shownName) { _, name in if !nameFocused { nameDraft = name ?? "" } }
        .onChange(of: nameFocused) { _, focused in if !focused { Task { await saveName() } } }
    }

    /// Saves the name when it changed; a refused name (empty, two lines, another person's) goes back with the server's words.
    private func saveName() async {
        let next = nameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api = store.api, !next.isEmpty, next != store.me?.shownName else { return }
        error = nil
        do {
            store.me?.name = try await api.setName(next)
        } catch {
            nameDraft = store.me?.shownName ?? ""
            self.error = error.localizedDescription
        }
    }

    /// Only what needs saying next to the switch (nil: all fine).
    private var pushProblem: String? {
        switch push.permission {
        case .denied: return tr("Off in iOS Settings")
        case .notDetermined: return push.enabled ? tr("Not asked yet") : nil
        default:
            if !push.enabled { return nil }
            if push.buildHasNoPush { return tr("Not in this build") }
            if let p = push.problem { return tr("No push: {problem}", ["problem": p]) }
            if push.serverReady == false { return tr("Taskdesk has no push key") }
            return nil
        }
    }

    /// The app's language, the person's own setting on the server (the same as the web's). Instant: the app switches
    /// at once; a failed call switches it back and shows the error.
    private func setLanguage(_ next: Lang) async {
        let before = l10n.lang
        guard next != before else { return }
        error = nil
        L10n.shared.set(next)
        store.me?.language = next.rawValue
        guard let api = store.api, store.me != nil else { return }
        do {
            try await api.setLanguage(next.rawValue)
        } catch {
            L10n.shared.set(before)
            store.me?.language = before.rawValue
            self.error = error.localizedDescription
        }
    }

    /// Instant like setLanguage.
    private func setNamesInAppLanguage(_ on: Bool) async {
        guard let api = store.api, let before = store.me?.namesInAppLanguage else { return }
        store.me?.namesInAppLanguage = on
        error = nil
        do {
            store.me?.namesInAppLanguage = try await api.setNamesInAppLanguage(on: on)
        } catch {
            store.me?.namesInAppLanguage = before
            self.error = error.localizedDescription
        }
    }
}

/// Settings › Tasks and replies: every switch of how Taskdesk acts, on one page (they used to fill the Settings list). Its groups
/// and rows are the spec's (SettingsTree.Behavior, web/settings.cases.json).
struct BehaviorView: View {
    @EnvironmentObject var store: Store
    @AppStorage(Store.autoNextKey) private var autoNext = false
    @AppStorage(Store.chatFullscreenKey) private var chatFullscreen = false
    @AppStorage(LinkOpening.key) private var linksInApp = false
    @AppStorage(QuickLink.key) private var quickLink = QuickLink.fallback
    @AppStorage(Haptics.key) private var haptics = true
    @State private var chipError: String?
    @State private var voiceError: String?
    /// The person's own switches on the server (urgency, Bots, only my tasks, default folder, follow-ups, runs, compact).
    @State private var personal: PersonalSettings?
    @State private var personalError: String?
    private typealias B = SettingsTree.Behavior

    var body: some View {
        Form {
            Section {
                if personal != nil {
                    Toggle(tr(B.sortByUrgency), isOn: personalBinding(\.smartOrder, "smartOrder"))
                        .tint(Palette.live)
                }
                Toggle(tr(B.nextTask), isOn: $autoNext)
                    .tint(Palette.live)
                if store.me != nil {
                    Toggle(tr(B.workingSeparately), isOn: Binding(get: { store.me?.workingChip == true }, set: { on in Task { await setWorkingChip(on: on) } }))
                        .tint(Palette.live)
                }
                if personal != nil {
                    Toggle(tr(B.showBots), isOn: personalBinding(\.bots, "bots"))
                        .tint(Palette.live)
                    // Only on a shared server, where the list has a Mine / Everyone switch.
                    if store.me?.multiplayer == true {
                        Toggle(tr(B.onlyMine), isOn: personalBinding(\.onlyMine, "onlyMine"))
                            .tint(Palette.live)
                    }
                }
            } header: { Text(tr(B.taskList)) } footer: {
                Text(chipError ?? personalError ?? tr("Next task: after a decision, the next task that needs you opens by itself. This device only. Working: its own chip next to Needs you. On all your devices.") + " " + tr("Urgency: the most important tasks in Needs you come first. Bots: off hides them for you, your Bots keep waking up. Only my tasks: no Mine / Everyone switch."))
            }
            if let p = personal {
                Section {
                    DefaultFolderRow(value: p.defaultFolder) { path in Task { await setPersonal("defaultFolder", path.map { $0 as Any } ?? NSNull()) } }
                    Toggle(tr(B.sameTask), isOn: personalBinding(\.sameTask, "sameTask"))
                        .tint(Palette.live)
                } header: { Text(tr(B.agents)) } footer: {
                    Text(tr("Default folder: new tasks with the Automatic folder start here when your message names no project. Follow-ups: agents start no new task for a follow-up and propose no splits. On all your devices."))
                }
            }
            Section {
                if store.me != nil {
                    Toggle(tr(B.voiceInput), isOn: Binding(get: { store.me?.voice != false }, set: { on in Task { await setVoice(on: on) } }))
                        .tint(Palette.live)
                }
                Picker(tr(B.openLinks), selection: $linksInApp) {
                    Text(tr("In your browser")).tag(false)
                    Text(tr("In the app")).tag(true)
                }
            } header: { Text(tr(B.input)) } footer: {
                Text(voiceError ?? tr("Voice input: the mic in the reply box and in New task. On all your devices. Links open in your browser or above the chat; hold a link to open it the other way once. This device only."))
            }
            Section {
                Toggle(tr(B.fullWidth), isOn: $chatFullscreen)
                    .tint(Palette.live)
                Toggle(tr(B.haptics), isOn: $haptics)
                    .tint(Palette.live)
                HStack {
                    Text(tr(B.quickLink))
                    TextField("https://…", text: $quickLink).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .multilineTextAlignment(.trailing)
                }
            } header: { Text(tr(B.thisDevice)) } footer: {
                Text(tr("Full width: on a wide screen a task opens with the chat over the whole width. Quick link: a page one tap away in the list, e.g. your intranet. This device only."))
            }
            if personal != nil {
                Section {
                    Toggle(tr(B.quietFyi), isOn: personalBinding(\.quietFyi, "quietFyi"))
                        .tint(Palette.live)
                    Picker(tr(B.compactAt), selection: personalBinding(\.fullContext, "fullContext")) {
                        Text("400k").tag(false)
                        Text("1M").tag(true)
                    }
                } header: { Text(tr(B.advanced)) } footer: {
                    Text(tr("Runs: a workflow run or a Bot's wake-up with only a low-impact report goes back to Scheduled or Bots; the report stays in its chat. Compact: 400k is cheaper and faster per request, 1M keeps more context and uses more of the limits. On all your devices."))
                }
            }
        }
        .navigationTitle(tr(SettingsTree.entry("behavior").key))
        .navigationBarTitleDisplayMode(.inline)
        .task { personal = try? await store.api?.personalSettings() }
    }

    /// A switch of the person's own settings: moves at once, a failed call moves it back and shows the error.
    private func personalBinding(_ path: WritableKeyPath<PersonalSettings, Bool>, _ key: String) -> Binding<Bool> {
        Binding(get: { personal?[keyPath: path] ?? false }, set: { on in Task { await setPersonal(key, on, path: path) } })
    }

    private func setPersonal(_ key: String, _ value: Any, path: WritableKeyPath<PersonalSettings, Bool>? = nil) async {
        guard let api = store.api, let before = personal else { return }
        if let path, let on = value as? Bool { personal?[keyPath: path] = on }
        personalError = nil
        do {
            personal = try await api.setPersonal(key, value)
            // The Bots tab and the list's people come and go with these: read what the server answers for this phone again.
            if key == "bots" || key == "onlyMine" { await store.loadMe() }
        } catch {
            personal = before
            personalError = error.localizedDescription
        }
    }

    /// Instant like setWorkingChip.
    private func setVoice(on: Bool) async {
        guard let api = store.api, store.me != nil else { return }
        let before = store.me?.voice
        store.me?.voice = on
        voiceError = nil
        do {
            store.me?.voice = try await api.setVoice(on: on)
        } catch {
            store.me?.voice = before
            voiceError = error.localizedDescription
        }
    }

    /// Instant: the switch moves at once; a failed call moves it back and shows the error.
    private func setWorkingChip(on: Bool) async {
        guard let api = store.api, let before = store.me?.workingChip else { return }
        store.me?.workingChip = on
        chipError = nil
        do {
            store.me?.workingChip = try await api.setWorkingChip(on: on)
        } catch {
            store.me?.workingChip = before
            chipError = error.localizedDescription
        }
    }
}

/// Settings › Dictation: who makes the final text of a dictation and the quick preview while you speak (both this phone's
/// own). Voice input itself is switched in Tasks and replies; the page shows always and says when it is off.
struct VoiceView: View {
    @EnvironmentObject var store: Store
    @ObservedObject private var liveText = LiveText.shared
    @AppStorage(SpeechToText.key) private var speechToText = SpeechToText.standard
    /// The person's languages, dictionary and snippets on the server (GET /api/speech/prefs).
    @State private var prefs: DictationPrefs.Prefs?
    @State private var appLanguage = "en"
    @State private var loadError: String?
    private typealias V = SettingsTree.Voice

    var body: some View {
        Form {
            if store.me?.voice == false {
                Section { Text(tr("Voice input is off (Settings › Tasks and replies).")).foregroundStyle(.secondary) }
            }
            Section {
                Picker(tr(V.transcribeWith), selection: $speechToText) {
                    Text(Host.isServer ? tr("Taskdesk (server)") : tr("Taskdesk (your computer)")).tag(SpeechToText.taskdesk)
                    Text(SpeechToText.deviceAvailable ? tr("This {device} (Apple, on device)", ["device": Device.name]) : tr("This {device} · Needs iOS 26", ["device": Device.name])).tag(SpeechToText.device)
                }
                .disabled(!SpeechToText.deviceAvailable)
                DictationTestRow()
                if prefs != nil {
                    NavigationLink {
                        DictationLanguagesView(appLanguage: appLanguage, languages: Binding(get: { prefs?.languages ?? [] }, set: { prefs?.languages = $0 }))
                    } label: {
                        LabeledContent(tr(V.languages), value: DictationLanguagesView.summary(prefs?.languages ?? [], app: appLanguage))
                    }
                }
                Picker(tr(V.liveText), selection: $liveText.language) { ForEach(LiveText.languages, id: \.id) { Text($0.name).tag($0.id) } }
            } footer: {
                Text(loadError ?? note)
            }
            if prefs != nil {
                DictionarySection(words: Binding(get: { prefs?.words ?? [] }, set: { prefs?.words = $0 }))
                SnippetsSection(snippets: Binding(get: { prefs?.snippets ?? [] }, set: { prefs?.snippets = $0 }))
            }
        }
        .navigationTitle(tr(SettingsTree.entry("voice").key))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard let api = store.api else { return }
            do {
                let p = try await api.dictationPrefs()
                prefs = p.prefs
                appLanguage = p.appLanguage
            } catch {
                loadError = error.localizedDescription
            }
        }
    }

    /// The footer: what each row does, and the scope.
    private var note: String {
        let s = tr("Speech service: who makes the final text. On this {device}, Apple's speech to text makes it and Taskdesk gets only the text; voice messages are always transcribed by Taskdesk. Live text: a quick preview in this language while you speak. This device only.", ["device": Device.name])
        return SpeechToText.deviceAvailable ? s : s + " " + tr("Needs iOS 26.")
    }
}

/// The privacy policy's address (the same page as Android's ui/Privacy.kt and the website's privacy.html).
enum Privacy {
    static let url = URL(string: "https://taskdesk.dev/privacy.html")!
}
