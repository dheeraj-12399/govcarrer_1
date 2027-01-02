package in.govcareer.app.ui.navigation

import android.content.res.Configuration
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import in.govcareer.app.BuildConfig
import in.govcareer.app.notifications.FcmTokenManager
import in.govcareer.app.data.local.OfflineCacheStore
import in.govcareer.app.data.model.ApplicationItem
import in.govcareer.app.data.model.ExamEvent
import in.govcareer.app.data.model.LatestReleaseMeta
import in.govcareer.app.data.model.Recruitment
import in.govcareer.app.data.model.SavedJob
import in.govcareer.app.data.model.UserProfile
import in.govcareer.app.data.model.WebsiteAnnouncement
import in.govcareer.app.data.repository.AuthRepository
import in.govcareer.app.data.repository.OpportunityRepository
import in.govcareer.app.data.repository.UserSyncRepository
import in.govcareer.app.ui.screens.AuthScreen
import in.govcareer.app.ui.screens.ExamsResultsScreen
import in.govcareer.app.ui.screens.ExploreScreen
import in.govcareer.app.ui.screens.HomeScreen
import in.govcareer.app.ui.screens.JobDetailScreen
import in.govcareer.app.ui.screens.OnboardingScreen
import in.govcareer.app.ui.screens.ProfileSettingsScreen
import in.govcareer.app.ui.screens.SavedTrackerScreen
import in.govcareer.app.ui.screens.SplashScreen
import in.govcareer.app.ui.screens.UpdateGateScreen
import in.govcareer.app.update.UpdateManager
import in.govcareer.app.update.UpdatePolicyDecision
import kotlinx.coroutines.launch

private enum class AppRoute(val label: String) {
    SPLASH("Splash"),
    ONBOARDING("Onboarding"),
    AUTH("Auth"),
    HOME("Home"),
    EXPLORE("Explore"),
    SAVED("Saved"),
    EXAMS("Exams"),
    PROFILE("Profile"),
    DETAIL("Detail")
}

@Composable
fun GovCareerNavHost(
    cache: OfflineCacheStore,
    oppRepo: OpportunityRepository,
    authRepo: AuthRepository,
    userSyncRepo: UserSyncRepository,
    updateManager: UpdateManager,
    initialDeepLink: String?
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val isTablet = LocalConfiguration.current.screenWidthDp >= 720 ||
        LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    var route by remember { mutableStateOf(AppRoute.SPLASH) }
    var exploreQuery by remember { mutableStateOf("") }
    var selectedRec by remember { mutableStateOf<Recruitment?>(null) }

    var recruitments by remember { mutableStateOf<List<Recruitment>>(emptyList()) }
    var exams by remember { mutableStateOf<List<ExamEvent>>(emptyList()) }
    var announcements by remember { mutableStateOf<List<WebsiteAnnouncement>>(emptyList()) }
    var isOffline by remember { mutableStateOf(false) }
    var lastSyncedAt by remember { mutableStateOf<String?>(null) }

    var currentUid by remember { mutableStateOf(authRepo.currentUser?.uid) }
    var profile by remember { mutableStateOf(UserProfile()) }
    var savedJobs by remember { mutableStateOf<List<SavedJob>>(emptyList()) }
    var applications by remember { mutableStateOf<List<ApplicationItem>>(emptyList()) }

    var pendingUpdate by remember { mutableStateOf<LatestReleaseMeta?>(null) }
    var mandatoryLockActive by remember { mutableStateOf(false) }
    var policyStatusNote by remember { mutableStateOf<String?>(null) }
    var updateProgress by remember { mutableStateOf<Float?>(null) }
    var updateError by remember { mutableStateOf<String?>(null) }
    var dismissedOptionalUpdate by remember { mutableStateOf(false) }
    var needsInstallPermission by remember { mutableStateOf(!updateManager.canRequestPackageInstalls()) }
    var awaitingInstallReturn by remember { mutableStateOf(false) }
    var installedVersionCode by remember { mutableStateOf(updateManager.getInstalledVersionCode()) }
    val installedVersionName = remember { updateManager.getInstalledVersionName() }

    suspend fun reconcileUpdatePolicy(reopenOptional: Boolean = false): UpdatePolicyDecision {
        installedVersionCode = updateManager.getInstalledVersionCode()
        needsInstallPermission = !updateManager.canRequestPackageInstalls()
        val pendingInstallCode = cache.getPendingInstallVersionCode()
        awaitingInstallReturn = pendingInstallCode != null && installedVersionCode < pendingInstallCode.toLong()
        if (pendingInstallCode != null && installedVersionCode >= pendingInstallCode.toLong()) {
            cache.setPendingInstallVersionCode(null)
            awaitingInstallReturn = false
        }

        val decision = updateManager.checkAndReconcilePolicy()
        when (decision) {
            is UpdatePolicyDecision.MandatoryLock -> {
                pendingUpdate = decision.release
                mandatoryLockActive = true
                policyStatusNote = decision.policyNote
                dismissedOptionalUpdate = false
            }
            is UpdatePolicyDecision.OptionalUpdate -> {
                pendingUpdate = decision.release
                mandatoryLockActive = false
                policyStatusNote = null
                if (reopenOptional) dismissedOptionalUpdate = false
            }
            is UpdatePolicyDecision.UnverifiedOfflineNoLock -> {
                // Never lock out when no mandatory policy was previously verified
                mandatoryLockActive = false
                policyStatusNote = decision.message
            }
            UpdatePolicyDecision.UpToDate -> {
                pendingUpdate = null
                mandatoryLockActive = false
                policyStatusNote = null
            }
        }
        return decision
    }

    suspend fun refreshPublicFeed() {
        reconcileUpdatePolicy()
        if (mandatoryLockActive) return
        val feed = oppRepo.fetchOpportunities()
        recruitments = feed.items
        isOffline = feed.isOfflineCache
        lastSyncedAt = feed.lastSyncedAt
        exams = oppRepo.fetchExams()
        announcements = oppRepo.fetchAnnouncements()
    }

    suspend fun refreshUserCloudState(uid: String?) {
        if (uid.isNullOrBlank()) {
            profile = UserProfile()
            savedJobs = emptyList()
            applications = emptyList()
            return
        }
        val status = userSyncRepo.loadAccountStatus(uid)
        if (status == "suspended") {
            authRepo.signOut()
            currentUid = null
            profile = UserProfile()
            savedJobs = emptyList()
            applications = emptyList()
            snackbarHostState.showSnackbar("Your account has been suspended. Contact support for help.")
            return
        }
        profile = userSyncRepo.loadProfile(uid) ?: UserProfile(
            uid = uid,
            email = authRepo.currentUser?.email ?: "",
            displayName = authRepo.currentUser?.displayName ?: ""
        )
        savedJobs = userSyncRepo.fetchSavedJobs(uid)
        applications = userSyncRepo.fetchApplications(uid)
    }

    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    // Recheck actual installed versionCode & update policy on every app resume
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                scope.launch {
                    val beforeLocked = mandatoryLockActive
                    reconcileUpdatePolicy()
                    if (beforeLocked && !mandatoryLockActive) {
                        refreshPublicFeed()
                        refreshUserCloudState(currentUid)
                    }
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    DisposableEffect(Unit) {
        val listener = authRepo.observeAuthState { user ->
            currentUid = user?.uid
            scope.launch {
                if (!mandatoryLockActive) {
                    refreshUserCloudState(user?.uid)
                }
                if (user != null) {
                    FcmTokenManager.syncCurrentTokenWithBackend(context)
                }
            }
        }
        onDispose { authRepo.removeAuthStateListener(listener) }
    }

    LaunchedEffect(Unit) {
        reconcileUpdatePolicy()
        if (!mandatoryLockActive) {
            refreshPublicFeed()
            refreshUserCloudState(currentUid)
        }
        if (currentUid != null) {
            FcmTokenManager.syncCurrentTokenWithBackend(context)
        }
    }

    LaunchedEffect(initialDeepLink, recruitments.size, mandatoryLockActive) {
        val link = initialDeepLink ?: return@LaunchedEffect
        // Never allow deep links or notification intents to bypass a mandatory update lock
        if (mandatoryLockActive) return@LaunchedEffect
        when {
            link.startsWith("govcareer://job/") -> {
                val jobId = link.removePrefix("govcareer://job/").substringBefore("?")
                val match = recruitments.firstOrNull { it.id == jobId }
                if (match != null) {
                    selectedRec = match
                    route = AppRoute.DETAIL
                } else {
                    route = AppRoute.EXPLORE
                }
            }
            link.startsWith("govcareer://exams") || link.startsWith("govcareer://results") -> {
                route = AppRoute.EXAMS
            }
            link.startsWith("govcareer://update") -> {
                reconcileUpdatePolicy(reopenOptional = true)
            }
            link.startsWith("govcareer://explore") -> {
                route = AppRoute.EXPLORE
            }
            link.startsWith("govcareer://announcements") -> {
                route = AppRoute.HOME
            }
        }
    }

    val activeUpdate = pendingUpdate
    if (activeUpdate != null && (mandatoryLockActive || !dismissedOptionalUpdate)) {
        UpdateGateScreen(
            release = activeUpdate,
            mandatory = mandatoryLockActive,
            installedVersionName = installedVersionName,
            installedVersionCode = installedVersionCode,
            progress = updateProgress,
            statusNote = policyStatusNote,
            errorMsg = updateError,
            needsInstallPermission = needsInstallPermission,
            awaitingInstallReturn = awaitingInstallReturn,
            onDownloadUpdate = {
                updateError = null
                if (!updateManager.canRequestPackageInstalls()) {
                    needsInstallPermission = true
                    updateError = "Tap Allow App Updates first to permit installing GovCareer updates."
                    return@UpdateGateScreen
                }
                needsInstallPermission = false
                updateProgress = 0.01f
                scope.launch {
                    val res = updateManager.downloadAndVerifyApk(activeUpdate) { p ->
                        updateProgress = p
                    }
                    updateProgress = null
                    res.onSuccess { file ->
                        val launched = updateManager.launchInstaller(file, activeUpdate.versionCode)
                        launched.onSuccess {
                            awaitingInstallReturn = true
                        }.onFailure {
                            updateError = it.message ?: "Unable to launch Android installer."
                        }
                    }.onFailure {
                        updateError = it.message ?: "Update download failed."
                    }
                }
            },
            onGrantInstallPermission = {
                updateManager.openUnknownAppsSettings()
            },
            onCheckAgain = {
                updateError = null
                scope.launch {
                    val beforeLocked = mandatoryLockActive
                    reconcileUpdatePolicy(reopenOptional = true)
                    if (beforeLocked && !mandatoryLockActive) {
                        refreshPublicFeed()
                        refreshUserCloudState(currentUid)
                    } else if (mandatoryLockActive) {
                        updateError = "GovCareer is still at version code $installedVersionCode. Install the required update to continue."
                    }
                }
            },
            onDismissOptional = {
                if (!mandatoryLockActive) dismissedOptionalUpdate = true
            }
        )
        return
    }

    when (route) {
        AppRoute.SPLASH -> {
            SplashScreen {
                scope.launch {
                    route = if (cache.isOnboardingDone()) AppRoute.HOME else AppRoute.ONBOARDING
                }
            }
            return
        }
        AppRoute.ONBOARDING -> {
            OnboardingScreen {
                scope.launch {
                    cache.setOnboardingDone()
                    route = if (currentUid != null) AppRoute.HOME else AppRoute.AUTH
                }
            }
            return
        }
        AppRoute.AUTH -> {
            AuthScreen(
                authRepo = authRepo,
                onAuthenticated = {
                    currentUid = authRepo.currentUser?.uid
                    scope.launch { refreshUserCloudState(currentUid) }
                    route = AppRoute.HOME
                },
                onContinueGuest = { route = AppRoute.HOME }
            )
            return
        }
        else -> Unit
    }

    val navTabs = listOf(
        Triple(AppRoute.HOME, "Home", Icons.Rounded.Home),
        Triple(AppRoute.EXPLORE, "Explore", Icons.Rounded.Explore),
        Triple(AppRoute.SAVED, "Saved", Icons.Rounded.Bookmark),
        Triple(AppRoute.EXAMS, "Exams", Icons.Rounded.CalendarMonth),
        Triple(AppRoute.PROFILE, "Profile", Icons.Rounded.Person)
    )
    val savedIds = remember(savedJobs) { savedJobs.map { it.recId }.toSet() }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            if (!isTablet && route != AppRoute.DETAIL) {
                NavigationBar {
                    navTabs.forEach { (tabRoute, label, icon) ->
                        NavigationBarItem(
                            selected = route == tabRoute,
                            onClick = { route = tabRoute },
                            icon = { Icon(icon, contentDescription = label) },
                            label = { Text(label) }
                        )
                    }
                }
            }
        }
    ) { innerPadding ->
        Row(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
            if (isTablet && route != AppRoute.DETAIL) {
                NavigationRail {
                    navTabs.forEach { (tabRoute, label, icon) ->
                        NavigationRailItem(
                            selected = route == tabRoute,
                            onClick = { route = tabRoute },
                            icon = { Icon(icon, contentDescription = label) },
                            label = { Text(label) }
                        )
                    }
                }
            }

            Box(modifier = Modifier.weight(1f).fillMaxSize()) {
                when (route) {
                    AppRoute.HOME -> HomeScreen(
                        recruitments = recruitments,
                        announcements = announcements,
                        savedIds = savedIds,
                        isOfflineCache = isOffline,
                        lastSyncedAt = lastSyncedAt,
                        onRefresh = { scope.launch { refreshPublicFeed() } },
                        onOpenRecruitment = { selectedRec = it; route = AppRoute.DETAIL },
                        onToggleSave = { rec ->
                            val uid = currentUid
                            if (uid == null) {
                                route = AppRoute.AUTH
                            } else {
                                scope.launch {
                                    userSyncRepo.toggleSaveJob(uid, rec, savedIds.contains(rec.id))
                                    savedJobs = userSyncRepo.fetchSavedJobs(uid)
                                }
                            }
                        },
                        onExploreCategory = { sector -> exploreQuery = sector; route = AppRoute.EXPLORE }
                    )
                    AppRoute.EXPLORE -> ExploreScreen(
                        recruitments = recruitments,
                        initialQuery = exploreQuery,
                        savedIds = savedIds,
                        onOpenRecruitment = { selectedRec = it; route = AppRoute.DETAIL },
                        onToggleSave = { rec ->
                            val uid = currentUid
                            if (uid == null) {
                                route = AppRoute.AUTH
                            } else {
                                scope.launch {
                                    userSyncRepo.toggleSaveJob(uid, rec, savedIds.contains(rec.id))
                                    savedJobs = userSyncRepo.fetchSavedJobs(uid)
                                }
                            }
                        }
                    )
                    AppRoute.DETAIL -> selectedRec?.let { rec ->
                        JobDetailScreen(
                            rec = rec,
                            profile = profile,
                            saved = savedIds.contains(rec.id),
                            onBack = { route = AppRoute.EXPLORE },
                            onToggleSave = {
                                val uid = currentUid
                                if (uid == null) {
                                    route = AppRoute.AUTH
                                } else {
                                    scope.launch {
                                        userSyncRepo.toggleSaveJob(uid, rec, savedIds.contains(rec.id))
                                        savedJobs = userSyncRepo.fetchSavedJobs(uid)
                                    }
                                }
                            },
                            onTrackApplication = {
                                val uid = currentUid
                                if (uid == null) {
                                    route = AppRoute.AUTH
                                } else {
                                    scope.launch {
                                        userSyncRepo.trackApplication(uid, rec)
                                            .onSuccess {
                                                applications = userSyncRepo.fetchApplications(uid)
                                                snackbarHostState.showSnackbar("Added to Application Tracker")
                                            }
                                            .onFailure {
                                                snackbarHostState.showSnackbar(it.message ?: "Unable to track")
                                            }
                                    }
                                }
                            }
                        )
                    }
                    AppRoute.SAVED -> SavedTrackerScreen(
                        signedIn = currentUid != null,
                        savedJobs = savedJobs,
                        applications = applications,
                        onGoLogin = { route = AppRoute.AUTH }
                    )
                    AppRoute.EXAMS -> ExamsResultsScreen(events = exams)
                    AppRoute.PROFILE -> ProfileSettingsScreen(
                        profile = profile,
                        signedIn = currentUid != null,
                        lastSyncedAt = lastSyncedAt,
                        onSaveProfile = { updated ->
                            scope.launch {
                                userSyncRepo.saveProfile(
                                    updated,
                                    emailVerified = authRepo.currentUser?.isEmailVerified == true
                                )
                                    .onSuccess {
                                        profile = updated
                                        snackbarHostState.showSnackbar("Profile synced across devices")
                                    }
                                    .onFailure {
                                        snackbarHostState.showSnackbar(it.message ?: "Unable to save profile")
                                    }
                            }
                        },
                        onCheckUpdate = {
                            scope.launch {
                                val decision = reconcileUpdatePolicy(reopenOptional = true)
                                when (decision) {
                                    is UpdatePolicyDecision.UpToDate ->
                                        snackbarHostState.showSnackbar("You are on the latest published build.")
                                    is UpdatePolicyDecision.UnverifiedOfflineNoLock ->
                                        snackbarHostState.showSnackbar(decision.message)
                                    else -> Unit
                                }
                            }
                        },
                        onSignIn = { route = AppRoute.AUTH },
                        onSignOut = {
                            scope.launch {
                                try {
                                    FcmTokenManager.unregisterOnLogout(context)
                                } finally {
                                    authRepo.signOut()
                                    cache.clearAllUserCaches()
                                    currentUid = null
                                    profile = UserProfile()
                                    savedJobs = emptyList()
                                    applications = emptyList()
                                    route = AppRoute.AUTH
                                }
                            }
                        }
                    )
                    else -> Unit
                }
            }
        }
    }
}
