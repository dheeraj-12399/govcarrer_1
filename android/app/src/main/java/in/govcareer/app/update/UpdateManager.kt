package in.govcareer.app.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import in.govcareer.app.BuildConfig
import in.govcareer.app.data.local.OfflineCacheStore
import in.govcareer.app.data.model.LatestReleaseMeta
import in.govcareer.app.data.remote.ApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.time.Instant

sealed interface UpdatePolicyDecision {
    data object UpToDate : UpdatePolicyDecision
    data class OptionalUpdate(val release: LatestReleaseMeta, val installedVersionCode: Long) : UpdatePolicyDecision
    data class MandatoryLock(
        val release: LatestReleaseMeta,
        val installedVersionCode: Long,
        val offlineCachedPolicy: Boolean = false,
        val policyNote: String? = null
    ) : UpdatePolicyDecision
    data class UnverifiedOfflineNoLock(val installedVersionCode: Long, val message: String) : UpdatePolicyDecision
}

class UpdateManager(
    private val context: Context,
    private val cache: OfflineCacheStore
) {

    /**
     * Queries the actual installed package version from PackageManager rather than relying only on BuildConfig.
     */
    fun getInstalledVersionCode(): Long {
        return try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, 0)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
        } catch (_: Exception) {
            BuildConfig.VERSION_CODE.toLong()
        }
    }

    fun getInstalledVersionName(): String {
        return try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, 0)
            }
            info.versionName ?: BuildConfig.VERSION_NAME
        } catch (_: Exception) {
            BuildConfig.VERSION_NAME
        }
    }

    fun isUpdateRequired(release: LatestReleaseMeta, currentVersionCode: Long = getInstalledVersionCode()): Boolean {
        return release.isMandatory &&
            release.minSupportedVersionCode > 0 &&
            currentVersionCode < release.minSupportedVersionCode.toLong()
    }

    fun isUpdateAvailable(release: LatestReleaseMeta, currentVersionCode: Long = getInstalledVersionCode()): Boolean {
        return release.versionCode.toLong() > currentVersionCode
    }

    fun canRequestPackageInstalls(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    fun openUnknownAppsSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }
    }

    /**
     * Fetches the authoritative release policy from the existing GovCareer backend and reconciles it
     * against the actual installed versionCode and cached mandatory policy.
     *
     * Rules:
     * - Mandatory lock activates only on a verified server policy or previously cached verified mandatory policy.
     * - Never unlocks solely because of a network outage if a mandatory policy was already confirmed.
     * - Never permanently locks users based on an unverified network error when no mandatory policy was cached.
     */
    suspend fun checkAndReconcilePolicy(): UpdatePolicyDecision = withContext(Dispatchers.IO) {
        val installedCode = getInstalledVersionCode()
        val (cachedMandatory, cachedAt) = cache.loadVerifiedMandatoryPolicy()

        val remoteResult = runCatching { ApiClient.api.getAppVersion(refresh = "1") }
        val response = remoteResult.getOrNull()

        if (response == null) {
            return@withContext if (cachedMandatory != null && isUpdateRequired(cachedMandatory, installedCode)) {
                UpdatePolicyDecision.MandatoryLock(
                    release = cachedMandatory,
                    installedVersionCode = installedCode,
                    offlineCachedPolicy = true,
                    policyNote = "Unable to reach the update server right now. Your app remains locked under the previously verified mandatory update policy${cachedAt?.let { " ($it)" } ?: ""}."
                )
            } else {
                UpdatePolicyDecision.UnverifiedOfflineNoLock(
                    installedVersionCode = installedCode,
                    message = "Unable to verify update policy while offline."
                )
            }
        }

        val release = response.release
        if (release == null || !response.available || !release.binaryPresent) {
            // If server reports binary unavailable, still respect a previously confirmed mandatory lock
            return@withContext if (cachedMandatory != null && isUpdateRequired(cachedMandatory, installedCode)) {
                UpdatePolicyDecision.MandatoryLock(
                    release = cachedMandatory,
                    installedVersionCode = installedCode,
                    offlineCachedPolicy = true,
                    policyNote = "Update package is temporarily unavailable. Check again shortly."
                )
            } else {
                UpdatePolicyDecision.UpToDate
            }
        }

        // Validate basic integrity of response metadata before enforcing any lock
        val sanePolicy = release.packageName == context.packageName &&
            release.versionCode >= 1 &&
            release.minSupportedVersionCode >= 1 &&
            release.minSupportedVersionCode <= release.versionCode &&
            release.sha256.length == 64

        if (!sanePolicy) {
            return@withContext if (cachedMandatory != null && isUpdateRequired(cachedMandatory, installedCode)) {
                UpdatePolicyDecision.MandatoryLock(
                    release = cachedMandatory,
                    installedVersionCode = installedCode,
                    offlineCachedPolicy = true,
                    policyNote = "Received malformed update metadata. Keeping previously verified mandatory lock active."
                )
            } else {
                UpdatePolicyDecision.UnverifiedOfflineNoLock(
                    installedVersionCode = installedCode,
                    message = "Unable to verify release policy response."
                )
            }
        }

        if (isUpdateRequired(release, installedCode)) {
            cache.saveVerifiedMandatoryPolicy(release, Instant.now().toString())
            return@withContext UpdatePolicyDecision.MandatoryLock(
                release = release,
                installedVersionCode = installedCode
            )
        }

        // Installed versionCode genuinely satisfies the authoritative server policy
        if (cachedMandatory != null) {
            cache.clearVerifiedMandatoryPolicy()
        }

        if (isUpdateAvailable(release, installedCode)) {
            UpdatePolicyDecision.OptionalUpdate(release, installedCode)
        } else {
            UpdatePolicyDecision.UpToDate
        }
    }

    suspend fun downloadAndVerifyApk(
        release: LatestReleaseMeta,
        onProgress: (Float) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        runCatching {
            val fullUrl = ApiClient.resolveAbsoluteUrl(release.downloadUrl)
            require(BuildConfig.DEBUG || fullUrl.startsWith("https://")) {
                "Refusing to download APK over an insecure non-HTTPS connection."
            }

            val dir = File(context.cacheDir, "updates").apply { mkdirs() }
            if (release.fileSizeBytes > 0L && dir.usableSpace < release.fileSizeBytes + (10L * 1024L * 1024L)) {
                error("Insufficient storage space to download this update.")
            }
            val safeName = "GovCareer-v${release.versionName.replace(Regex("[^0-9A-Za-z._-]"), "")}-${release.versionCode}.apk"
            val temp = File(dir, "$safeName.part")
            val target = File(dir, safeName)
            if (temp.exists()) temp.delete()

            val body = ApiClient.api.downloadFile(fullUrl)
            val contentType = body.contentType()?.toString()?.lowercase() ?: ""
            if (contentType.contains("text/html") || contentType.contains("application/json")) {
                body.close()
                error("Server did not return a valid APK binary. Please try again later.")
            }

            val total = if (release.fileSizeBytes > 0) release.fileSizeBytes else body.contentLength()
            val digest = MessageDigest.getInstance("SHA-256")
            var written = 0L

            body.byteStream().use { input ->
                temp.outputStream().use { output ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        written += read
                        if (total > 0) {
                            onProgress((written.toFloat() / total.toFloat()).coerceIn(0f, 1f))
                        }
                    }
                }
            }

            if (written <= 0L) {
                temp.delete()
                error("Downloaded APK file is empty.")
            }
            if (release.fileSizeBytes > 0L && written != release.fileSizeBytes) {
                temp.delete()
                error("Downloaded APK size mismatch. Please retry.")
            }

            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (release.sha256.length == 64 && !actualSha.equals(release.sha256, ignoreCase = true)) {
                temp.delete()
                error("Downloaded APK SHA-256 verification failed. Installation blocked for safety.")
            }

            // Independently inspect downloaded APK archive & signing certificate before launching installer
            val sigFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                @Suppress("DEPRECATION")
                PackageManager.GET_SIGNATURES
            }
            val archiveInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageArchiveInfo(
                    temp.absolutePath,
                    PackageManager.PackageInfoFlags.of(sigFlags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageArchiveInfo(temp.absolutePath, sigFlags)
            }
            if (archiveInfo == null) {
                temp.delete()
                error("Downloaded file is not a valid Android package.")
            }
            if (archiveInfo.packageName != context.packageName) {
                temp.delete()
                error("Downloaded APK package ID does not match GovCareer. Installation blocked.")
            }
            val downloadedCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                archiveInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                archiveInfo.versionCode.toLong()
            }
            if (downloadedCode < getInstalledVersionCode()) {
                temp.delete()
                error("Refusing to install an older version (downgrade protection).")
            }

            // Verify signing certificate continuity against installed app (and published metadata when provided)
            val archiveCerts = extractCertSha256Set(archiveInfo)
            val expectedMetaCert = release.signingCertSha256.trim().lowercase().replace(":", "")
            if (expectedMetaCert.length == 64 && archiveCerts.isNotEmpty() && !archiveCerts.contains(expectedMetaCert)) {
                temp.delete()
                error("Downloaded APK signing certificate does not match published release metadata.")
            }
            val installedCerts = getInstalledSigningCertSha256Set()
            if (installedCerts.isNotEmpty() && archiveCerts.isNotEmpty() && installedCerts.intersect(archiveCerts).isEmpty()) {
                temp.delete()
                error("Downloaded APK is signed with a different certificate than the installed app. Update blocked.")
            }

            if (target.exists()) target.delete()
            if (!temp.renameTo(target)) {
                temp.copyTo(target, overwrite = true)
                temp.delete()
            }
            target
        }
    }

    private fun extractCertSha256Set(pkgInfo: android.content.pm.PackageInfo): Set<String> {
        val sigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo.signingInfo?.apkContentsSigners
        } else {
            @Suppress("DEPRECATION")
            pkgInfo.signatures
        } ?: return emptySet()
        return sigs.mapNotNull { sig ->
            runCatching {
                MessageDigest.getInstance("SHA-256")
                    .digest(sig.toByteArray())
                    .joinToString("") { "%02x".format(it) }
                    .lowercase()
            }.getOrNull()
        }.toSet()
    }

    private fun getInstalledSigningCertSha256Set(): Set<String> {
        return runCatching {
            val sigFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                @Suppress("DEPRECATION")
                PackageManager.GET_SIGNATURES
            }
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(sigFlags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, sigFlags)
            }
            extractCertSha256Set(info)
        }.getOrDefault(emptySet())
    }

    /**
     * Launches the Android system PackageInstaller confirmation flow (never silent/bypass).
     * Records pending install versionCode so resume re-verification accurately informs the user.
     */
    suspend fun launchInstaller(apkFile: File, expectedVersionCode: Int): Result<Unit> = runCatching {
        if (!canRequestPackageInstalls()) {
            error("Allow GovCareer to install updates from this source, then tap Install again.")
        }
        cache.setPendingInstallVersionCode(expectedVersionCode)
        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }
}
