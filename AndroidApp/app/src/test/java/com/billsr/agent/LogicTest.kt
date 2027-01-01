package com.billsr.agent

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class LogicTest {
    @Test
    fun handoverStaysOpenWhileCashIsHeld() {
        fun home(customers: String, held: Int) = JSONObject("""{"customers":[$customers],"cashHold":{"held":$held}}""")
        assertTrue(canHandover(home("", 500)))
        assertTrue(canHandover(home("{}", 0)))
        assertTrue(!canHandover(home("", 0)))
    }

    @Test
    fun moneyUsesIndianGrouping() {
        assertEquals("₹12,34,567.50", money(1234567.5))
        assertEquals("-₹1,000.00", money(-1000.0))
        assertEquals("₹0.00", money(-0.001))
        assertEquals("₹1,00,000", moneyShort(100000.0))
        assertEquals("₹551", moneyShort(550.5))
        assertEquals("+₹580.5", netText(580.5))
        assertEquals("+₹100", netText(100.0))
        assertEquals("-₹12,34,567.05", netText(-1234567.05))
        assertEquals("+₹0", netText(0.0))
        assertEquals("+₹0", netText(-0.001))
    }

    @Test
    fun qrAndValidators() {
        val id = "0123456789abcdef01234567"
        assertEquals(id, decodeCustomerQr("BILLSR:CUST:$id"))
        assertEquals(id, decodeCustomerQr("{\"customerId\":\"$id\"}"))
        assertNull(decodeCustomerQr("ACC-1042"))
        assertEquals("9876543210", phoneDigits("+91 98765 43210"))
        assertEquals(false, isStrongPassword("Password1"))
        assertEquals(true, isStrongPassword("Passw0rd!"))
    }

    private fun home() = JSONObject(
        """{"cashHold":{"held":100,"limit":1000},"today":{"collected":100,"payouts":0,"net":100},
        "customers":[{"_id":"c1","balance":500,"enrolledSchemes":[{"schemeId":"s1","balance":500,"resetsMonthly":true}]}],
        "todayTransactions":[]}""",
    )

    private fun item(id: String, amount: Int, type: String, at: String) = JSONObject(
        """{"clientTxId":"$id","status":"pending","createdAt":"$at",
        "payload":{"clientTxId":"$id","customerId":"c1","schemeId":"s1","amount":$amount,"type":"$type","mode":"C","transactTime":"$at"}}""",
    )

    @Test
    fun anotherSchemesEntryLeavesTheMainBalance() {
        val now = Instant.parse("2026-12-30T06:00:00Z")
        val data = home()
        data.objs("customers")[0].put("totalBalance", 800).getJSONArray("enrolledSchemes")
            .put(JSONObject().put("schemeId", "s2").put("balance", 300))
        val entry = item("a", 100, "D", now.toString())
        entry.obj("payload").put("schemeId", "s2")

        val queued = applyOutbox(data, listOf(entry), now).objs("customers")[0]
        assertEquals(500.0, queued.d("balance"), 0.001)
        assertEquals(900.0, queued.d("totalBalance"), 0.001)

        val tx = JSONObject().put("_id", "t1").put("newBalance", 400).put("type", "D").put("amount", 100)
        val saved = applyReceipt(data, entry.obj("payload"), tx).objs("customers")[0]
        assertEquals(500.0, saved.d("balance"), 0.001)
        assertEquals(400.0, saved.objs("enrolledSchemes")[1].d("balance"), 0.001)
    }

    @Test
    fun queuedEntriesMoveBalancesAndCash() {
        val now = Instant.parse("2026-12-30T06:00:00Z")
        val out = applyOutbox(home(), listOf(item("a", 200, "D", now.toString()), item("b", 50, "W", now.toString())), now)
        assertEquals(650.0, out.objs("customers")[0].d("balance"), 0.001)
        assertEquals(250.0, out.obj("cashHold").d("held"), 0.001)
        assertEquals(250.0, out.obj("today").d("net"), 0.001)
        assertEquals(2, out.objs("todayTransactions").size)
    }

    @Test
    fun yesterdaysEntryCountsForCashButNotToday() {
        val now = Instant.parse("2026-12-30T06:00:00Z")
        val out = applyOutbox(home(), listOf(item("a", 200, "D", "2026-12-29T10:00:00Z")), now)
        assertEquals(700.0, out.objs("customers")[0].d("balance"), 0.001)
        assertEquals(300.0, out.obj("cashHold").d("held"), 0.001)
        assertEquals(home().obj("today").d("net"), out.obj("today").d("net"), 0.001)
        assertEquals(true, out.objs("todayTransactions").single().getBoolean("earlierDay"))
    }

    @Test
    fun lastMonthsEntryCountsForCashButNotThisMonthsBalance() {
        val now = Instant.parse("2026-12-01T06:00:00Z")
        val out = applyOutbox(home(), listOf(item("a", 200, "D", "2026-11-30T06:00:00Z")), now)
        assertEquals(500.0, out.objs("customers")[0].d("balance"), 0.001)
        assertEquals(300.0, out.obj("cashHold").d("held"), 0.001)
        assertEquals(0.0, resetPastMonthBalances(home(), "2026-11-30T06:00:00Z", now).objs("customers")[0].d("balance"), 0.001)
    }

    private class MemoryOutbox(vararg ids: String) : Outbox {
        val items = ids.map { JSONObject("""{"clientTxId":"$it","status":"pending","payload":{"clientTxId":"$it"}}""") }.toMutableList()
        override fun pending(userKey: String) = items.filter { it.s("status") == "pending" }
        override fun remove(clientTxId: String) { items.removeAll { it.s("clientTxId") == clientTxId } }
        override fun fail(clientTxId: String, message: String) { items.first { it.s("clientTxId") == clientTxId }.put("status", "failed") }
    }

    @Test
    fun syncKeepsEntriesOnNetworkTroubleAndMarksRefusals() = runBlocking {
        val outbox = MemoryOutbox("ok", "refused", "offline", "later")
        val sent = mutableListOf<String>()
        val result = syncOutbox(outbox, "u") { payload ->
            sent.add(payload.s("clientTxId"))
            when (payload.s("clientTxId")) {
                "refused" -> throw ApiError(400, "No")
                "offline" -> throw ApiError(0, "Server unreachable")
            }
        }
        assertEquals(listOf("ok", "refused", "offline"), sent)
        assertEquals(1, result.synced)
        assertEquals(1, result.failed)
        assertEquals(2, result.remaining)
        assertEquals(listOf("refused", "offline", "later"), outbox.items.map { it.s("clientTxId") })
    }

    @Test
    fun expiredSignInKeepsEveryEntry() = runBlocking {
        val outbox = MemoryOutbox("a", "b")
        val result = syncOutbox(outbox, "u") { throw ApiError(401, "Unauthorized") }
        assertEquals(true, result.authRequired)
        assertEquals(2, outbox.pending("u").size)
    }

    @Test
    fun bluetoothSlipFitsThePaperAndRefusesLettersThePrinterLacks() {
        val slip = Slip().center("BANK").rule().row("AMOUNT:", "₹500.00", true)
            .row("A very long label that will not fit:", "1,23,456.00").line("x".repeat(40))
        assertTrue(slip.lines.all { it.text.length <= 32 })
        assertEquals("              BANK", slip.lines[0].text)
        val printed = String(slip.escPos()!!, Charsets.US_ASCII)
        assertTrue("Rs.500.00" in printed)
        assertTrue("1,23,456.00" in printed)
        val big = Slip().row("31/12/2026 CR (C)", "₹1,00,000.00")
        assertEquals("31/12/2026 CR (C) Rs.1,00,000.00", String(big.escPos()!!, Charsets.US_ASCII).substring(5).trim())
        assertNull(Slip().row("CUSTOMER:", "\u0D30\u0D3E\u0D27").escPos())
    }

    @Test
    fun collectionListMovesToTheNextOpenRoute() {
        fun json(text: String) = JSONObject(text)
        val customers = listOf("b", "a", "c").map { json("""{"_id":"$it","name":"$it"}""") }
        val routes = listOf("r1" to "a", "r2" to "b").map { (id, c) -> json("""{"_id":"$id","customerIds":["$c"]}""") }
        fun ids(paid: Set<String>) = collectionList(routes, customers, paid, "r1").pending.map { it.getString("_id") }
        assertEquals(listOf("a"), ids(emptySet()))
        assertEquals(listOf("b"), ids(setOf("a")))
        assertEquals(listOf("c"), ids(setOf("a", "b")))
        assertEquals(emptyList<String>(), ids(setOf("a", "b", "c")))
    }

    @Test
    fun typedTextKeepsOnlyEnglish() {
        assertEquals("Ravi ", englishOnly("Ravi \u0D30\u0D3E\uD83D\uDE00"))
        assertEquals("St. John's - #4", englishOnly("St. John\u2019s \u2014 #4"))
    }

    @Test
    fun entryKeepsItsIdUntilSaved() {
        var now = 0L
        val ids = EntryIds { now }
        val entry = JSONObject().put("customerId", "c1").put("amount", 10.0).put("type", "D").put("mode", "C")
        val id = ids.idFor(entry)
        assertEquals(id, ids.idFor(entry))
        ids.saved(entry)
        val next = ids.idFor(entry)
        assertTrue(next != id)
        now = 10 * 60 * 1000L
        assertTrue(ids.idFor(entry) != next)
    }

    @Test
    fun lockedCustomerSaysWhy() {
        assertEquals("Deactivated", lockedLabel(JSONObject().put("status", "I")))
        assertEquals("Rejected", lockedLabel(JSONObject().put("status", "R")))
        assertEquals("Pending Approval", lockedLabel(JSONObject().put("status", "P")))
    }

    @Test
    fun statementMessageShowsTheMonthReset() {
        fun message(reset: Int) = statementMessage(
            JSONObject("""{"customer":{},"bank":{},"period":{},"transactions":[],"summary":{"receipts":{},"payments":{},"resetAmount":$reset}}"""),
        )
        assertTrue("*Month reset:* -₹500" in message(500))
        assertTrue("Month reset" !in message(0))
    }
}
