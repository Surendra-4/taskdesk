import Foundation

/// The phone apps' request rule (docs/mesh.md, "Requests and the connection"; the same rule as Android's
/// api/ConnectionRules.kt, both run every case of web/connection.cases.json): after a request got no answer, whether it
/// goes out again, after how long, and whether the Taskdesk network's node starts again first. A request waits for its
/// answer up to `budget` (a read 20 s, a send 30 s) before the app says the server cannot be reached.
enum ConnectionRules {
    enum Failure: String {
        /// Nothing took the connection: the node's own proxy is gone, or the server's port is closed. Nothing went out.
        case refused
        /// The node's proxy found no path to the server (502 + `X-Taskdesk-Net-Error: unreachable`). Nothing went out.
        case unreachable
        /// The phone has no network. Nothing went out.
        case noNetwork
        /// The node did not start (or is still starting). Nothing went out.
        case start
        /// It went out, but no answer came: a timeout, a lost connection, 502 broken, or cancelled by the app's own reset.
        case noAnswer
    }

    enum Restart: String { case now, ifDue, no }

    struct Plan: Equatable {
        var retry: Bool
        /// Milliseconds before the next try.
        var wait: Int
        var restart: Restart
    }

    static let readBudget = 20_000
    static let sendBudget = 30_000

    static func isRead(_ method: String) -> Bool { method == "GET" || method == "HEAD" }
    static func budget(_ method: String) -> Int { isRead(method) ? readBudget : sendBudget }

    /// The wait before try `attempt + 1`: 0, 0.5, 1, 2, then 3 s.
    static func backoff(_ attempt: Int) -> Int { [0, 500, 1000, 2000, 3000][min(max(attempt - 1, 0), 4)] }

    /// `keyed`: the send carries an Idempotency-Key the server honours (server/idempotency.ts): a repeat does nothing
    /// twice. `attempt`: tries made so far; `elapsed`: ms since the first; `settling`: the phone's network changed a
    /// moment ago and the node is finding its new path (MeshNet.settling).
    /// `budget`: a request with a longer timeout of its own waits that long instead (`API.perform`).
    static func plan(method: String, keyed: Bool, failure: Failure, attempt: Int, elapsed: Int, settling: Bool, budget: Int? = nil) -> Plan {
        // A read, a keyed send, and anything that never left the phone may go out again; a send without a key that may
        // have reached the server never does (it could happen twice).
        let allowed = failure != .noAnswer || isRead(method) || keyed
        let b = backoff(attempt)
        let wait: Int, restart: Restart
        switch failure {
        case .refused: (wait, restart) = (b, .now)
        case .unreachable, .noAnswer: (wait, restart) = settling ? (max(1500, b), .no) : (b, .ifDue)
        case .start, .noNetwork: (wait, restart) = (max(1000, b), .no)
        }
        return Plan(retry: allowed && elapsed + wait < (budget ?? self.budget(method)), wait: wait, restart: restart)
    }

    /// What kind of failure a URLSession error is.
    static func failure(of error: Error) -> Failure? {
        if case APIError.mesh = error { return .start }
        guard let e = error as? URLError else { return nil }
        switch e.code {
        case .cannotConnectToHost: return .refused
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff, .callIsActive: return .noNetwork
        case .cannotFindHost, .dnsLookupFailed: return .unreachable
        default: return .noAnswer // timedOut, networkConnectionLost, cancelled, …
        }
    }

    /// A 502 of the Taskdesk network's own proxy (meshclient ErrorHeader): "unreachable" when nothing went out.
    static func failure(ofProxyAnswer header: String?) -> Failure { header == "unreachable" ? .unreachable : .noAnswer }
}

/// The Idempotency-Key of each send (server/idempotency.ts): one key per send, kept across its tries. A reply that ended
/// without any answer keeps its key for 10 minutes, so the person's own "send again" (the same text to the same task,
/// the reply box's text that came back) carries it too and the server answers it with the first answer if that one did
/// arrive. A reply that got an answer drops its key: the same text sent later is a new reply. Other sends get a new
/// key each time: an action sent again later (archive after an unarchive) must run again.
enum SendKeys {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var open: [String: (key: String, at: Date)] = [:]
    static let keep: TimeInterval = 600

    /// The server dedups keyed sends (its answers say `X-Taskdesk-Idempotent: 1`; older servers do not).
    nonisolated(unsafe) static var serverDedups = false

    static func id(_ method: String, _ path: String, _ body: Data?) -> String {
        "\(method) \(path) \(body.map { $0.base64EncodedString() } ?? "")"
    }

    /// The key for this send: for a reply, the one of the same reply that got no answer within `keep`; else a new one.
    static func key(_ method: String, _ path: String, _ body: Data?, now: Date = Date()) -> String {
        guard path.hasSuffix("/reply") else { return "ios-" + UUID().uuidString.lowercased() }
        let id = id(method, path, body)
        return lock.withLock {
            open = open.filter { now.timeIntervalSince($0.value.at) < keep }
            if let k = open[id] { return k.key }
            let k = "ios-" + UUID().uuidString.lowercased()
            open[id] = (k, now)
            return k
        }
    }

    /// The send got an answer from the server (any status): its key is done.
    static func answered(_ method: String, _ path: String, _ body: Data?) {
        let id = id(method, path, body)
        lock.withLock { _ = open.removeValue(forKey: id) }
    }

    static func resetForTests() { lock.withLock { open = [:] }; serverDedups = false }
}
