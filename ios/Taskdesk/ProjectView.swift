import SwiftUI
import UniformTypeIdentifiers

/// A project's page (the desktop's web/ProjectPage.tsx): its default working folder, shared instructions,
/// text files, chats (active, then archived, each newest first: Projects.chatSplit), Project settings, Remove project
/// and New chat in it. Opened from a project's head in the task list.
struct ProjectView: View {
    let project: ProjectsInfo.Project
    let open: (TaskItem) -> Void
    let newTask: () -> Void
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    /// The server's answer (GET /api/tasks?project=), with the archived chats; nil while it loads.
    @State private var loaded: [TaskItem]?
    @State private var failed = false
    @State private var files: [API.ProjectFile] = []
    @State private var filesBusy = false
    @State private var filesError: String?
    @State private var pickingFile = false
    @State private var showEdit = false
    @State private var confirmRemove = false

    private var current: ProjectsInfo.Project {
        store.projects?.project(project.id) ?? project
    }

    /// Live rows win over the loaded ones (titles and states move on while the page is open); a chat moved out of the
    /// project since leaves.
    private var split: (active: [TaskItem], archived: [TaskItem]) {
        let info = store.projects
        let chats = (loaded ?? []).filter { t in
            guard let info else { return true }
            return Projects.projectOf(info, id: t.id, sideOf: t.sideOf) == project.id
        }.map { store.task($0.id) ?? $0 }
        return Projects.chatSplit(chats)
    }

    var body: some View {
        let p = current
        let s = split
        NavigationStack {
            List {
                if let cwd = p.cwd, !cwd.isEmpty {
                    Section(tr("Default working folder")) {
                        Label(cwd, systemImage: "folder").font(.subheadline).foregroundStyle(Palette.inkMuted).textSelection(.enabled)
                    }
                }
                if let text = p.instructions?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                    Section(tr("Project instructions")) {
                        Text(text).font(.subheadline).foregroundStyle(Palette.ink).textSelection(.enabled)
                    }
                }
                if failed {
                    Text(tr("Could not load project chats.")).font(.subheadline).foregroundStyle(.red)
                        .listRowBackground(Color.clear)
                }
                Section {
                    ForEach(s.active) { t in row(t) }
                    if s.active.isEmpty {
                        if loaded == nil && !failed {
                            SkeletonRows(count: 3)
                        } else if loaded != nil {
                            Text(tr("No chats in this project yet.")).font(.subheadline).foregroundStyle(Palette.inkFaint)
                                .frame(maxWidth: .infinity).padding(.vertical, 8)
                        }
                    }
                } header: { Text(tr("Chats")) }
                if !s.archived.isEmpty {
                    Section { ForEach(s.archived) { t in row(t) } } header: { Text(tr("Archived")) }
                }
                Section {
                    ForEach(files) { f in
                        HStack(spacing: 10) {
                            Image(systemName: "paperclip").foregroundStyle(Palette.inkMuted)
                            Text(f.name).font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1)
                            Spacer()
                            Button {
                                Task { await removeFile(f) }
                            } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(Palette.inkFaint)
                            }
                            .buttonStyle(.borderless)
                            .disabled(filesBusy || store.offline)
                            .accessibilityLabel(tr("Remove project file {name}", ["name": f.name]))
                        }
                    }
                    Button {
                        pickingFile = true
                    } label: {
                        Label(tr("Add a text file (up to 24 KB)"), systemImage: "plus")
                    }
                    .disabled(filesBusy || files.count >= 10 || store.offline)
                    if let filesError {
                        Text(filesError).font(.caption).foregroundStyle(.red)
                    }
                } header: {
                    Text(tr("Project files"))
                } footer: {
                    Text(tr("Text the project's chats can read, up to 10 files"))
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Palette.bg)
            .refreshable {
                await load()
                await loadFiles()
            }
            .navigationTitle(p.name)
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Done")) { dismiss() }.keyboardShortcut(.cancelAction)
                }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button(tr("Project settings"), systemImage: "gearshape") { showEdit = true }
                            .disabled(store.offline)
                        Button(tr("Remove project"), systemImage: "trash", role: .destructive) { confirmRemove = true }
                            .disabled(store.offline)
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel(tr("Project settings"))
                }
                ToolbarItem(placement: .primaryAction) {
                    Button { newTask() } label: { Label(tr("New chat in {project}", ["project": p.name]), systemImage: "square.and.pencil") }
                        .keyboardShortcut("n")
                }
            }
            .sheet(isPresented: $showEdit) {
                ProjectEditorSheet(project: p, onRemoved: { dismiss() })
                    .environmentObject(store)
            }
            .alert(tr("Remove project {name}", ["name": p.name]), isPresented: $confirmRemove) {
                Button(tr("Cancel"), role: .cancel) {}
                Button(tr("Remove project"), role: .destructive) {
                    Task {
                        do {
                            try await store.removeProject(id: p.id)
                            dismiss()
                        } catch {
                            store.show(error.localizedDescription)
                        }
                    }
                }
            } message: {
                Text(tr("Remove the project (its chats stay)"))
            }
            .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.plainText, .sourceCode, .json, .commaSeparatedText, .item]) { result in
                switch result {
                case let .success(url):
                    Task { await uploadFile(url) }
                case let .failure(err):
                    filesError = err.localizedDescription
                }
            }
            .task {
                await load()
                await loadFiles()
            }
        }
    }

    private func row(_ t: TaskItem) -> some View {
        Button { open(t) } label: {
            TaskRow(task: t, owner: store.rowOwner(t), unread: store.isUnread(t)).equatable()
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(Palette.surface)
        .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 14))
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            let list = try await api.projectTasks(project.id)
            loaded = list
            failed = false
        } catch is CancellationError {
        } catch {
            failed = true
        }
    }

    private func loadFiles() async {
        guard let api = store.api else { return }
        do {
            files = try await api.projectFiles(project.id)
            filesError = nil
        } catch is CancellationError {
        } catch {
            filesError = tr("Could not load project files.")
        }
    }

    private func uploadFile(_ url: URL) async {
        guard let api = store.api else { return }
        filesBusy = true
        filesError = nil
        defer { filesBusy = false }
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        do {
            let data = try Data(contentsOf: url)
            guard data.count <= 24_000, let text = String(data: data, encoding: .utf8),
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !text.contains("\0") else {
                filesError = tr("Choose a non-empty text file under 24 KB.")
                return
            }
            files = try await api.addProjectFile(project.id, name: url.lastPathComponent, text: text)
        } catch {
            filesError = error.localizedDescription
        }
    }

    private func removeFile(_ file: API.ProjectFile) async {
        guard let api = store.api else { return }
        filesBusy = true
        filesError = nil
        defer { filesBusy = false }
        do {
            files = try await api.removeProjectFile(project.id, fileId: file.id)
        } catch {
            filesError = error.localizedDescription
        }
    }
}

/// Sheet to create a new project or edit an existing project's folder, instructions, icon and color.
struct ProjectEditorSheet: View {
    var project: ProjectsInfo.Project? = nil
    var onCreated: ((String) -> Void)? = nil
    var onRemoved: (() -> Void)? = nil
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var cwd: String
    @State private var instructions: String
    @State private var icon: String
    @State private var color: String
    @State private var saving = false
    @State private var error: String?
    @State private var confirmRemove = false

    init(project: ProjectsInfo.Project? = nil, onCreated: ((String) -> Void)? = nil, onRemoved: (() -> Void)? = nil) {
        self.project = project
        self.onCreated = onCreated
        self.onRemoved = onRemoved
        self._name = State(initialValue: project?.name ?? "")
        self._cwd = State(initialValue: project?.cwd ?? "")
        self._instructions = State(initialValue: project?.instructions ?? "")
        self._icon = State(initialValue: project?.icon ?? "default")
        self._color = State(initialValue: project?.color ?? "default")
    }

    var body: some View {
        NavigationStack {
            Form {
                if project == nil {
                    Section(tr("Project name")) {
                        TextField(tr("Project name"), text: $name)
                            .onChange(of: name) { _, v in if v.count > 40 { name = String(v.prefix(40)) } }
                    }
                }
                Section(tr("Default working folder")) {
                    NavigationLink {
                        FolderSearchView(
                            current: cwd.isEmpty ? nil : cwd,
                            title: tr("Default working folder"),
                            noneLabel: tr("No default folder"),
                            noneValue: nil
                        ) { picked in
                            cwd = picked ?? ""
                        }
                    } label: {
                        LabeledContent(tr("Folder")) {
                            Text(cwd.isEmpty ? tr("No default folder") : DefaultFolderRow.name(cwd))
                                .foregroundStyle(.secondary)
                        }
                    }
                    TextField(tr("Search folders, or type a path"), text: $cwd)
                        .font(.subheadline.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section(tr("Project instructions")) {
                    TextEditor(text: $instructions)
                        .frame(minHeight: 110)
                        .onChange(of: instructions) { _, v in if v.count > 8000 { instructions = String(v.prefix(8000)) } }
                }
                Section {
                    Picker(tr("Project icon"), selection: $icon) {
                        Text(tr("Folder")).tag("default")
                        Text(tr("Star")).tag("star")
                        Text(tr("Code")).tag("code")
                    }
                    Picker(tr("Project color"), selection: $color) {
                        Text(tr("Default")).tag("default")
                        Text(tr("Green")).tag("green")
                        Text(tr("Amber")).tag("amber")
                    }
                }
                if let error {
                    Section {
                        Text(error).foregroundStyle(.red).font(.footnote)
                    }
                }
                if let p = project {
                    Section {
                        Button(tr("Remove project"), role: .destructive) { confirmRemove = true }
                            .disabled(saving || store.offline)
                    } footer: {
                        Text(tr("Remove the project (its chats stay)"))
                    }
                    .alert(tr("Remove project {name}", ["name": p.name]), isPresented: $confirmRemove) {
                        Button(tr("Cancel"), role: .cancel) {}
                        Button(tr("Remove project"), role: .destructive) {
                            Task { await remove(p) }
                        }
                    } message: {
                        Text(tr("Remove the project (its chats stay)"))
                    }
                }
            }
            .navigationTitle(project.map { tr("Edit project {name}", ["name": $0.name]) } ?? tr("New project"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save")) {
                        Task { await save() }
                    }
                    .disabled(saving || store.offline || (project == nil && name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
            }
        }
    }

    private func save() async {
        saving = true
        error = nil
        defer { saving = false }
        let ic = (icon == "star" || icon == "code") ? icon : nil
        let col = (color == "green" || color == "amber") ? color : nil
        do {
            if let p = project {
                try await store.editProject(id: p.id, cwd: cwd.trimmingCharacters(in: .whitespacesAndNewlines), instructions: instructions, icon: ic, color: col)
                dismiss()
            } else {
                let id = try await store.createProject(name: name.trimmingCharacters(in: .whitespacesAndNewlines), cwd: cwd.trimmingCharacters(in: .whitespacesAndNewlines), instructions: instructions, icon: ic, color: col)
                if let id { onCreated?(id) }
                dismiss()
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func remove(_ p: ProjectsInfo.Project) async {
        saving = true
        error = nil
        defer { saving = false }
        do {
            try await store.removeProject(id: p.id)
            dismiss()
            onRemoved?()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
