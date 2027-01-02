package in.govcareer.app.data.repository

import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import in.govcareer.app.BuildConfig
import in.govcareer.app.data.model.ApplicationItem
import in.govcareer.app.data.model.Recruitment
import in.govcareer.app.data.model.SavedJob
import in.govcareer.app.data.model.UserProfile
import kotlinx.coroutines.tasks.await

class UserSyncRepository {
    private val db: FirebaseFirestore?
        get() = runCatching {
            FirebaseFirestore.getInstance(FirebaseApp.getInstance(), BuildConfig.FIRESTORE_DATABASE_ID)
        }.getOrNull()

    suspend fun loadAccountStatus(uid: String): String {
        val firestore = db ?: return "active"
        val snap = runCatching { firestore.collection("users").document(uid).get().await() }.getOrNull()
            ?: return "active"
        if (!snap.exists()) return "active"
        return snap.getString("accountStatus") ?: "active"
    }

    suspend fun loadProfile(uid: String): UserProfile? {
        val firestore = db ?: return null
        val snap = runCatching { firestore.collection("users").document(uid).get().await() }.getOrNull()
            ?: return null
        if (!snap.exists()) return null
        return UserProfile(
            uid = uid,
            displayName = snap.getString("displayName") ?: "",
            email = snap.getString("email") ?: "",
            dob = snap.getString("dob") ?: "",
            category = snap.getString("category") ?: "UR",
            highestQualification = snap.getString("highestQualification") ?: "",
            stream = snap.getString("stream") ?: "",
            marksPercent = snap.getDouble("marksPercent"),
            experienceYears = snap.getDouble("experienceYears") ?: 0.0,
            // Read canonical `state` field enforced by firestore.rules with fallback for legacy docs
            domicileState = snap.getString("state") ?: snap.getString("domicileState") ?: "All India",
            role = snap.getString("role") ?: "candidate"
        )
    }

    /**
     * Strictly aligns user profile writes with firestore.rules:
     * - Create path writes only allowed initial fields (including `state`, `role`, `accountStatus`, `createdAt`, `updatedAt`).
     * - Update path mutates only owner-editable keys (never `uid`, `email`, `role`, `accountStatus`, or `createdAt`).
     */
    suspend fun saveProfile(profile: UserProfile, emailVerified: Boolean = false): Result<Unit> = runCatching {
        val firestore = db ?: error("Firebase is not initialized.")
        val ref = firestore.collection("users").document(profile.uid)
        val snap = ref.get().await()
        val safeCategory = if (profile.category in setOf("UR", "OBC", "SC", "ST", "EWS", "PwBD", "")) {
            profile.category
        } else {
            "UR"
        }
        val safeDisplayName = profile.displayName.trim().ifBlank {
            profile.email.substringBefore('@').ifBlank { "Candidate" }
        }.take(120)

        if (!snap.exists()) {
            val createData = hashMapOf<String, Any?>(
                "uid" to profile.uid,
                "email" to profile.email.trim(),
                "displayName" to safeDisplayName,
                "role" to "candidate",
                "dob" to profile.dob.trim().take(20),
                "state" to profile.domicileState.trim().take(80),
                "category" to safeCategory,
                "highestQualification" to profile.highestQualification.trim().take(80),
                "stream" to profile.stream.trim().take(80),
                "experienceYears" to profile.experienceYears.coerceIn(0.0, 60.0),
                "emailVerified" to emailVerified,
                "accountStatus" to "active",
                "creationSource" to "android_app",
                "createdAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            profile.marksPercent?.let {
                createData["marksPercent"] = it.coerceIn(0.0, 100.0)
            }
            ref.set(createData).await()
        } else {
            if (snap.getString("accountStatus") == "suspended") {
                error("Your account is suspended and profile edits are disabled.")
            }
            val updateData = hashMapOf<String, Any?>(
                "displayName" to safeDisplayName,
                "dob" to profile.dob.trim().take(20),
                "state" to profile.domicileState.trim().take(80),
                "category" to safeCategory,
                "highestQualification" to profile.highestQualification.trim().take(80),
                "stream" to profile.stream.trim().take(80),
                "experienceYears" to profile.experienceYears.coerceIn(0.0, 60.0),
                "emailVerified" to emailVerified,
                "updatedAt" to FieldValue.serverTimestamp()
            )
            if (profile.marksPercent != null) {
                updateData["marksPercent"] = profile.marksPercent.coerceIn(0.0, 100.0)
            }
            ref.update(updateData).await()
        }
    }

    suspend fun fetchSavedJobs(uid: String): List<SavedJob> {
        val firestore = db ?: return emptyList()
        val snap = runCatching {
            firestore.collection("users").document(uid).collection("savedJobs").get().await()
        }.getOrNull() ?: return emptyList()
        return snap.documents.map { doc ->
            SavedJob(
                recId = doc.getString("recId") ?: doc.id,
                title = doc.getString("title") ?: "",
                orgName = doc.getString("orgName") ?: "",
                category = doc.getString("category") ?: "",
                deadline = doc.getString("deadline") ?: ""
            )
        }
    }

    suspend fun toggleSaveJob(uid: String, rec: Recruitment, currentlySaved: Boolean): Result<Boolean> = runCatching {
        val firestore = db ?: error("Firebase is not initialized.")
        val ref = firestore.collection("users").document(uid).collection("savedJobs").document(rec.id)
        if (currentlySaved) {
            ref.delete().await()
            false
        } else {
            val snap = ref.get().await()
            val deadline = rec.effectiveDeadline.ifBlank { rec.deadline }.take(40)
            if (!snap.exists()) {
                val createData = mapOf(
                    "recId" to rec.id,
                    "userId" to uid,
                    "title" to rec.title.trim().take(200).ifBlank { "Untitled Notice" },
                    "orgName" to rec.orgName.trim().take(160).ifBlank { "Official Authority" },
                    "category" to rec.category.trim().take(60),
                    "deadline" to deadline,
                    "createdAt" to FieldValue.serverTimestamp()
                )
                ref.set(createData).await()
            } else {
                // Match firestore.rules savedJobs update allowlist (`collectionName`, `notes`, `deadline`)
                ref.update(mapOf("deadline" to deadline)).await()
            }
            true
        }
    }

    suspend fun fetchApplications(uid: String): List<ApplicationItem> {
        val firestore = db ?: return emptyList()
        val snap = runCatching {
            firestore.collection("users").document(uid).collection("applications").get().await()
        }.getOrNull() ?: return emptyList()
        return snap.documents.map { doc ->
            ApplicationItem(
                id = doc.getString("id") ?: doc.id,
                recId = doc.getString("recId") ?: "",
                title = doc.getString("title") ?: "",
                orgName = doc.getString("orgName") ?: "",
                status = doc.getString("status") ?: "interested",
                deadline = doc.getString("deadline") ?: "",
                notes = doc.getString("notes") ?: ""
            )
        }
    }

    suspend fun trackApplication(uid: String, rec: Recruitment): Result<Unit> = runCatching {
        val firestore = db ?: error("Firebase is not initialized.")
        val ref = firestore.collection("users").document(uid).collection("applications").document(rec.id)
        val snap = ref.get().await()
        val deadline = rec.effectiveDeadline.ifBlank { rec.deadline }.take(40)
        if (!snap.exists()) {
            // Match firestore.rules isValidApplication + create constraints (`id`, `createdAt`, `updatedAt`)
            val createData = mapOf(
                "id" to rec.id,
                "recId" to rec.id,
                "userId" to uid,
                "title" to rec.title.trim().take(200).ifBlank { "Untitled Notice" },
                "orgName" to rec.orgName.trim().take(160).ifBlank { "Official Authority" },
                "status" to "interested",
                "deadline" to deadline,
                "createdAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            ref.set(createData).await()
        } else {
            // Match firestore.rules applications update allowlist (`status`, `deadline`, `reminderDate`, `notes`, `updatedAt`)
            ref.set(
                mapOf(
                    "deadline" to deadline,
                    "updatedAt" to FieldValue.serverTimestamp()
                ),
                SetOptions.merge()
            ).await()
        }
    }
}
