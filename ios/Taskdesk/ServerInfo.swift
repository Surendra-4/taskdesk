import Foundation
import UIKit

/// GET /api/server-update (server/serverupdate.ts `ServerUpdate`, with `admin`, `admins` and `version`).
struct ServerUpdate: Codable, Equatable {
    var installed: Bool
    var running: String?
    var channel: String?
    var auto: Bool?
    var state: String?
    var message: String?
    var checkedAt: Double?
    var updatedAt: Double?
    var working: Int?
    var waitUntil: Double?
    var pending: Bool?
    var admin: Bool?
    var admins: [String]?
    var version: VersionInfo?
}

/// GET /api/version (server/serverversion.ts): the code this Taskdesk runs and how far it is behind its channel.
struct VersionInfo: Codable, Equatable {
    struct Behind: Codable, Equatable {
        var commits: Int
        var days: Double?
        var latest: String?
        var stale: Bool?
    }
    var mode: String?
    var channel: String?
    /// The Taskdesk version (package.json), the same name on every platform (docs/RELEASING.md, "Version names").
    var version: String?
    var commit: String?
    var at: Double?
    var behind: Behind?
}

/// GET /api/track (server/track.ts `TrackReport`): SERVER = DESKTOP = MOBILE. Whether this app's build can be on the
/// server's channel and, when not, the warning and what to do about it.
struct TrackReport: Codable, Equatable {
    struct Action: Codable, Equatable {
        var kind: String // switch | link
        var label: String
        var channel: String?
        var url: String?
    }
    var server: String
    var state: String // ok | mismatch | unknown
    var warning: String?
    var actions: [Action]
    var mismatch: Bool { state == "mismatch" }
}

/// Where this app came from, as far as iOS tells: the public beta and the team's test build carry a sandbox receipt.
/// An App Store build looks like a build installed from Xcode, so only TestFlight is named (server/track.ts `Source`).
enum TrackSource {
    static var current: String {
        Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" ? "testflight" : "unknown"
    }
    static var build: Int { Int(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "") ?? 0 }
    /// What the server's Versions list (Settings › Maintenance on the web, server/devices.ts) shows for this phone: its
    /// version, a stable id per install and the device's kind ("iPhone", "iPad").
    static var deviceQuery: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let id = UIDevice.current.identifierForVendor?.uuidString.lowercased() ?? "ios"
        let enc = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&=+"))) ?? "" }
        return "&version=\(enc(version))&device=\(enc(id))&name=\(enc(UIDevice.current.model))"
    }
}

/// The server's state in a few words: web/serverinfo.ts, the same cases (web/serverinfo.cases.json) run by
/// ServerInfoTests here and Android's ServerInfoTest. Change them together.
enum ServerInfo {
    struct Label: Equatable, Decodable { var text: String; var tone: String } // tone: ok | now | warn

    static func updateLabel(_ s: ServerUpdate?) -> Label? {
        guard let s else { return nil }
        if !s.installed { return Label(text: tr("Not set up"), tone: "warn") }
        if s.pending == true { return Label(text: tr("Starting…"), tone: "now") }
        switch s.state {
        case "updating": return Label(text: tr("Updating…"), tone: "now")
        case "waiting": return Label(text: tr("New version waits"), tone: "now")
        case "failed": return Label(text: tr("Last update failed"), tone: "warn")
        case "off": return Label(text: tr("Paused"), tone: "warn")
        default: return Label(text: tr("Up to date"), tone: "ok")
        }
    }

    static func behindLabel(_ commits: Int?) -> String? {
        let n = commits ?? 0
        if n <= 0 { return nil }
        return n == 1 ? tr("{n} change behind", ["n": n]) : tr("{n} changes behind", ["n": n])
    }

    static func summary(offline: Bool, update: ServerUpdate?, behind: VersionInfo.Behind?) -> String {
        if offline { return tr("Offline") }
        // Working or failed (not up to date, not set up, not paused): by the state, since the label is translated.
        if let s = update, let u = updateLabel(s), s.installed, s.pending == true || ["updating", "waiting", "failed"].contains(s.state ?? "") { return u.text }
        if behind?.stale == true { return behindLabel(behind?.commits) ?? tr("Connected") }
        return tr("Connected")
    }

    /// An app's version as every app shows it (web/serverinfo.ts appVersionLabel): the Taskdesk version, the same on
    /// every platform, and the build that counts up: "0.3.3 (build 2120)".
    static func appVersion(_ version: String?, build: String?) -> String? {
        guard let version, !version.isEmpty else { return nil }
        guard let build, !build.isEmpty else { return version }
        return tr("{version} (build {build})", ["version": version, "build": build])
    }

    /// The server's version (web/serverinfo.ts serverVersionLabel): the Taskdesk version and the commit it runs.
    static func serverVersion(_ version: String?, commit: String?) -> String? {
        let c = commit.map { String($0.prefix(7)) } ?? ""
        guard let version, !version.isEmpty else { return c.isEmpty ? nil : c }
        return c.isEmpty ? version : "\(version) · \(c)"
    }

    /// This app's own: CFBundleShortVersionString (package.json's version, testflight.yml) and CFBundleVersion.
    static var thisApp: String? {
        let info = Bundle.main.infoDictionary
        return appVersion(info?["CFBundleShortVersionString"] as? String, build: info?["CFBundleVersion"] as? String)
    }

    /// Canonical channel id (`stable` | `beta` | `edge`); `trunk` is edge's old name.
    static func channelId(_ c: String?) -> String {
        switch c {
        case "beta": return "beta"
        case "edge", "trunk": return "edge"
        default: return "stable"
        }
    }

    /// Whether the signed-in person can switch this server's update channel from the app.
    static func canSwitchChannel(_ u: ServerUpdate?) -> Bool {
        u?.admin == true && u?.installed == true
    }

    /// The channel's name, as the web's channelName (web/care.ts); `trunk` is edge's old name.
    static func channelName(_ c: String?) -> String {
        switch channelId(c) {
        case "beta": return "Beta"
        case "edge": return "Edge"
        default: return "Stable"
        }
    }

    /// The channels with their help, as the web's CHANNEL_CHOICES (web/care.ts).
    static var channels: [(id: String, label: String, tip: String)] { [
        ("stable", "Stable", tr("Releases only, the safest choice")), // i18n-ignore: the channel names stay English, as on the web
        ("beta", "Beta", tr("Tested builds a few days before stable")), // i18n-ignore
        ("edge", "Edge", tr("Every change as it is merged, for the people who build Taskdesk")), // i18n-ignore
    ] }
}
