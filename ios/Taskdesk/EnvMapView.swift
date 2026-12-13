import SwiftUI

/// Settings › Environments as a map (the web's EnvironmentsMap.tsx; rules in EnvMap.swift, cases web/envmap.cases.json): the device
/// you use on top, this server under it, the other environments below. Each line says how it connects (green: in use, grey:
/// standby, dashed: offline). Drag to move, pinch to zoom, the button to fit; tap a machine for its details and actions.
struct EnvMapView: View {
    let places: [PlaceItem]?
    let admin: Bool
    let route: String
    let onDefault: (PlaceItem) -> Void
    let onRemove: (PlaceItem) -> Void

    @State private var v = EnvMap.View(s: 1, x: 0, y: 0)
    @State private var moved = false
    @State private var size = CGSize.zero
    @State private var panStart: EnvMap.View?
    @State private var pinchStart: EnvMap.View?
    @State private var q = ""
    @State private var sel: String?
    @State private var confirmRemove: String?

    private var graph: EnvMap.Graph {
        EnvMap.buildGraph(places: places ?? [], clientName: tr("This device"), clientIcon: "phone", route: tr(route), hubFallback: tr("This server"))
    }
    private var layout: EnvMap.Layout { EnvMap.layout(graph) }
    private var canvasH: Double { min(560, layout.height + 16) }
    private var found: Set<String> { EnvMap.match(graph.nodes, q) }
    private var searching: Bool { !q.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(Palette.inkFaint)
                TextField(tr("Find an environment"), text: $q).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit { sel = graph.nodes.first { $0.kind != .client && found.contains($0.id) }?.id }
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(Palette.surfaceHover, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

            canvas
            footer
            detail
        }
        .padding(.vertical, 6)
    }

    private var canvas: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                if places == nil {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    stage.scaleEffect(v.s, anchor: .topLeading).offset(x: v.x, y: v.y)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            .clipped()
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 4)
                    .onChanged { g in
                        let b = panStart ?? v
                        panStart = b
                        moved = true
                        v = EnvMap.View(s: b.s, x: b.x + g.translation.width, y: b.y + g.translation.height)
                    }
                    .onEnded { _ in panStart = nil }
            )
            .simultaneousGesture(
                MagnifyGesture()
                    .onChanged { g in
                        let b = pinchStart ?? v
                        pinchStart = b
                        moved = true
                        v = EnvMap.zoom(b, factor: g.magnification, at: (geo.size.width * g.startAnchor.x, geo.size.height * g.startAnchor.y))
                    }
                    .onEnded { _ in pinchStart = nil }
            )
            .onAppear { size = geo.size; if !moved { fit() } }
            .onChange(of: geo.size) { _, s in size = s; if !moved { fit() } }
            .onChange(of: layout.height) { _, _ in if !moved { fit() } }
        }
        .frame(height: canvasH)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.line.opacity(0.7), lineWidth: 0.5))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("Map of the environments"))
    }

    private var stage: some View {
        let l = layout
        return ZStack(alignment: .topLeading) {
            ForEach(Array(l.edges.enumerated()), id: \.offset) { _, e in
                let dim = searching && !(found.contains(e.edge.from) && found.contains(e.edge.to))
                Path { p in
                    p.move(to: CGPoint(x: e.from.x, y: e.from.y))
                    if let c = e.corner { p.addLine(to: CGPoint(x: c.x, y: c.y)) }
                    p.addLine(to: CGPoint(x: e.to.x, y: e.to.y))
                }
                .stroke(lineColor(e.edge.state), style: StrokeStyle(lineWidth: e.edge.state == .use ? 2 : 1.5, lineCap: .round, lineJoin: .round, dash: e.edge.state == .off ? [5, 4] : []))
                .opacity(dim ? 0.25 : 1)
            }
            ForEach(Array(l.edges.enumerated()), id: \.offset) { _, e in
                if let m = e.mid {
                    Text(tr(e.edge.label)).font(.caption2.weight(.medium)).foregroundStyle(lineColor(e.edge.state))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Palette.surface, in: Capsule())
                        .position(x: m.x, y: m.y)
                }
            }
            ForEach(graph.nodes) { n in
                if let b = l.boxes[n.id] { nodeView(n, b) }
            }
        }
        .frame(width: l.width, height: l.height, alignment: .topLeading)
    }

    private func nodeView(_ n: EnvMap.Node, _ b: EnvMap.Box) -> some View {
        let dim = searching && !found.contains(n.id)
        return Button { sel = sel == n.id ? nil : n.id } label: {
            HStack(spacing: 10) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: icon(n.icon)).font(.title3).foregroundStyle(Palette.ink).frame(width: 28, height: 28)
                    if n.kind != .client { Circle().fill(dotColor(n.state)).frame(width: 9, height: 9).overlay(Circle().strokeBorder(Palette.surface, lineWidth: 1.5)).offset(x: 3, y: -2) }
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(n.name).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                    if n.kind != .client { Text(sub(n)).font(.caption2).foregroundStyle(Palette.inkMuted).lineLimit(1) }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .frame(width: b.w, height: b.h)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(sel == n.id ? Palette.ink : Palette.line, lineWidth: sel == n.id ? 1.5 : 1))
        }
        .buttonStyle(.plain)
        .opacity(dim ? 0.3 : 1)
        .accessibilityLabel("\(n.name), \(tr(stateText(n.state)))")
        .position(x: b.x + b.w / 2, y: b.y + b.h / 2)
    }

    private var footer: some View {
        VStack(spacing: 8) {
            HStack(spacing: 14) {
                ForEach([EnvMap.LinkState.use, .standby, .off], id: \.rawValue) { s in
                    HStack(spacing: 4) {
                        Path { p in p.move(to: CGPoint(x: 0, y: 3)); p.addLine(to: CGPoint(x: 20, y: 3)) }
                            .stroke(lineColor(s), style: StrokeStyle(lineWidth: 2, dash: s == .off ? [4, 3] : [])).frame(width: 20, height: 6)
                        Text(tr(stateText(s))).font(.caption2).foregroundStyle(Palette.inkMuted).lineLimit(1).fixedSize()
                    }
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                Button { zoom(1 / 1.2) } label: { Image(systemName: "minus").frame(maxWidth: .infinity) }.accessibilityLabel(tr("Zoom out"))
                Button { zoom(1.2) } label: { Image(systemName: "plus").frame(maxWidth: .infinity) }.accessibilityLabel(tr("Zoom in"))
                Button { fit() } label: { Image(systemName: "arrow.up.left.and.arrow.down.right").frame(maxWidth: .infinity) }.accessibilityLabel(tr("Fit the map"))
            }
            .buttonStyle(.bordered).controlSize(.small).tint(Palette.inkMuted)
        }
    }

    @ViewBuilder private var detail: some View {
        let machines = graph.nodes.filter { $0.kind != .client }
        let online = machines.filter { $0.state != .off }.count
        let node = graph.nodes.first { $0.id == sel }
        VStack(alignment: .leading, spacing: 8) {
            if let n = node, n.kind != .client {
                HStack(spacing: 6) {
                    Text(n.name).font(.headline)
                    Text(tr(stateText(n.state))).font(.caption2.weight(.semibold)).foregroundStyle(n.state == .use ? Palette.live : Palette.inkMuted)
                    if n.isDefault { Text(tr("New tasks run here")).font(.caption2.weight(.semibold)).foregroundStyle(Palette.inkMuted) }
                }
                if let p = n.place {
                    let line = [p.subtitle, p.ssh.map { "ssh \($0)" }].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                    if !line.isEmpty { Text(line).font(.caption).foregroundStyle(Palette.inkMuted) }
                    HStack {
                        if admin && !n.isDefault && p.mac != true { Button(tr("Use for new tasks")) { onDefault(p) }.buttonStyle(.borderedProminent).tint(Palette.ink) }
                        if admin && p.ssh != nil && n.tasks == 0 {
                            Button(confirmRemove == n.id ? tr("Tap again to remove") : tr("Remove"), role: .destructive) {
                                if confirmRemove == n.id { confirmRemove = nil; sel = nil; onRemove(p) } else { confirmRemove = n.id }
                            }.buttonStyle(.bordered)
                        }
                    }
                    .controlSize(.small)
                }
            } else {
                Text(machines.count == 1 ? tr("1 environment") : tr("{n} environments", ["n": machines.count])) +
                    Text(machines.isEmpty ? "" : " · " + tr("{n} online", ["n": online])) +
                    Text(node?.kind == .client ? " · " + tr("You use Taskdesk on this device; it reaches {hub} over {route}.", ["hub": graph.nodes[1].name, "route": graph.edges[0].label]) : "")
            }
        }
        .font(.caption).foregroundStyle(Palette.inkMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: sel) { _, _ in confirmRemove = nil }
        .accessibilityElement(children: .contain)
    }

    private func fit() {
        moved = false
        v = EnvMap.fit(view: (size.width, canvasH), content: (layout.width, layout.height))
    }
    private func zoom(_ f: Double) {
        moved = true
        v = EnvMap.zoom(v, factor: f, at: (size.width / 2, canvasH / 2))
    }
    private func sub(_ n: EnvMap.Node) -> String {
        var s = n.place?.status?.ok == false ? tr("Offline") : n.tasks > 0 ? (n.tasks == 1 ? tr("1 task running") : tr("{n} tasks running", ["n": n.tasks])) : tr("Standby")
        if n.kind == .env, let via = n.via { s = tr(via) + " · " + s }
        if n.isDefault { s += " · " + tr("New tasks") }
        return s
    }
    private func icon(_ i: String) -> String { ["laptop": "laptopcomputer", "globe": "globe", "phone": "iphone", "server": "server.rack"][i] ?? "server.rack" }
    private func stateText(_ s: EnvMap.LinkState) -> String { ["use": "In use", "standby": "Standby", "off": "Offline"][s.rawValue] ?? "" }
    private func lineColor(_ s: EnvMap.LinkState) -> Color { s == .use ? Palette.live : Palette.inkFaint }
    private func dotColor(_ s: EnvMap.LinkState) -> Color { s == .use ? Palette.live : s == .off ? Palette.danger : Palette.inkFaint }
}
