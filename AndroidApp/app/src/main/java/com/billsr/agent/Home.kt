package com.billsr.agent

import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
    val cancelled = tx.s("statusCode") == "C"
    val color = statusColor(tx)
    val struck = if (cancelled) TextDecoration.LineThrough else null
    Panel(onClick = onClick, border = if (cancelled) Rust.copy(alpha = 0.5f) else Color.Unspecified) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Badge(color.copy(alpha = 0.16f), 40.dp) {
                // Same choice of picture as the web's row.
                val image = when {
                    tx.s("statusCode") == "P" -> R.drawable.ic_store_next
                    cancelled || tx.s("type") == "W" -> R.drawable.ic_payout
                    else -> R.drawable.ic_store_check
                }
                Icon(painterResource(image), null, Modifier.size(18.dp), tint = color)
            }
            Column(Modifier.weight(1f).padding(horizontal = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(tx.s("customer"), fontWeight = FontWeight.Bold, textDecoration = struck)
                if (tx.s("shopName").isNotEmpty()) {
                    Text(tx.s("shopName"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (tx.s("scheme").isNotEmpty()) Pill(tx.s("scheme"), Indigo)
                    Pill(if (tx.s("mode") == "T") "TRANSFER" else "CASH", Green)
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text((if (tx.s("type") == "W") "-" else "+") + money(tx.d("amount")), fontWeight = FontWeight.Bold, textDecoration = struck)
                val status = when (tx.s("statusCode")) { "P" -> "Pending cancel"; "C" -> "Cancelled"; "Q" -> "Waiting to upload"; else -> "" }
                if (status.isNotEmpty()) Text(status, style = MaterialTheme.typography.labelSmall, color = color)
                Text(timeText(tx.s("at")), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun KpiTile(icon: Int, label: String, value: String, color: Color, modifier: Modifier) {
    Box(modifier) {
        Panel {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(painterResource(icon), null, Modifier.size(12.dp), tint = color)
                Text(label, style = MaterialTheme.typography.labelMedium, color = color, fontWeight = FontWeight.Bold, maxLines = 1)
            }
            // The tile is narrow: a large amount gets smaller type, never missing digits.
            BasicText(
                value,
                style = LocalTextStyle.current.copy(color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.Bold),
                maxLines = 1,
                autoSize = TextAutoSize.StepBased(minFontSize = 9.sp, maxFontSize = 16.sp),
            )
        }
    }
}

@Composable
private fun Operation(icon: Int, label: String, color: Color, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Column(
        modifier.clickable(enabled = enabled, onClick = onClick).padding(vertical = 4.dp).alpha(if (enabled) 1f else 0.4f),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val filled = color != Color.Unspecified
        Badge(if (filled) color else MaterialTheme.colorScheme.surfaceVariant, 48.dp) {
            Icon(painterResource(icon), null, Modifier.size(20.dp), tint = if (filled) Color.White else MaterialTheme.colorScheme.onSurface)
        }
        Text(label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, maxLines = 1)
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
        Panel {
            val days = hold.optInt("holdingDays")
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(painterResource(R.drawable.ic_cash_limit), null, Modifier.size(18.dp), tint = Amber)
                    Text("Cash Hold Limit", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                }
                Pill("Day ${hold.optInt("dayNumber")} of $days ${if (days == 1) "Day" else "Days"} Max", Amber)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.Bottom) {
                Column {
                    Text("CASH IN HAND", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(money(hold.d("held")), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text("LIMIT", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(money(hold.d("limit")), style = MaterialTheme.typography.titleMedium)
                }
            }
            LinearProgressIndicator(
                { (utilization / 100).toFloat().coerceIn(0f, 1f) }, Modifier.fillMaxWidth().height(10.dp),
                color = if (utilization >= 85) Rust else Amber, trackColor = MaterialTheme.colorScheme.surfaceVariant,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                val small = MaterialTheme.typography.bodySmall
                val muted = MaterialTheme.colorScheme.onSurfaceVariant
                Text("Current Utilization: ${"%.1f".format(utilization)}%", style = small, color = muted)
                Text("Remaining: ${money(hold.d("remaining"))}", style = small, color = muted)
            }
        }
        val today = home.obj("today")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            KpiTile(R.drawable.ic_collected, "Collected", moneyShort(today.d("collected")), Green, Modifier.weight(1f))
            KpiTile(R.drawable.ic_payouts, "Payouts", moneyShort(today.d("payouts")), Rust, Modifier.weight(1f))
            KpiTile(R.drawable.ic_cash_in_hand, "Net Bal", netText(today.d("net")), Indigo, Modifier.weight(1f))
        }
        val transactions = home.objs("todayTransactions").sortedByDescending { instantOf(it.s("at")) }
        Panel("Instant Operations") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val last = transactions.firstOrNull() ?: home.optJSONObject("lastTransaction")
                val tile = Modifier.weight(1f)
                Operation(R.drawable.ic_scan_qr, "Scan QR", Accent, true, tile) { scanning = true }
                Operation(R.drawable.ic_transact_action, "Transact", Teal, true, tile) { go(Screen.Transact()) }
                Operation(R.drawable.ic_print_slip, "Last Slip", Color.Unspecified, last != null, tile) { go(Screen.Receipt(receiptOf(last!!, home, true))) }
                Operation(R.drawable.ic_handover, "Handover", Color.Unspecified, true, tile) { go(Screen.Handover) }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Column {
                Text("Today's Transactions", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Pill("${transactions.size} Today", Accent)
            }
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
                    Secondary("Duplicate Receipt", icon = R.drawable.ic_succ_digital_receipt) { onReceipt(receipt) }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Secondary("WhatsApp", modifier = Modifier.weight(1f), icon = R.drawable.ic_tx_share_whatsapp) { context.whatsapp(receipt.phone, eReceiptMessage(receipt)) }
                        Secondary("SMS", modifier = Modifier.weight(1f), icon = R.drawable.ic_tx_share_sms) { context.sms(receipt.phone, smsMessage(receipt)) }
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
