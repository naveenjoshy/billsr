package com.billsr.agent

import org.json.JSONObject

// WhatsApp/SMS wording and 58mm print slips, ported from frontend/src/components/messages and Thermal*.jsx.

private val portal get() = BuildConfig.WEB_URL + "/customer"

data class Receipt(
    val bankName: String, val bankPhone: String, val receiptNo: String, val isDeposit: Boolean, val isCash: Boolean,
    val amount: Double, val customer: String, val shop: String, val account: String, val phone: String, val scheme: String,
    val opening: Double?, val closing: Double?, val date: String, val agent: String, val agentPhone: String,
    val monthlyTarget: Double?, val fields: List<JSONObject>, val duplicate: Boolean, val offline: Boolean,
)

private fun firstNumber(tx: JSONObject, vararg keys: String): Double? {
    for (key in keys) {
        tx.dOrNull(key)?.let { return it }
        tx.optJSONObject("balance_snapshot")?.dOrNull(key)?.let { return it }
    }
    return null
}

fun receiptOf(tx: JSONObject, home: JSONObject, duplicate: Boolean): Receipt {
    val agent = home.obj("agent")
    val customer = home.objs("customers").firstOrNull { it.s("_id") == tx.s("customerId") }
    val scheme = customer?.objs("enrolledSchemes")?.firstOrNull { it.s("name") == tx.s("scheme") }
    val config = tx.optJSONObject("receiptConfig")?.takeIf { it.objs("fields").isNotEmpty() }
        ?: scheme?.optJSONObject("receiptConfig")
    val at = listOf("transactTime", "at", "transactionTime").map { tx.s(it) }.firstOrNull { it.isNotEmpty() }.orEmpty()
    val amount = tx.d("amount")
    val deposit = tx.s("type") != "W"
    val opening = firstNumber(tx, "openingBalance", "old_balance", "opening_bal")
    return Receipt(
        bankName = agent.s("bankName").ifEmpty { "—" },
        bankPhone = tx.s("bankPhone").ifEmpty { agent.s("bankPhone") },
        receiptNo = tx.s("receiptNo").ifEmpty { "—" },
        isDeposit = deposit,
        isCash = tx.s("mode") != "T",
        amount = amount,
        customer = tx.s("customer").ifEmpty { customer?.s("name").orEmpty() }.ifEmpty { "—" },
        shop = tx.s("shopName").ifEmpty { customer?.s("shopName").orEmpty() },
        account = tx.s("accountNo").ifEmpty { customer?.s("accountNo").orEmpty() }.ifEmpty { "—" },
        phone = tx.s("phone").ifEmpty { customer?.s("phone").orEmpty() },
        scheme = tx.s("scheme").ifEmpty { "—" },
        opening = opening,
        closing = firstNumber(tx, "newBalance", "new_balance")
            ?: opening?.let { if (deposit) it + amount else maxOf(it - amount, 0.0) },
        date = if (at.isEmpty()) "—" else dateTimeText(at).uppercase(),
        agent = agent.s("name").ifEmpty { "—" },
        agentPhone = tx.s("agentPhone").ifEmpty { agent.s("phone") },
        monthlyTarget = tx.dOrNull("monthlyTarget"),
        fields = config?.objs("fields")?.sortedBy { it.d("print_order") }.orEmpty(),
        duplicate = duplicate,
        offline = tx.optBoolean("isOfflinePending"),
    )
}

fun eReceiptMessage(r: Receipt): String = buildString {
    append("*${r.bankName}*\n*Bank Phone:* ${r.bankPhone.ifEmpty { "—" }}\n--------------------------------\n")
    append(if (r.duplicate) "*DUPLICATE TRANSACTION RECEIPT*\n" else "*TRANSACTION RECEIPT*\n")
    append("*Receipt No:* #${r.receiptNo}${if (r.duplicate) " (DUPLICATE)" else ""}\n")
    append("*Type:* ${if (r.isDeposit) "DEPOSIT" else "PAYOUT"}\n*Mode:* ${if (r.isCash) "Cash" else "Transfer"}\n")
    append("*Amount:* ${money(r.amount)}\n*Customer:* ${r.customer} (${r.account})\n*Scheme:* ${r.scheme}\n")
    r.opening?.let { append("*Opening Balance:* ${money(it)}\n") }
    r.closing?.let { append("*New Balance:* ${money(it)}\n") }
    append("*Date/Time:* ${r.date}\n*Agent:* ${r.agent}\n*Agent Phone:* ${r.agentPhone.ifEmpty { "—" }}\n")
    if (r.duplicate) append("--------------------------------\nThis is a duplicate copy.\n")
    append("*View your account:* $portal")
}

fun smsMessage(r: Receipt): String {
    val action = if (r.isDeposit) "Deposit" else "Payout"
    val statement = " Statement: $portal"
    return if (r.duplicate) {
        "${r.bankName} [DUPLICATE]: $action of ${money(r.amount)} confirmed. Slip #${r.receiptNo}. Customer: ${r.customer}.$statement"
    } else {
        "${r.bankName}: $action of ${money(r.amount)} confirmed for A/c ${r.account}. Ref: #${r.receiptNo}. New Bal: ${money(r.closing ?: 0.0)}. Txn Date: ${r.date}.$statement"
    }
}

fun qrPassMessage(customer: JSONObject, bankName: String): String =
    "*${bankName.ifEmpty { "Billsr Daily Collection" }} — Customer QR Pass*\n" +
        "*Shop:* ${customer.s("shopName").ifEmpty { customer.s("name") }}\n" +
        "*Customer:* ${customer.s("name")}\n*Customer ID:* ${customer.s("_id")}\n" +
        "*QR Pass Code:* ${encodeCustomerQr(customer.s("_id"))}\n*View your account:* $portal"

fun statementMessage(report: JSONObject): String {
    val c = report.obj("customer")
    val s = report.obj("summary")
    fun pad(v: Double) = amountText(v)
    val receipts = s.obj("receipts")
    val payments = s.obj("payments")
    val txs = report.objs("transactions")
    val lines = mutableListOf(
        "*CUSTOMER PASSBOOK STATEMENT*",
        "*Bank:* ${report.obj("bank").s("name").ifEmpty { "—" }}",
        "*Customer:* ${c.s("name")} ${if (c.s("shopName").isEmpty()) "" else "(${c.s("shopName")})"}",
        "*Account:* ${c.s("accountNo")}",
        "*Period:* ${report.obj("period").s("label").ifEmpty { "Today" }}",
        "--------------------------------",
        "*Opening Balance:* ₹${pad(report.d("openingBalance"))}",
        "*Total Receipts (CR):* ₹${pad(receipts.d("total"))}",
        "  • Cash Receipts: ₹${pad(receipts.d("cash"))} (${receipts.optInt("cashCount")} tx)",
        "  • Transfer Receipts: ₹${pad(receipts.d("transfer"))} (${receipts.optInt("transferCount")} tx)",
        "*Total Payments (DR):* ₹${pad(payments.d("total"))}",
        "  • Cash Payments: ₹${pad(payments.d("cash"))} (${payments.optInt("cashCount")} tx)",
        "  • Transfer Payments: ₹${pad(payments.d("transfer"))} (${payments.optInt("transferCount")} tx)",
        "*Net Cash Flow:* ₹${pad(s.d("netDifference"))}",
        *listOfNotNull(s.d("resetAmount").takeIf { it > 0 }?.let { "*Month reset:* -₹${pad(it)}" }).toTypedArray(),
        "*Closing Balance:* ₹${pad(s.d("closingBalance"))}",
        "--------------------------------",
        "*Transactions List (${txs.size}):*",
    )
    txs.take(15).forEachIndexed { i, tx ->
        lines.add("${i + 1}. ${tx.s("date")} ${tx.s("time")} | #${tx.s("receiptNo")} | ${tx.s("type")} (${tx.s("mode")}): ₹${tx.s("amount")} | Bal: ₹${tx.s("runningBalance")}")
    }
    if (txs.size > 15) lines.add("...and ${txs.size - 15} more transactions.")
    lines.add("*View your account:* $portal")
    return lines.joinToString("\n")
}

// ---- Print slips (58mm roll) ----

private fun esc(v: String) = v.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

// Characters across 58mm paper in a receipt printer's normal font.
private const val PAPER_WIDTH = 32

// One slip, printed either through Android's print dialog (html) or straight to a Bluetooth printer (lines).
class Slip {
    class Line(val text: String, val bold: Boolean = false)

    private val body = StringBuilder()
    val lines = mutableListOf<Line>()

    private fun add(html: String, text: List<String>, bold: Boolean = false) = apply {
        body.append(html)
        text.forEach { lines.add(Line(it, bold)) }
    }

    private fun wrap(text: String) = text.chunked(PAPER_WIDTH).ifEmpty { listOf("") }

    fun center(text: String, bold: Boolean = false) =
        add("<div class='c${if (bold) " b" else ""}'>${esc(text)}</div>", wrap(text).map { " ".repeat((PAPER_WIDTH - it.length) / 2) + it }, bold)

    fun line(text: String) = add("<div>${esc(text)}</div>", wrap(text))

    fun row(label: String, value: String, bold: Boolean = false): Slip {
        // Laid out as the printer will spell it: "Rs." is two letters wider than the rupee sign.
        val (left, right) = listOf(label, value).map { it.replace("₹", "Rs.") }
        val gap = PAPER_WIDTH - left.length - right.length
        val text = if (gap >= 1) listOf(left + " ".repeat(gap) + right) else wrap(left) + wrap(right).map { it.padStart(PAPER_WIDTH) }
        return add("<div class='r${if (bold) " b" else ""}'><span>${esc(label)}</span><span>${esc(value)}</span></div>", text, bold)
    }

    fun rule() = add("<hr>", listOf("-".repeat(PAPER_WIDTH)))
    fun gap() = add("<br><br>", listOf("", ""))
    fun html() = "<!doctype html><meta charset='utf-8'><style>@page{margin:0}body{font:11px monospace;width:54mm;margin:2mm}" +
        ".c{text-align:center}.b{font-weight:bold}.r{display:flex;justify-content:space-between;gap:6px}.r span:last-child{text-align:right}" +
        "hr{border:0;border-top:1px dashed #000}</style><body>$body</body>"

    // ESC/POS bytes, or null when a name uses letters the printer's built-in font does not have.
    fun escPos(): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        out.write(byteArrayOf(0x1B, 0x40)) // reset
        for (line in lines) {
            // Most of these printers have no rupee sign.
            val text = line.text.replace("₹", "Rs.").replace('—', '-').replace('•', '-')
            if (text.any { it.code !in 32..126 }) return null
            out.write(byteArrayOf(0x1B, 0x45, if (line.bold) 1 else 0))
            out.write("$text\n".toByteArray(Charsets.US_ASCII))
        }
        out.write("\n\n\n".toByteArray()) // feed past the tear bar
        return out.toByteArray()
    }
}

private val DEFAULT_FIELDS = listOf(
    "Bank Header & Branch", "Transaction Date & Time", "Receipt Reference Number", "Customer ID & Shop Name", "Financial Scheme Code",
    "Transaction Amount & Mode", "Ledger Balance Snapshot", "Field Agent ID & GPS Tag", "Thermal Footer Disclaimer",
)

fun receiptSlip(r: Receipt): Slip {
    // Rows are printed only for the fields configured on the scheme.
    val fields = if (r.fields.isEmpty()) DEFAULT_FIELDS.map { JSONObject().put("field_name", it) } else r.fields
    val names = fields.map { it.s("field_name").lowercase() }
    fun isTarget(n: String) = "target" in n
    fun isPrevious(n: String) = "previous" in n || "opening" in n
    fun isPhone(n: String) = "phone" in n || "mobile" in n || "contact" in n
    val hasBalance = names.any { ("balance" in it || "ledger" in it) && !isTarget(it) && !isPrevious(it) }
    val hasAmount = names.any { "amount" in it || "mode" in it }
    val opening = r.opening ?: 0.0
    val closing = r.closing ?: 0.0
    val s = Slip().rule().center(r.bankName, true).center("Daily Collection System - BILLSR").center("BANK PHONE: ${r.bankPhone.ifEmpty { "—" }}")
    if (r.duplicate) s.center("*** DUPLICATE RECEIPT ***", true)
    if (r.offline) s.center("SAVED OFFLINE - NOT YET UPLOADED", true)
    val kind = if (r.isCash) "CASH" else "TRANSFER"
    s.center(if (r.isDeposit) "COLLECTION RECEIPT ($kind RECEIVED)" else "WITHDRAWAL VOUCHER ($kind DISBURSED)", true).rule()
    if (names.any { "receipt" in it && "amount" !in it }) s.row("REC NO:", r.receiptNo)
    if (names.any { "date" in it || "time" in it }) s.row("DATE/TIME:", r.date)
    if (names.any { ("agent" in it || "gps" in it) && !isPhone(it) }) s.row("AGENT:", r.agent)
    if (names.any { "agent" in it && isPhone(it) }) s.row("AGENT PHONE:", r.agentPhone.ifEmpty { "—" })
    s.rule()
    fun amountBlock() {
        s.row(if (r.isDeposit) "AMOUNT COLLECTED:" else "AMOUNT DISBURSED:", "${money(r.amount)} [$kind]", true)
    }
    for (field in fields) {
        val n = field.s("field_name").lowercase()
        when {
            "header" in n || "date" in n || "receipt reference" in n || "disclaimer" in n || "footer" in n -> Unit
            "customer" in n || "shop" in n || "account" in n -> {
                s.row("CUSTOMER:", r.customer)
                if (r.shop.isNotEmpty()) s.row("SHOP:", r.shop)
                s.row("ACC / ID:", r.account)
            }
            "scheme" in n || "product" in n -> s.row("SCHEME:", r.scheme)
            "amount" in n || "mode" in n -> if (!hasBalance) amountBlock()
            isTarget(n) -> {
                val remaining = "remaining" in n
                val value = r.monthlyTarget?.let { if (remaining) maxOf(it - closing, 0.0) else it }
                s.row(if (remaining) "BALANCE TO TARGET:" else "MONTHLY TARGET:", value?.let(::money) ?: "—")
            }
            isPrevious(n) -> s.row("PREVIOUS BALANCE:", money(opening))
            "balance" in n || "ledger" in n -> {
                s.row("OPENING BALANCE:", money(opening))
                if (hasAmount) amountBlock()
                s.row("NEW BALANCE:", money(closing), true)
            }
            "agent" in n || "gps" in n -> Unit
            else -> s.row(
                field.s("field_name").uppercase() + ":",
                when (field.s("data_type")) { "currency" -> money(r.amount); "number" -> "1"; else -> "CONFIRMED" },
            )
        }
    }
    return s.rule().center("TRANSACTION COMPLETED").center("*** Thank you for banking with us! ***").gap()
}

fun ledgerSlip(ledger: JSONObject, groups: LedgerGroups, dateLabel: String, printedAt: String): Slip {
    val s = Slip().rule().center(ledger.obj("bank").s("name").uppercase(), true).center("Daily Collection Software • BILLSR")
        .center("*** DAILY ABSTRACT ***", true).row("DATE:", dateLabel).row("AGENT:", ledger.obj("agent").s("name")).row("PRINTED:", printedAt).rule()
    if (ledger.objs("transactions").isEmpty()) s.center("-- NO TRANSACTIONS RECORDED --")
    for (group in listOf(groups.cash, groups.transfer, groups.cancelled)) {
        if (group.items.isEmpty()) continue
        s.center("--- ${group.title.uppercase()} [${group.items.size}] ---", true)
        for (tx in group.items) {
            val sign = if (tx.s("type") == "W") "W -" else "D +"
            s.row("${timeText(tx.s("at"))} ${tx.s("receiptNo").takeLast(8)}", "$sign${amountText(tx.d("amount"))}")
            s.line("${tx.s("customer").take(20)} (${tx.s("accountNo").ifEmpty { "—" }})")
            if (tx.s("statusCode") == "C") s.line("** CANCELLED: ${tx.s("cancellationReason").ifEmpty { "CANCELLED" }} **")
        }
        s.row("Receipts (${group.receiptCount}):", money(group.receipts))
        if (group.paymentCount > 0) s.row("Payments (${group.paymentCount}):", money(group.payments))
        s.row("SUB-TOTAL:", money(if (group === groups.cancelled) group.receipts + group.payments else group.receipts - group.payments), true).rule()
    }
    val summary = ledger.obj("summary")
    val receipts = summary.obj("receipts")
    val payments = summary.obj("payments")
    return s.center("DAILY COLLECTION SUMMARY", true)
        .row("Cash Receipts:", money(receipts.d("cash"))).row("Transfer Receipts:", money(receipts.d("transfer")))
        .row("TOTAL RECEIPTS:", money(receipts.d("total")), true)
        .row("Cash Payments:", money(payments.d("cash"))).row("Transfer Payments:", money(payments.d("transfer")))
        .row("TOTAL PAYMENTS:", money(payments.d("total")), true)
        .row("CASH BALANCE AT HAND:", money(summary.d("cashBalanceAtHand")), true)
        .rule().center("Generated By Billsr").center("*** END OF DAILY REPORT ***").gap()
}

class LedgerGroup(val title: String, val items: List<JSONObject>) {
    private val deposits = items.filter { it.s("type") != "W" }
    private val withdrawals = items.filter { it.s("type") == "W" }
    val receipts = deposits.sumOf { it.d("amount") }
    val payments = withdrawals.sumOf { it.d("amount") }
    val receiptCount = deposits.size
    val paymentCount = withdrawals.size
}

class LedgerGroups(transactions: List<JSONObject>) {
    private val live = transactions.filter { it.s("statusCode") != "C" }
    val cash = LedgerGroup("Cash Transactions", live.filter { it.s("mode") != "T" })
    val transfer = LedgerGroup("Transfer Transactions", live.filter { it.s("mode") == "T" })
    val cancelled = LedgerGroup("Cancelled Receipts", transactions.filter { it.s("statusCode") == "C" })
}

fun statementSlip(report: JSONObject, printedAt: String): Slip {
    val c = report.obj("customer")
    val summary = report.obj("summary")
    val s = Slip().center(report.obj("bank").s("name"), true).center("Daily Collection Software • BILLSR").rule()
        .center("CUSTOMER ACCOUNT STATEMENT", true).rule().row("CUSTOMER:", c.s("name"))
    if (c.s("shopName").isNotEmpty()) s.row("SHOP:", c.s("shopName"))
    s.row("ACCOUNT:", c.s("accountNo")).row("PHONE:", c.s("phone")).row("AGENT:", report.obj("agent").s("name"))
        .row("PERIOD:", report.obj("period").s("label"), true).rule().row("OPENING BAL:", money(report.d("openingBalance"))).rule()
    for (tx in report.objs("transactions")) {
        s.row("${tx.s("date")} ${tx.s("type")} (${tx.s("mode").take(1)})", money(tx.d("amount"))).row("Balance:", money(tx.d("runningBalance")))
        s.line("#${tx.s("receiptNo")} • ${tx.s("scheme")}${if (tx.s("statusCode") == "C") " • CANCELLED" else ""}")
    }
    val receipts = summary.obj("receipts")
    val payments = summary.obj("payments")
    s.rule().center("FINANCIAL TOTALS", true).row("Cash Receipts:", money(receipts.d("cash")))
        .row("Transfer Receipts:", money(receipts.d("transfer"))).row("TOTAL RECEIPTS:", money(receipts.d("total")), true)
        .row("Cash Payments:", money(payments.d("cash"))).row("Transfer Payments:", money(payments.d("transfer")))
        .row("TOTAL PAYMENTS:", money(payments.d("total")), true)
    if (summary.d("resetAmount") > 0) s.row("Month reset:", "-" + money(summary.d("resetAmount")))
    return s.row("CLOSING BAL:", money(summary.d("closingBalance")), true).rule().center("Generated: $printedAt").center("*** CUSTOMER COPY ***").gap()
}

data class HandoverReport(
    val title: String, val from: String, val to: String, val signed: String, val confirmedAt: String,
    val collected: JSONObject, val payouts: JSONObject, val cashInHand: Double, val count: Int, val daily: List<JSONObject>,
)

fun handoverSlip(report: HandoverReport, summary: JSONObject, printedAt: String): Slip {
    val s = Slip().center(summary.s("bankName"), true).center(report.title, true).line("Agent: ${summary.s("agentName").ifEmpty { "—" }}")
        .line("Period: ${report.from} to ${report.to}").rule()
    for ((label, totals) in listOf("Total Collected" to report.collected, "Total Payout" to report.payouts)) {
        s.center(label, true).row("Cash:", money(totals.d("cash"))).row("Transfer:", money(totals.d("transfer"))).row("Total:", money(totals.d("total")), true).rule()
    }
    if (report.daily.isNotEmpty()) {
        s.center("Daily Cash in Hand", true)
        report.daily.forEach { s.row(dateText(it.s("date")), money(it.d("cashInHand"))) }
        s.rule()
    }
    s.row("Total Cash Handing Over", money(report.cashInHand), true).rule().row("No. of Transactions:", report.count.toString()).rule()
        .line("Agent Signature").gap().line(summary.s("agentName")).rule().line("Received By").gap().line("Date: ${report.signed}").rule()
    if (report.confirmedAt.isNotEmpty()) s.center("Confirmed: ${dateTimeText(report.confirmedAt)}")
    return s.center("Printed: $printedAt").gap()
}
