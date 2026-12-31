package com.billsr.agent

import android.Manifest
import android.app.DatePickerDialog
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.view.View
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

// The web app's palette (frontend/src/index.css, darkTheme.css and the agent page styles).
val Accent = Color(0xFFFF633B)
val Green = Color(0xFF10B981)
val Rust = Color(0xFFDC2626)
val Amber = Color(0xFFD97706)
val Teal = Color(0xFF1F6F62)
val Indigo = Color(0xFF6366F1)
private val Corner = RoundedCornerShape(8.dp)

@Composable
fun BillsrTheme(dark: Boolean, content: @Composable () -> Unit) {
    val card = if (dark) Color(0xFF0F172A) else Color.White
    val raised = if (dark) Color(0xFF1E293B) else Color(0xFFEFF4FF)
    val line = if (dark) Color(0xFF1E293B) else Color(0xFFE2E8F0)
    val text = if (dark) Color(0xFFF1F5F9) else Color(0xFF0F172A)
    val muted = if (dark) Color(0xFF94A3B8) else Color(0xFF64748B)
    val base = if (dark) darkColorScheme() else lightColorScheme()
    val colors = base.copy(
        primary = Accent, onPrimary = Color.White, primaryContainer = Color(0xFFFFD5CA), onPrimaryContainer = Color(0xFF7C2D12),
        secondaryContainer = raised, onSecondaryContainer = text,
        background = if (dark) Color(0xFF090D16) else Color(0xFFF8F9FF), onBackground = text,
        surface = card, onSurface = text, surfaceVariant = raised, onSurfaceVariant = muted,
        surfaceContainerLowest = card, surfaceContainerLow = card, surfaceContainer = card,
        surfaceContainerHigh = card, surfaceContainerHighest = raised,
        outline = if (dark) Color(0xFF334155) else Color(0xFFCBD5E1), outlineVariant = line,
    )
    MaterialTheme(colorScheme = colors, shapes = Shapes(Corner, Corner, Corner, Corner, Corner), content = content)
}

// One line that shrinks to its space: narrow tiles get smaller type, never cut words or split amounts.
@Composable
fun FitText(text: String, style: TextStyle, max: TextUnit, modifier: Modifier = Modifier) {
    BasicText(text, modifier, style = style, maxLines = 1, autoSize = TextAutoSize.StepBased(minFontSize = 4.sp, maxFontSize = max))
}

@Composable
fun Pill(text: String, color: Color, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.background(color.copy(alpha = 0.16f), RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
        color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
    )
}

// The rounded square with a letter or icon that leads list rows and action tiles.
@Composable
fun Badge(color: Color, size: Dp = 44.dp, content: @Composable () -> Unit) {
    Box(Modifier.size(size).background(color, Corner), contentAlignment = Alignment.Center) { content() }
}

@Composable
fun Loader(modifier: Modifier = Modifier) {
    val spin = rememberInfiniteTransition(label = "coin")
    val angle by spin.animateFloat(0f, 360f, infiniteRepeatable(tween(1200, easing = LinearEasing)), label = "angle")
    // Its own window layer, so it sits mid-screen however far down a scrolling page it is called.
    val screen = LocalView.current.rootView
    Popup(remember(screen) { ScreenCenter(screen) }) {
        Column(modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(56.dp).graphicsLayer { rotationY = angle }.background(Color(0xFFF5C451), CircleShape), contentAlignment = Alignment.Center) {
                Text("₹", fontSize = 28.sp, fontWeight = FontWeight.Bold, color = Color(0xFF182232))
            }
            Spacer(Modifier.height(8.dp))
            Text("Loading....", color = MaterialTheme.colorScheme.onBackground)
        }
    }
}

// The root view's height includes the system bars; windowSize does not.
private class ScreenCenter(private val screen: View) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize) =
        IntOffset((windowSize.width - popupContentSize.width) / 2, (screen.height - popupContentSize.height) / 2)
}

@Composable
fun Page(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
}

@Composable
fun Panel(
    title: String = "",
    onClick: (() -> Unit)? = null,
    border: Color = Color.Unspecified,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        border = BorderStroke(1.dp, border.takeOrElse { MaterialTheme.colorScheme.outlineVariant }),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (title.isNotEmpty()) Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            content()
        }
    }
}

@Composable
fun EmptyState(icon: Int, title: String, text: String, action: String, onClick: () -> Unit) {
    Panel {
        Column(Modifier.fillMaxWidth().padding(vertical = 20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Badge(Accent, 56.dp) { Icon(painterResource(icon), null, Modifier.size(24.dp), tint = Color.White) }
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
            Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            Primary(action, modifier = Modifier, onClick = onClick)
        }
    }
}

// An image from the web app, in its own colours.
@Composable
fun WebImage(image: Int, size: Dp = 16.dp) {
    Image(painterResource(image), null, Modifier.size(size))
}

// A web icon that takes the text colour, followed by the button label.
@Composable
private fun ButtonLabel(text: String, icon: Int?, bold: Boolean = false) {
    icon?.let {
        Icon(painterResource(it), null, Modifier.size(16.dp))
        Spacer(Modifier.width(8.dp))
    }
    Text(text, fontWeight = if (bold) FontWeight.Bold else null)
}

@Composable
fun KeyValue(label: String, value: String, color: Color = Color.Unspecified, bold: Boolean = false, icon: Int? = null) {
    // A value too wide to sit beside its label moves to its own line instead of being squeezed.
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            icon?.let { WebImage(it) }
            Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(value, Modifier.weight(1f), color = color, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal, textAlign = TextAlign.End)
    }
}

@Composable
fun Field(
    value: String,
    onChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    keyboard: KeyboardType = KeyboardType.Text,
    error: String? = null,
    enabled: Boolean = true,
    lines: Int = 1,
    secret: Boolean = false,
    prefix: String = "",
    leading: Int? = null,
) {
    var shown by remember { mutableStateOf(false) }
    OutlinedTextField(
        value = value,
        onValueChange = { onChange(if (secret) it else englishOnly(it)) },
        label = { Text(label) },
        modifier = modifier.fillMaxWidth(),
        shape = Corner,
        colors = OutlinedTextFieldDefaults.colors(
            unfocusedContainerColor = MaterialTheme.colorScheme.surface,
            focusedContainerColor = MaterialTheme.colorScheme.surface,
        ),
        singleLine = lines == 1,
        minLines = lines,
        enabled = enabled,
        isError = error != null,
        supportingText = error?.let { { Text(it) } },
        prefix = if (prefix.isEmpty()) null else ({ Text(prefix) }),
        keyboardOptions = KeyboardOptions(keyboardType = when {
            secret -> KeyboardType.Password
            keyboard == KeyboardType.Text -> KeyboardType.Ascii // asks the phone for its English keyboard
            else -> keyboard
        }),
        visualTransformation = if (secret && !shown) PasswordVisualTransformation() else VisualTransformation.None,
        leadingIcon = leading?.let { { Icon(painterResource(it), null, Modifier.size(16.dp)) } },
        trailingIcon = if (secret) ({
            IconButton({ shown = !shown }) {
                Icon(painterResource(R.drawable.ic_eye), if (shown) "Hide password" else "Show password", Modifier.size(18.dp), tint = if (shown) Accent else LocalContentColor.current)
            }
        }) else null,
    )
}

@Composable
fun PhoneField(digits: String, onChange: (String) -> Unit, label: String, error: String? = null) =
    Field(digits, { onChange(phoneDigits(it)) }, label, keyboard = KeyboardType.Phone, error = error, prefix = "+91 ")

@Composable
fun Primary(text: String, enabled: Boolean = true, modifier: Modifier = Modifier.fillMaxWidth(), icon: Int? = null, onClick: () -> Unit) {
    Button(onClick, modifier.heightIn(min = 48.dp), enabled = enabled, shape = Corner) { ButtonLabel(text, icon, bold = true) }
}

@Composable
fun Secondary(text: String, enabled: Boolean = true, modifier: Modifier = Modifier.fillMaxWidth(), icon: Int? = null, onClick: () -> Unit) {
    OutlinedButton(
        onClick, modifier.heightIn(min = 48.dp), enabled = enabled, shape = Corner,
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
    ) { ButtonLabel(text, icon) }
}

@Composable
fun <T> Choices(options: List<Pair<T, String>>, selected: T, enabled: (T) -> Boolean = { true }, icons: Map<T, Int> = emptyMap(), onSelect: (T) -> Unit) {
    // Three to a row, so five labels do not get clipped on a phone.
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), maxItemsInEachRow = 3) {
        for ((value, label) in options) {
            FilterChip(
                selected == value, { onSelect(value) },
                { Text(label, if (value in icons) Modifier else Modifier.fillMaxWidth(), textAlign = TextAlign.Center, maxLines = 1) },
                Modifier.weight(1f), enabled = enabled(value),
                leadingIcon = icons[value]?.let { image -> { Icon(painterResource(image), null, Modifier.size(16.dp)) } },
            )
        }
    }
}

@Composable
fun Dropdown(label: String, options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth()) {
        OutlinedButton({ open = true }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
            Text("$label: ${options.firstOrNull { it.first == selected }?.second ?: "Select"}  ▾")
        }
        DropdownMenu(open, { open = false }) {
            for ((value, text) in options) {
                DropdownMenuItem({ Text(text) }, { onSelect(value); open = false })
            }
        }
    }
}

@Composable
fun DateButton(label: String, day: String, max: String = istDayKey(), modifier: Modifier = Modifier, onPick: (String) -> Unit) {
    val context = LocalContext.current
    OutlinedButton(
        {
            val date = LocalDate.parse(day)
            DatePickerDialog(context, { _, y, m, d -> onPick(LocalDate.of(y, m + 1, d).toString()) }, date.year, date.monthValue - 1, date.dayOfMonth)
                .apply { datePicker.maxDate = LocalDate.parse(max).atStartOfDay(IST).toInstant().toEpochMilli() + 12 * 60 * 60 * 1000 }
                .show()
        },
        modifier.heightIn(min = 48.dp),
    ) { Text("$label ${dateText(day)}") }
}

@Composable
fun Confirm(title: String, text: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) { Text(text) } },
        confirmButton = { TextButton({ onConfirm() }) { Text(confirm) } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } },
    )
}

// Email one-time-code check, the same flow as the web EmailOtpVerify. A token is only good for about 14 minutes.
@Composable
fun EmailOtp(app: AppModel, email: String, purpose: String, token: String, onToken: (String) -> Unit) {
    val address = email.trim().lowercase()
    val scope = rememberCoroutineScope()
    var sentFor by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var cooldown by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var error by remember(address) { mutableStateOf("") }
    LaunchedEffect(cooldown) {
        if (cooldown > 0) {
            delay(1000)
            cooldown--
        }
    }
    LaunchedEffect(token) {
        if (token.isNotEmpty()) {
            delay(14 * 60 * 1000L)
            code = ""
            error = "The email check expired. Send a new code."
            onToken("")
        }
    }
    if (address.isEmpty()) return
    if (token.isNotEmpty()) {
        Text("✓ Email verified", color = Green)
        return
    }
    val valid = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$").matches(address)
    fun call(path: String, body: JSONObject, done: (JSONObject) -> Unit) = scope.launch {
        busy = true
        error = ""
        try {
            done(app.api.post(path, body))
        } catch (e: ApiError) {
            error = e.message.orEmpty()
        } finally {
            busy = false
        }
    }
    val label = when {
        busy -> "Please wait..."
        cooldown > 0 -> "Resend OTP (${cooldown}s)"
        sentFor == address -> "Resend OTP"
        else -> "Send Email OTP"
    }
    Secondary(label, valid && !busy && cooldown == 0) {
        call("/api/otp/email/send", JSONObject().put("email", address).put("purpose", purpose)) {
            sentFor = address
            code = ""
            cooldown = it.optInt("cooldownSeconds", 30)
        }
    }
    if (sentFor == address) {
        Field(code, { code = it.filter(Char::isDigit).take(6) }, "6-digit OTP", keyboard = KeyboardType.Number)
        Primary("Verify", !busy && code.length == 6) {
            call("/api/otp/email/verify", JSONObject().put("email", address).put("purpose", purpose).put("code", code)) {
                onToken(it.s("verificationToken"))
            }
        }
    }
    if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
}

// Takes or picks a photo, uploads it, and reports the stored key.
@Composable
fun PhotoField(app: AppModel, label: String, purpose: String, existingUrl: String, uploaded: Boolean, onBusy: (Boolean) -> Unit, onKey: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf<ByteArray?>(null) }
    var busy by remember { mutableStateOf(false) }
    var remote by remember { mutableStateOf<ByteArray?>(null) }
    LaunchedEffect(existingUrl) {
        if (existingUrl.startsWith("http")) {
            remote = withContext(Dispatchers.IO) { runCatching { java.net.URL(existingUrl).readBytes() }.getOrNull() }
        }
    }

    fun upload(uri: Uri) = scope.launch {
        busy = true
        onBusy(true)
        try {
            val jpeg = withContext(Dispatchers.IO) { context.readJpeg(uri) }
            val key = app.api.upload(purpose, jpeg)
            preview = jpeg
            onKey(key)
        } catch (e: Exception) {
            context.toast(e.message ?: "Photo upload failed")
        } finally {
            busy = false
            onBusy(false)
        }
    }

    val gallery = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let(::upload) }
    val cameraUri = remember { context.sharedUri(context.newPhotoFile()) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken -> if (taken) upload(cameraUri) }

    Text(label, style = MaterialTheme.typography.labelLarge)
    val shown = preview ?: remote
    val bitmap = remember(shown) { shown?.let { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() } }
    bitmap?.let { Image(it, label, Modifier.fillMaxWidth().height(160.dp)) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Secondary("Camera", !busy, Modifier.weight(1f)) { camera.launch(cameraUri) }
        Secondary("Gallery", !busy, Modifier.weight(1f)) { gallery.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    }
    if (busy) Text("Uploading...")
    else if (uploaded) Text("✓ Photo uploaded", color = Green)
}

@Composable
fun LocationButton(latitude: Double?, longitude: Double?, onLocation: (Double, Double) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    fun locate() = scope.launch {
        busy = true
        val position = context.currentLocation()
        busy = false
        if (position == null) context.toast("Unable to read GPS. Turn location on and retry.") else onLocation(position.first, position.second)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) locate() else context.toast("Location permission is needed to capture the shop position.")
    }
    Text(if (latitude != null && longitude != null) "GPS: %.6f, %.6f".format(latitude, longitude) else "No shop location captured")
    val refresh = latitude != null && longitude != null
    Secondary(if (busy) "Reading GPS..." else "Capture shop location", !busy, icon = if (refresh) R.drawable.ic_gps_refresh else R.drawable.ic_gps_pin) {
        if (context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            locate()
        } else {
            permission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }
    }
}

// Camera scan or typed account number.
@Composable
fun ScanDialog(onDismiss: () -> Unit, onCode: (String) -> Unit) {
    var typed by remember { mutableStateOf("") }
    val scanner = rememberLauncherForActivityResult(com.journeyapps.barcodescanner.ScanContract()) { result -> result.contents?.let(onCode) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Find customer") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Primary("Scan QR with camera") {
                    scanner.launch(
                        com.journeyapps.barcodescanner.ScanOptions()
                            .setDesiredBarcodeFormats(com.journeyapps.barcodescanner.ScanOptions.QR_CODE)
                            .setPrompt("Point at the customer's QR pass")
                            .setBeepEnabled(false)
                            .setOrientationLocked(false),
                    )
                }
                Field(typed, { typed = it }, "Or type Account Number")
            }
        },
        confirmButton = { TextButton({ onCode(typed) }, enabled = typed.isNotBlank()) { Text("Find") } },
        dismissButton = { TextButton(onDismiss) { Text("Close") } },
    )
}
