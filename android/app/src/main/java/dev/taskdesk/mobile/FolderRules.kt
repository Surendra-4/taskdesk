package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.FolderRule
import dev.taskdesk.mobile.api.FolderServer

/**
 * Connectors per folder (web/Connectors.tsx, server/mcp.ts `ruleFor`): which connectors the sessions in a folder get.
 * A folder's rule covers every folder in it, the longest matching folder wins, and every other folder gets `default`
 * (null: all). The rules of the iPhone's FolderConnectorsView, written again here.
 */
object FolderRules {
    fun toggle(list: List<String>, name: String): List<String> = if (name in list) list - name else list + name

    /** How many of these run as a process per session (null: all). */
    fun localCount(names: List<String>?, servers: List<FolderServer>): Int =
        servers.count { it.local && (names == null || it.name in names) }

    /** The line under a folder: "3 on · 1 local", or for every other folder at All "all 5 · 2 local". */
    fun summary(names: List<String>?, servers: List<FolderServer>): String =
        if (names == null) tr("all {n} · {local} local", "n" to servers.size, "local" to localCount(null, servers))
        else tr("{n} on · {local} local", "n" to names.size, "local" to localCount(names, servers))

    /** Turned on in a rule but no longer a connector: shown so it can be turned off. */
    fun gone(names: List<String>, servers: List<FolderServer>): List<String> = names.filter { n -> servers.none { it.name == n } }

    /** What Save sends: rules without a folder go, folders are trimmed. */
    fun cleaned(rules: List<FolderRule>): List<FolderRule> =
        rules.filter { it.folder.isNotBlank() }.map { it.copy(folder = it.folder.trim()) }
}
