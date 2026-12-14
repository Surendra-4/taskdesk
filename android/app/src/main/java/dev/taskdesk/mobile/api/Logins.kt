package dev.taskdesk.mobile.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.jsonObject
import dev.taskdesk.mobile.tr

/** Someone on a shared server (GET /api/people): names, colors and profile pictures (`avatar`, server/avatars.ts: its
 *  address, when the person has one; else the initial shows) for owners and authors. Single-user: nobody. */
@Serializable data class PersonItem(val id: String = "", val name: String = "", val color: String? = null, val avatar: String? = null) {
    val initial: String get() = name.take(1).uppercase()
}

/**
 * Connectors (multiplayer, server/logins.ts; the iPhone's LoginsPage): my connector logins and stored keys on the
 * server, names and states only, never a value.
 */
@Serializable data class LoginsPage(
    val available: Boolean = false,
    val connectors: List<LoginConnector> = emptyList(),
    val secrets: List<LoginSecret> = emptyList(),
    val broken: List<LoginBroken> = emptyList(),
    val at: String? = null,
    /** Connect a service: the most used services of the catalog, each with the connector that has it (null: not connected). */
    val catalog: List<LoginCatalogItem> = emptyList(),
)

@Serializable data class LoginCatalogItem(val id: String = "", val title: String = "", val about: String = "", val connected: String? = null)

@Serializable data class LoginConnector(
    val name: String = "",
    val kind: String = "",
    val state: String = "",
    val error: String? = null,
    val errorAt: String? = null,
    val expiresAt: String? = null,
    val refreshedAt: String? = null,
    val canLogin: Boolean = false,
    /** How it signs in: login, key, account, protected, server (server/logins.ts `groupOf`). */
    val group: String = "",
    /** The stored keys it uses, as secret ids (`service/name`). */
    val keys: List<String>? = null,
    val email: String? = null,
    /** "Sign in again on the server" goes with a code the server gets (a Microsoft account; POST /api/logins/device). */
    val codeLogin: Boolean = false,
) {
    val ok: Boolean get() = state == "ok"
}

/** `GET /api/logins/device/<id>` (server/msdevice.ts): a Microsoft sign-in's code and Microsoft's page, then done. */
@Serializable data class CodeSignIn(val code: String? = null, val url: String = "", val done: Boolean = false, val ok: Boolean = false, val error: String? = null)

@Serializable data class LoginSecret(val service: String = "", val name: String = "", val updatedAt: String? = null, val check: Check? = null) {
    @Serializable data class Check(val ok: Boolean? = null, val at: String = "", val detail: String? = null)
    val id: String get() = "$service/$name"
    val label: String get() = if (service == "taskdesk") name else "$service / $name"
}

@Serializable data class LoginBroken(val kind: String = "", val id: String = "", val name: String = "", val reason: String = "")
@Serializable data class LoginCheck(val ok: Boolean? = null, val error: String? = null, val detail: String? = null)
@Serializable data class LoginStart(val url: String = "", val callbackScheme: String? = null)

// The calls of these pages, through the phone listener (server/mobile.ts allows them, as for the iPhone). Long ones
// (a connector's check, a key's check) wait up to a few minutes.

suspend fun Api.people(): List<PersonItem> = json.decodeFromString(ListSerializer(PersonItem.serializer()), call("/api/people"))

/** The brief of the task that connects one service of the catalog (server/routes/connectors.ts), the web's too. */
suspend fun Api.connectPrompt(id: String): String =
    (json.parseToJsonElement(call("/api/connectors/prompt?id=" + java.net.URLEncoder.encode(id, "UTF-8"))).jsonObject["prompt"]
        as? kotlinx.serialization.json.JsonPrimitive)?.content ?: error("No brief for $id")

suspend fun Api.logins(): LoginsPage = json.decodeFromString(LoginsPage.serializer(), call("/api/logins", long = true))

/** How many logins or keys are broken (the Settings tab's "!"). */
suspend fun Api.loginsBroken(): Int =
    json.parseToJsonElement(call("/api/logins/summary", long = true)).jsonObject["broken"]?.toString()?.toIntOrNull() ?: 0

/** Sign a connector in again: the provider's page, which ends on taskdesk://logins (`app`: back into the app). */
suspend fun Api.loginAgain(name: String): LoginStart =
    json.decodeFromString(LoginStart.serializer(), call("/api/logins/login", "POST", mapOf("name" to name, "app" to true), long = true))

/** A Microsoft account's sign-in with a code: the server starts it (and moves a phone-held one first); its id. */
suspend fun Api.loginDevice(name: String): String =
    (json.parseToJsonElement(call("/api/logins/device", "POST", mapOf("name" to name), long = true)).jsonObject["terminalId"]
        as? kotlinx.serialization.json.JsonPrimitive)?.content?.takeIf { it.isNotBlank() } ?: error(tr("the sign-in did not finish"))

/** That sign-in's code and Microsoft's page while it waits, then done. */
suspend fun Api.loginDeviceState(id: String): CodeSignIn =
    json.decodeFromString(CodeSignIn.serializer(), call("/api/logins/device/" + java.net.URLEncoder.encode(id, "UTF-8")))

/** A new value for a key: stored on the server and checked; the answer is the page again with the check's result. */
suspend fun Api.replaceSecret(service: String, name: String, value: String): Pair<LoginCheck?, LoginsPage> {
    val text = call("/api/logins/secret", "POST", mapOf("service" to service, "name" to name, "value" to value), long = true)
    val result = json.parseToJsonElement(text).jsonObject["result"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }
    return result?.let { json.decodeFromJsonElement(LoginCheck.serializer(), it) } to json.decodeFromString(LoginsPage.serializer(), text)
}

/** The limit row: put this account first for new tasks (the tasks that wait on a limit go on). */
suspend fun Api.switchAccount(a: AccountUsage) {
    call("/api/accounts/switch", "POST", buildMap { put("email", a.email); put("chrome", false); a.id?.let { put("account", it) } }, long = true)
}

/** Let Taskdesk sign a rejected login in again by itself (a "Claude account re-login" task; shared server only). */
suspend fun Api.reloginAccount(id: String) {
    call("/api/accounts/" + java.net.URLEncoder.encode(id, "UTF-8").replace("+", "%20") + "/relogin", "POST", emptyMap(), long = true)
}
