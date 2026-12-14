package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.AccountUsage
import dev.taskdesk.mobile.api.LoginBroken
import dev.taskdesk.mobile.api.LoginConnector
import dev.taskdesk.mobile.api.LoginSecret
import dev.taskdesk.mobile.api.LoginsPage
import dev.taskdesk.mobile.api.PersonItem
import dev.taskdesk.mobile.api.TaskItem
import dev.taskdesk.mobile.api.json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The rules of the iPhone's LoginsView and AccountSwitchView, and the owner names of Store.swift. */
class ConnectorRulesTest {
    private val ago = { _: String -> "1 hour ago" }
    private val key = LoginSecret("taskdesk", "STRIPE_API_KEY", "2026-12-01T00:00:00Z", LoginSecret.Check(false, "2026-12-08T00:00:00Z", "401"))
    private val stripe = LoginConnector(name = "stripe", state = "ok", group = "key", keys = listOf("taskdesk/STRIPE_API_KEY"))
    private val github = LoginConnector(name = "github", state = "ok", canLogin = true, group = "login", refreshedAt = "2026-12-08T00:00:00Z")
    private val page = LoginsPage(true, listOf(stripe, github), listOf(key, LoginSecret("taskdesk", "OTHER")), listOf(LoginBroken("secret", "secret:taskdesk/STRIPE_API_KEY", "STRIPE_API_KEY", "expired")))

    @Before fun reset() = Demo.reset()

    @Test fun oneKeyConnectorReplacesItsKey() {
        val a = ConnectorRules.rowActions(stripe, page)
        assertEquals("Replace key", a.primary?.label)
        assertTrue(a.menu.isEmpty())
        assertTrue(ConnectorRules.isBad(stripe, page))
        assertEquals("STRIPE_API_KEY · failed 1 hour ago", ConnectorRules.sub(stripe, page, ago))
    }

    @Test fun loginConnectorSignsInAgain() {
        val a = ConnectorRules.rowActions(github, page)
        assertTrue(a.primary is ConnectorRules.Action.SignIn)
        assertEquals("Renews itself · renewed 1 hour ago", ConnectorRules.sub(github, page, ago))
        assertEquals("Sign-in broken: token revoked", ConnectorRules.sub(github.copy(state = "error", error = "github: token revoked"), page, ago))
        assertEquals(ConnectorRules.RowActions(null, emptyList()), ConnectorRules.rowActions(LoginConnector(name = "x", state = "ok", group = "server"), page))
    }

    @Test fun microsoftAccountSignsInAgainWithACode() {
        // A phone-held Microsoft account (server/logins.ts `codeLogin`): the server gets a code, no sign-in page.
        val ms = LoginConnector(name = "microsoft-work", state = "needs-login", group = "protected", email = "a@work.example", codeLogin = true)
        val p = page.copy(connectors = listOf(ms), broken = listOf(LoginBroken("connector", "connector:microsoft-work", "microsoft-work", "Sign in again on the server")))
        val fix = ConnectorRules.fix(p.broken[0], p)
        assertTrue(fix is ConnectorRules.Action.CodeSignIn)
        assertEquals("Sign in again on the server", fix!!.label)
        assertTrue(ConnectorRules.rowActions(ms, p).primary is ConnectorRules.Action.CodeSignIn)
        assertTrue(ConnectorRules.rowActions(ms, p).menu.isEmpty())
        // The server's answer for the poll (GET /api/logins/device/<id>).
        val s = json.decodeFromString(dev.taskdesk.mobile.api.CodeSignIn.serializer(), """{"code":"FQK8L2XMP","url":"https://microsoft.com/devicelogin","done":false,"ok":false}""")
        assertEquals("FQK8L2XMP", s.code)
        assertFalse(s.done)
    }

    @Test fun missingKeyIsAdded() {
        val c = stripe.copy(keys = listOf("taskdesk/NEW_KEY"))
        val p = page.copy(connectors = listOf(c), broken = listOf(LoginBroken("connector", "connector:stripe", "stripe", "key missing")))
        val fix = ConnectorRules.fix(p.broken[0], p) as ConnectorRules.Action.Key
        assertEquals("Add key", fix.label)
        assertTrue(fix.add)
        assertEquals("NEW_KEY", fix.secret.name)
        assertEquals("NEW_KEY: missing", ConnectorRules.sub(c, p.copy(broken = emptyList()), ago))
    }

    @Test fun otherKeysAreTheOnesNoConnectorShows() {
        assertEquals(listOf("taskdesk/OTHER"), ConnectorRules.otherKeys(page).map { it.id })
        assertEquals("Replace", ConnectorRules.fix(page.broken[0], page)?.label)
    }

    @Test fun accountSwitcherListsUsableAccountsInOrder() {
        val a = AccountUsage(id = "a", email = "a@example.com", active = true, rank = 1)
        val b = AccountUsage(id = "b", email = "b@example.com", rank = 0)
        val c = AccountUsage(id = "c", email = "c@example.com", mayUse = false)
        val d = AccountUsage(id = "d", email = "d@example.com", state = "rejected", rank = 2)
        assertEquals(listOf("b", "a", "d"), AccountRules.shown(listOf(a, b, c, d)).map { it.id })
        assertFalse(AccountRules.canUse(a)); assertTrue(AccountRules.canUse(b)); assertFalse(AccountRules.canUse(d))
        assertTrue(AccountRules.canRelogin(d)); assertFalse(AccountRules.canRelogin(b))
        assertEquals("limited", AccountUsage(email = "x", limitedUntil = 2e15).effectiveState(1e12))
        assertEquals("Sign in again", AccountRules.limitRow(true).second)
    }

    @Test fun ownerOfATeammatesTask() {
        val t = TaskItem(id = "t", owner = "bob")
        val people = mapOf("bob" to PersonItem("bob", "Bob Builder"))
        val v = Viewer("alice", multiplayer = true)
        assertEquals("Bob Builder", PeopleRules.teammate(t, v, people)?.name)
        assertEquals("Carol", PeopleRules.teammate(t.copy(owner = "carol"), v, people)?.name)
        assertNull(PeopleRules.teammate(t.copy(owner = "alice"), v, people))
        assertNull(PeopleRules.teammate(t, Viewer.SINGLE, people))
    }

    @Test fun rowBadgeShowsEveryOwnerUnderEveryone() {
        val t = TaskItem(id = "t", owner = "alice")
        val people = mapOf("alice" to PersonItem("alice", "Alice", avatar = "/avatar/alice?v=1-abcd1234"))
        val v = Viewer("alice", multiplayer = true)
        assertEquals("/avatar/alice?v=1-abcd1234", PeopleRules.rowOwner(t, v, people, everyone = true)?.avatar)
        assertNull("my own task under Mine: no badge", PeopleRules.rowOwner(t, v, people, everyone = false))
        assertEquals("Bob", PeopleRules.rowOwner(t.copy(owner = "bob"), v, people, everyone = false)?.name)
        assertNull(PeopleRules.rowOwner(t, Viewer.SINGLE, people, everyone = true))
    }

    @Test fun demoAnswersTheNewCalls() {
        val p = json.decodeFromString(LoginsPage.serializer(), Demo.handle("/api/logins", "GET", null))
        assertEquals(1, p.broken.size)
        Demo.handle("/api/logins/secret", "POST", """{"service":"taskdesk","name":"STRIPE_API_KEY","value":"x"}""")
        assertTrue(json.decodeFromString(LoginsPage.serializer(), Demo.handle("/api/logins", "GET", null)).broken.isEmpty())
    }
}
