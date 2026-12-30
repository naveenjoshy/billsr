package com.billsr.agent

import android.content.Context
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.util.UUID

// The backend signs in with Secure cookies. They are handled by hand so a local http server also works in debug.
class Api(context: Context, private val baseUrl: String = BuildConfig.API_URL) {
    private val prefs = context.getSharedPreferences("cookies", Context.MODE_PRIVATE)
    private val refreshLock = Mutex()

    // This install's identity, which the bank approves before the agent can sign in. It outlives logout and is
    // never backed up, so a reinstall or a new phone needs a new approval.
    private val deviceId: String = context.getSharedPreferences("device", Context.MODE_PRIVATE).let { saved ->
        saved.getString("id", null) ?: ByteArray(32).also { SecureRandom().nextBytes(it) }
            .joinToString("") { "%02x".format(it) }
            .also { saved.edit().putString("id", it).apply() }
    }
    private val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".replace(Regex("[^\\w .()-]"), "")

    var onSessionExpired: () -> Unit = {}
    var onRenewed: () -> Unit = {}

    fun cookieHeader(): String = prefs.all.entries.joinToString("; ") { "${it.key}=${it.value}" }
    fun hasSession() = prefs.all.isNotEmpty()
    fun clearCookies() = prefs.edit().clear().apply()

    suspend fun get(path: String) = request("GET", path)
    suspend fun post(path: String, body: JSONObject = JSONObject(), timeoutMs: Int = 30000) = request("POST", path, body, timeoutMs)
    suspend fun put(path: String, body: JSONObject) = request("PUT", path, body)
    suspend fun patch(path: String, body: JSONObject) = request("PATCH", path, body)
    suspend fun delete(path: String) = request("DELETE", path)

    suspend fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 30000): JSONObject {
        val json = body?.toString()?.toByteArray()
        val sentWith = prefs.getString("refreshToken", null)
        return try {
            send(method, path, json, "application/json", timeoutMs)
        } catch (e: ApiError) {
            if (e.status != 401 || path in NO_REFRESH) throw e
            refresh(sentWith)
            send(method, path, json, "application/json", timeoutMs)
        }
    }

    // Returns the storage key, to be saved in the matching photo field.
    suspend fun upload(purpose: String, jpeg: ByteArray): String {
        val boundary = "billsr-" + UUID.randomUUID()
        val head = "--$boundary\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\n$purpose\r\n" +
            "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"photo.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
        val body = head.toByteArray() + jpeg + "\r\n--$boundary--\r\n".toByteArray()
        val type = "multipart/form-data; boundary=$boundary"
        val sentWith = prefs.getString("refreshToken", null)
        val result = try {
            send("POST", "/api/uploads", body, type, 60000)
        } catch (e: ApiError) {
            if (e.status != 401) throw e
            refresh(sentWith)
            send("POST", "/api/uploads", body, type, 60000)
        }
        return result.getString("key")
    }

    // One renewal at a time; a caller whose token was already replaced just retries.
    suspend fun refresh(sentWith: String? = prefs.getString("refreshToken", null)) = refreshLock.withLock {
        if (prefs.getString("refreshToken", null) != sentWith) return@withLock
        try {
            send("POST", "/api/auth/refresh", "{}".toByteArray(), "application/json", 30000)
            onRenewed()
        } catch (e: ApiError) {
            if (e.status == 401) {
                clearCookies()
                onSessionExpired()
            }
            throw e
        }
    }

    private suspend fun send(method: String, path: String, body: ByteArray?, contentType: String, timeoutMs: Int): JSONObject =
        withContext(Dispatchers.IO) {
            var connection: HttpURLConnection? = null
            try {
                val c = URL(baseUrl + path).openConnection() as HttpURLConnection
                connection = c
                c.requestMethod = method
                c.connectTimeout = minOf(timeoutMs, 15000)
                c.readTimeout = timeoutMs
                c.instanceFollowRedirects = false
                c.setRequestProperty("Accept", "application/json")
                c.setRequestProperty("X-Device-Id", deviceId)
                c.setRequestProperty("X-Device-Name", deviceName)
                cookieHeader().takeIf { it.isNotEmpty() }?.let { c.setRequestProperty("Cookie", it) }
                if (body != null) {
                    c.doOutput = true
                    c.setRequestProperty("Content-Type", contentType)
                    c.setFixedLengthStreamingMode(body.size)
                    c.outputStream.use { it.write(body) }
                }
                val status = c.responseCode
                saveCookies(c)
                val text = (if (status >= 400) c.errorStream else c.inputStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                val data = runCatching { JSONObject(text) }.getOrNull()
                if (status !in 200..299) {
                    val errors = data?.optJSONObject("errors")
                    throw ApiError(
                        status,
                        data?.s("message")?.ifEmpty { null } ?: "Request failed",
                        data?.s("code").orEmpty(),
                        errors?.keys()?.asSequence()?.associateWith { errors.optString(it) }.orEmpty(),
                    )
                }
                // A success that is not JSON is a captive portal or a wrong address, not the server's answer.
                data ?: if (status == 204 || text.isEmpty()) JSONObject() else throw ApiError(0, "Server unreachable")
            } catch (e: IOException) {
                throw ApiError(0, "Server unreachable")
            } finally {
                connection?.disconnect()
            }
        }

    private fun saveCookies(c: HttpURLConnection) {
        val headers = c.headerFields.entries.filter { it.key.equals("Set-Cookie", ignoreCase = true) }.flatMap { it.value }
        if (headers.isEmpty()) return
        val edit = prefs.edit()
        for (header in headers) {
            val pair = header.substringBefore(';')
            val name = pair.substringBefore('=').trim()
            val value = pair.substringAfter('=', "").trim()
            if (value.isEmpty()) edit.remove(name) else edit.putString(name, value)
        }
        edit.apply()
    }

    private companion object {
        val NO_REFRESH = setOf("/api/auth/login", "/api/auth/refresh", "/api/auth/logout", "/api/auth/device/login")
    }
}
