# Android release

The Play package is `com.virtuecrew.app`. The debug package is `com.virtuecrew.app.debug` and appears as **Virtue Crew Dev**. Use Node.js 24, JDK 21, and the configured Android SDK. See the [Android local testing instructions](../../docs/operations.md#run-the-bundled-android-app-locally) for backend setup.

## Build the bundle

From the repository root, set the version and bundle the production web assets.

```powershell
$env:ANDROID_VERSION_CODE = '1'
$env:ANDROID_VERSION_NAME = node scripts/app-version.mts
$env:VITE_APP_VERSION = $env:ANDROID_VERSION_NAME
Remove-Item Env:VIRTUE_CREW_ANDROID_DEBUG -ErrorAction SilentlyContinue
npm run build:android -w client
npm exec -w client -- cap sync android
Push-Location client/android
try { .\gradlew.bat :app:bundleRelease } finally { Pop-Location }
```

Set `ANDROID_VERSION_CODE` greater than any previous Play upload. The Play range is 1–2100000000. An unset version defaults to code `1` and name `1.0` for local builds.

For a Play upload, supply all four signing variables from your approved secret store before running the Gradle command. Use an absolute path for the keystore.

- `ANDROID_KEYSTORE_PATH`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_PASSWORD`

Gradle writes `app/build/outputs/bundle/release/app-release.aab` relative to this directory. With all signing variables absent, it produces an unsigned inspection bundle. Check the certificate on the upload artifact with `keytool -printcert -jarfile client/android/app/build/outputs/bundle/release/app-release.aab`. Keep the keystore and its passwords outside source control. [Play App Signing](https://developer.android.com/studio/publish/app-signing)

To display only the SHA-256 fingerprint, run one of these from a terminal with the certificate or keystore available. The keystore command prompts for its password.

```powershell
keytool -list -v -keystore $env:ANDROID_KEYSTORE_PATH -alias $env:ANDROID_KEY_ALIAS | Select-String 'SHA256:'
keytool -printcert -file .\play-app-signing-certificate.der | Select-String 'SHA256:'
```

## Play and backend checklist

- Confirm the AAB certificate matches the upload key registered in Play Console. Play signs installed APKs with its **app signing key**. Use the SHA-256 fingerprint from that certificate for App Links on Play installs.
- Configure the backend's `NATIVE_APP_ORIGIN` as `https://android.virtue-crew.com`. Set `ANDROID_APP_SHA256_FINGERPRINTS` to the Play app signing fingerprint. Verify the [website association](https://www.virtue-crew.com/.well-known/assetlinks.json) serves the `com.virtuecrew.app` association over HTTPS. On a Play-installed build, check `adb shell pm get-app-links com.virtuecrew.app` and open a supported HTTPS link from another app. [Verify Android App Links](https://developer.android.com/training/app-links/verify-applinks)
- Confirm the Firebase Android app registrations match the two package IDs in `app/google-services.json`. Configure the sender credential only on the backend per the [FCM operations instructions](../../docs/operations.md#android-push-delivery). Enable a notification category, background the app, then trigger and tap an alert. Verify that Disable all and sign-out clear existing alerts.
- Verify the Play Console URLs load when signed out. Use the [privacy policy](https://www.virtue-crew.com/privacy) and [account deletion page](https://www.virtue-crew.com/account-deletion).
- If the source [mark](../assets/virtue-crew-mark.svg) changes, run `node scripts/android-icons.mts` from the repository root for the Android artwork, and `node scripts/install-icons.mts` for the web app's icons. Commit the results.

The commands above create and inspect local artifacts. Backend deployment and Play submission are separate actions.