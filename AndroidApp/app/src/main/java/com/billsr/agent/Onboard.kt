package com.billsr.agent

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

@Composable
fun OnboardScreen(app: AppModel, go: (Screen) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var accountNo by remember { mutableStateOf("") }
    var routeId by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var emailToken by remember { mutableStateOf("") }
    var shop by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var category by remember { mutableStateOf(CATEGORIES[0]) }
    var chosen by remember { mutableStateOf<List<String>>(emptyList()) }
    var targets by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var latitude by remember { mutableStateOf<Double?>(null) }
    var longitude by remember { mutableStateOf<Double?>(null) }
    var ownerKey by remember { mutableStateOf("") }
    var shopKey by remember { mutableStateOf("") }
    var uploading by remember { mutableIntStateOf(0) }
    var errors by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var saving by remember { mutableStateOf(false) }
    var created by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(Unit) { app.reload() }

    val schemes = app.view?.objs("schemes").orEmpty()
    val routes = app.view?.objs("routes").orEmpty()
    LaunchedEffect(schemes.isNotEmpty()) { if (chosen.isEmpty()) chosen = listOfNotNull(schemes.firstOrNull()?.s("_id")) }

    Page {
        created?.let { customer ->
            Text("Customer QR Pass", style = MaterialTheme.typography.titleLarge)
            Text("Sent to the bank for approval. Collections start once approved.")
            QrPass(customer, app.view?.obj("agent")?.s("bankName").orEmpty())
            Secondary("Done — Back to Home") { go(Screen.Home) }
            return@Page
        }
        Text("Onboard Customer", style = MaterialTheme.typography.titleLarge)
        Field(name, { name = it }, "Customer Name *", error = errors["name"])
        Field(accountNo, { accountNo = it.take(20) }, "Account Number *", error = errors["accountNo"])
        PhoneField(phone, { phone = it }, "Contact Phone *", errors["phone"])
        Field(email, { email = it; emailToken = "" }, "Email Address", keyboard = KeyboardType.Email)
        EmailOtp(app, email, "customer_onboard", emailToken) { emailToken = it }
        Field(shop, { shop = it }, "Business / Shop Name *", error = errors["shop"])
        Field(address, { address = it }, "Customer Address *", error = errors["address"], lines = 2)
        Dropdown("Category", CATEGORIES.map { it to it }, category) { category = it }
        if (routes.isNotEmpty()) Dropdown("Route", listOf("" to "No route") + routes.map { it.s("_id") to it.s("name") }, routeId) { routeId = it }
        LocationButton(latitude, longitude) { lat, lng -> latitude = lat; longitude = lng }
        PhotoField(app, "Owner Photo (optional)", "customer_photo", "", ownerKey.isNotEmpty(), { uploading += if (it) 1 else -1 }) { ownerKey = it }
        PhotoField(app, "Shop Photo (optional)", "shop_photo", "", shopKey.isNotEmpty(), { uploading += if (it) 1 else -1 }) { shopKey = it }

        Text("Schemes *", fontWeight = FontWeight.Bold)
        if (schemes.isEmpty()) Text(if (app.homeError.isEmpty()) "Loading schemes…" else app.homeError)
        for (s in schemes) {
            val id = s.s("_id")
            val on = id in chosen
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(on, { checked -> if (checked) chosen = chosen + id else if (chosen.size > 1) chosen = chosen - id })
                Text(s.s("name"))
            }
            if (on) Field(targets[id].orEmpty(), { targets = targets + (id to it) }, "Monthly target *", keyboard = KeyboardType.Number, prefix = "₹ ")
        }
        val values = chosen.map { targets[it]?.toDoubleOrNull() }
        val total = if (chosen.isNotEmpty() && values.all { it != null && it > 0 }) values.sumOf { it!! } else null
        if (total != null) Text("Monthly target ${moneyShort(total)} • about ${moneyShort(total / 24)} a day")

        Primary(if (saving) "Saving..." else "Onboard Customer", !saving, icon = R.drawable.ic_print_pass) {
            errors = buildMap {
                if (name.isBlank()) put("name", "Customer Name is required.")
                validatePhone(phone, "Contact Phone")?.let { put("phone", it) }
                if (shop.isBlank()) put("shop", "Business / Shop Name is required.")
                if (address.isBlank()) put("address", "Customer Address is required.")
                if (!ACCOUNT_NO.matches(accountNo.trim())) put("accountNo", "Account Number is required (1-20 letters, digits or hyphens).")
            }
            val problem = when {
                errors.isNotEmpty() -> "Please fill in all mandatory fields (Name, Phone, Shop Name, Address)."
                chosen.isEmpty() -> "Please select at least one scheme for the customer."
                total == null -> "Enter a valid monthly target for every selected scheme."
                uploading > 0 -> "Please wait for the photo upload to finish."
                else -> null
            }
            if (problem != null) {
                context.toast(problem)
                return@Primary
            }
            val body = JSONObject()
                .put("name", name).put("accountNo", accountNo.trim()).put("routeId", routeId.ifEmpty { JSONObject.NULL })
                .put("phone", storedPhone(phone)).put("email", email.trim()).put("shopName", shop).put("address", address.trim())
                .put("category", category).put("schemeIds", JSONArray(chosen)).put("schemeId", chosen.first())
                .put("schemeTargets", JSONObject().apply { chosen.forEach { put(it, targets[it]!!.toDouble()) } })
                .put("monthlyTarget", total)
                .put("latitude", latitude ?: JSONObject.NULL).put("longitude", longitude ?: JSONObject.NULL)
                .put("customerPhotoUrl", ownerKey.ifEmpty { JSONObject.NULL }).put("shopPhotoUrl", shopKey.ifEmpty { JSONObject.NULL })
            if (email.isNotBlank() && emailToken.isNotEmpty()) body.put("emailVerificationToken", emailToken)
            saving = true
            scope.launch {
                try {
                    created = app.api.post("/api/agent/customers", body).getJSONObject("customer")
                } catch (e: ApiError) {
                    context.toast(e.message.orEmpty())
                } finally {
                    saving = false
                }
            }
        }
    }
}
