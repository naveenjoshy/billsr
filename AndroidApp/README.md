# Billsr Agent (Android)

Native app for field collection agents. It talks to the same API as the web app (`../backend`).

## Build

Needs the Android SDK (platform 36). Set `sdk.dir` in `local.properties`.

```bash
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

APK: `app/build/outputs/apk/debug/app-debug.apk`

## Point it at a server

`gradle.properties` has the development defaults (`10.0.2.2` is your computer, seen from an emulator).
For a real phone or a release, pass your HTTPS addresses:

```bash
./gradlew :app:assembleRelease -Pbillsr.apiUrl=https://api.example.com -Pbillsr.webUrl=https://app.example.com
```

Plain HTTP works in debug builds only. A release build is not signed; add a signing config before you distribute it.

## Phone approval

Agents sign in only from the phone their bank has approved; the website refuses agent sign-in. The first sign-in shows a device
code. The bank admin opens Agent Management, compares the code and presses **Approve Phone**. Every password and fingerprint
sign-in checks it. Reinstalling the app, clearing its data or changing phones needs a new approval. Removing a phone signs it
out at once when it is online; one that is offline can still open its saved copy until it next reaches the server, which then
refuses it.

**Before deploying to a live server:** install the app on every agent's phone and have agents upload any collections queued in
the web app. After the deploy they can no longer sign in on the website to upload them.

## Biometric sign-in

After a password login the app offers it. The server issues a device token (`POST /api/auth/device`), the phone stores it
encrypted with an Android Keystore key that needs a fingerprint, and the password is never stored. One phone per agent;
30 days without use, a password change or a suspended account ends it. **Deploy the updated backend first.**

## Offline

Collections made without a network are saved on the phone and uploaded in order when it returns. Uninstalling the app or
clearing its data deletes any that were not uploaded.

## Tested on an emulator (30 December 2026)

Android 36 emulator against a local test backend: password and first-password sign-in, fingerprint set-up and sign-in (cold start and
after logout), home, deposit and payout, receipt and print dialog, cancellation request and withdrawal, customers, statement, QR pass,
onboarding with GPS, routes, ledger, handover, offline collection with automatic upload, dark mode, QR camera screen opening.

Not tested: a real phone or printer, reading a real QR code, photo uploads, profile edit submission, bank approval
updates reaching the app live, WhatsApp/SMS hand-off, release signing.
