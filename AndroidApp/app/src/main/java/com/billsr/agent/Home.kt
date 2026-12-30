package com.billsr.agent

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

private fun statusColor(tx: JSONObject) = when {
    tx.s("statusCode") == "C" -> androidx.compose.ui.graphics.Color.Gray
    tx.s("statusCode") == "P" -> Amber
    tx.s("type") == "W" -> Rust
    else -> Green
}

@Composable
fun TransactionRow(tx: JSONObject, onClick: () -> Unit) {
    Panel(onClick = onClick) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f)) {
                Text(tx.s("customer"), fontWeight = FontWeight.Bold)
                Text(
                    listOf(tx.s("shopName"), tx.s("scheme"), if (tx.s("mode") == "T") "Transfer" else "Cash").filter { it.isNotEmpty() }.joinToString(" • "),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Column(horizontalAlignment = Alignment.End) {
                Text((if (tx.s("type") == "W") "-" else "+") + money(tx.d("amount")), color = statusColor(tx), fontWeight = FontWeight.Bold)
                val status = when (tx.s("statusCode")) { "P" -> "Pending cancel"; "C" -> "Cancelled"; "Q" -> "Waiting to upload"; else -> "" }
                Text(listOf(status, timeText(tx.s("at"))).filter { it.isNotEmpty() }.joinToString(" • "), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
fun HomeScreen(app: AppModel, go: (Screen) -> Unit, onSelect: (JSONObject) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var scanning by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { app.reload() }

    val home = app.view
    Page {
        if (app.homeError.isNotEmpty()) Text(app.homeError, color = MaterialTheme.colorScheme.error)
        if (app.offlineSince.isNotEmpty()) Text("Showing the copy saved ${dateTimeText(app.offlineSince)}.", color = Amber)
        if (home == null) {
            if (app.homeError.isEmpty()) Loader() else Primary("Retry") { scope.launch { app.reload() } }
            return@Page
        }
        val hold = home.obj("cashHold")
        val utilization = hold.d("utilization")
        Panel("Cash Hold Limit") {
            Text("Day ${hold.optInt("dayNumber")} of ${hold.optInt("holdingDays")} ${if (hold.optInt("holdingDays") == 1) "Day" else "Days"} Max")
            KeyValue("CASH IN HAND", money(hold.d("held")), bold = true)
            KeyValue("LIMIT", money(hold.d("limit")))
            LinearProgressIndicator({ (utilization / 100).toFloat().coerceIn(0f, 1f) }, Modifier.fillMaxWidth(), color = if (utilization >= 85) Rust else Amber)
            KeyValue("Utilization: ${"%.1f".format(utilization)}%", "Remaining: ${money(hold.d("remaining"))}")
        }
        val today = home.obj("today")
        Panel("Today") {
            KeyValue("Collected", moneyShort(today.d("collected")), Green, true)
            KeyValue("Payouts", moneyShort(today.d("payouts")), Rust, true)
            KeyValue("Net Balance", (if (today.d("net") >= 0) "+" else "") + moneyShort(today.d("net")), bold = true)
        }
        val transactions = home.objs("todayTransactions").sortedByDescending { instantOf(it.s("at")) }
        Panel("Instant Operations") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Primary("Scan QR", modifier = Modifier.weight(1f)) { scanning = true }
                Primary("Transact", modifier = Modifier.weight(1f)) { go(Screen.Transact()) }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val last = transactions.firstOrNull() ?: home.optJSONObject("lastTransaction")
                Secondary("Last Slip", last != null, Modifier.weight(1f)) { go(Screen.Receipt(receiptOf(last!!, home, true))) }
                Secondary("Handover", modifier = Modifier.weight(1f)) { go(Screen.Handover) }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Today's Transactions (${transactions.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            TextButton({ scope.launch { refreshing = true; app.reload(); refreshing = false } }, enabled = !refreshing) {
                Text(if (refreshing) "Refreshing…" else "Refresh")
            }
        }
        if (transactions.isEmpty()) Text("No transactions recorded yet today. Tap Transact to record a collection.")
        for (tx in transactions) TransactionRow(tx) { onSelect(tx) }
    }

    if (scanning && home != null) {
        ScanDialog({ scanning = false }) { code ->
            val customer = findCustomerByCode(home, code)
            if (customer == null) {
                context.toast("Unrecognized QR code or Account Number. Scan a valid pass or enter a valid Account Number.")
            } else {
                scanning = false
                go(Screen.Transact(customer.s("_id")))
            }
        }
    }
}

// Details of one transaction: duplicate receipt, e-receipt, and cancellation request or withdrawal.
@Composable
fun TransactionDialog(app: AppModel, row: JSONObject, onDismiss: () -> Unit, onReceipt: (Receipt) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var tx by remember { mutableStateOf(row) }
    var cancelling by remember { mutableStateOf(false) }
    var reason by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val id = row.s("_id")
    val queued = row.optBoolean("isOfflinePending")

    // The bank may have acted since the list loaded.
    suspend fun recheck() {
        if (queued) return
        runCatching { app.api.get("/api/agent/transactions/$id").getJSONObject("transaction") }.onSuccess { fresh ->
            val merged = tx.copy()
            fresh.keys().forEach { merged.put(it, fresh.get(it)) }
            tx = merged
        }
    }
    LaunchedEffect(id) { recheck() }

    fun act(path: String, body: JSONObject) = scope.launch {
        busy = true
        try {
            val result = app.api.post("/api/agent/transactions/$id/$path", body)
            context.toast(result.s("message"))
            cancelling = false
        } catch (e: ApiError) {
            context.toast(e.message.orEmpty())
        } finally {
            recheck()
            app.reload()
            busy = false
        }
    }

    val home = app.view ?: JSONObject()
    val receipt = receiptOf(tx, home, true)
    val code = tx.s("statusCode")
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("Receipt #${tx.s("receiptNo")}") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text((if (tx.s("type") == "W") "-" else "+") + money(tx.d("amount")), style = MaterialTheme.typography.headlineMedium, color = statusColor(tx))
                Text(
                    when { code == "P" -> "Pending Cancellation"; code == "C" -> "Cancelled"; queued -> "Waiting to upload"; else -> "Completed" },
                    fontWeight = FontWeight.Bold,
                )
                KeyValue("Type", if (tx.s("type") == "W") "Payout Voucher" else "Deposit Collection")
                KeyValue("Mode", if (tx.s("mode") == "T") "Bank Transfer" else "Cash in Hand")
                KeyValue("Customer", tx.s("customer"))
                if (tx.s("shopName").isNotEmpty()) KeyValue("Shop", tx.s("shopName"))
                if (receipt.phone.isNotEmpty()) TextButton({ context.dial(receipt.phone) }) { Text("📞 ${receipt.phone}") }
                if (tx.s("address").isNotEmpty()) Text(tx.s("address"))
                tx.optJSONObject("location")?.let { at -> TextButton({ context.directions(at.d("lat"), at.d("lng")) }) { Text("🧭 Directions") } }
                KeyValue("Scheme", tx.s("scheme"))
                KeyValue("Date & Time", dateTimeText(tx.s("at")))
                if (tx.s("cancellationReason").isNotEmpty()) Text("Cancellation reason: “${tx.s("cancellationReason")}”", color = Amber)
                if (code != "C") {
                    Secondary("Duplicate Receipt") { onReceipt(receipt) }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Secondary("WhatsApp", modifier = Modifier.weight(1f)) { context.whatsapp(receipt.phone, eReceiptMessage(receipt)) }
                        Secondary("SMS", modifier = Modifier.weight(1f)) { context.sms(receipt.phone, smsMessage(receipt)) }
                    }
                }
                if (code == "A") {
                    if (tx.optBoolean("handedOver")) {
                        Text("Included in a handover, so it cannot be requested for cancellation.")
                    } else if (!cancelling) {
                        Secondary("Request Cancellation") { cancelling = true }
                    } else {
                        Field(reason, { reason = it }, "Reason for cancellation", lines = 3)
                        Primary(if (busy) "Submitting…" else "Submit Cancellation", !busy && reason.isNotBlank()) {
                            act("cancel-request", JSONObject().put("reason", reason.trim()))
                        }
                    }
                }
                if (code == "P") {
                    Text("Awaiting review by the branch bank admin. You can withdraw the request to keep the transaction active.")
                    Primary(if (busy) "Withdrawing…" else "Cancel Cancellation Request", !busy) { act("withdraw-cancel", JSONObject()) }
                }
                if (code == "C") Text("This transaction has been voided and funds have been reversed.")
            }
        },
        confirmButton = { TextButton(onDismiss, enabled = !busy) { Text("Close") } },
    )
}
