import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val expectedPackageId = "in.govcareer.app"
val expectedFirebaseProjectId = "skillful-braid-cqvh5"
val expectedFirebaseProjectNumber = "54457537717"
val expectedFirebaseAndroidAppId = "1:54457537717:android:5dde66e6289a7eca979afc"
val officialProductionApiUrl = "https://govcarrer-1.onrender.com/"

val requestedTaskNames = gradle.startParameter.taskNames.map { it.lowercase() }
val isReleasePackagingTask = requestedTaskNames.any { name ->
    name.contains("assemblerelease") ||
        name.contains("bundlerelease") ||
        name.contains("packagerelease") ||
        name.contains("signrelease")
}
val requireFirebaseConfig = isReleasePackagingTask ||
    ((project.findProperty("GOVCAREER_REQUIRE_FIREBASE") as? String)?.equals("true", ignoreCase = true) == true)

// Validate & apply google-services plugin when google-services.json is placed in android/app/.
// Parses JSON structurally so multi-client files (e.g. com.govcareer.app + in.govcareer.app)
// strictly verify the exact in.govcareer.app registration and its mobilesdk_app_id.
// Never allow service-account private keys, mismatched package names, or wrong Firebase projects.
val googleServicesFile = file("google-services.json")
if (googleServicesFile.exists()) {
    val gsContent = googleServicesFile.readText()
    val parsed = try {
        JsonSlurper().parseText(gsContent) as? Map<*, *>
    } catch (ex: Exception) {
        throw GradleException("Invalid JSON in android/app/google-services.json: ${ex.message}")
    } ?: throw GradleException("android/app/google-services.json must be a JSON object.")

    if (parsed["type"] == "service_account" || parsed.containsKey("private_key")) {
        throw GradleException(
            "SECURITY ERROR: android/app/google-services.json appears to be a Firebase service-account key. " +
                "Remove it immediately and use only the Android client google-services.json."
        )
    }

    val projectInfo = parsed["project_info"] as? Map<*, *>
        ?: throw GradleException("android/app/google-services.json is missing project_info.")
    val actualProjectId = (projectInfo["project_id"] as? String)?.trim().orEmpty()
    if (actualProjectId != expectedFirebaseProjectId) {
        throw GradleException(
            "Firebase project_id mismatch: got '$actualProjectId', expected '$expectedFirebaseProjectId'."
        )
    }
    val actualProjectNumber = (projectInfo["project_number"]?.toString())?.trim().orEmpty()
    if (actualProjectNumber != expectedFirebaseProjectNumber) {
        throw GradleException(
            "Firebase project_number mismatch: got '$actualProjectNumber', expected '$expectedFirebaseProjectNumber'."
        )
    }

    val clients = parsed["client"] as? List<*>
        ?: throw GradleException("android/app/google-services.json is missing client array.")
    val ignoredPackages = mutableListOf<String>()
    var matchedAppId: String? = null
    for (entry in clients) {
        val clientMap = entry as? Map<*, *> ?: continue
        val clientInfo = clientMap["client_info"] as? Map<*, *> ?: continue
        val androidInfo = clientInfo["android_client_info"] as? Map<*, *> ?: continue
        val pkg = (androidInfo["package_name"] as? String)?.trim().orEmpty()
        val appId = (clientInfo["mobilesdk_app_id"] as? String)?.trim().orEmpty()
        if (pkg == expectedPackageId) {
            matchedAppId = appId
        } else if (pkg.isNotEmpty()) {
            ignoredPackages.add(pkg)
        }
    }

    if (matchedAppId == null) {
        throw GradleException(
            "Firebase package mismatch: android/app/google-services.json does not contain a client for '$expectedPackageId' " +
                "(found other packages: ${ignoredPackages.joinToString(", ").ifEmpty { "none" }})."
        )
    }
    if (matchedAppId != expectedFirebaseAndroidAppId) {
        throw GradleException(
            "Firebase Android App ID mismatch for '$expectedPackageId': got '$matchedAppId', " +
                "expected '$expectedFirebaseAndroidAppId'."
        )
    }
    logger.lifecycle(
        "Firebase registration verified: project=$actualProjectId ($actualProjectNumber), " +
            "selected=$expectedPackageId ($matchedAppId)" +
            (if (ignoredPackages.isNotEmpty()) ", ignored=[${ignoredPackages.joinToString(", ")}]" else "")
    )
    apply(plugin = "com.google.gms.google-services")
} else if (requireFirebaseConfig) {
    throw GradleException(
        "Missing Firebase configuration: android/app/google-services.json is required for production release builds " +
            "(project '$expectedFirebaseProjectId', package '$expectedPackageId', appId '$expectedFirebaseAndroidAppId'). " +
            "Provide it via the GOOGLE_SERVICES_JSON_BASE64 GitHub Secret or place it locally (gitignored)."
    )
} else {
    logger.warn(
        "INFO: Place downloaded google-services.json at android/app/google-services.json (gitignored) " +
            "for Firebase project '$expectedFirebaseProjectId' and package '$expectedPackageId' ($expectedFirebaseAndroidAppId)."
    )
}

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) {
        keystorePropsFile.inputStream().use { load(it) }
    }
}

android {
    namespace = expectedPackageId
    compileSdk = 35

    defaultConfig {
        applicationId = expectedPackageId
        minSdk = 26
        targetSdk = 35
        // Must remain strictly greater than highest historical versionCode in Firestore (known highest: 2).
        versionCode = 3
        versionName = "2.5.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables {
            useSupportLibrary = true
        }

        // Single source of truth official GovCareer backend URL (override via -PGOVCAREER_API_BASE_URL for staging/custom domain)
        val rawApiBaseUrl = ((project.findProperty("GOVCAREER_API_BASE_URL") as? String)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: officialProductionApiUrl)
        val apiBaseUrl = if (rawApiBaseUrl.endsWith("/")) rawApiBaseUrl else "$rawApiBaseUrl/"
        val normalizedApiLower = apiBaseUrl.lowercase()
        if (normalizedApiLower.contains("govcareer.onrender.com")) {
            throw GradleException(
                "Obsolete backend URL rejected: '$apiBaseUrl'. " +
                    "Use the official production backend '$officialProductionApiUrl'."
            )
        }
        if (isReleasePackagingTask && !normalizedApiLower.startsWith("https://")) {
            throw GradleException(
                "Production release builds require an HTTPS API_BASE_URL (got '$apiBaseUrl')."
            )
        }
        buildConfigField("String", "API_BASE_URL", "\"$apiBaseUrl\"")
        buildConfigField("String", "FIRESTORE_DATABASE_ID", "\"ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06\"")
        buildConfigField("String", "FIREBASE_PROJECT_ID", "\"$expectedFirebaseProjectId\"")
        buildConfigField("String", "FIREBASE_PROJECT_NUMBER", "\"$expectedFirebaseProjectNumber\"")
        buildConfigField("String", "FIREBASE_ANDROID_APP_ID", "\"$expectedFirebaseAndroidAppId\"")
    }

    val releaseStoreFile = System.getenv("GOVCAREER_KEYSTORE_PATH")
        ?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty("storeFile")?.takeIf { it.isNotBlank() }
    val releaseStorePassword = System.getenv("GOVCAREER_KEYSTORE_PASSWORD")
        ?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty("storePassword")?.takeIf { it.isNotBlank() }
    val releaseKeyAlias = System.getenv("GOVCAREER_KEY_ALIAS")
        ?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty("keyAlias")?.takeIf { it.isNotBlank() }
    val releaseKeyPassword = System.getenv("GOVCAREER_KEY_PASSWORD")
        ?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty("keyPassword")?.takeIf { it.isNotBlank() }
    val resolvedKeystoreFile = releaseStoreFile?.let { file(it) }
    val hasReleaseSigning = resolvedKeystoreFile != null &&
        resolvedKeystoreFile.exists() &&
        resolvedKeystoreFile.length() > 0L &&
        !releaseStorePassword.isNullOrBlank() &&
        !releaseKeyAlias.isNullOrBlank() &&
        !releaseKeyPassword.isNullOrBlank()

    if (isReleasePackagingTask && !hasReleaseSigning) {
        throw GradleException(
            "Production release signing is mandatory and not configured. " +
                "Provide GOVCAREER_KEYSTORE_PATH (existing non-empty file), GOVCAREER_KEYSTORE_PASSWORD, " +
                "GOVCAREER_KEY_ALIAS, and GOVCAREER_KEY_PASSWORD via environment variables or android/keystore.properties. " +
                "Refusing to fall back to debug signing or emit an unsigned release APK."
        )
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = resolvedKeystoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // Never fall back to the Android debug keystore for production release builds.
            signingConfigs.findByName("release")?.let {
                signingConfig = it
            }
        }
        debug {
            // Keep package name strictly as in.govcareer.app to match the registered Firebase Android app.
            isDebuggable = true
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.navigation:navigation-compose:2.8.5")

    // Networking & Serialization
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation("com.jakewharton.retrofit:retrofit2-kotlinx-serialization-converter:1.0.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")

    // Offline Cache & Background Sync
    implementation("androidx.datastore:datastore-preferences:1.1.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")

    // Firebase (Auth, Firestore, Cloud Messaging)
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("com.google.firebase:firebase-messaging")

    // Credential Manager for Google Sign-In
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")

    debugImplementation("androidx.compose.ui:ui-tooling")
}
