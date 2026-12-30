package com.billsr.agent

import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.UUID

private fun schemesOf(home: JSONObject, customer: JSONObject): List<JSONObject> {
    val enrolled = customer.objs("enrolledSchemes")
    if (enrolled.isNotEmpty()) return enrolled
    val all = home.objs("schemes")
    return all.filter { it.s("_id") == customer.s("schemeId") }.ifEmpty { all }
}

// The web's shop picture. Its navy ink is lifted to the text colour so it shows on the dark theme.
@Composable
private fun StoreBadge(modifier: Modifier = Modifier) {
    Box(modifier) {
        Badge(MaterialTheme.colorScheme.surfaceVariant, 40.dp) {
            Icon(painterResource(R.drawable.ic_tx_merchant_store), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurface)
        }
    }
}

@Composable
private fun CustomerRow(customer: JSONObject, onClick: () -> Unit) {
    Panel(onClick = onClick) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            StoreBadge(Modifier.padding(end = 10.dp))
            Column(Modifier.weight(1f)) {
                Text(customer.s("name"), fontWeight = FontWeight.Bold)
                Text(
                    listOf(customer.s("shopName"), customer.s("accountNo"), customer.s("phone")).filter { it.isNotEmpty() }.joinToString(" • "),
                    style = MaterialTheme.typography.bodySmall,
                )
                if (!isApproved(customer)) Text("Pending Approval", color = Amber)
            }
            Text(customer.dOrNull("balance")?.let(::money) ?: "—")
        }
    }
}

@Composable
fun TransactScreen(app: AppModel, initialCustomerId: String, go: (Screen) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var customerId by remember { mutableStateOf("") }
    var scheme by remember { mutableStateOf("") }
    var type by remember { mutableStateOf("D") }
    var mode by remember { mutableStateOf("C") }
    var amount by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    var scanning by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var initialDone by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { app.reload() }
    val focus = LocalFocusManager.current

    val home = app.view
    fun choose(customer: JSONObject) {
        if (!isApproved(customer)) {
            context.toast("Customer \"${customer.s("name")}\" is pending bank approval. Transactions are permitted once approved.")
            return
        }
        customerId = customer.s("_id")
        scheme = home?.let { h -> schemesOf(h, customer).firstOrNull()?.let(::schemeId) }.orEmpty()
        query = ""
        focus.clearFocus() // otherwise the search keyboard stays over the collection form
    }
    LaunchedEffect(home != null) {
        if (home == null || initialDone || initialCustomerId.isEmpty()) return@LaunchedEffect
        initialDone = true
        val match = home.objs("customers").firstOrNull { it.s("_id") == initialCustomerId }
        if (match == null) context.toast("Scanned customer was not found in your assigned route.") else choose(match)
    }

    Page {
        if (home == null) {
            if (app.homeError.isEmpty()) Loader() else Text(app.homeError, color = MaterialTheme.colorScheme.error)
            return@Page
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Field(query, { query = it }, "Search customer", Modifier.weight(1f))
            Button(
                { scanning = true }, Modifier.weight(1f).padding(top = 8.dp).height(56.dp), shape = MaterialTheme.shapes.medium,
                colors = ButtonDefaults.buttonColors(containerColor = Teal, contentColor = Color.White),
            ) {
                Icon(painterResource(R.drawable.ic_scan_qr), null, Modifier.size(16.dp))
                Text("  Scan QR", fontWeight = FontWeight.Bold)
            }
        }
        val customers = home.objs("customers")
        val customer = customers.firstOrNull { it.s("_id") == customerId }

        if (query.isNotBlank()) {
            val q = query.trim().lowercase()
            val matches = customers.filter { c -> listOf("name", "shopName", "phone", "accountNo").any { c.s(it).lowercase().contains(q) } }
            Text("Results (${matches.size})")
            for (c in matches.take(30)) CustomerRow(c) { choose(c) }
        } else if (customer == null) {
            val routes = home.objs("routes")
            val route = routes.firstOrNull { it.s("_id") == app.routeId } ?: routes.firstOrNull()
            val byId = customers.associateBy { it.s("_id") }
            val onRoute = route?.strings("customerIds")?.mapNotNull { byId[it] }.orEmpty()
            val paid = home.objs("todayTransactions").filter { it.s("statusCode") != "C" }.map { it.s("customerId") }.toSet()
            val pending = onRoute.filter { it.s("_id") !in paid }
            Panel("Select a Customer") {
                Text("Search above, scan a customer QR code, or pick from the customers not collected from today.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Pending Today", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Text("${pending.size} remaining", color = Accent, fontWeight = FontWeight.Bold)
            }
            if (route != null) Dropdown("Route", routes.map { it.s("_id") to it.s("name") }, route.s("_id"), app::selectRoute)
            if (route == null) Text("No routes yet. Create one from the Routes tab.")
            else if (pending.isEmpty()) Text(if (onRoute.isEmpty()) "No customers on this route yet. Add them from the Routes tab." else "All customers on this route have a transaction recorded today.")
            for (c in pending) CustomerRow(c) { choose(c) }
        } else {
            val schemes = schemesOf(home, customer)
            val current = schemes.firstOrNull { schemeId(it) == scheme } ?: schemes.firstOrNull()
            val balance = current?.dOrNull("balance") ?: customer.d("balance")
            val permitted = current?.s("permittedOperation")?.ifEmpty { null } ?: customer.s("permittedOperation").ifEmpty { "A" }
            val canWithdraw = permitted == "A"
            val effective = if (!canWithdraw && type == "W") "D" else type
            val deposit = effective == "D"
            val value = amount.toDoubleOrNull() ?: 0.0
            val short = !deposit && value > balance
            val schemeName = current?.s("name")?.ifEmpty { current.s("schemeName") } ?: customer.s("schemeName").ifEmpty { "Standard Scheme" }

            Panel {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    StoreBadge(Modifier.padding(end = 10.dp))
                    Text(customer.s("name"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                }
                Text(listOf(customer.s("shopName"), customer.s("accountNo"), customer.s("phone")).filter { it.isNotEmpty() }.joinToString(" • "))
                KeyValue("BALANCE", money(balance), bold = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (customer.s("phone").isNotEmpty()) TextButton({ context.dial(customer.s("phone")) }) { Text("📞 Call") }
                    customer.optJSONObject("location")?.let { at -> TextButton({ context.directions(at.d("lat"), at.d("lng")) }) { Text("🧭 Directions") } }
                    TextButton({ customerId = ""; amount = "" }) { Text("Change") }
                }
                if (schemes.size > 1) Dropdown("Scheme", schemes.map { schemeId(it) to it.s("name") }, current?.let(::schemeId).orEmpty()) { scheme = it }
                else Text(schemeName)
                if (!canWithdraw) Text("Deposit Only", color = Amber)
            }
            Choices(listOf("D" to "Deposit", "W" to "Withdraw"), effective, { it == "D" || canWithdraw }, mapOf("D" to R.drawable.ic_tx_deposit_arrow, "W" to R.drawable.ic_tx_withdraw_arrow)) { type = it }
            Choices(listOf("C" to "Cash", "T" to "Transfer"), mode, icons = mapOf("C" to R.drawable.ic_tx_cash, "T" to R.drawable.ic_tx_transfer)) { mode = it }
            val target = current?.d("monthlyTarget") ?: 0.0
            if (target > 0) {
                val collected = current?.d("collectedMonth") ?: 0.0
                val percent = minOf(Math.round(collected / target * 100), 100)
                KeyValue("Target: ${moneyShort(target)}", "Collected: ${moneyShort(collected)} ($percent%)")
                LinearProgressIndicator({ percent / 100f }, Modifier.fillMaxWidth(), color = Indigo, trackColor = Indigo.copy(alpha = 0.2f))
            }
            Field(
                amount,
                { new -> if (Regex("^\\d{0,9}(\\.\\d{0,2})?$").matches(new)) amount = new },
                if (deposit) "Collection amount" else "Payout amount",
                keyboard = KeyboardType.Decimal,
                prefix = "₹ ",
                leading = R.drawable.ic_tx_amount,
                error = if (short) "Amount (${money(value)}) exceeds available balance (${money(balance)})" else null,
            )
            KeyValue("Balance After", money(if (deposit) balance + value else maxOf(balance - value, 0.0)), if (deposit) Green else Rust, true)
            Primary(
                when {
                    busy -> "Saving..."
                    short -> "Insufficient Balance for Withdrawal"
                    deposit -> "Collect & Generate Slip"
                    else -> "Disburse & Generate Slip"
                },
                value > 0 && !busy && !short,
                icon = R.drawable.ic_tx_collect_print,
            ) {
                // Read before the first suspension, so a second tap cannot post twice.
                busy = true
                val payload = JSONObject()
                    .put("customerId", customerId)
                    .put("amount", value)
                    .put("type", effective)
                    .put("mode", mode)
                    .put("clientTxId", UUID.randomUUID().toString())
                current?.let { payload.put("schemeId", schemeId(it)) }
                val meta = JSONObject()
                    .put("customerName", customer.s("name"))
                    .put("shopName", customer.s("shopName"))
                    .put("accountNo", customer.s("accountNo"))
                    .put("phone", customer.s("phone"))
                    .put("schemeName", schemeName)
                app.scope.launch {
                    try {
                        val (tx, warning) = app.collect(payload, meta)
                        warning?.let(context::toast)
                        val full = tx.copy().put("customerId", payload.s("customerId"))
                        if (warning != null) full.put("openingBalance", balance).put("newBalance", if (deposit) balance + value else maxOf(balance - value, 0.0))
                        go(Screen.Receipt(receiptOf(full, app.view ?: home, false)))
                    } catch (e: Exception) {
                        context.toast(e.message ?: "Transaction could not be saved. It was NOT recorded.")
                    } finally {
                        busy = false
                    }
                }
            }
        }
    }

    if (scanning && home != null) {
        ScanDialog({ scanning = false }) { code ->
            val match = findCustomerByCode(home, code)
            if (match == null) {
                context.toast("No customer found for that QR code or Account Number.")
            } else {
                scanning = false
                choose(match)
            }
        }
    }
}

@Composable
fun ReceiptScreen(receipt: Receipt, go: (Screen) -> Unit) {
    val context = LocalContext.current
    Page {
        if (!receipt.offline) {
            Box(Modifier.align(Alignment.CenterHorizontally)) {
                Badge(Green.copy(alpha = 0.16f), 64.dp) { WebImage(R.drawable.ic_succ_big_check, 30.dp) }
            }
        }
        Text(
            when { receipt.offline -> "Saved Offline"; receipt.duplicate -> "Duplicate Receipt"; else -> "Transaction Successful" },
            style = MaterialTheme.typography.headlineSmall,
            color = if (receipt.offline) Amber else Green,
        )
        if (receipt.offline) Text("Queued on this phone and will upload when the network returns.")
        Panel(receipt.customer) {
            Text("Account: ${receipt.account} • ${receipt.scheme}")
            KeyValue(if (receipt.isDeposit) "Deposit (${if (receipt.isCash) "Cash" else "Transfer"})" else "Withdrawal (${if (receipt.isCash) "Cash" else "Transfer"})", money(receipt.amount), bold = true, icon = if (receipt.isCash) R.drawable.ic_succ_cash_mode else R.drawable.ic_tx_transfer)
            KeyValue("Date", receipt.date, icon = R.drawable.ic_succ_calendar)
            KeyValue("Receipt", "#${receipt.receiptNo}", icon = R.drawable.ic_succ_verified)
            receipt.opening?.let { KeyValue("Previous Balance", money(it)) }
            receipt.closing?.let { KeyValue("New Net Balance", money(it), bold = true) }
            KeyValue("Agent", receipt.agent, icon = R.drawable.ic_succ_agent_badge)
            if (receipt.phone.isNotEmpty()) KeyValue("Phone", receipt.phone, icon = R.drawable.ic_succ_phone)
            KeyValue("Bank", receipt.bankName)
        }
        Primary("Print Slip (58mm)", icon = R.drawable.ic_succ_printer) { context.printSlip("Receipt ${receipt.receiptNo}", receiptSlip(receipt)) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Secondary("Send WhatsApp", modifier = Modifier.weight(1f), icon = R.drawable.ic_tx_share_whatsapp) { context.whatsapp(receipt.phone, eReceiptMessage(receipt)) }
            Secondary("Send SMS", modifier = Modifier.weight(1f), icon = R.drawable.ic_tx_share_sms) { context.sms(receipt.phone, smsMessage(receipt)) }
        }
        Text(eReceiptMessage(receipt), style = MaterialTheme.typography.bodySmall)
        Secondary(if (receipt.duplicate) "Return to Home" else "Next Customer", icon = if (receipt.duplicate) R.drawable.ic_nav_home else R.drawable.ic_succ_scan_qr) { go(if (receipt.duplicate) Screen.Home else Screen.Transact()) }
    }
}
