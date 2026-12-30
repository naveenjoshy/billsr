package com.billsr.agent

import android.app.Activity
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Holds the server's device token, encrypted with a key that only a fingerprint (or strong face) can use.
// The password is never stored.
class BiometricLogin(private val activity: Activity) {
    private val prefs = activity.getSharedPreferences("biometric", Activity.MODE_PRIVATE)

    val enrolledUserId: String? get() = prefs.getString("userId", null)
    val enrolledName: String get() = prefs.getString("name", "").orEmpty()

    fun available(): Boolean {
        val manager = activity.getSystemService(BiometricManager::class.java) ?: return false
        return if (Build.VERSION.SDK_INT >= 30) {
            manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
        } else {
            @Suppress("DEPRECATION")
            (Build.VERSION.SDK_INT >= 29 && manager.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS) ||
                (Build.VERSION.SDK_INT == 28 && activity.packageManager.hasSystemFeature("android.hardware.fingerprint"))
        }
    }

    fun disable() {
        prefs.edit().clear().apply()
        runCatching { keyStore().deleteEntry(ALIAS) }
    }

    fun enrol(userId: String, name: String, token: String, done: (error: String?) -> Unit) {
        val cipher = try {
            disable()
            Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, createKey()) }
        } catch (e: Exception) {
            return done("Biometric sign-in could not be set up. Check that a fingerprint is added on this phone.")
        }
        prompt("Turn on biometric sign-in", cipher, { done(it) }) { unlocked ->
            val sealed = unlocked.doFinal(token.toByteArray())
            prefs.edit()
                .putString("userId", userId)
                .putString("name", name)
                .putString("iv", Base64.encodeToString(unlocked.iv, Base64.NO_WRAP))
                .putString("token", Base64.encodeToString(sealed, Base64.NO_WRAP))
                .apply()
            done(null)
        }
    }

    fun unlock(failed: (String) -> Unit, done: (token: String) -> Unit) {
        val cipher = try {
            val iv = Base64.decode(prefs.getString("iv", null), Base64.NO_WRAP)
            val key = keyStore().getKey(ALIAS, null) as SecretKey
            Cipher.getInstance(TRANSFORM).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv)) }
        } catch (e: KeyPermanentlyInvalidatedException) {
            disable()
            return failed("Your fingerprints changed. Sign in with your password to turn biometric sign-in on again.")
        } catch (e: Exception) {
            disable()
            return failed("Biometric sign-in is no longer available. Sign in with your password.")
        }
        prompt("Sign in to Billsr", cipher, failed) { unlocked ->
            val sealed = Base64.decode(prefs.getString("token", null), Base64.NO_WRAP)
            done(unlocked.doFinal(sealed).decodeToString())
        }
    }

    private fun prompt(title: String, cipher: Cipher, failed: (String) -> Unit, succeeded: (Cipher) -> Unit) {
        val executor = activity.mainExecutor
        val builder = BiometricPrompt.Builder(activity)
            .setTitle(title)
            .setSubtitle(enrolledName.ifEmpty { "Confirm it is you" })
            .setNegativeButton("Use password", executor) { _, _ -> failed("") }
        if (Build.VERSION.SDK_INT >= 30) builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        builder.build().authenticate(
            BiometricPrompt.CryptoObject(cipher),
            CancellationSignal(),
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    val unlocked = result.cryptoObject?.cipher ?: return failed("Biometric check failed.")
                    runCatching { succeeded(unlocked) }.onFailure { failed("Biometric check failed.") }
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    val cancelled = errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED ||
                        errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED
                    failed(if (cancelled) "" else errString.toString())
                }
            },
        )
    }

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun createKey(): SecretKey {
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= 30) spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply { init(spec.build()) }
            .generateKey()
    }

    private companion object {
        const val ALIAS = "billsr-device-token"
        const val TRANSFORM = "AES/GCM/NoPadding"
    }
}
