package com.billsr.agent

import androidx.compose.ui.res.painterResource
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

val CATEGORIES = listOf(
    "Retail Daily Pigmy (MBS)", "Grocery / Provisions", "Textile / Garments", "Electronics / Mobile", "Medical / Pharmacy", "Other",
)

private fun amountOrDash(o: JSONObject, key: String) = o.dOrNull(key)?.let(::money) ?: "—"

@Composable
fun CustomersScreen(app: AppModel, go: (Screen) -> Unit) {
    var customers by remember { mutableStateOf<List<JSONObject>?>(null) }
    var error by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    var detail by remember { mutableStateOf<JSONObject?>(null) }
    var pass by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(app.revision) {
        try {
            customers = app.api.get("/api/agent/customers").objs("customers")
            error = ""
        } catch (e: ApiError) {
            error = e.message.orEmpty()
        }
    }

    Page {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Field(query, { query = it }, "Search customers", Modifier.weight(1f))
            Primary("+ Onboard", modifier = Modifier) { go(Screen.Onboard) }
        }
        if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
        val all = customers
        if (all == null) {
            if (error.isEmpty()) Loader()
            return@Page
        }
        if (all.isEmpty()) {
            EmptyState(R.drawable.ic_nav_customers, "No customers yet", "Onboard your first customer to start collecting.", "Onboard Customer") { go(Screen.Onboard) }
            return@Page
        }
        val q = query.trim().lowercase()
        val shown = all.filter { c -> listOf("name", "shopName", "phone", "accountNo").any { c.s(it).lowercase().contains(q) } }
            .sortedBy { it.s("name").lowercase() }
        Text("Showing ${shown.size} of ${all.size} Customers")
        if (shown.isEmpty()) Text("No results matching \"$query\".")
        for (c in shown) {
            Panel(onClick = { detail = c }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Badge(Accent) {
                        Text(c.s("name").take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                    }
                    Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                        Text(c.s("name"), fontWeight = FontWeight.Bold)
                        Text(c.s("shopName").ifEmpty { "Individual Account" }, color = Accent, style = MaterialTheme.typography.bodySmall)
                        // Under the name, so a narrow phone does not squeeze the name into a thin column.
                        if (!isApproved(c)) Pill(lockedLabel(c), Amber, Modifier.padding(top = 4.dp))
                        else if (!c.isNull("pendingUpdate")) Pill("Edit Pending", Amber, Modifier.padding(top = 4.dp))
                    }
                    Text("›", Modifier.padding(start = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    detail?.let { c ->
        CustomerDetail(c, onDismiss = { detail = null }, go = go) {
            detail = null
            pass = c
        }
    }
    pass?.let { c ->
        AlertDialog(
            onDismissRequest = { pass = null },
            title = { Text("Customer QR Pass") },
            text = { Column(Modifier.verticalScroll(rememberScrollState())) { QrPass(c, app.view?.obj("agent")?.s("bankName").orEmpty()) } },
            confirmButton = { TextButton({ pass = null }) { Text("Close") } },
        )
    }
}

@Composable
private fun CustomerDetail(c: JSONObject, onDismiss: () -> Unit, go: (Screen) -> Unit, onPass: () -> Unit) {
    val context = LocalContext.current
    val approved = isApproved(c)
    val schemes = c.objs("enrolledSchemes")
    val target = if (schemes.isNotEmpty() && schemes.all { !it.isNull("monthlyTarget") }) schemes.sumOf { it.d("monthlyTarget") } else null
    val stats = c.obj("stats")
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(painterResource(R.drawable.ic_tx_merchant_store), null, Modifier.size(24.dp))
                Text(c.s("name"))
            }
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("${c.s("shopName").ifEmpty { "—" }} • A/C No. ${c.s("accountNo").ifEmpty { "—" }}")
                if (c.s("phone").isNotEmpty()) Text("📞 ${c.s("phone")}")
                if (c.s("email").isNotEmpty()) Text("✉️ ${c.s("email")}")
                if (c.s("address").isNotEmpty()) Text(c.s("address"))
                if (!approved) Text("${lockedLabel(c)} — Transactions locked", color = Amber)
                KeyValue("Total Deposit", amountOrDash(stats, "totalDeposits"))
                KeyValue("Total Withdrawal", amountOrDash(stats, "totalWithdrawals"))
                KeyValue("Balance", c.dOrNull("totalBalance")?.let(::money) ?: amountOrDash(c, "balance"), bold = true)
                KeyValue("This month", amountOrDash(stats, "monthCollections"))
                KeyValue("Target", target?.let { "${money(it)} / mo" } ?: "—")
                for (s in schemes) Text("${s.s("name")}: Bal ${amountOrDash(s, "balance")}, Target ${amountOrDash(s, "monthlyTarget")}")
                Primary("Transaction", approved) { go(Screen.Transact(c.s("_id"))) }
                Secondary("Statement") { go(Screen.Statement(c)) }
                Secondary("Edit") { go(Screen.Edit(c)) }
                Secondary("QR Pass", icon = R.drawable.ic_scan_qr, onClick = onPass)
                if (c.s("phone").isNotEmpty()) Secondary("📞 Call") { context.dial(c.s("phone")) }
                c.optJSONObject("location")?.let { at -> Secondary("🧭 Directions") { context.directions(at.d("lat"), at.d("lng")) } }
            }
        },
        confirmButton = { TextButton(onDismiss) { Text("Close") } },
    )
}

@Composable
fun QrPass(customer: JSONObject, bankName: String) {
    val context = LocalContext.current
    val bitmap = remember(customer.s("_id")) { qrBitmap(encodeCustomerQr(customer.s("_id"))) }
    val schemes = customer.optJSONArray("enrolledSchemes")?.objects()?.joinToString(", ") { it.s("name") } ?: customer.s("enrolledSchemes")
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(bankName.ifEmpty { "BILLSR COLLECTION PASS" }, fontWeight = FontWeight.Bold)
        Text("CUSTOMER QR IDENTITY CARD", style = MaterialTheme.typography.labelSmall)
        Image(bitmap.asImageBitmap(), "Customer QR code", Modifier.size(220.dp))
        Text(customer.s("shopName").ifEmpty { customer.s("name") }, fontWeight = FontWeight.Bold)
        KeyValue("Customer", customer.s("name"))
        KeyValue("Phone", customer.s("phone").ifEmpty { "—" })
        if (customer.s("accountNo").isNotEmpty()) KeyValue("Account", customer.s("accountNo"))
        KeyValue("Pass ID", customer.s("_id").takeLast(8).uppercase())
        if (schemes.isNotEmpty()) Text("Schemes: $schemes")
        Primary("Print QR", icon = R.drawable.ic_succ_printer) {
            val png = java.io.ByteArrayOutputStream().also { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
            fun esc(v: String) = android.text.TextUtils.htmlEncode(v)
            context.printHtml(
                "QR pass",
                "<!doctype html><meta charset='utf-8'><body style='font:12px monospace;text-align:center;width:54mm;margin:2mm'>" +
                    "<b>${esc(bankName.ifEmpty { "BILLSR COLLECTION PASS" })}</b><br><img style='width:48mm' src='data:image/png;base64," +
                    android.util.Base64.encodeToString(png, android.util.Base64.NO_WRAP) +
                    "'><br><b>${esc(customer.s("shopName").ifEmpty { customer.s("name") })}</b><br>${esc(customer.s("name"))}<br>A/c ${esc(customer.s("accountNo"))}<br>Scan this QR during daily collection",
            )
        }
        Secondary("Share on WhatsApp", icon = R.drawable.ic_tx_share_whatsapp) { context.shareImage(bitmap, "qr-pass-${customer.s("_id").takeLast(6)}.png", qrPassMessage(customer, bankName)) }
    }
}

@Composable
fun EditCustomerScreen(app: AppModel, customer: JSONObject, go: (Screen) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val originalSchemes = remember {
        customer.objs("enrolledSchemes").map(::schemeId).ifEmpty { listOf(customer.s("schemeId")).filter { it.isNotEmpty() } }
    }
    val originalTargets = remember {
        customer.objs("enrolledSchemes").associate { schemeId(it) to (it.dOrNull("monthlyTarget") ?: 15000.0).toBigDecimal().stripTrailingZeros().toPlainString() }
    }
    var accountNo by remember { mutableStateOf(customer.s("accountNo")) }
    var category by remember { mutableStateOf(customer.s("category").ifEmpty { CATEGORIES[0] }) }
    var name by remember { mutableStateOf(customer.s("name")) }
    var shop by remember { mutableStateOf(customer.s("shopName")) }
    var phone by remember { mutableStateOf(phoneDigits(customer.s("phone"))) }
    var email by remember { mutableStateOf(customer.s("email")) }
    var emailToken by remember { mutableStateOf("") }
    var address by remember { mutableStateOf(customer.s("address")) }
    var latitude by remember { mutableStateOf(customer.optJSONObject("location")?.dOrNull("lat")) }
    var longitude by remember { mutableStateOf(customer.optJSONObject("location")?.dOrNull("lng")) }
    var moved by remember { mutableStateOf(false) }
    var enrolled by remember { mutableStateOf(originalSchemes) }
    var targets by remember { mutableStateOf(originalTargets) }
    var ownerKey by remember { mutableStateOf("") }
    var shopKey by remember { mutableStateOf("") }
    var uploading by remember { mutableIntStateOf(0) }
    var schemes by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var saving by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        runCatching { app.api.get("/api/agent/customers").objs("availableSchemes") }.onSuccess { schemes = it }
            .onFailure { context.toast(it.message.orEmpty()) }
    }

    val emailChanged = email.trim().lowercase() != customer.s("email").trim().lowercase()
    val changed = accountNo.trim() != customer.s("accountNo").trim() || category != customer.s("category").ifEmpty { CATEGORIES[0] } ||
        name.trim() != customer.s("name").trim() || shop.trim() != customer.s("shopName").trim() || phone != phoneDigits(customer.s("phone")) ||
        emailChanged || address.trim() != customer.s("address").trim() || moved || ownerKey.isNotEmpty() || shopKey.isNotEmpty() ||
        enrolled.toSet() != originalSchemes.toSet() || targets != originalTargets
    val otpPending = emailChanged && email.isNotBlank() && emailToken.isEmpty()

    Page {
        Text("Edit Customer Profile", style = MaterialTheme.typography.titleLarge)
        Field(accountNo, { accountNo = it.take(20) }, "Account Number *")
        Dropdown("Category", CATEGORIES.map { it to it }, category) { category = it }
        Field(name, { name = it }, "Full Name *")
        Field(shop, { shop = it }, "Business / Shop Name *")
        PhoneField(phone, { phone = it }, "Contact Phone *")
        Field(email, { email = it; emailToken = "" }, "Email Address", keyboard = KeyboardType.Email)
        if (emailChanged) EmailOtp(app, email, "customer_email_change", emailToken) { emailToken = it }
        Field(address, { address = it }, "Store Address / Location", lines = 2)
        LocationButton(latitude, longitude) { lat, lng -> latitude = lat; longitude = lng; moved = true }
        PhotoField(app, "Owner Photo (optional)", "customer_photo", customer.s("customerPhotoUrl"), ownerKey.isNotEmpty(), { uploading += if (it) 1 else -1 }) { ownerKey = it }
        PhotoField(app, "Shop Photo (optional)", "shop_photo", customer.s("shopPhotoUrl"), shopKey.isNotEmpty(), { uploading += if (it) 1 else -1 }) { shopKey = it }
        Text("Enrolled Schemes *", fontWeight = FontWeight.Bold)
        for (s in schemes) {
            val id = s.s("_id")
            val on = id in enrolled
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(on, { checked -> if (checked) enrolled = enrolled + id else if (enrolled.size > 1) enrolled = enrolled - id })
                Text("${s.s("name")} (${if (s.s("permittedOperation") == "S") "Deposit Only" else "Deposit & Withdraw"})")
            }
            if (on) Field(targets[id] ?: "15000", { targets = targets + (id to it) }, "Monthly target", keyboard = KeyboardType.Number, prefix = "₹ ")
        }
        Primary(if (saving) "Saving..." else "Save Changes", !saving && changed && !otpPending) {
            val problem = when {
                !ACCOUNT_NO.matches(accountNo.trim()) -> "Account Number is required (1–20 letters, digits, or hyphens)."
                name.isBlank() -> "Customer name is required."
                validatePhone(phone, "Contact Phone") != null -> validatePhone(phone, "Contact Phone")
                enrolled.isEmpty() -> "Please select at least one scheme for the customer."
                enrolled.any { !(((targets[it] ?: "15000").toDoubleOrNull() ?: 0.0) > 0) } -> "Monthly target must be above 0 for every selected scheme."
                uploading > 0 -> "Please wait for the photo upload to finish."
                else -> null
            }
            if (problem != null) {
                context.toast(problem)
                return@Primary
            }
            val body = JSONObject()
                .put("accountNo", accountNo.trim()).put("category", category).put("name", name.trim()).put("shopName", shop.trim())
                .put("phone", storedPhone(phone)).put("email", email.trim()).put("address", address.trim())
                .put("enrolledSchemeIds", JSONArray(enrolled))
                .put("schemeTargets", JSONObject().apply { enrolled.forEach { put(it, (targets[it] ?: "15000").toDouble()) } })
            if (emailChanged && email.isNotBlank()) body.put("emailVerificationToken", emailToken)
            if (ownerKey.isNotEmpty()) body.put("customerPhotoUrl", ownerKey)
            if (shopKey.isNotEmpty()) body.put("shopPhotoUrl", shopKey)
            if (latitude != null && longitude != null) body.put("latitude", latitude).put("longitude", longitude)
            saving = true
            scope.launch {
                try {
                    context.toast(app.api.put("/api/agent/customers/${customer.s("_id")}", body).s("message"))
                    go(Screen.Customers)
                } catch (e: ApiError) {
                    context.toast(e.message.orEmpty())
                } finally {
                    saving = false
                }
            }
        }
        Secondary("Cancel") { go(Screen.Customers) }
    }
}

@Composable
fun StatementScreen(app: AppModel, customer: JSONObject) {
    val context = LocalContext.current
    var range by remember { mutableStateOf("month") }
    var from by remember { mutableStateOf(istDayKey()) }
    var to by remember { mutableStateOf(istDayKey()) }
    var report by remember { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf("") }
    LaunchedEffect(range, from, to, app.revision) {
        report = null
        error = ""
        try {
            val dates = if (range == "custom") "&startDate=$from&endDate=$to" else ""
            report = app.api.get("/api/agent/customers/${customer.s("_id")}/transactions?range=$range$dates")
        } catch (e: ApiError) {
            error = e.message.orEmpty()
        }
    }
    Page {
        Text("Transaction Statement", style = MaterialTheme.typography.titleLarge)
        Text("${customer.s("name")} (${customer.s("shopName").ifEmpty { "Merchant" }}) • ${customer.s("accountNo")}")
        Choices(listOf("today" to "Today", "week" to "Week", "month" to "Month", "year" to "Year", "custom" to "Custom"), range) { range = it }
        if (range == "custom") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DateButton("From", from, to, Modifier.weight(1f)) { from = it }
                DateButton("To", to, modifier = Modifier.weight(1f)) { to = it }
            }
        }
        val data = report
        if (data == null) {
            if (error.isEmpty()) Loader() else Text(error, color = MaterialTheme.colorScheme.error)
            return@Page
        }
        val period = data.obj("period").s("label")
        val summary = data.obj("summary")
        Panel(data.obj("bank").s("name")) {
            Text("$period • Field Agent: ${data.obj("agent").s("name")}")
            KeyValue("Opening Balance", money(data.d("openingBalance")), bold = true)
        }
        if (data.objs("transactions").isEmpty()) Text("No transactions recorded for $period.")
        for (tx in data.objs("transactions")) {
            Panel {
                KeyValue("${tx.s("date")} ${tx.s("time")}", (if (tx.s("type") == "CR") "+" else "-") + money(tx.d("amount")), if (tx.s("type") == "CR") Green else Rust, true)
                Text("#${tx.s("receiptNo")}", color = MaterialTheme.colorScheme.onSurfaceVariant)
                KeyValue("${tx.s("scheme")} • ${tx.s("mode")}${if (tx.s("statusCode") != "A") " • ${tx.s("status")}" else ""}", "Bal ${money(tx.d("runningBalance"))}")
            }
        }
        val receipts = summary.obj("receipts")
        val payments = summary.obj("payments")
        Panel("Statement Summary") {
            KeyValue("Cash Receipts", money(receipts.d("cash")))
            KeyValue("Transfer Receipts", money(receipts.d("transfer")))
            KeyValue("Total Receipts (CR)", money(receipts.d("total")), bold = true)
            KeyValue("Cash Payments", money(payments.d("cash")))
            KeyValue("Transfer Payments", money(payments.d("transfer")))
            KeyValue("Total Payments (DR)", money(payments.d("total")), bold = true)
            KeyValue("Net Movement", money(summary.d("netDifference")))
            if (summary.d("resetAmount") > 0) KeyValue("Reset at start of month", "-" + money(summary.d("resetAmount")))
            KeyValue("Closing Passbook Balance", money(summary.d("closingBalance")), bold = true)
        }
        Primary("Print") { context.printSlip("Statement ${customer.s("accountNo")}", statementSlip(data, dateTimeText(Instant.now().toString()))) }
        Secondary("Share on WhatsApp", icon = R.drawable.ic_tx_share_whatsapp) { context.whatsapp(data.obj("customer").s("phone"), statementMessage(data)) }
    }
}
