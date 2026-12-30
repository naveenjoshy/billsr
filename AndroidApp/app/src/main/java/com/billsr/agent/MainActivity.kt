package com.billsr.agent

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import org.json.JSONObject

sealed interface Screen {
    data object Home : Screen
    data class Transact(val customerId: String = "") : Screen
    data object Customers : Screen
    data object Routes : Screen
    data object Ledger : Screen
    data object Handover : Screen
    data object Onboard : Screen
    data object Profile : Screen
    data class Receipt(val receipt: com.billsr.agent.Receipt) : Screen
    data class Edit(val customer: JSONObject) : Screen
    data class Statement(val customer: JSONObject) : Screen
}

class MainActivity : ComponentActivity() {
    private lateinit var app: AppModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        app = AppModel.get(this)
        val biometric = BiometricLogin(this)

        // While on screen: keep the login renewed, upload queued collections and watch the cash limit.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                app.signOutIfIdle()
                var minutes = 0
                while (true) {
                    if (app.user != null && app.api.hasSession() && minutes % 5 == 0) {
                        runCatching { app.api.refresh() }
                        app.reload()
                    }
                    if (app.user != null) {
                        app.sync()
                        app.alertHoldingLimit()
                        app.signOutIfIdle()
                    }
                    delay(60_000)
                    minutes++
                }
            }
        }

        setContent {
            BillsrTheme(app.dark) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { Root(app, biometric) }
            }
        }
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        if (app.user != null) app.touch()
    }
}

@Composable
private fun Root(app: AppModel, biometric: BiometricLogin) {
    val scope = rememberCoroutineScope()
    var starting by remember { mutableStateOf(app.user == null) }
    var notice by remember { mutableStateOf("") }
    var offerBiometric by remember { mutableStateOf(false) }

    // A saved session is restored on start. With biometric sign-in on, the fingerprint is asked for instead.
    LaunchedEffect(Unit) {
        val saved = app.savedUser()
        if (app.user == null && biometric.enrolledUserId == null && app.api.hasSession()) {
            try {
                app.enter(app.api.get("/api/auth/me").getJSONObject("user"))
            } catch (e: ApiError) {
                if (e.status == 0 && saved != null && !saved.optBoolean("mustChangePassword")) app.enterOffline(saved)
                else app.loginMessage = e.message.orEmpty()
            }
        }
        starting = false
    }

    // NonCancellable: entering removes the login screen, which would cancel its coroutine before the offer is shown.
    suspend fun signedIn(user: JSONObject, note: String) = withContext(NonCancellable) {
        app.enter(user)
        notice = note
        if (!user.optBoolean("mustChangePassword") && biometric.available() && biometric.enrolledUserId != user.s("id")) offerBiometric = true
    }

    val user = app.user
    when {
        starting -> Loader(Modifier.safeDrawingPadding())
        user == null -> LoginScreen(app, biometric) { u, note -> signedIn(u, note) }
        user.optBoolean("mustChangePassword") -> SetPasswordScreen(app, user) { signedIn(it, "") }
        else -> key(user.s("id")) { AgentApp(app, biometric) }
    }

    if (notice.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { notice = "" },
            title = { Text("Notice") },
            text = { Text(notice) },
            confirmButton = { TextButton({ notice = "" }) { Text("OK") } },
        )
    } else if (offerBiometric && app.user != null) {
        Confirm(
            "Use your fingerprint next time?",
            "Sign in without typing your password. Your password is not stored on this phone.",
            "Turn on",
            { offerBiometric = false },
        ) {
            offerBiometric = false
            scope.launch { enableBiometric(app, biometric) }
        }
    }
}

suspend fun enableBiometric(app: AppModel, biometric: BiometricLogin, done: () -> Unit = {}) {
    val context = app.context
    val user = app.user ?: return
    try {
        val token = app.api.post("/api/auth/device").getString("deviceToken")
        biometric.enrol(user.s("id"), user.s("name"), token) { error ->
            if (error == null) context.toast("Biometric sign-in is on.")
            else if (error.isNotEmpty()) context.toast(error)
            done()
        }
    } catch (e: ApiError) {
        context.toast(e.message.orEmpty())
    }
}

private val TABS = listOf<Pair<Screen, String>>(
    Screen.Home to "Home",
    Screen.Transact() to "Transact",
    Screen.Customers to "Customers",
    Screen.Routes to "Routes",
    Screen.Ledger to "Ledger",
)
private val TAB_ICONS = listOf("🏠", "💸", "👥", "🗺️", "📒")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AgentApp(app: AppModel, biometric: BiometricLogin) {
    var screen by remember { mutableStateOf<Screen>(Screen.Home) }
    var selected by remember { mutableStateOf<JSONObject?>(null) }
    val go: (Screen) -> Unit = { screen = it }
    val scope = rememberCoroutineScope()
    var discard by remember { mutableStateOf(false) }

    BackHandler(screen != Screen.Home) {
        screen = when (screen) {
            is Screen.Edit, is Screen.Statement, Screen.Onboard -> Screen.Customers
            is Screen.Receipt -> Screen.Transact()
            else -> Screen.Home
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Billsr Agent", style = MaterialTheme.typography.titleMedium)
                        Text(app.view?.obj("agent")?.s("bankName").orEmpty(), style = MaterialTheme.typography.labelSmall, maxLines = 1)
                    }
                },
                actions = {
                    if (!app.online) Text("Offline", color = Rust, modifier = Modifier.padding(end = 4.dp))
                    val failed = app.failedItems
                    if (app.pendingCount > 0 || failed.isNotEmpty()) {
                        TextButton(
                            { if (app.pendingCount > 0) scope.launch { app.sync(announce = true) } else discard = true },
                            enabled = !app.syncing && (app.pendingCount == 0 || app.online),
                        ) {
                            Text(if (app.syncing) "Syncing…" else if (app.pendingCount > 0) "Sync (${app.pendingCount})" else "${failed.size} Failed")
                        }
                    }
                    TextButton({ go(Screen.Profile) }) { Text(app.user?.s("name")?.substringBefore(' ').orEmpty() + " ▾", maxLines = 1) }
                },
            )
        },
        bottomBar = {
            NavigationBar {
                TABS.forEachIndexed { i, (target, label) ->
                    NavigationBarItem(
                        selected = screen::class == target::class,
                        onClick = { screen = target },
                        icon = { Text(TAB_ICONS[i], fontSize = 18.sp) },
                        label = { Text(label, fontSize = 11.sp, maxLines = 1) },
                    )
                }
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding)) {
            when (val s = screen) {
                Screen.Home -> HomeScreen(app, go) { selected = it }
                is Screen.Transact -> key(s.customerId) { TransactScreen(app, s.customerId, go) }
                Screen.Customers -> CustomersScreen(app, go)
                Screen.Routes -> RoutesScreen(app)
                Screen.Ledger -> LedgerScreen(app) { selected = it }
                Screen.Handover -> HandoverScreen(app)
                Screen.Onboard -> OnboardScreen(app, go)
                Screen.Profile -> ProfileScreen(app, biometric)
                is Screen.Receipt -> ReceiptScreen(s.receipt, go)
                is Screen.Edit -> EditCustomerScreen(app, s.customer, go)
                is Screen.Statement -> StatementScreen(app, s.customer)
            }
        }
    }

    selected?.let { tx -> TransactionDialog(app, tx, onDismiss = { selected = null }) { selected = null; go(Screen.Receipt(it)) } }

    if (discard) {
        val failed = app.failedItems
        Confirm(
            "Discard ${failed.size} failed collection(s)?",
            "These were NOT recorded. Note them down first, then record again any the customer still paid.\n\n" + describeFailed(failed),
            "Discard",
            { discard = false },
        ) {
            discard = false
            scope.launch { app.discardFailed() }
        }
    }
}
