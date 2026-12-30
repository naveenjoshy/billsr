package com.billsr.agent

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
fun ProfileScreen(app: AppModel, biometric: BiometricLogin) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val user = app.user ?: return
    var name by remember(user) { mutableStateOf(user.s("name")) }
    var email by remember(user) { mutableStateOf(user.s("email")) }
    var phone by remember(user) { mutableStateOf(user.s("phone")) }
    var address by remember(user) { mutableStateOf(user.s("address")) }
    var idType by remember(user) { mutableStateOf(user.s("agentIdType")) }
    var idNumber by remember(user) { mutableStateOf(user.s("agentIdNumber")) }
    var password by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var errors by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var saving by remember { mutableStateOf(false) }
    var enabled by remember { mutableStateOf(biometric.enrolledUserId == user.s("id")) }

    val emailChanged = email.trim().lowercase() != user.s("email").lowercase()
    val changed = name.trim() != user.s("name").trim() || emailChanged || phone.trim() != user.s("phone").trim() ||
        address.trim() != user.s("address").trim() || idType.trim() != user.s("agentIdType").trim() || idNumber.trim() != user.s("agentIdNumber").trim()

    Page {
        Panel(user.s("name")) {
            KeyValue("User ID", user.s("userID"))
            KeyValue("Role", user.s("role"))
        }
        Panel("Settings") {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("Dark mode")
                Switch(app.dark, { app.toggleDark() })
            }
            if (biometric.available()) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Biometric sign-in")
                    Switch(enabled, { on ->
                        scope.launch {
                            if (on) {
                                enableBiometric(app, biometric) { enabled = biometric.enrolledUserId == user.s("id") }
                            } else {
                                biometric.disable()
                                enabled = false
                                runCatching { app.api.delete("/api/auth/device") }
                                    .onFailure { context.toast("Turned off on this phone. The server will forget it when it next expires.") }
                            }
                        }
                    })
                }
            } else {
                Text("Add a fingerprint in the phone's settings to use biometric sign-in.")
            }
        }
        PrinterPanel()
        Panel("Edit user details") {
            if (!user.isNull("pendingUpdate")) Text("Pending bank approval for your previous profile update request.", color = Amber)
            Field(name, { name = it }, "Name", error = errors["profile.name"])
            Field(email, { email = it; token = "" }, "Email", keyboard = KeyboardType.Email, error = errors["profile.email"])
            Field(phone, { phone = it.take(16) }, "Phone Number", keyboard = KeyboardType.Phone, error = errors["profile.phone"])
            Field(address, { address = it.take(250) }, "Address", error = errors["profile.address"])
            Field(idType, { idType = it.take(40) }, "ID Type")
            Field(idNumber, { idNumber = it.take(60) }, "ID Number")
            if (changed) EmailOtp(app, email, "user_email_change", token) { token = it }
            else Text("No changes made yet. Update any field above to verify via Email OTP and save.")
            if (emailChanged) Field(password, { password = it }, "Current password (required to change email)", secret = true, error = errors["profile.currentPassword"])
            Primary(if (saving) "Saving…" else "Submit for approval", !saving && changed && token.isNotEmpty()) {
                val digits = phoneDigits(phone)
                errors = buildMap {
                    validateName(name)?.let { put("profile.name", it) }
                    validateEmail(email)?.let { put("profile.email", it) }
                    if (phone.isNotBlank() && !Regex("^[6-9]\\d{9}$").matches(digits)) put("profile.phone", "Phone number must be a valid 10-digit mobile number")
                    if (emailChanged && password.isEmpty()) put("profile.currentPassword", "Current password is required")
                }
                if (errors.isNotEmpty()) return@Primary
                val body = JSONObject().put("name", name).put("email", email).put("emailVerificationToken", token)
                    .put("agentIdType", idType.trim()).put("agentIdNumber", idNumber.trim())
                if (phone.isNotBlank()) body.put("phone", phone.trim())
                if (address.isNotBlank()) body.put("address", address.trim())
                if (emailChanged) body.put("currentPassword", password)
                saving = true
                scope.launch {
                    try {
                        val result = app.api.patch("/api/auth/profile", body)
                        context.toast(result.s("message"))
                        app.saveUser(result.getJSONObject("user"))
                        password = ""
                        token = ""
                    } catch (e: ApiError) {
                        errors = e.fields
                        context.toast(e.message.orEmpty())
                    } finally {
                        saving = false
                    }
                }
            }
        }
        Secondary("Log out") { scope.launch { app.logout() } }
    }
}

@Composable
private fun PrinterPanel() {
    val context = LocalContext.current
    var allowed by remember { mutableStateOf(context.bluetoothAllowed()) }
    var chosen by remember { mutableStateOf(context.printerAddress.orEmpty()) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        allowed = it
        if (!it) context.toast("Allow Nearby devices to use a Bluetooth printer.")
    }

    Panel("Receipt printer") {
        if (!allowed) {
            Secondary("Use a Bluetooth printer") { ask.launch(Manifest.permission.BLUETOOTH_CONNECT) }
        } else {
            val devices = context.pairedDevices()
            val options = listOf("" to "Android print dialog") + devices.map { it.second to it.first }
            Dropdown("Print slips with", options, chosen) {
                chosen = it
                context.printerAddress = it.ifEmpty { null }
            }
            if (devices.isEmpty()) Text("Turn Bluetooth on and pair the printer in the phone's Bluetooth settings first.")
        }
    }
}
