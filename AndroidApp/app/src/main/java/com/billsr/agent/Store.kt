package com.billsr.agent

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant

// The queued collections are money records: every write is atomic, and an unreadable file is never overwritten.
class Store(context: Context) : Outbox {
    private val outboxFile = AtomicFile(File(context.filesDir, "outbox.json"))
    private val snapshotFile = AtomicFile(File(context.filesDir, "snapshot.json"))

    var onChange: () -> Unit = {}

    private fun AtomicFile.text(): String? =
        if (baseFile.exists() || File(baseFile.path + ".bak").exists()) readFully().decodeToString() else null

    private fun AtomicFile.save(text: String) {
        val stream = startWrite()
        try {
            stream.write(text.toByteArray())
            finishWrite(stream)
        } catch (e: Exception) {
            failWrite(stream)
            throw e
        }
    }

    @Synchronized
    fun all(userKey: String): List<JSONObject> =
        read().filter { it.s("userKey") == userKey }.sortedBy { it.s("createdAt") }

    private fun read(): List<JSONObject> = outboxFile.text()?.let { JSONArray(it).objects() } ?: emptyList()

    private fun edit(change: (List<JSONObject>) -> List<JSONObject>) {
        synchronized(this) { outboxFile.save(JSONArray(change(read())).toString()) }
        onChange()
    }

    // Throws when the phone cannot save, so the screen never says "saved" for a lost collection.
    fun enqueue(userKey: String, payload: JSONObject, meta: JSONObject) {
        val item = JSONObject()
            .put("clientTxId", payload.getString("clientTxId"))
            .put("userKey", userKey)
            .put("payload", payload)
            .put("meta", meta)
            .put("createdAt", Instant.now().toString())
            .put("status", "pending")
        edit { items -> items.filter { it.s("clientTxId") != item.s("clientTxId") } + item }
    }

    override fun pending(userKey: String) = all(userKey).filter { it.s("status") == "pending" }

    override fun remove(clientTxId: String) = edit { items -> items.filter { it.s("clientTxId") != clientTxId } }

    override fun fail(clientTxId: String, message: String) = edit { items ->
        items.onEach { if (it.s("clientTxId") == clientTxId) it.put("status", "failed").put("errorMessage", message) }
    }

    // Puts refused entries back in the queue, for when the cause has been fixed.
    fun retryFailed(userKey: String) = edit { items ->
        items.onEach { if (it.s("userKey") == userKey && it.s("status") == "failed") it.put("status", "pending") }
    }

    @Synchronized
    fun saveSnapshot(userKey: String, data: JSONObject) {
        runCatching {
            snapshotFile.save(JSONObject().put("userKey", userKey).put("updatedAt", Instant.now().toString()).put("data", data).toString())
        }
    }

    // The saved home data and when it was saved.
    @Synchronized
    fun snapshot(userKey: String): Pair<JSONObject, String>? = runCatching {
        val record = JSONObject(snapshotFile.text() ?: return null)
        if (record.s("userKey") != userKey) return null
        val savedAt = record.s("updatedAt")
        resetPastMonthBalances(record.getJSONObject("data"), savedAt) to savedAt
    }.getOrNull()

    @Synchronized
    fun clearSnapshot() = snapshotFile.delete()
}
