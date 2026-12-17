package dev.taskdesk.mobile

import dev.taskdesk.mobile.AccountMenu.Change
import dev.taskdesk.mobile.AccountMenu.Item
import dev.taskdesk.mobile.AccountMenu.Share
import dev.taskdesk.mobile.AccountMenu.Viewer
import dev.taskdesk.mobile.api.AccountUsage
import dev.taskdesk.mobile.api.PersonRef
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

/** The ⋯ menu of a Claude account and the Sharing editor say what the web's ModelsPage.tsx and Team.tsx say. */
class AccountMenuTest {
    private val alice = Viewer(multiplayer = true, me = "alice", admin = false)
    private val admin = Viewer(multiplayer = true, me = "bob", admin = true)
    private val single = Viewer(multiplayer = false, me = null, admin = false)

    private fun acct(id: String, owner: String = "company", vararg extra: Pair<String, Any?>): AccountUsage {
        val m = extra.toMap()
        return AccountUsage(
            id = id, email = "$id@example.com", owner = owner, mayUse = true, hasToken = m["hasToken"] as Boolean? ?: true,
            problem = m["problem"] as String?, expired = m["expired"] as Boolean?, connectors = m["connectors"] as Boolean?,
            sharedWith = (m["sharedWith"] as List<String>?) ?: listOf("*"),
        )
    }

    @Test fun ownAccountHasTheWebsItemsInOrder() {
        val a = acct("a", owner = "alice", "problem" to "Org turned Claude Code off", "expired" to true)
        val b = acct("b")
        assertEquals(
            listOf(Item.MOVE_UP, Item.MOVE_DOWN, Item.CHECK_AGAIN, Item.SIGN_IN_AGAIN, Item.BRING_CONNECTORS, Item.USAGE_CAP, Item.MORE_USAGE, Item.REMOVE),
            AccountMenu.items(a, alice, listOf(a, b)),
        )
    }

    @Test fun someoneElsesAccountOnlyMovesAndBringsConnectors() {
        val a = acct("a", owner = "carol")
        val b = acct("b")
        assertEquals(listOf(Item.MOVE_UP, Item.MOVE_DOWN, Item.BRING_CONNECTORS), AccountMenu.items(a, alice, listOf(a, b)))
        // One account: no order to change.
        assertEquals(listOf(Item.BRING_CONNECTORS), AccountMenu.items(a, alice, listOf(a)))
    }

    @Test fun adminGetsSharingButNotForAFullLogin() {
        val a = acct("a")
        assertEquals(listOf(Item.BRING_CONNECTORS, Item.USAGE_CAP, Item.SHARING, Item.MORE_USAGE, Item.REMOVE), AccountMenu.items(a, admin, listOf(a)))
        val full = acct("f", owner = "carol", "connectors" to true, "expired" to true)
        // A full login is signed in again only by its owner, and never shared.
        assertEquals(listOf(Item.USAGE_CAP, Item.MORE_USAGE, Item.REMOVE), AccountMenu.items(full, admin, listOf(full)))
    }

    @Test fun noBringConnectorsWhenIAlreadyHaveThemForThatEmail() {
        val a = acct("a")
        val mine = acct("m", owner = "alice", "connectors" to true).copy(email = "A@example.com")
        assertFalse(Item.BRING_CONNECTORS in AccountMenu.items(a, alice, listOf(a), listOf(a, mine)))
        assertTrue(Item.BRING_CONNECTORS in AccountMenu.items(a, alice, listOf(a), listOf(a)))
    }

    @Test fun noTokenMeansNoMoreUsage() {
        val a = acct("a", owner = "alice", "hasToken" to false)
        val items = AccountMenu.items(a, alice, listOf(a))
        assertTrue(Item.SIGN_IN_AGAIN in items)
        assertFalse(Item.MORE_USAGE in items)
    }

    @Test fun singleComputerManagesWithoutTheSharedServerItems() {
        val a = AccountUsage(email = "me@example.com", mayUse = true)
        assertEquals(listOf(Item.MORE_USAGE, Item.REMOVE), AccountMenu.items(a, single, listOf(a)))
        assertEquals("me@example.com", AccountMenu.idOf(a))
    }

    @Test fun moveInOrder() {
        assertEquals(listOf("b", "a", "c"), AccountMenu.moveInOrder(listOf("a", "b", "c"), "b", -1))
        assertEquals(listOf("a", "c", "b"), AccountMenu.moveInOrder(listOf("a", "b", "c"), "b", 1))
        assertEquals(listOf("a", "b"), AccountMenu.moveInOrder(listOf("a", "b"), "a", -1))
        assertEquals(listOf("a", "b"), AccountMenu.moveInOrder(listOf("a", "b"), "x", 1))
        assertTrue(AccountMenu.moveDisabled(Item.MOVE_UP, 0, 2))
        assertTrue(AccountMenu.moveDisabled(Item.MOVE_DOWN, 1, 2))
        assertFalse(AccountMenu.moveDisabled(Item.MOVE_DOWN, 0, 2))
    }

    @Test fun capTextAndValidation() {
        assertEquals("5 h 80 % · week 90 %", AccountMenu.capText(AccountUsage.Cap(80, 90)))
        assertEquals("week 50 %", AccountMenu.capText(AccountUsage.Cap(null, 50)))
        assertEquals("", AccountMenu.capText(null))
        assertTrue(AccountMenu.capValid(""))
        assertTrue(AccountMenu.capValid(" 1 "))
        assertTrue(AccountMenu.capValid("99"))
        assertTrue(AccountMenu.capValid("0"))
        assertTrue(AccountMenu.capValid("100"))
        assertFalse(AccountMenu.capValid("101"))
        assertFalse(AccountMenu.capValid("-1"))
        assertFalse(AccountMenu.capValid("5.5"))
        // Empty, 0 and 100 all save as no cap, as on the web and in the server's normalizeCap.
        listOf(" ", "0", "00", "100").forEach { assertNull(it, AccountMenu.capValue(it)) }
        assertEquals(80, AccountMenu.capValue("80"))
        assertEquals("Usage cap (5 h 80 %)", AccountMenu.capLabel(AccountUsage(cap = AccountUsage.Cap(80, null))))
        assertEquals("Usage cap", AccountMenu.capLabel(AccountUsage()))
        assertEquals("A: no usage cap", AccountMenu.capSaved("A", null))
        assertEquals("A: chats stop using it at week 70 %", AccountMenu.capSaved("A", AccountUsage.Cap(null, 70)))
    }

    @Test fun extraText() {
        assertEquals("", AccountMenu.extraText(null, Locale.US))
        assertEquals("Extra usage: off", AccountMenu.extraText(AccountUsage.Extra(enabled = false), Locale.US))
        assertEquals("Extra usage: on", AccountMenu.extraText(AccountUsage.Extra(enabled = true), Locale.US))
        assertEquals("Extra usage: $12.50 of $50.00 used", AccountMenu.extraText(AccountUsage.Extra(true, 1250, 5000, "USD"), Locale.US))
        assertEquals("Extra usage: $3.00 used", AccountMenu.extraText(AccountUsage.Extra(true, 300, null, null), Locale.US))
    }

    @Test fun sub() {
        val a = AccountUsage(email = "a@example.com", name = "Work", org = "Example Inc", plan = "Max", connectors = true, cap = AccountUsage.Cap(80, null))
        assertEquals("a@example.com · Example Inc · Max · claude.ai connectors · Usage cap (5 h 80 %)", AccountMenu.sub(a))
        assertEquals("", AccountMenu.sub(AccountUsage(email = "a@example.com")))
    }

    @Test fun upgradeBody() {
        val own = acct("a", owner = "alice", "sharedWith" to emptyList<String>())
        assertEquals(mapOf("account" to "a", "connectors" to true), AccountMenu.upgradeBody(own, "alice"))
        val shared = acct("b")
        assertEquals(mapOf("email" to "b@example.com", "connectors" to true), AccountMenu.upgradeBody(shared, "alice"))
    }

    private val people = listOf(PersonRef("alice", "Alice"), PersonRef("bob", "Bob"), PersonRef("carol", "Carol"))

    @Test fun sharingToggles() {
        val everyone = Share("company", listOf("*"))
        assertEquals(Change(sharedWith = listOf("bob")), AccountMenu.toggle(everyone, "bob"))
        val some = Share("alice", listOf("bob"))
        assertEquals(Change(sharedWith = emptyList()), AccountMenu.toggle(some, "bob"))
        assertEquals(Change(sharedWith = listOf("bob", "carol")), AccountMenu.toggle(some, "carol"))
        assertEquals(Change(sharedWith = emptyList()), AccountMenu.everyoneChip(everyone))
        assertEquals(Change(sharedWith = listOf("*")), AccountMenu.everyoneChip(some))
        assertEquals(Change(sharedWith = emptyList()), AccountMenu.privateChip(some, people))
        assertNull(AccountMenu.privateChip(Share("alice", emptyList()), people))
    }

    @Test fun sharingOwner() {
        assertNull(AccountMenu.pickOwner(Share("alice", emptyList()), "alice"))
        assertEquals(Change(owner = "company", sharedWith = listOf("*")), AccountMenu.pickOwner(Share("alice", emptyList()), "company"))
        assertEquals(Change(owner = "bob", sharedWith = listOf("carol")), AccountMenu.pickOwner(Share("alice", listOf("bob", "carol")), "bob"))
        assertEquals(Change(owner = "carol"), AccountMenu.pickOwner(Share("alice", listOf("bob")), "carol"))
        assertEquals(Share("bob", listOf("carol")), AccountMenu.apply(Share("alice", listOf("bob", "carol")), Change(owner = "bob", sharedWith = listOf("carol"))))
        assertEquals(mapOf("owner" to "bob"), Change(owner = "bob").body())
    }

    @Test fun sharingSummary() {
        assertEquals("Everyone", AccountMenu.summary(Share("alice", listOf("*")), people))
        assertEquals("Private", AccountMenu.summary(Share("company", emptyList()), people))
        assertEquals("Bob, Carol", AccountMenu.summary(Share("company", listOf("bob", "carol")), people))
        assertEquals("Alice", AccountMenu.summary(Share("alice", emptyList()), people))
        assertEquals("Alice, Bob", AccountMenu.summary(Share("alice", listOf("bob")), people))
        assertEquals("a@example.com · Company", AccountMenu.grantHead("a@example.com", "alice", "company", people))
        assertEquals("Alice · Bob", AccountMenu.grantHead(null, "alice", "bob", people))
    }

    @Test fun folded() {
        assertEquals(emptyList<String>(), AccountMenu.foldedOf(null))
        assertEquals(emptyList<String>(), AccountMenu.foldedOf("not json"))
        assertEquals(listOf("claude", "open"), AccountMenu.foldedOf("""["claude","open"]"""))
        assertEquals(listOf("claude"), AccountMenu.toggleFold(listOf("claude", "open"), "open"))
        assertEquals(listOf("google"), AccountMenu.toggleFold(emptyList(), "google"))
        assertEquals("""["claude","open"]""", AccountMenu.foldedJson(listOf("claude", "open")))
    }
}
