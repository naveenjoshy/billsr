package com.billsr.agent

import androidx.compose.foundation.Image
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
fun LoginScreen(app: AppModel, biometric: BiometricLogin, onSignedIn: suspend (JSONObject, String) -> Unit) {
    val scope = rememberCoroutineScope()
    var id by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var forgot by remember { mutableStateOf(false) }
    var enrolled by remember { mutableStateOf(biometric.enrolledUserId != null) }

    if (forgot) {
        ForgotPassword(app) {
            forgot = false
            message = it
        }
        return
    }

    fun unlock() {
        biometric.unlock(failed = {
            message = it
            enrolled = biometric.enrolledUserId != null
        }) { token ->
            scope.launch {
                busy = true
                try {
                    val response = app.api.post("/api/auth/device/login", JSONObject().put("deviceToken", token))
                    onSignedIn(response.getJSONObject("user"), response.s("notice"))
                } catch (e: ApiError) {
                    val saved = app.savedUser()
                    if (e.status == 0 && saved != null && saved.s("id") == biometric.enrolledUserId) {
                        // The fingerprint proved who it is; the saved copy opens for offline collection.
                        app.enterOffline(saved)
                    } else {
                        if (e.code == "DEVICE_CREDENTIAL_INVALID") {
                            biometric.disable()
                            enrolled = false
                        }
                        message = e.message.orEmpty()
                    }
                } finally {
                    busy = false
                }
            }
        }
    }
    LaunchedEffect(Unit) { if (enrolled && biometric.available()) unlock() }

    Page(Modifier.safeDrawingPadding()) {
        Spacer(Modifier.height(48.dp))
        Image(painterResource(R.drawable.billsr_logo), "Billsr", Modifier.width(96.dp).align(Alignment.CenterHorizontally))
        Text("Billsr Operations Portal", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, modifier = Modifier.align(Alignment.CenterHorizontally))
        if (app.loginMessage.isNotEmpty()) Text(app.loginMessage, color = MaterialTheme.colorScheme.error)
        Field(id, { id = it }, "Email or Agent ID", enabled = !busy, keyboard = KeyboardType.Email, leading = R.drawable.ic_email)
        Field(password, { password = it }, "Password", enabled = !busy, secret = true, leading = R.drawable.ic_password)
        Primary(if (busy) "Verifying..." else "Login", !busy && id.isNotBlank() && password.isNotEmpty(), icon = R.drawable.ic_login) {
            scope.launch {
                busy = true
                message = ""
                try {
                    val body = JSONObject().put("email", id.trim()).put("username", id.trim()).put("password", password)
                    val response = app.api.post("/api/auth/login", body)
                    password = ""
                    onSignedIn(response.getJSONObject("user"), response.s("notice"))
                } catch (e: ApiError) {
                    message = e.message.orEmpty()
                } finally {
                    busy = false
                }
            }
        }
        if (enrolled) Secondary("Sign in with fingerprint (${biometric.enrolledName})", !busy) { unlock() }
        TextButton({ forgot = true }, Modifier.align(Alignment.CenterHorizontally)) { Text("Forgot password?") }
        if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
    }
}

@Composable
private fun PasswordRules(password: String) {
    Column {
        for ((label, test) in PASSWORD_RULES) {
            val ok = test(password)
            Text((if (ok) "✓ " else "• ") + label, color = if (ok) Green else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun ForgotPassword(app: AppModel, onDone: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var email by remember { mutableStateOf("") }
    var otp by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var sent by remember { mutableStateOf(false) }
    var cooldown by remember { mutableIntStateOf(0) }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(cooldown) {
        if (cooldown > 0) {
            delay(1000)
            cooldown--
        }
    }
    fun call(path: String, body: JSONObject, done: (JSONObject) -> Unit) = scope.launch {
        busy = true
        message = ""
        try {
            done(app.api.post(path, body))
        } catch (e: ApiError) {
            message = e.message.orEmpty()
        } finally {
            busy = false
        }
    }
    Page(Modifier.safeDrawingPadding()) {
        Text("Reset password", style = MaterialTheme.typography.headlineSmall)
        Field(email, { email = it }, "Registered email", keyboard = KeyboardType.Email, enabled = !busy)
        Secondary(if (cooldown > 0) "Resend OTP (${cooldown}s)" else if (sent) "Resend OTP" else "Send OTP", !busy && cooldown == 0 && email.isNotBlank()) {
            call("/api/auth/password-reset/send-otp", JSONObject().put("email", email.trim())) {
                sent = true
                cooldown = it.optInt("cooldownSeconds", 30)
                message = it.s("message")
            }
        }
        if (sent) {
            Field(otp, { otp = it.filter(Char::isDigit).take(6) }, "6-digit OTP", keyboard = KeyboardType.Number)
            Field(password, { password = it.take(72) }, "New password", secret = true)
            Field(confirm, { confirm = it.take(72) }, "Confirm password", secret = true)
            PasswordRules(password)
            Primary("Reset password", !busy && otp.length == 6 && isStrongPassword(password) && password == confirm) {
                val body = JSONObject().put("email", email.trim()).put("otp", otp).put("newPassword", password).put("confirmPassword", confirm)
                call("/api/auth/password-reset", body) { onDone(it.s("message").ifEmpty { "Password changed. Sign in with the new password." }) }
            }
        }
        if (message.isNotEmpty()) Text(message)
        TextButton({ onDone("") }) { Text("Back to login") }
    }
}

@Composable
fun SetPasswordScreen(app: AppModel, user: JSONObject, onDone: suspend (JSONObject) -> Unit) {
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    Page(Modifier.safeDrawingPadding()) {
        Text("Set a New Password", style = MaterialTheme.typography.headlineSmall)
        Text("Welcome, ${user.s("name")}. This is your first sign-in, so please replace the temporary password with a secure one.")
        Field(password, { password = it.take(72) }, "New password", secret = true)
        Field(confirm, { confirm = it.take(72) }, "Confirm password", secret = true)
        PasswordRules(password)
        Primary(if (busy) "Saving..." else "Set password & continue", !busy && password.isNotEmpty()) {
            message = when {
                !isStrongPassword(password) -> "Password does not meet all the requirements."
                password != confirm -> "Passwords do not match."
                else -> ""
            }
            if (message.isEmpty()) {
                scope.launch {
                    busy = true
                    try {
                        val body = JSONObject().put("newPassword", password).put("confirmPassword", confirm)
                        onDone(app.api.post("/api/auth/first-login-password", body).getJSONObject("user"))
                    } catch (e: ApiError) {
                        message = e.message.orEmpty()
                    } finally {
                        busy = false
                    }
                }
            }
        }
        if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
        TextButton({ scope.launch { app.logout() } }) { Text("Cancel and sign out") }
    }
}
