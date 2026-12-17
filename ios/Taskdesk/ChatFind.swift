import SwiftUI

/// Find text in an open chat (port of web/find.ts and web/ChatFind.tsx).
enum ChatFind {
    /// Lower case with Turkish İ and ı folded to i (matching web/find.ts `fold`).
    static func fold(_ s: String) -> String {
        s.replacingOccurrences(of: "İ", with: "i")
            .replacingOccurrences(of: "ı", with: "i")
            .lowercased()
    }

    /// Searchable text of one event (messages, cards, status, tool summaries).
    static func searchableText(_ e: ChatEvent) -> String {
        var parts: [String] = []
        if let t = e.text, !t.isEmpty { parts.append(t) }
        if let q = e.question, !q.isEmpty { parts.append(q) }
        if let c = e.context, !c.isEmpty { parts.append(c) }
        if let s = e.summary, !s.isEmpty { parts.append(s) }
        if let l = e.label, !l.isEmpty { parts.append(l) }
        if let r = e.reason, !r.isEmpty { parts.append(r) }
        if let opts = e.options {
            for o in opts {
                parts.append(o.label)
                if let d = o.description { parts.append(d) }
            }
        }
        return parts.joined(separator: "\n")
    }

    /// Whether a single chat row (or any row inside a folded turn) matches `q`.
    private static func rowMatches(_ r: ChatRow, query q: String) -> Bool {
        switch r {
        case let .event(e):
            return fold(searchableText(e)).contains(q)
        case let .tools(list):
            return list.contains(where: { fold(searchableText($0)).contains(q) })
        case let .turn(_, inner, _, _, _):
            return inner.contains(where: { rowMatches($0, query: q) })
        case let .fileOverlaps(alerts):
            return alerts.contains(where: { fold(searchableText($0)).contains(q) })
        }
    }

    /// IDs of rows/events that contain `query`, in reading order (oldest to newest).
    static func matchingRowIds(in rows: [ChatRow], query: String) -> [String] {
        let q = fold(query).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return [] }
        return rows.filter { rowMatches($0, query: q) }.map(\.id)
    }

    /// Next match index wrapping around; -1 when there is no match.
    static func step(current: Int, count: Int, by delta: Int) -> Int {
        guard count > 0 else { return -1 }
        if current < 0 { return delta >= 0 ? 0 : count - 1 }
        return ((current + delta) % count + count) % count
    }

    /// Counter text: "3 of 12", "No results", or empty while query is blank.
    static func countLabel(current: Int, count: Int, query: String) -> String {
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "" }
        if count == 0 { return tr("No results") }
        return tr("{n} of {count}", ["n": current + 1, "count": count])
    }
}

/// Find bar shown at the top of an open chat when "Find in chat" is active.
struct ChatFindBar: View {
    @Binding var query: String
    let current: Int
    let total: Int
    let onStep: (Int) -> Void
    let onClose: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        let counter = ChatFind.countLabel(current: current, count: total, query: query)
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").font(.footnote).foregroundStyle(Palette.inkMuted)
                TextField(tr("Find in this chat"), text: $query)
                    .font(.subheadline)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .focused($focused)
                    .onSubmit { onStep(-1) }
                if !counter.isEmpty {
                    Text(counter)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(total == 0 ? Palette.danger : Palette.inkMuted)
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Palette.line, lineWidth: 1))

            Button { onStep(-1) } label: {
                Image(systemName: "chevron.up").font(.subheadline.weight(.semibold))
                    .frame(width: 30, height: 30)
            }
            .disabled(total == 0)
            .accessibilityLabel(tr("Older match"))

            Button { onStep(1) } label: {
                Image(systemName: "chevron.down").font(.subheadline.weight(.semibold))
                    .frame(width: 30, height: 30)
            }
            .disabled(total == 0)
            .accessibilityLabel(tr("Newer match"))

            Button(action: onClose) {
                Image(systemName: "xmark").font(.subheadline.weight(.semibold))
                    .frame(width: 30, height: 30)
            }
            .accessibilityLabel(tr("Close find"))
        }
        .foregroundStyle(Palette.ink)
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Palette.bg)
        .overlay(alignment: .bottom) { Divider() }
        .onAppear { focused = true }
    }
}
