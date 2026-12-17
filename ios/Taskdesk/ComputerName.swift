import Foundation

/// A computer's display name, the only name people see (CLAUDE.md "Rules"; web/device.ts `computerLabel`, Android
/// `ComputerName.kt`): the name its own system gives it (`label` from the server: macOS's Computer Name), else its
/// hostname made readable. The raw hostname stays for matching only.
enum ComputerName {
    /// "Alices-MacBook-Pro-2.fritz.box" → "Alices MacBook Pro" (a name macOS made: capital and small letters);
    /// "alice-Latitude-5420" → "alice Latitude 5420" (only a Mac's name loses its "-2"); plain hostnames ("ip-10-0-1-5",
    /// "DESKTOP-7QK2F1M", "alices-mac") and IP addresses keep their form.
    static func pretty(_ host: String) -> String {
        let h = host.trimmingCharacters(in: .whitespaces)
        if h.isEmpty || h.contains(":") || h.allSatisfy({ $0.isNumber || $0 == "." }) { return h }
        let first = h.split(separator: ".").first.map(String.init) ?? h
        if first.rangeOfCharacter(from: .lowercaseLetters) == nil || first.rangeOfCharacter(from: .uppercaseLetters) == nil { return first }
        // Only a Mac's name loses the "-2" a name clash added; elsewhere ("alice-Latitude-5420") the number is the model's.
        let isMac = first.range(of: #"(^|-)(i?mac|macbook)(-|$)"#, options: [.regularExpression, .caseInsensitive]) != nil
        var s = isMac ? first.replacingOccurrences(of: #"-\d+$"#, with: "", options: .regularExpression) : first
        s = s.replacingOccurrences(of: #"[-_]+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return s.isEmpty ? first : s
    }

    /// The display name from what the server sent: its `label` first, else the first hostname or name made readable.
    static func label(_ label: String?, _ names: String?...) -> String {
        if let l = label?.trimmingCharacters(in: .whitespaces), !l.isEmpty { return l }
        let raw = names.compactMap { $0 }.first { !$0.isEmpty }
        return raw.map(pretty) ?? tr("A computer")
    }
}
