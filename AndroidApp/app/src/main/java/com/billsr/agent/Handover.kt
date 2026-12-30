package com.billsr.agent

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate

private fun dayOf(iso: String) = instantOf(iso)?.let { istDayKey(it) }.orEmpty()

private fun historyReport(h: JSONObject) = HandoverReport(
    "DUPLICATE HANDOVER REPORT", dateText(dayOf(h.s("from_date"))), dateText(dayOf(h.s("to_date"))), dateText(dayOf(h.s("to_date"))),
    h.s("confirmed_at"), h.obj("collected"), h.obj("payouts"), h.d("cash_in_hand"), h.optInt("transaction_count"), emptyList(),
)

@Composable
private fun ReportBody(report: HandoverReport) {
    KeyValue("Period", "${report.from} to ${report.to}")
    for ((label, totals) in listOf("Collected" to report.collected, "Payout" to report.payouts)) {
        KeyValue("$label (Cash)", money(totals.d("cash")))
        KeyValue("$label (Transfer)", money(totals.d("transfer")))
    }
    for (d in report.daily) KeyValue("Cash in hand ${dateText(d.s("date"))}", money(d.d("cashInHand")))
    KeyValue("Total Cash Handing Over", money(report.cashInHand), bold = true)
    KeyValue("Transactions", report.count.toString())
    if (report.confirmedAt.isNotEmpty()) KeyValue("Confirmed", dateTimeText(report.confirmedAt))
}

@Composable
fun HandoverScreen(app: AppModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val today = istDayKey()
    val yesterday = LocalDate.parse(today).minusDays(1).toString()
    val last = app.home?.obj("agent")?.s("last_handover_date").orEmpty()
    val defaultFrom = remember(last) {
        if (last.isEmpty()) yesterday else LocalDate.parse(dayOf(last)).plusDays(1).toString().let { if (it <= today) it else today }
    }
    var from by remember(defaultFrom) { mutableStateOf(defaultFrom) }
    var to by remember(defaultFrom) { mutableStateOf(if (defaultFrom > yesterday) today else yesterday) }
    var summary by remember { mutableStateOf<JSONObject?>(null) }
    var loading by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    var viewing by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { app.reload() }

    suspend fun fetch() {
        if (from > to) {
            context.toast("From Date cannot be after To Date.")
            return
        }
        loading = true
        try {
            summary = app.api.get("/api/agent/handover/summary?fromDate=$from&toDate=$to")
        } catch (e: ApiError) {
            context.toast(e.message.orEmpty())
        } finally {
            loading = false
        }
    }
    // A report on screen follows receipt changes.
    LaunchedEffect(app.revision) { if (summary != null) fetch() }

    fun print(report: HandoverReport, data: JSONObject) =
        context.printSlip("Handover ${report.to}", handoverSlip(report, data, dateTimeText(Instant.now().toString())))

    Page {
        Text("Cash Handover", style = MaterialTheme.typography.titleLarge)
        DateButton("From", from, to, Modifier.fillMaxWidth()) { from = it; summary = null }
        if (last.isNotEmpty()) Text("Last handover: ${dateText(dayOf(last))}")
        DateButton("To", to, modifier = Modifier.fillMaxWidth()) { to = it; summary = null }
        Primary(if (loading) "Loading..." else "Generate Report", !loading) { scope.launch { fetch() } }
        val data = summary
        if (data == null) {
            Text("Select a date range and generate the report.")
            return@Page
        }
        val report = HandoverReport(
            "CASH HANDOVER REPORT", dateText(from), dateText(to), dateText(to), "", data.obj("collected"), data.obj("payouts"),
            data.d("cashInHand"), data.optInt("transactionCount"), data.objs("dailyBreakdown"),
        )
        val overlaps = data.objs("overlaps")
        Panel(data.s("bankName")) {
            Text("Agent: ${data.s("agentName")}")
            ReportBody(report)
        }
        if (overlaps.isNotEmpty()) {
            Text("This period overlaps an existing handover.", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold)
            for (o in overlaps) Text("${dateText(dayOf(o.s("from_date")))} – ${dateText(dayOf(o.s("to_date")))}")
        }
        Primary(if (confirming) "Confirming…" else "Confirm and Print Report", !confirming && overlaps.isEmpty() && report.cashInHand > 0) {
            confirming = true
            scope.launch {
                try {
                    // Queued collections are part of the cash being handed over, so they must reach the server first.
                    app.refreshOutbox()
                    if (!app.outboxUnreadable) app.sync()
                    val pending = app.pendingCount
                    val failed = app.failedItems.size
                    if (app.outboxUnreadable) {
                        context.toast("The saved collections on this phone could not be read, so the handover cannot be confirmed.")
                    } else if (pending > 0) {
                        context.toast("$pending offline collection(s) are not uploaded yet. Wait for the upload, then confirm.")
                    } else if (failed > 0) {
                        context.toast("$failed offline collection(s) failed to upload. Retry or discard them from the header, then confirm.")
                    } else {
                        // Printed from what the server saved: the upload above can change the totals on screen.
                        val fresh = app.api.get("/api/agent/handover/summary?fromDate=$from&toDate=$to")
                        val saved = app.api.post("/api/agent/handover/confirm", JSONObject().put("fromDate", from).put("toDate", to)).obj("handover")
                        print(
                            HandoverReport(
                                report.title, report.from, report.to, dateText(to), "", saved.obj("collected"), saved.obj("payouts"),
                                saved.d("cash_in_hand"), saved.optInt("transaction_count"), fresh.objs("dailyBreakdown"),
                            ),
                            fresh,
                        )
                        fetch()
                        app.reload()
                    }
                } catch (e: ApiError) {
                    context.toast(e.message.orEmpty())
                } finally {
                    confirming = false
                }
            }
        }
        val history = data.objs("history")
        if (history.isNotEmpty()) Text("Handover History", fontWeight = FontWeight.Bold)
        for (h in history) {
            val id = h.s("_id")
            Panel(onClick = { viewing = if (viewing == id) "" else id }) {
                KeyValue("${dateText(dayOf(h.s("from_date")))} – ${dateText(dayOf(h.s("to_date")))}", money(h.d("cash_in_hand")), bold = true)
                if (viewing == id) {
                    ReportBody(historyReport(h))
                    Secondary("Print Duplicate Report") { print(historyReport(h), data) }
                }
            }
        }
    }
}
