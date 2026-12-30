package com.billsr.agent

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.pm.PackageManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.print.PrintAttributes
import android.print.PrintManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.core.content.FileProvider
import com.google.zxing.BarcodeFormat
import com.journeyapps.barcodescanner.BarcodeEncoder
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

fun Context.toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

private fun Context.launch(intent: Intent) {
    runCatching { startActivity(intent) }.onFailure { toast("No app on this phone can do that.") }
}

fun Context.open(url: String) = launch(Intent(Intent.ACTION_VIEW, Uri.parse(url)))

fun Context.dial(phone: String) = launch(Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(phone))))

fun Context.directions(lat: Double, lng: Double) = open("https://www.google.com/maps/dir/?api=1&destination=$lat,$lng")

fun Context.whatsapp(phone: String, text: String) {
    var digits = phone.filter { it.isDigit() }
    if (digits.length == 10) digits = "91$digits"
    val number = if (digits.isEmpty()) "" else "phone=$digits&"
    open("https://api.whatsapp.com/send?${number}text=${Uri.encode(text)}")
}

fun Context.sms(phone: String, text: String) {
    getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("SMS", text))
    if (phone.isEmpty()) return toast("Message copied. No phone number for this customer.")
    launch(Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + Uri.encode(phone))).putExtra("sms_body", text))
}

private fun Context.sharedFile(name: String): File = File(File(cacheDir, "shared").apply { mkdirs() }, name)
fun Context.sharedUri(file: File): Uri = FileProvider.getUriForFile(this, "$packageName.files", file)
fun Context.newPhotoFile(): File = sharedFile("capture.jpg")

fun qrBitmap(value: String, size: Int = 600): Bitmap = BarcodeEncoder().encodeBitmap(value, BarcodeFormat.QR_CODE, size, size)

fun Context.shareImage(bitmap: Bitmap, name: String, text: String) {
    val file = sharedFile(name)
    file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    val uri = sharedUri(file)
    val send = Intent(Intent.ACTION_SEND)
        .setType("image/png")
        .putExtra(Intent.EXTRA_STREAM, uri)
        .putExtra(Intent.EXTRA_TEXT, text)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri("", uri)
    launch(Intent.createChooser(send, "Share QR pass"))
}

// The WebView must outlive the print job's start.
private var printing: WebView? = null

fun Context.printHtml(title: String, html: String) {
    val web = WebView(this)
    printing = web
    web.webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String?) {
            val attributes = PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize("roll58", "58mm roll", 2283, 8268))
                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                .build()
            getSystemService(PrintManager::class.java).print(title, view.createPrintDocumentAdapter(title), attributes)
        }
    }
    web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
}

// ---- Bluetooth receipt printer ----

private fun Context.printerPrefs() = getSharedPreferences("printer", Context.MODE_PRIVATE)

var Context.printerAddress: String?
    get() = printerPrefs().getString("address", null)
    set(value) = printerPrefs().edit().putString("address", value).apply()

fun Context.bluetoothAllowed() =
    Build.VERSION.SDK_INT < 31 || checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

// Name and address of each paired device. Empty when Bluetooth is off or the phone has none. The caller holds the permission.
@SuppressLint("MissingPermission")
fun Context.pairedDevices(): List<Pair<String, String>> =
    getSystemService(BluetoothManager::class.java).adapter?.bondedDevices.orEmpty().map { (it.name ?: it.address) to it.address }

private val SERIAL_PORT = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
private var sending = false

@SuppressLint("MissingPermission")
private fun Context.sendToPrinter(address: String, bytes: ByteArray) {
    val device = getSystemService(BluetoothManager::class.java).adapter.getRemoteDevice(address)
    device.createRfcommSocketToServiceRecord(SERIAL_PORT).use { socket ->
        socket.connect()
        socket.outputStream.write(bytes)
        socket.outputStream.flush()
        Thread.sleep(700) // closing at once cuts off the end of the slip on many printers
    }
}

// Goes straight to the chosen printer. Without one, or when it cannot print the slip, Android's print dialog opens.
fun Context.printSlip(title: String, slip: Slip) {
    val address = printerAddress?.takeIf { bluetoothAllowed() } ?: return printHtml(title, slip.html())
    val bytes = slip.escPos() ?: run {
        toast("The Bluetooth printer cannot print these letters. Choose a printer below.")
        return printHtml(title, slip.html())
    }
    if (sending) return
    sending = true
    MainScope().launch {
        val sent = withContext(Dispatchers.IO) { runCatching { sendToPrinter(address, bytes) } }
        sending = false
        sent.onFailure {
            toast("Could not reach the Bluetooth printer. Check that it is switched on.")
            printHtml(title, slip.html())
        }
    }
}

// Camera photos are large; this keeps uploads small and well under the server's 10 MB limit.
fun Context.readJpeg(uri: Uri, maxSide: Int = 1600): ByteArray {
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { decoder, info, _ ->
        val longest = maxOf(info.size.width, info.size.height)
        if (longest > maxSide) decoder.setTargetSize(info.size.width * maxSide / longest, info.size.height * maxSide / longest)
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
}

// Current position, or null when location is off or no fix arrives. The caller holds the permission.
@SuppressLint("MissingPermission")
suspend fun Context.currentLocation(): Pair<Double, Double>? {
    val manager = getSystemService(LocationManager::class.java)
    val providers = manager.getProviders(true)
    val provider = listOfNotNull(
        if (Build.VERSION.SDK_INT >= 31) LocationManager.FUSED_PROVIDER else null,
        LocationManager.GPS_PROVIDER,
        LocationManager.NETWORK_PROVIDER,
    ).firstOrNull { it in providers } ?: return null
    return suspendCoroutine { continuation ->
        val cancel = CancellationSignal()
        val timeout = android.os.Handler(mainLooper)
        timeout.postDelayed({ cancel.cancel() }, 20000)
        var done = false
        fun finish(value: Pair<Double, Double>?) {
            if (done) return
            done = true
            timeout.removeCallbacksAndMessages(null)
            continuation.resume(value)
        }
        cancel.setOnCancelListener { finish(null) }
        if (Build.VERSION.SDK_INT >= 30) {
            manager.getCurrentLocation(provider, cancel, mainExecutor) { finish(it?.let { l -> l.latitude to l.longitude }) }
        } else {
            @Suppress("DEPRECATION")
            manager.requestSingleUpdate(provider, { finish(it.latitude to it.longitude) }, mainLooper)
        }
    }
}
