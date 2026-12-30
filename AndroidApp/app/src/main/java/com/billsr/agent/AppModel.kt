package com.billsr.agent

import android.content.res.Configuration
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.socket.client.IO
import io.socket.client.Manager
import io.socket.client.Socket
import io.socket.engineio.client.Transport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

// One per process: signed-in user, home data, offline queue and the live connection. UI state is read on the main thread.
class AppModel private constructor(val context: Context) {
    val api = Api(context)
    val store = Store(context)
    private val prefs = context.getSharedPreferences("app", Context.MODE_PRIVATE)
    val scope: CoroutineScope = MainScope()

    var user by mutableStateOf<JSONObject?>(null)
        private set
    var home by mutableStateOf<JSONObject?>(null)
        private set
    var homeError by mutableStateOf("")
        private set
    var offlineSince by mutableStateOf("")
        private set
    var outbox by mutableStateOf<List<JSONObject>>(emptyList())
        private set
    var online by mutableStateOf(true)
        private set
    var syncing by mutableStateOf(false)
        private set
    var loginMessage by mutableStateOf("")
    var dark by mutableStateOf(prefs.getBoolean(
        "dark",
        context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES,
    ))
        private set
    // Bumped when the server says something changed, so open screens reload.
    var revision by mutableIntStateOf(0)
        private set
    var routeId by mutableStateOf("")
        private set
    private var alertedAt by mutableLongStateOf(0)

    private val syncLock = Mutex()
    private var socket: Socket? = null
    private var reloadJob: Job? = null

    val userKey: String get() = user?.s("id").orEmpty()
    // What screens show: the server's data with queued collections applied.
    val view: JSONObject? get() = home?.let { applyOutbox(it, outbox) }
    val pendingCount get() = outbox.count { it.s("status") == "pending" }
    val failedItems get() = outbox.filter { it.s("status") == "failed" }

    init {
        api.onSessionExpired = { scope.launch { expire("Your sign-in ended. Please sign in again.") } }
        api.onRenewed = { scope.launch { connectSocket(restart = true) } }
        store.onChange = { scope.launch { refreshOutbox() } }
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        online = connectivity.getNetworkCapabilities(connectivity.activeNetwork)
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                scope.launch {
                    online = true
                    if (user != null) {
                        sync()
                        reload()
                    }
                }
            }

            override fun onLost(network: Network) {
                scope.launch { online = false }
            }
        })
    }

    fun toggleDark() {
        dark = !dark
        prefs.edit().putBoolean("dark", dark).apply()
    }

    fun selectRoute(id: String) {
        routeId = id
        prefs.edit().putString("route-$userKey", id).apply()
    }

    fun savedUser(): JSONObject? = prefs.getString("user", null)?.let { runCatching { JSONObject(it) }.getOrNull() }

    fun saveUser(updated: JSONObject) {
        user = updated
        prefs.edit().putString("user", updated.toString()).apply()
    }

    // A signed-in agent whose password is set. Call after login, unlock or a restored session.
    suspend fun enter(signedIn: JSONObject) {
        if (signedIn.s("role") != "Agent") {
            runCatching { api.post("/api/auth/logout") }
            api.clearCookies()
            throw ApiError(403, "This app is for field agents. Bank and admin users sign in on the website.")
        }
        // Another agent's home data is never shown to this one.
        if (userKey != signedIn.s("id")) home = null
        saveUser(signedIn)
        loginMessage = ""
        touch()
        routeId = prefs.getString("route-$userKey", "").orEmpty()
        refreshOutbox()
        if (signedIn.optBoolean("mustChangePassword")) return
        runCatching { saveUser(api.get("/api/auth/me").getJSONObject("user")) }
        connectSocket()
        sync()
        reload()
    }

    // No server, but a fingerprint or a saved session says it is the same agent: show the saved copy.
    fun enterOffline(saved: JSONObject) {
        user = saved
        touch()
        routeId = prefs.getString("route-$userKey", "").orEmpty()
        refreshOutbox()
        loadSnapshot()
    }

    private fun loadSnapshot() {
        val (data, savedAt) = store.snapshot(userKey) ?: return
        home = data
        offlineSince = savedAt
    }

    // An unreadable queue is not an empty one: the handover must not go ahead.
    var outboxUnreadable = false
        private set

    fun refreshOutbox() {
        outboxUnreadable = false
        outbox = runCatching { store.all(userKey) }.getOrElse {
            outboxUnreadable = true
            homeError = "The saved collections on this phone could not be read. Do not clear the app; contact your bank."
            emptyList()
        }
    }

    suspend fun reload() {
        val key = userKey
        if (key.isEmpty()) return
        try {
            val data = api.get("/api/agent/home")
            if (key != userKey) return
            home = data
            homeError = ""
            offlineSince = ""
            store.saveSnapshot(key, data)
            alertHoldingLimit()
        } catch (e: ApiError) {
            if (key != userKey) return
            if (e.status == 0) {
                if (home == null) loadSnapshot() else if (offlineSince.isEmpty()) offlineSince = store.snapshot(key)?.second.orEmpty()
                if (home == null) homeError = e.message.orEmpty()
            } else if (e.status != 401) {
                homeError = e.message.orEmpty()
            }
        }
    }

    // Every successful posting goes through here, so balances stay right even if the reload fails.
    private suspend fun submit(payload: JSONObject): JSONObject {
        // A very weak signal gives up after 20 s and the entry is saved on the phone instead.
        val response = api.post("/api/agent/transact", payload, timeoutMs = 20000)
        val tx = response.getJSONObject("transaction")
        home?.let {
            home = applyReceipt(it, payload, tx)
            store.saveSnapshot(userKey, home!!)
        }
        return tx
    }

    private suspend fun drain(): SyncResult {
        syncing = true
        try {
            return syncOutbox(store, userKey) { submit(it) }
        } finally {
            syncing = false
            refreshOutbox()
        }
    }

    suspend fun sync(announce: Boolean = false): SyncResult {
        if (userKey.isEmpty() || pendingCount == 0) return SyncResult()
        val result = syncLock.withLock { drain() }
        if (result.synced > 0) {
            context.toast("Synced ${result.synced} offline collection(s).")
            reload()
        }
        if (result.failed > 0) context.toast("${result.failed} offline collection(s) failed validation. Check the header.")
        if (announce) result.blockedMessage?.let { context.toast("$it ${result.remaining} offline collection(s) are not uploaded.") }
        return result
    }

    private val entryIds = EntryIds()

    // Saves a collection: online when possible (after older queued ones, which the server requires), else on the phone.
    suspend fun collect(payload: JSONObject, meta: JSONObject): Pair<JSONObject, String?> = syncLock.withLock {
        payload.put("clientTxId", entryIds.idFor(payload))
        // Kept from before any request: an ended sign-in clears `home` while this is still saving.
        val shown = home ?: throw ApiError(0, "Home data is not loaded. Open Home and try again.")
        // Same for the owner: a sign-out during the request must not leave the entry queued under nobody.
        val key = userKey.ifEmpty { savedUser()?.s("id").orEmpty() }
        var warning = "No network connection. Collection saved offline and will sync automatically when back online."
        if (online) {
            try {
                val result = drain()
                if (result.remaining > 0) {
                    if (result.blockedMessage != null) throw ApiError(403, result.blockedMessage)
                    warning = when {
                        result.authRequired -> "Your sign-in ended. Collection saved on this phone and will upload after you sign in."
                        result.reason != null -> "${result.remaining} earlier collection(s) are still waiting to upload (${result.reason}). This one is saved and will upload after them."
                        else -> warning
                    }
                } else {
                    return@withLock submit(payload) to null
                }
            } catch (e: ApiError) {
                if (e.status != 0 && e.status != 401) throw e
                if (e.status == 401) warning = "Your sign-in ended. Collection saved on this phone and will upload after you sign in."
            }
        }
        val now = java.time.Instant.now()
        payload.put("transactTime", now.toString())
        store.enqueue(key, payload, meta)
        val queued = store.all(key)
        if (key == userKey) outbox = queued
        val row = applyOutbox(shown, queued, now).objs("todayTransactions").first { it.s("_id") == "offline-" + payload.s("clientTxId") }
        row to warning
    }.also { entryIds.saved(payload) }

    suspend fun retryFailed() {
        store.retryFailed(userKey)
        refreshOutbox()
        sync(announce = true)
    }

    suspend fun discardFailed() {
        failedItems.forEach { store.remove(it.s("clientTxId")) }
        refreshOutbox()
    }

    // ---- Session ----

    fun touch() = prefs.edit().putLong("touched", System.currentTimeMillis()).apply()

    // Agents work where the signal drops, so an unused app stays signed in for a working day, not for ever.
    suspend fun signOutIfIdle() {
        if (user != null && idle()) signOutIdle()
    }

    fun idle() = System.currentTimeMillis() - prefs.getLong("touched", 0) >= 8 * 60 * 60 * 1000

    suspend fun signOutIdle() {
        logout()
        loginMessage = "Signed out because the app was not used. Please sign in again."
    }

    suspend fun logout() {
        if (online) {
            runCatching { sync() }
            if (pendingCount > 0) context.toast("$pendingCount offline collection(s) not uploaded yet. They will upload the next time you sign in on this phone.")
        }
        runCatching { api.post("/api/auth/logout") }
        api.clearCookies()
        store.clearSnapshot()
        clearMemory()
    }

    // The sign-in ended on the server. The saved copy and the queue are kept.
    private fun expire(message: String) {
        if (user == null) return
        loginMessage = message
        clearMemory(keepSavedUser = true)
    }

    private fun clearMemory(keepSavedUser: Boolean = false) {
        socket?.disconnect()
        socket = null
        user = null
        home = null
        homeError = ""
        offlineSince = ""
        outbox = emptyList()
        if (!keepSavedUser) prefs.edit().remove("user").apply()
    }

    fun connectSocket(restart: Boolean = false) {
        if (user == null) return
        if (restart) {
            socket?.disconnect()
            socket = null
        }
        if (socket != null) return
        val options = IO.Options().apply { forceNew = true }
        val created = runCatching { IO.socket(BuildConfig.API_URL, options) }.getOrNull() ?: return
        // The server reads the login cookie from the handshake.
        created.io().on(Manager.EVENT_TRANSPORT) { args ->
            (args[0] as Transport).on(Transport.EVENT_REQUEST_HEADERS) { headerArgs ->
                @Suppress("UNCHECKED_CAST")
                (headerArgs[0] as MutableMap<String, List<String>>)["Cookie"] = listOf(api.cookieHeader())
            }
        }
        for (event in listOf(
            "transaction:created", "transaction:status_updated", "transaction:cancellation_updated",
            "customer:updated", "handover:verified", "agent:updated", "session:revoked",
        )) {
            created.on(event) { args -> scope.launch(Dispatchers.Main) { onEvent(event, args.firstOrNull() as? JSONObject) } }
        }
        created.io().on(Manager.EVENT_RECONNECT) { scope.launch(Dispatchers.Main) { onEvent("reconnect", null) } }
        created.connect()
        socket = created
    }

    private fun onEvent(event: String, payload: JSONObject?) {
        when {
            event == "session:revoked" -> {
                val reason = payload?.s("reason").orEmpty()
                scope.launch { logout(); loginMessage = reason }
                return
            }
            event == "handover:verified" -> context.toast("Your cash handover has been verified by the bank.")
            event == "transaction:status_updated" && payload?.s("status") == "C" ->
                context.toast("Cancellation approved for receipt ${payload.s("receiptNo")}.")
            event == "agent:updated" && payload?.has("cashHoldingLimit") == true ->
                context.toast("Your cash holding parameters were updated by the bank.")
        }
        reloadJob?.cancel()
        reloadJob = scope.launch {
            delay(300)
            reload()
            revision++
        }
    }

    // Every 5 minutes while the cash or days limit is exceeded.
    fun alertHoldingLimit() {
        val hold = home?.optJSONObject("cashHold") ?: return
        val held = hold.d("held")
        val limit = hold.d("limit")
        val cashOver = limit > 0 && held > limit
        val daysOver = held > 0 && hold.d("holdingDays") > 0 && hold.d("dayNumber") > hold.d("holdingDays")
        if (!cashOver && !daysOver) {
            alertedAt = 0
            return
        }
        if (System.currentTimeMillis() - alertedAt < 5 * 60 * 1000) return
        alertedAt = System.currentTimeMillis()
        val day = "Day ${hold.optInt("dayNumber")} of ${hold.optInt("holdingDays")}"
        context.toast(
            when {
                cashOver && daysOver -> "Cash holding limit (${moneyShort(held)} / ${moneyShort(limit)}) and holding days limit ($day) exceeded. Please complete bank handover."
                cashOver -> "Cash holding limit exceeded: ${moneyShort(held)} held (limit ${moneyShort(limit)}). Please complete bank handover."
                else -> "Cash holding days limit exceeded: $day max. Please complete bank handover."
            },
        )
    }

    companion object {
        @Volatile private var instance: AppModel? = null
        fun get(context: Context): AppModel = instance ?: synchronized(this) {
            instance ?: AppModel(context.applicationContext).also { instance = it }
        }
    }
}
