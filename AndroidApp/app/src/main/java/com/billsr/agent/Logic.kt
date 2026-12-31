package com.billsr.agent

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.round
import kotlin.math.roundToLong

// Pure rules shared with the web app (frontend/src/utils). No Android types, so unit tests run on the JVM.

fun JSONObject.s(key: String): String = if (isNull(key)) "" else optString(key)
fun JSONObject.d(key: String): Double = if (isNull(key)) 0.0 else optDouble(key, 0.0)
fun JSONObject.dOrNull(key: String): Double? = if (isNull(key)) null else optDouble(key).takeIf { it.isFinite() }
fun JSONObject.obj(key: String): JSONObject = optJSONObject(key) ?: JSONObject()
fun JSONObject.objs(key: String): List<JSONObject> = optJSONArray(key)?.objects() ?: emptyList()
fun JSONArray.objects(): List<JSONObject> = (0 until length()).mapNotNull { optJSONObject(it) }
fun JSONObject.strings(key: String): List<String> =
    optJSONArray(key)?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
fun JSONObject.copy(): JSONObject = JSONObject(toString())
fun schemeId(s: JSONObject): String = s.s("schemeId").ifEmpty { s.s("_id") }

val IST: ZoneId = ZoneId.of("Asia/Kolkata")

// Rupee digits with Indian grouping: 12,34,567.
private fun group(digits: String): String {
    if (digits.length <= 3) return digits
    val head = digits.dropLast(3)
    return head.reversed().chunked(2).joinToString(",").reversed() + "," + digits.takeLast(3)
}

fun amountText(value: Double, decimals: Boolean = true): String {
    val cents = round(abs(value) * 100).toLong()
    val body = if (decimals) group((cents / 100).toString()) + "." + (cents % 100).toString().padStart(2, '0')
    else group(abs(value).roundToLong().toString()) // half up, like the web
    return if (value < 0 && cents != 0L) "-$body" else body
}

fun money(value: Double): String = amountText(value).let { if (it.startsWith("-")) "-₹" + it.drop(1) else "₹$it" }
fun moneyShort(value: Double): String = amountText(value, false).let { if (it.startsWith("-")) "-₹" + it.drop(1) else "₹$it" }

// Keyboards often swap in curly quotes and long dashes; those become plain. Other scripts and emoji are dropped.
fun englishOnly(text: String): String = text
    .replace('\u2018', '\'').replace('\u2019', '\'').replace('\u201C', '"').replace('\u201D', '"')
    .replace('\u2013', '-').replace('\u2014', '-').replace("\u2026", "...").replace('\u00A0', ' ')
    .filter { it in ' '..'~' || it == '\n' || it == '\t' }

// Net balance as the web's Home shows it: always signed, paise only when there are any (580.5, 582).
// The sign comes from the rounded text, so a tiny float leftover never shows as -₹0.
fun netText(value: Double): String = amountText(value).trimEnd('0').trimEnd('.').let { if (it.startsWith("-")) "-₹" + it.drop(1) else "+₹$it" }

fun instantOf(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()
fun istDayKey(at: Instant = Instant.now()): String = at.atZone(IST).toLocalDate().toString()

private val DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy", Locale.ENGLISH)
private val TIME = DateTimeFormatter.ofPattern("hh:mm a", Locale.ENGLISH)

fun dateText(value: String): String = when {
    value.length == 10 -> runCatching { LocalDate.parse(value).format(DATE) }.getOrDefault("—")
    else -> instantOf(value)?.atZone(IST)?.format(DATE) ?: "—"
}
fun timeText(iso: String): String = instantOf(iso)?.atZone(IST)?.format(TIME) ?: "—"
fun dateTimeText(iso: String): String = instantOf(iso)?.atZone(IST)?.let { "${it.format(DATE)}, ${it.format(TIME)}" } ?: "—"

// Validation, same messages as the web forms. null means valid.
val ACCOUNT_NO = Regex("^[A-Za-z0-9-]{1,20}$")
private val NAME = Regex("^[A-Za-z\\s.'-]+$")
private val EMAIL = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$")

fun validateName(name: String, label: String = "Name"): String? {
    val t = name.trim()
    return when {
        t.isEmpty() -> "$label is required"
        t.any { it.isDigit() } -> "$label cannot contain numbers"
        t.length < 2 -> "$label must be at least 2 characters"
        t.length > 120 -> "$label is too long"
        !NAME.matches(t) -> "$label may only contain letters, spaces, hyphens, and apostrophes"
        else -> null
    }
}

fun validateEmail(email: String): String? {
    val t = email.trim()
    if (t.isEmpty()) return "Email is required"
    if (!EMAIL.matches(t)) return "Email is invalid"
    val local = t.substringBefore('@')
    if (local.length < 3) return "Email must have at least 3 characters before the @ symbol"
    if (local.none { it in 'a'..'z' || it in 'A'..'Z' }) return "Email cannot be all numbers before the @ symbol"
    return null
}

// Keeps the local 10 digits; a pasted +91 is dropped.
fun phoneDigits(raw: String): String {
    var digits = raw.filter { it.isDigit() }
    if (digits.length == 12 && digits.startsWith("91")) digits = digits.drop(2)
    return digits.take(10)
}
fun storedPhone(digits: String): String = if (digits.isEmpty()) "" else "+91$digits"
fun validatePhone(digits: String, label: String = "Phone"): String? = when {
    digits.isBlank() -> "$label is required"
    !Regex("^\\d{10}$").matches(digits) -> "$label must be exactly 10 digits"
    else -> null
}

val PASSWORD_RULES: List<Pair<String, (String) -> Boolean>> = listOf(
    "At least 8 characters" to { v -> v.length >= 8 },
    "A capital letter" to { v -> v.any { it in 'A'..'Z' } },
    "A small letter" to { v -> v.any { it in 'a'..'z' } },
    "A number" to { v -> v.any { it in '0'..'9' } },
    "A symbol" to { v -> v.any { !(it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it.isWhitespace()) } },
)
fun isStrongPassword(v: String) = PASSWORD_RULES.all { it.second(v) } && v.none { it.isWhitespace() }

private const val QR_PREFIX = "BILLSR:CUST:"
private val OBJECT_ID = Regex("^[a-fA-F0-9]{24}$")

fun encodeCustomerQr(customerId: String) = QR_PREFIX + customerId.trim()

fun decodeCustomerQr(raw: String): String? {
    val t = raw.trim()
    val id = when {
        t.startsWith(QR_PREFIX) -> t.removePrefix(QR_PREFIX).trim()
        t.startsWith("{") -> runCatching { JSONObject(t).let { it.s("customerId").ifEmpty { it.s("_id") } }.trim() }.getOrDefault("")
        else -> t
    }
    return id.takeIf { OBJECT_ID.matches(it) }
}

// A scanned pass, or a typed account number, to one of this agent's customers.
fun findCustomerByCode(home: JSONObject, raw: String): JSONObject? {
    val id = decodeCustomerQr(raw)
    return home.objs("customers").firstOrNull {
        if (id != null) it.s("_id") == id else it.s("accountNo").trim().equals(raw.trim(), ignoreCase = true)
    }
}

// An agent whose customers were all moved away must still be able to hand over the cash they hold.
fun canHandover(home: JSONObject) = home.objs("customers").isNotEmpty() || home.obj("cashHold").d("held") > 0

fun isApproved(customer: JSONObject) = customer.optBoolean("isApproved", true) && customer.s("status") != "P"

// Why a customer who is not approved is locked: only a pending one is still waiting for the bank.
fun lockedLabel(customer: JSONObject) = when (customer.s("status")) {
    "I" -> "Deactivated"
    "R" -> "Rejected"
    else -> "Pending Approval"
}

class CollectionList(val openRoutes: List<JSONObject>, val route: JSONObject?, val pending: List<JSONObject>)

// What the Transact page lists as still to collect. Only customers who can transact keep a route open.
// The selected route is used while someone on it is unpaid, then the next such route, wrapping round.
// With no open route, every unpaid customer is listed, so nobody left off a route is called collected.
fun collectionList(routes: List<JSONObject>, customers: List<JSONObject>, paid: Set<String>, selectedId: String): CollectionList {
    val byId = customers.associateBy { it.s("_id") }
    fun unpaidOn(route: JSONObject) = route.strings("customerIds").mapNotNull { byId[it] }.filter { it.s("_id") !in paid }
    fun isOpen(route: JSONObject) = unpaidOn(route).any(::isApproved)
    val from = routes.indexOfFirst { it.s("_id") == selectedId }.coerceAtLeast(0)
    val route = (routes.drop(from) + routes.take(from)).firstOrNull(::isOpen)
    val pending = route?.let(::unpaidOn)
        ?: customers.filter { isApproved(it) && it.s("_id") !in paid }.sortedBy { it.s("name").lowercase() }
    return CollectionList(routes.filter(::isOpen), route, pending)
}

private fun monthOf(iso: String) = instantOf(iso)?.let { istDayKey(it).take(7) } ?: ""

// A saved copy from an earlier month still holds old balances. Monthly-reset schemes start the new month at 0.
fun resetPastMonthBalances(data: JSONObject, savedAt: String, now: Instant = Instant.now()): JSONObject {
    if (monthOf(savedAt) == istDayKey(now).take(7)) return data
    val out = data.copy()
    out.objs("customers").forEach { c ->
        val schemes = c.objs("enrolledSchemes")
        schemes.filter { it.optBoolean("resetsMonthly") }.forEach { it.put("balance", 0) }
        if (schemes.firstOrNull()?.optBoolean("resetsMonthly") == true) c.put("balance", 0)
    }
    return out
}

// A customer's own `balance` is their first scheme's; only `totalBalance` covers every scheme.
private fun isMainScheme(customer: JSONObject, id: String) =
    customer.objs("enrolledSchemes").firstOrNull()?.let { schemeId(it) == id } ?: true

// Queued collections laid over the server's home data, so balances and cash stay right while offline.
fun applyOutbox(data: JSONObject, items: List<JSONObject>, now: Instant = Instant.now()): JSONObject {
    val pending = items.filter { it.s("status") == "pending" }
    if (pending.isEmpty()) return data
    val out = data.copy()
    val customers = out.objs("customers").associateBy { it.s("_id") }
    val thisMonth = istDayKey(now).take(7)
    var cash = 0.0
    var deposits = 0.0
    var payouts = 0.0
    val rows = mutableListOf<JSONObject>()
    for (item in pending) {
        val p = item.obj("payload")
        val meta = item.obj("meta")
        val amount = p.d("amount")
        val deposit = p.s("type") == "D"
        val customer = customers[p.s("customerId")]
        val scheme = customer?.objs("enrolledSchemes")?.firstOrNull { schemeId(it) == p.s("schemeId") }
        val at = p.s("transactTime").ifEmpty { item.s("createdAt") }
        // An entry from an earlier month counts for cash in hand, but not for this month's balance.
        val oldCycle = scheme?.optBoolean("resetsMonthly") == true && monthOf(at) != thisMonth
        val signed = if (deposit) amount else -amount
        if (!oldCycle && customer != null) {
            listOf("balance", "totalBalance").filter { !customer.isNull(it) }
                .filter { it == "totalBalance" || isMainScheme(customer, p.s("schemeId")) }
                .forEach { customer.put(it, maxOf(customer.d(it) + signed, 0.0)) }
            scheme?.put("balance", maxOf(scheme.d("balance") + signed, 0.0))
        }
        if (p.s("mode") == "C") cash += signed
        // An entry still waiting from an earlier day counts for balances and cash, but not as today's.
        // It stays in the list, marked, so its receipt can still be opened.
        val today = instantOf(at)?.let { istDayKey(it) } == istDayKey(now)
        if (today) { if (deposit) deposits += amount else payouts += amount }
        rows.add(
            JSONObject()
                .put("_id", "offline-" + item.s("clientTxId"))
                .put("receiptNo", "OFFLINE-" + item.s("clientTxId").take(8).uppercase())
                .put("customerId", p.s("customerId"))
                .put("customer", meta.s("customerName").ifEmpty { "Customer" })
                .put("shopName", meta.s("shopName"))
                .put("accountNo", meta.s("accountNo"))
                .put("scheme", meta.s("schemeName"))
                .put("amount", amount).put("type", p.s("type")).put("mode", p.s("mode"))
                // Not 'P': that code means a cancellation is waiting for the bank.
                .put("statusCode", "Q").put("status", "Waiting to upload")
                .put("at", at).put("isOfflinePending", true).put("earlierDay", !today),
        )
    }
    out.put("todayTransactions", JSONArray(rows.reversed() + out.objs("todayTransactions")))
    out.optJSONObject("cashHold")?.let { hold ->
        val held = maxOf(hold.d("held") + cash, 0.0)
        val limit = hold.d("limit")
        hold.put("held", held).put("remaining", maxOf(limit - held, 0.0))
        hold.put("utilization", if (limit > 0) minOf(held / limit * 100, 999.0) else 0.0)
    }
    out.optJSONObject("today")?.let { today ->
        today.put("collected", today.d("collected") + deposits).put("payouts", today.d("payouts") + payouts)
        today.put("net", today.d("collected") - today.d("payouts"))
    }
    return out
}

// Records a saved transaction in the home data, so the next screen is right before the reload arrives.
fun applyReceipt(data: JSONObject, payload: JSONObject, tx: JSONObject): JSONObject {
    val out = data.copy()
    val rows = out.objs("todayTransactions")
    if (rows.any { it.s("_id") == tx.s("_id") }) return out
    val customerId = payload.s("customerId")
    out.objs("customers").firstOrNull { it.s("_id") == customerId }?.let { c ->
        if (isMainScheme(c, payload.s("schemeId"))) c.put("balance", tx.d("newBalance"))
        c.objs("enrolledSchemes").firstOrNull { schemeId(it) == payload.s("schemeId") }?.let { s ->
            s.put("balance", tx.d("newBalance"))
            if (tx.s("type") == "D") s.put("collectedMonth", s.d("collectedMonth") + tx.d("amount"))
        }
    }
    val row = tx.copy().put("customerId", customerId).put("statusCode", tx.s("status")).put("status", "Completed")
    out.put("todayTransactions", JSONArray(listOf(row) + rows))
    return out
}

// One line per refused entry. Discarding deletes the only copy, so the agent must see whose money each one was.
fun describeFailed(items: List<JSONObject>): String = items.joinToString("\n\n") { item ->
    val p = item.obj("payload")
    val meta = item.obj("meta")
    val who = listOf(
        meta.s("customerName").ifEmpty { meta.s("shopName").ifEmpty { "Unknown customer" } },
        meta.s("accountNo").let { if (it.isEmpty()) "" else "A/c $it" },
        meta.s("schemeName"),
    ).filter { it.isNotEmpty() }.joinToString(", ")
    val what = (if (p.s("type") == "W") "Withdrawal" else "Deposit") + " " + money(p.d("amount")) +
        if (p.s("mode") == "T") " transfer" else " cash"
    "$who\n$what, ${dateTimeText(p.s("transactTime").ifEmpty { item.s("createdAt") })}\nReason: ${item.s("errorMessage").ifEmpty { "unknown" }}"
}

class ApiError(
    val status: Int, // 0 means the server could not be reached.
    message: String,
    val code: String = "",
    val fields: Map<String, String> = emptyMap(),
) : Exception(message)

interface Outbox {
    fun pending(userKey: String): List<JSONObject>
    fun remove(clientTxId: String)
    fun fail(clientTxId: String, message: String)
}

data class SyncResult(
    val synced: Int = 0,
    val failed: Int = 0,
    val remaining: Int = 0,
    val authRequired: Boolean = false,
    val blockedMessage: String? = null,
    val reason: String? = null,
)

// Uploads queued collections oldest first. Network or server trouble keeps the entry; a refusal marks it failed.
// An entry keeps its id until it is saved, so tapping again after a server error cannot post it twice.
// It is forgotten after 10 minutes, so a later collection of the same amount is a new one.
class EntryIds(private val now: () -> Long = System::currentTimeMillis) {
    private val unsaved = HashMap<String, Pair<String, Long>>()

    private fun key(p: JSONObject) = listOf("customerId", "schemeId", "amount", "type", "mode").joinToString("|") { p.optString(it) }

    fun idFor(payload: JSONObject): String {
        unsaved[key(payload)]?.let { (id, at) -> if (now() - at < 10 * 60 * 1000) return id }
        return java.util.UUID.randomUUID().toString().also { unsaved[key(payload)] = it to now() }
    }

    fun saved(payload: JSONObject) {
        unsaved.remove(key(payload))
    }
}

suspend fun syncOutbox(outbox: Outbox, userKey: String, submit: suspend (JSONObject) -> Unit): SyncResult {
    var synced = 0
    var failed = 0
    for (item in outbox.pending(userKey)) {
        try {
            submit(item.obj("payload"))
            outbox.remove(item.s("clientTxId"))
            synced++
        } catch (e: ApiError) {
            val remaining = outbox.pending(userKey).size
            if (e.status == 0 || e.status == 429 || e.status >= 500) {
                return SyncResult(synced, failed, remaining, reason = if (e.status == 0) null else e.message)
            }
            if (e.status == 401 || e.status == 403) {
                return SyncResult(synced, failed, remaining, authRequired = true, blockedMessage = e.message.takeIf { e.status == 403 })
            }
            outbox.fail(item.s("clientTxId"), e.message ?: "Sync failed")
            failed++
        }
    }
    return SyncResult(synced, failed, outbox.pending(userKey).size)
}
