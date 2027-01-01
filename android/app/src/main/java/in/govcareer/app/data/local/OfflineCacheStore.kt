package in.govcareer.app.data.local

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import in.govcareer.app.data.model.ExamEvent
import in.govcareer.app.data.model.LatestReleaseMeta
import in.govcareer.app.data.model.Recruitment
import in.govcareer.app.data.model.WebsiteAnnouncement
import in.govcareer.app.data.remote.ApiClient
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString

private val Context.govCareerStore by preferencesDataStore(name = "govcareer_offline_cache")

class OfflineCacheStore(private val context: Context) {
    private object Keys {
        val OPPORTUNITIES_JSON = stringPreferencesKey("opportunities_json")
        val EXAMS_JSON = stringPreferencesKey("exams_json")
        val ANNOUNCEMENTS_JSON = stringPreferencesKey("announcements_json")
        val LAST_SYNCED_AT = stringPreferencesKey("last_synced_at")
        val ONBOARDING_DONE = booleanPreferencesKey("onboarding_done")
        val VERIFIED_MANDATORY_POLICY_JSON = stringPreferencesKey("verified_mandatory_policy_json")
        val VERIFIED_MANDATORY_POLICY_AT = stringPreferencesKey("verified_mandatory_policy_at")
        val PENDING_INSTALL_VERSION_CODE = intPreferencesKey("pending_install_version_code")
    }

    suspend fun saveOpportunities(items: List<Recruitment>, syncedAt: String) {
        val raw = ApiClient.json.encodeToString(items)
        context.govCareerStore.edit { prefs ->
            prefs[Keys.OPPORTUNITIES_JSON] = raw
            prefs[Keys.LAST_SYNCED_AT] = syncedAt
        }
    }

    suspend fun loadOpportunities(): Pair<List<Recruitment>, String?> {
        val prefs = context.govCareerStore.data.first()
        val raw = prefs[Keys.OPPORTUNITIES_JSON] ?: return emptyList<Recruitment>() to null
        val list = runCatching {
            ApiClient.json.decodeFromString<List<Recruitment>>(raw)
        }.getOrDefault(emptyList())
        return list to prefs[Keys.LAST_SYNCED_AT]
    }

    suspend fun saveExams(items: List<ExamEvent>) {
        context.govCareerStore.edit { prefs ->
            prefs[Keys.EXAMS_JSON] = ApiClient.json.encodeToString(items)
        }
    }

    suspend fun loadExams(): List<ExamEvent> {
        val raw = context.govCareerStore.data.map { it[Keys.EXAMS_JSON] }.first() ?: return emptyList()
        return runCatching { ApiClient.json.decodeFromString<List<ExamEvent>>(raw) }.getOrDefault(emptyList())
    }

    suspend fun saveAnnouncements(items: List<WebsiteAnnouncement>) {
        context.govCareerStore.edit { prefs ->
            prefs[Keys.ANNOUNCEMENTS_JSON] = ApiClient.json.encodeToString(items)
        }
    }

    suspend fun loadAnnouncements(): List<WebsiteAnnouncement> {
        val raw = context.govCareerStore.data.map { it[Keys.ANNOUNCEMENTS_JSON] }.first() ?: return emptyList()
        return runCatching { ApiClient.json.decodeFromString<List<WebsiteAnnouncement>>(raw) }.getOrDefault(emptyList())
    }

    suspend fun isOnboardingDone(): Boolean {
        return context.govCareerStore.data.map { it[Keys.ONBOARDING_DONE] ?: false }.first()
    }

    suspend fun setOnboardingDone() {
        context.govCareerStore.edit { it[Keys.ONBOARDING_DONE] = true }
    }

    suspend fun saveVerifiedMandatoryPolicy(release: LatestReleaseMeta, verifiedAtIso: String) {
        context.govCareerStore.edit { prefs ->
            prefs[Keys.VERIFIED_MANDATORY_POLICY_JSON] = ApiClient.json.encodeToString(release)
            prefs[Keys.VERIFIED_MANDATORY_POLICY_AT] = verifiedAtIso
        }
    }

    suspend fun loadVerifiedMandatoryPolicy(): Pair<LatestReleaseMeta?, String?> {
        val prefs = context.govCareerStore.data.first()
        val raw = prefs[Keys.VERIFIED_MANDATORY_POLICY_JSON] ?: return null to null
        val parsed = runCatching { ApiClient.json.decodeFromString<LatestReleaseMeta>(raw) }.getOrNull()
        return parsed to prefs[Keys.VERIFIED_MANDATORY_POLICY_AT]
    }

    suspend fun clearVerifiedMandatoryPolicy() {
        context.govCareerStore.edit { prefs ->
            prefs.remove(Keys.VERIFIED_MANDATORY_POLICY_JSON)
            prefs.remove(Keys.VERIFIED_MANDATORY_POLICY_AT)
            prefs.remove(Keys.PENDING_INSTALL_VERSION_CODE)
        }
    }

    suspend fun setPendingInstallVersionCode(versionCode: Int?) {
        context.govCareerStore.edit { prefs ->
            if (versionCode == null) {
                prefs.remove(Keys.PENDING_INSTALL_VERSION_CODE)
            } else {
                prefs[Keys.PENDING_INSTALL_VERSION_CODE] = versionCode
            }
        }
    }

    suspend fun getPendingInstallVersionCode(): Int? {
        return context.govCareerStore.data.map { it[Keys.PENDING_INSTALL_VERSION_CODE] }.first()
    }

    suspend fun clearAllUserCaches() {
        // Deliberately preserve VERIFIED_MANDATORY_POLICY_* so mandatory update gates cannot be bypassed by signing out
        context.govCareerStore.edit { prefs ->
            prefs.remove(Keys.OPPORTUNITIES_JSON)
            prefs.remove(Keys.EXAMS_JSON)
            prefs.remove(Keys.ANNOUNCEMENTS_JSON)
            prefs.remove(Keys.LAST_SYNCED_AT)
        }
    }
}
