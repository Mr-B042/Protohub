# Native Android release (Capacitor — Live mode)

The Android app is a thin **Capacitor** shell around the web app. It runs in
**live mode**: [`capacitor.config.ts`](capacitor.config.ts) sets
`server.url = https://protohub-zeta.vercel.app`, so the native WebView loads the
**deployed web app**. The same `src/` code drives the native plugins (FCM push,
status bar, splash) inside that WebView.

### What this means
- **Web features appear in the app automatically** — every Vercel deploy shows up
  on next app launch. **No APK rebuild per feature, ever.**
- You only cut a new APK when you change **native** things: `capacitor.config.ts`,
  a Capacitor plugin/version, the app icon/splash, the appId, or Android perms.

---

## One-time setup of the native project (on a build machine)

Prereqs: Node, Android Studio + SDK, JDK 17, the **existing signing keystore**
(same one the current Play Store app was signed with — a *new* key cannot update
the existing listing), and `google-services.json` for `com.protohub.app`.

```bash
npm install
npm run build                 # produces dist/ (required as the webDir fallback)
npx cap add android           # first time only — generates the android/ project
# drop your Firebase client config in place:
cp /path/to/google-services.json android/app/google-services.json
npx cap sync android          # copies capacitor.config.ts + plugins into android/
npx cap open android          # opens Android Studio
```

`android/` and `google-services.json` are git-ignored on purpose — they're
regenerated from `capacitor.config.ts` and must not be committed.

## Brand icons (re-apply after `cap add android`)

The launcher icon (the brand logo from `public/brand/company-logo.png`) + the
white status-bar silhouette are NOT Capacitor defaults — regenerate them into the
fresh `android/` project (this also writes `res/values/ic_launcher_background.xml`):

```bash
node scripts/gen-android-icons.mjs
```

Then re-apply the FCM defaults in `android/app/src/main/AndroidManifest.xml` (lost
when android/ is regenerated) — inside `<application>` (brand white-silhouette small
icon + accent tint; per-event colour is sent per-message and overrides it):

```xml
<meta-data android:name="com.google.firebase.messaging.default_notification_icon"
           android:resource="@drawable/ic_stat_notify" />
<meta-data android:name="com.google.firebase.messaging.default_notification_color"
           android:resource="@color/notification_accent" />
```

The launcher icon = `public/brand/company-logo.png`; the status-bar silhouette + the
sizing/padding live in `scripts/gen-android-icons.mjs`. `sharp` (used by the script)
is resolved from `backend/node_modules`. If `android/app/build/` has stale resource
artifacts, run `rm -rf app/build/intermediates` before rebuilding.

## How the app actually ships today (21 Oct 2026)

Staff install the APK from **GitHub**, not the Play Store:
`organizations.android_app_url` = `https://raw.githubusercontent.com/Mr-B042/Protohub/main/public/protohub.apk`.
That APK is a **debug build signed with this Mac's `~/.android/debug.keystore`**
(SHA-256 `9e:c9:e6:a2:…:87:8b`). An update MUST use the same key or Android refuses
to install it over the old one. (`protohub-release.keystore` in the May backup is a
DIFFERENT key - only for a future Play Store listing.)

```bash
npm ci && npm run build && npx cap sync android
# bump versionCode / versionName in android/app/build.gradle
JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
  (cd android && ./gradlew assembleDebug)      # Capacitor 8 needs Java 21
cp android/app/build/outputs/apk/debug/app-debug.apk public/protohub.apk
# ALSO bump public/android-version.json (versionCode, versionName, notes):
#   every older app then shows "Update available" (NativeAppUpdatePrompt).
#   Raise minVersionCode only when old apps must not be used any more
#   ("Update required", no Later button).
# commit both via a PR; staff re-download from Settings → Install app
```

| Version | Date | What changed natively |
|---|---|---|
| 1 (1.0) | 26 Jun 2026 | first live-mode shell (push, splash, status bar) |
| 2 (1.1) | 21 Oct 2026 | + @capacitor/share 8.0.3, @capacitor/filesystem 8.1.4, WRITE_EXTERNAL_STORAGE (≤ Android 10): receipt picture shared straight to WhatsApp, Save writes Documents/Protohub |
| 3 (1.2) | 6 Dec 2026 | + protohub-call-recorder (local plugin in `native/call-recorder`, picked up by `cap sync` through the `file:` dependency): call recording test through an accessibility service; RECORD_AUDIO, READ_PHONE_STATE, FOREGROUND_SERVICE(_MICROPHONE), POST_NOTIFICATIONS - asked only on the Call Recording page |
| 4 (1.3) | 6 Dec 2026 | Call recorder: + READ_CALL_LOG (asked on the Call Recording page as "Call history") to read which number each recorded call was with; new `markUploaded` method; recordings of customer calls upload to Protohub (migration 380) |
| 5 (1.4) | 7 Dec 2026 | Call recorder: WhatsApp / WhatsApp Business calls (accessibility events from those two packages only, canRetrieveWindowContent to read the number on the call screen, MODE_IN_COMMUNICATION), silence check (getMaxAmplitude), `setPendingCall` |
| 6 (1.5) | 7 Dec 2026 | Call recorder: REQUEST_IGNORE_BATTERY_OPTIMIZATIONS + `askBatteryExemption`, `openAutoStart` (maker auto-start screens via <queries> packages, falls back to app info), status gains batteryOk/brand/appVersion; the web app checks in every 5 min (`/api/call-recordings/checkin`) |
| 7 (1.6) | 7 Dec 2026 | Call recorder: READ_MEDIA_AUDIO (+ READ_EXTERNAL_STORAGE ≤ Android 12) asked as "music and audio"; finds the phone's OWN call recording of each call in MediaStore (folder/name says call, not WhatsApp/Telegram; saved within the call window; similar length; browser-playable type) and `listRecordings` returns it as `phoneFile`; `readRecording({phoneFile:true})`, `listPhoneRecordings`, `openCallSettings` (TelecomManager.ACTION_SHOW_CALL_SETTINGS) |
| 8 (1.7) | 7 Dec 2026 | Call recorder: notices a call on a Bluetooth (SCO / BLE) or wired/USB headset (AudioManager.getCommunicationDevice on Android 12+, isBluetoothScoOn / isWiredHeadsetOn before; no permission), logs it and returns `headset` on the recording; the upload's method gets `_HEADSET` |

## Cutting a Play Store release (in Android Studio)

1. Bump **versionCode** (integer, must increase) and **versionName** in
   `android/app/build.gradle`.
2. **Build → Generate Signed Bundle/APK → Android App Bundle (.aab)**, signing
   with the **existing** keystore.
3. Upload the `.aab` to **Play Console → Production → Create new release**.

After this single release lands, your reps' phones load the live web app — so
the combo dispatch name, the net-profit column, the assignment push, and
everything we ship next are all there with **no further native work**.

## Verifying after install
- App opens straight into the live web app (pull-to-refresh shows current build).
- Log in as a rep → assign them an order from another account → their phone
  should get the **"Order Assigned"** push (native FCM via `com.protohub.app`).

## Changing the target URL
Edit `server.url` in `capacitor.config.ts`, then repeat *Cutting the release*.
`https://protohub-zeta.vercel.app` is the **staff CRM** production alias (stable —
always serves the latest production deploy). Do **not** point it at
`brightpathhubs.com`, which is the customer-facing storefront, not the staff app.
