package com.billsr.agent

import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate

@Composable
fun RoutesScreen(app: AppModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { app.reload() }

    val home = app.view
    fun change(block: suspend () -> Unit) {
        busy = true
        scope.launch {
            try {
                block()
                app.reload()
            } catch (e: ApiError) {
                context.toast(e.message.orEmpty())
            } finally {
                busy = false
            }
        }
    }

    Page {
        if (home == null) {
            if (app.homeError.isEmpty()) Loader() else Text(app.homeError, color = MaterialTheme.colorScheme.error)
            return@Page
        }
        val routes = home.objs("routes")
        val route = routes.firstOrNull { it.s("_id") == app.routeId } ?: routes.firstOrNull()
        val customers = home.objs("customers")
        val byId = customers.associateBy { it.s("_id") }
        if (route == null) {
            EmptyState(R.drawable.ic_nav_routes, "No routes yet", "Create a route to set the order you collect from your customers.", "+ Create Route") { creating = true }
        } else Panel("My Routes") {
            Dropdown("Route", routes.map { it.s("_id") to "${it.s("name")} (${it.strings("customerIds").size})" }, route.s("_id"), app::selectRoute)
            Secondary("+ Create Route") { creating = true }
        }
        if (route != null) {
            // Ids of customers no longer assigned to this agent are skipped.
            val ordered = route.strings("customerIds").mapNotNull { byId[it] }
            val ids = ordered.map { it.s("_id") }
            fun save(next: List<String>) = change {
                app.api.put("/api/agent/routes/${route.s("_id")}/customers", JSONObject().put("customerIds", JSONArray(next)))
            }
            fun swap(a: Int, b: Int) = save(ids.toMutableList().apply { this[a] = ids[b]; this[b] = ids[a] })
            Panel(route.s("name")) {
                if (route.s("description").isNotEmpty()) Text(route.s("description"))
                Text("Collection order (${ordered.size})", fontWeight = FontWeight.Bold)
                if (ordered.isEmpty()) Text("No customers added yet. Add customers below.")
                ordered.forEachIndexed { i, c ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(28.dp).background(Accent, CircleShape), contentAlignment = Alignment.Center) {
                            Text("${i + 1}", color = Color.White, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                        }
                        Text("${c.s("name")}\n${c.s("shopName")}", Modifier.weight(1f).padding(horizontal = 10.dp))
                        TextButton({ swap(i, i - 1) }, enabled = !busy && i > 0, modifier = Modifier.width(40.dp), contentPadding = PaddingValues(0.dp)) { Text("↑") }
                        TextButton({ swap(i, i + 1) }, enabled = !busy && i < ordered.lastIndex, modifier = Modifier.width(40.dp), contentPadding = PaddingValues(0.dp)) { Text("↓") }
                        TextButton({ save(ids - c.s("_id")) }, enabled = !busy, modifier = Modifier.width(40.dp), contentPadding = PaddingValues(0.dp)) { Text("✕") }
                    }
                }
            }
            Panel("Add Customers") {
                val available = customers.filter { it.s("_id") !in ids }.sortedBy { it.s("name").lowercase() }
                if (available.isEmpty()) Text("Every customer is already on this route.")
                for (c in available) {
                    val other = routes.firstOrNull { c.s("_id") in it.strings("customerIds") }?.s("name")
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(c.s("name") + if (other != null) " (on $other)" else "", Modifier.weight(1f))
                        Primary("Add", !busy, Modifier) { save(ids + c.s("_id")) }
                    }
                }
            }
        }
    }

    if (creating) {
        AlertDialog(
            onDismissRequest = { creating = false },
            title = { Text("Create Route") },
            text = {
                Column {
                    Field(name, { name = it }, "Route name")
                    Field(description, { description = it }, "Description (optional)")
                }
            },
            confirmButton = {
                TextButton(
                    {
                        change {
                            val body = JSONObject().put("name", name.trim()).put("description", description.trim())
                            val created = app.api.post("/api/agent/routes", body).getJSONObject("route")
                            app.selectRoute(created.s("_id"))
                            name = ""
                            description = ""
                            creating = false
                        }
                    },
                    enabled = !busy && name.isNotBlank(),
                ) { Text("Create") }
            },
            dismissButton = { TextButton({ creating = false }) { Text("Cancel") } },
        )
    }
}

@Composable
fun LedgerScreen(app: AppModel, onSelect: (JSONObject) -> Unit) {
    val context = LocalContext.current
    var day by remember { mutableStateOf(istDayKey()) }
    var ledger by remember { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf("") }
    // Reloads after a cancellation made from the dialog on this screen.
    val todayRows = app.home?.objs("todayTransactions")?.joinToString { it.s("_id") + it.s("statusCode") }
    LaunchedEffect(day, app.revision, todayRows) {
        if (ledger?.s("date") != day) ledger = null
        try {
            ledger = app.api.get("/api/agent/ledger?date=$day")
            error = ""
        } catch (e: ApiError) {
            error = e.message.orEmpty()
        }
    }
    val today = istDayKey()
    Page {
        Text("Daily Transaction Ledger", style = MaterialTheme.typography.titleLarge)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton({ day = LocalDate.parse(day).minusDays(1).toString() }) { Text("◀") }
            DateButton("", day, modifier = Modifier.weight(1f)) { day = it }
            TextButton({ day = LocalDate.parse(day).plusDays(1).toString() }, enabled = day < today) { Text("▶") }
        }
        if (day != today) TextButton({ day = today }) { Text("Jump to Today") }
        if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
        val data = ledger
        if (data == null) {
            if (error.isEmpty()) Loader()
            return@Page
        }
        val summary = data.obj("summary")
        val receipts = summary.obj("receipts")
        val payments = summary.obj("payments")
        Text(data.obj("bank").s("name"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((label, side, color) in listOf(Triple("TOTAL RECEIPTS", receipts, Green), Triple("TOTAL PAYMENTS", payments, Color.Unspecified))) {
                Box(Modifier.weight(1f)) {
                    Panel {
                        Text(label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        FitText(money(side.d("total")), MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold, color = color.takeOrElse { MaterialTheme.colorScheme.onSurface }), 22.sp)
                        // One line each, so both cards stay the same height whatever the amounts.
                        FitText("Cash: ${money(side.d("cash"))}", MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurfaceVariant), 12.sp)
                        FitText("Transfer: ${money(side.d("transfer"))}", MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurfaceVariant), 12.sp)
                    }
                }
            }
        }
        Panel(border = Green.copy(alpha = 0.5f)) {
            Text("CASH BALANCE AT HAND", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(money(summary.d("cashBalanceAtHand")), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = Green)
            KeyValue("Cash not yet handed over", money(summary.d("currentHeldCash")))
        }
        val rows = data.objs("transactions")
        val groups = LedgerGroups(rows)
        // Nothing to print on a day with no money in or out (cancelled entries do not count).
        Primary("Print Slip", receipts.d("total") != 0.0 || payments.d("total") != 0.0, icon = R.drawable.ic_succ_printer) {
            context.printSlip("Ledger $day", ledgerSlip(data, groups, dateText(day), dateTimeText(Instant.now().toString())))
        }
        Text("Transactions • ${dateText(day)} (${rows.size} records)", fontWeight = FontWeight.Bold)
        if (rows.isEmpty()) Text("No transactions recorded for ${dateText(day)}.")
        for (group in listOf(groups.cash, groups.transfer, groups.cancelled)) {
            if (group.items.isEmpty()) continue
            Text("${group.title} (${group.items.size})", style = MaterialTheme.typography.titleSmall)
            for (tx in group.items) TransactionRow(tx) { onSelect(tx) }
            Panel {
                KeyValue("Receipts (${group.receiptCount})", money(group.receipts))
                if (group.paymentCount > 0) KeyValue("Payments (${group.paymentCount})", money(group.payments))
                if (group === groups.cancelled) KeyValue("Total Cancelled Value", money(group.receipts + group.payments), bold = true)
                else KeyValue("Net Total", money(group.receipts - group.payments), bold = true)
            }
        }
    }
}
