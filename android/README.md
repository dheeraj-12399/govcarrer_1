# GovCareer Native Android App (Kotlin + Jetpack Compose + Material 3)

This is the native Android Studio project for **GovCareer** (`applicationId: in.govcareer.app`). It is **not** a WebView wrapper. It shares the exact same Express backend APIs and Firebase project (`skillful-braid-cqvh5`, database `ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06`) as the GovCareer web application.

## Prerequisites
- Android Studio Ladybug (2024.2+) or newer
- JDK 17
- Android SDK 35

## 1. Connect Firebase (Required for Auth, Sync & FCM)
1. Open Firebase Console for project **`skillful-braid-cqvh5`** (project number **`54457537717`**).
2. Select the Android app registration for package name **`in.govcareer.app`** (Firebase Android App ID: **`1:54457537717:android:5dde66e6289a7eca979afc`**). Do not confuse it with any legacy `com.govcareer.app` client entry — Gradle and CI validate and select `in.govcareer.app` strictly.
3. Add your production release **SHA-1** (used for Firebase Android OAuth / Google Sign-In) and **SHA-256** signing fingerprints in Firebase Project Settings. Never substitute the APK file SHA-256 or a debug certificate fingerprint.
4. Place the downloaded configuration file exactly at:
   `android/app/google-services.json` *(gitignored — never commit to a public repo)*.
5. `web_client_id` in `android/app/src/main/res/values/strings.xml` is already set to the existing project's Web OAuth Client ID for Google Sign-In via Credential Manager.

## 1b. Render Backend Env Vars for Live Push (FCM HTTP v1)
Set these on Render (never commit private keys or service-account JSON):
- `FIREBASE_PROJECT_ID=skillful-braid-cqvh5`
- `FIREBASE_CLIENT_EMAIL=<your-service-account-email>`
- `FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"`
- `FCM_ENABLED=true`

## 2. Configure Backend URL (Optional)
By default `API_BASE_URL` points to the official GovCareer backend **`https://govcarrer-1.onrender.com/`**.
To target a custom deployment or staging server, pass a Gradle property:
```bash
./gradlew assembleRelease -PGOVCAREER_API_BASE_URL="https://staging.example.com/"
```

## 3. Configure Release Signing (Never Commit Keystores)
For local builds, create `android/keystore.properties` *(gitignored)*:
```properties
storeFile=/absolute/path/to/your-release.jks
storePassword=YOUR_STORE_PASSWORD
keyAlias=YOUR_KEY_ALIAS
keyPassword=YOUR_KEY_PASSWORD
```
For automated CI builds via `.github/workflows/android-release.yml`, store these as **GitHub Actions Repository Secrets**:
- `GOVCAREER_KEYSTORE_BASE64` — base64-encoded PKCS12/JKS production keystore
- `GOVCAREER_KEYSTORE_PASSWORD`
- `GOVCAREER_KEY_ALIAS`
- `GOVCAREER_KEY_PASSWORD`
- `GOOGLE_SERVICES_JSON_BASE64` — base64-encoded `android/app/google-services.json` (mandatory for release builds)
- `GOVCAREER_EXPECTED_CERT_SHA1` *(optional)* — 40-hex production signing certificate SHA-1 pin
- `GOVCAREER_EXPECTED_CERT_SHA256` *(optional)* — 64-hex production signing certificate SHA-256 continuity pin

## 4. Build the Signed Release APK
```bash
cd android
./gradlew assembleRelease
```
The signed APK will be generated at:
`android/app/build/outputs/apk/release/app-release.apk`

## 5. Durable APK Storage on Render (Required to Prevent Missing Binaries)
Render free web service local disks are ephemeral across restarts/redeploys. Configure one of these durable storage options via Render Environment Variables (never commit tokens):
- **Free option (no billing required for public repos):** `APK_GITHUB_REPO` (`owner/repo`), `APK_GITHUB_TOKEN` (fine-grained token with `contents:write`), optional `APK_GITHUB_RELEASE_TAG` (`apk-binaries`).
- **S3-compatible option (e.g., Cloudflare R2, Backblaze B2, Supabase Storage S3):** `APK_S3_BUCKET`, `APK_S3_ENDPOINT`, `APK_S3_REGION`, `APK_S3_ACCESS_KEY_ID`, `APK_S3_SECRET_ACCESS_KEY`.

## 6. Publish via GovCareer Admin Console
1. Sign in to the GovCareer website with an authorised Super Admin account.
2. Open **Admin Console → Android APK Releases**.
3. Upload the signed `.apk` (the server inspects manifest, signing cert, version monotonicity, and full SHA-256 read-back).
4. Click **Approve** → **Publish**.
5. The website `/app` download page and in-app Android update gate immediately serve the verified build with its server-computed SHA-256 checksum.

