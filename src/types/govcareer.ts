import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'candidate' | 'moderator' | 'verifier' | 'admin' | 'super_admin';

export type ReservationCategory = 'UR' | 'OBC' | 'SC' | 'ST' | 'EWS' | 'PwBD' | '';

export type RecruitmentCategory =
  | 'Central Government'
  | 'State Government'
  | 'Defence'
  | 'Army & Agniveer'
  | 'Railways'
  | 'Banking'
  | 'PSU'
  | 'Research & Science'
  | 'Healthcare'
  | 'Education'
  | 'Engineering & Technical'
  | 'Police & Uniformed';

export type VerificationStatus =
  | 'pending_review'
  | 'verified'
  | 'published'
  | 'amended'
  | 'closing_soon'
  | 'closed'
  | 'expired'
  | 'cancelled';

export type ExamEventType =
  | 'exam'
  | 'deadline'
  | 'correction'
  | 'admit_card'
  | 'answer_key'
  | 'result'
  | 'interview';

export type ApplicationStatus =
  | 'interested'
  | 'planning'
  | 'applied'
  | 'correction'
  | 'admit_card'
  | 'exam_done'
  | 'result_awaited'
  | 'shortlisted'
  | 'selected'
  | 'not_selected';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  dob?: string;
  nationality?: string;
  state?: string;
  category?: ReservationCategory;
  highestQualification?: string;
  stream?: string;
  marksPercent?: number;
  experienceYears?: number;
  skills?: string[];
  preferredLocations?: string[];
  preferredCategories?: string[];
  notifyEmail?: boolean;
  notifyInApp?: boolean;
  authProvider?: 'google.com' | 'password' | 'other';
  emailVerified?: boolean;
  accountStatus?: 'active' | 'suspended';
  suspensionReason?: string;
  suspendedAt?: string;
  suspendedBy?: string;
  lastLoginAt?: Timestamp | Date | string;
  lastActivityAt?: Timestamp | Date | string;
  creationSource?: string;
  profileCompletion?: number;
  savedJobCount?: number;
  applicationCount?: number;
  createdAt?: Timestamp | Date | string;
  updatedAt?: Timestamp | Date | string;
}

export interface Organisation {
  id: string;
  name: string;
  shortName: string;
  category: string;
  jurisdiction: 'central' | 'state';
  state?: string;
  officialUrl: string;
  recruitmentUrl: string;
  description?: string;
  monitoringStatus: 'manual_verification' | 'ready_to_check' | 'active' | 'unavailable';
  createdAt?: Timestamp | Date;
  updatedAt?: Timestamp | Date;
}

export interface OfficialSource {
  id: string;
  orgId: string;
  orgName: string;
  department?: string;
  officialUrl: string;
  recruitmentUrl: string;
  category: string;
  jurisdiction: 'central' | 'state';
  state?: string;
  method: 'manual' | 'public_html' | 'rss' | 'official_api' | 'pdf_link';
  frequency?: string;
  healthStatus: 'healthy' | 'pending' | 'manual_only' | 'degraded' | 'unavailable';
  failureCount?: number;
  notes?: string;
  lastCheckedAt?: string;
  lastHttpStatus?: number;
  lastError?: string;
  schedule?: string;
  createdAt?: Timestamp | Date;
  updatedAt?: Timestamp | Date;
}

export interface Recruitment {
  id: string;
  orgId?: string;
  orgName: string;
  title: string;
  postName?: string;
  advtNo?: string;
  category: string;
  jurisdiction: 'central' | 'state';
  state?: string;
  vacancies?: number;
  minQualification?: string;
  qualificationDetail?: string;
  streams?: string[];
  minMarksPercent?: number;
  minAge?: number;
  maxAge?: number;
  ageCutoffDate?: string;
  ageRelaxationNote?: string;
  experienceYears?: number;
  salaryLabel?: string;
  payLevel?: string;
  applicationFee?: string;
  startDate?: string;
  deadline?: string;
  originalDeadline?: string;
  effectiveDeadline?: string;
  deadlineExtended?: boolean;
  publicationDate?: string;
  lastVerifiedAt?: string;
  sourceStatus?: 'verified' | 'monitoring' | 'manual_only' | 'unavailable';
  amendmentNote?: string;
  amendmentHistory?: string[];
  archivedAt?: string;
  examDate?: string;
  selectionProcess?: string;
  officialPdfUrl?: string;
  officialPageUrl: string;
  officialApplyUrl?: string;
  verificationStatus: VerificationStatus;
  sourceNote?: string;
  sourceName?: string;
  sourceUrl?: string;
  summary?: string;
  department?: string;
  sector?: string;
  subCategory?: string;
  vacanciesText?: string;
  locationText?: string;
  workMode?: string;
  checksum?: string;
  isVerified?: boolean;
  upstreamOrigin?: boolean;
  upstreamUpdatedAt?: string;
  extractedByAI?: boolean;
  createdBy: string;
  createdAt?: Timestamp | Date;
  updatedAt?: Timestamp | Date;
}

export interface UpstreamEndpointHealth {
  endpoint: string;
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  itemCount?: number;
  error?: string;
}

export interface UpstreamSyncLogEntry {
  at: string;
  ok: boolean;
  trigger: 'boot' | 'schedule' | 'manual' | 'on_demand';
  summary: string;
  newlyImported: number;
  updatedCount: number;
  duplicatesSkipped: number;
  expiredArchived: number;
  error?: string;
}

export interface UpstreamSyncStatus {
  baseUrl: string;
  connected: boolean;
  isSyncing: boolean;
  syncIntervalMinutes: number;
  endpoints: {
    health: UpstreamEndpointHealth;
    opportunities: UpstreamEndpointHealth;
    sources: UpstreamEndpointHealth;
    exams: UpstreamEndpointHealth;
  };
  totalUpstream: number;
  totalSynced: number;
  activeCount: number;
  archivedCount: number;
  closingSoonCount: number;
  sourcesSynced: number;
  examsSynced: number;
  newlyImported: number;
  updatedCount: number;
  duplicatesSkipped: number;
  expiredArchived: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  nextScheduledAt: string | null;
  failedSyncCount: number;
  lastError: string | null;
  istToday: string;
  upstreamScheduler: {
    autoExpiryEnabled?: boolean;
    autoSourceSyncEnabled?: boolean;
    lastExpirySweepAt?: string;
    lastLiveFeedSyncAt?: string;
    lastLiveFeedInserted?: number;
    istToday?: string;
    activeJobs?: number;
    expiredRemovedJobs?: number;
    officialSources?: number;
  } | null;
  logs: UpstreamSyncLogEntry[];
}

export type ExamScheduleStatus =
  | 'CONFIRMED'
  | 'TENTATIVE'
  | 'APPLICATION OPEN'
  | 'APPLICATION CLOSING SOON'
  | 'ADMIT CARD AVAILABLE'
  | 'EXAMINATION SCHEDULED'
  | 'RESULT DECLARED'
  | 'NOT YET ANNOUNCED'
  | 'POSTPONED'
  | 'CANCELLED';

export type ExamDateCertainty = 'confirmed' | 'tentative' | 'unannounced' | 'postponed' | 'cancelled';

export interface ExamDateHistoryEntry {
  id: string;
  field: string;
  label: string;
  oldValue: string;
  newValue: string;
  changedAt: string;
  changedBy: string;
  sourceUrl: string;
  reason: string;
  wasApproved: boolean;
}

export interface ExamMilestoneInfo {
  label: string;
  dateText: string;
  startDate?: string;
  endDate?: string;
  certainty: ExamDateCertainty;
}

export interface LiveExaminationRecord {
  id: string;
  name: string;
  shortName: string;
  yearSession: string;
  conductingAuthority: string;
  authorityKey: string;
  category: string;
  qualifications: string[];
  officialNotificationDate: string;
  applicationStartDate: string;
  applicationEndDate: string;
  applicationWindowText: string;
  lateApplicationWindowText: string;
  correctionWindowText: string;
  correctionStartDate: string;
  correctionEndDate: string;
  admitCardDate: string;
  admitCardStatus: ExamDateCertainty;
  examStartDate: string;
  examEndDate: string;
  examDatesText: string;
  examCertainty: ExamDateCertainty;
  answerKeyDate: string;
  answerKeyStatus: ExamDateCertainty;
  resultDate: string;
  resultStatus: ExamDateCertainty;
  officialNotificationUrl: string;
  officialApplicationUrl: string;
  officialCalendarUrl: string;
  verificationStatus: 'confirmed' | 'tentative' | 'pending_review' | 'unannounced';
  scheduleStatus: ExamScheduleStatus;
  lastVerifiedAt: string;
  lastCheckedAt: string;
  sourcePublicationDate: string;
  lastSourceUpdate: string;
  sourceDocumentHash: string;
  scheduleRevised: boolean;
  revisionNote: string;
  instructions: string;
  notAnnouncedReason: string;
  isPostponed?: boolean;
  isCancelled?: boolean;
  pendingAdminReview: boolean;
  isAiExtracted: boolean;
  dateHistory: ExamDateHistoryEntry[];
  syllabusTopics: string[];
  nextImportantLabel?: string;
  nextImportantDate?: string;
  daysUntilNext?: number | null;
}

export interface ExamSourceRegistryItem {
  id: string;
  name: string;
  authority: string;
  authorityKey: string;
  category: string;
  url: string;
  tier: '30m' | '2h' | '24h';
  respectsRobotsTxt: boolean;
  verificationPolicy: string;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastHttpStatus: number;
  lastContentHash: string;
  consecutiveFailures: number;
  lastError: string;
  robotsAllowed: boolean | null;
  noticesDetectedCount: number;
}

export interface ExamNoticeDetection {
  id: string;
  examId: string | null;
  examName: string;
  yearSession: string;
  authority: string;
  sourceUrl: string;
  detectedAt: string;
  documentHash: string;
  noticeKind: 'new' | 'revised' | 'postponed' | 'cancelled' | 'reminder' | 'unknown';
  extractionMethod: 'gemini_ai' | 'deterministic_parser';
  status: 'pending_review' | 'approved' | 'rejected' | 'duplicate';
  summary: string;
  extractedDates: {
    officialNotificationDate?: string;
    applicationStartDate?: string;
    applicationEndDate?: string;
    correctionWindowText?: string;
    admitCardDate?: string;
    examDatesText?: string;
    examStartDate?: string;
    examEndDate?: string;
    answerKeyDate?: string;
    resultDate?: string;
  };
  proposedChanges: Array<{
    field: string;
    label: string;
    oldValue: string;
    newValue: string;
  }>;
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface ExamNotificationQueueItem {
  id: string;
  dedupeKey: string;
  examId: string;
  examName: string;
  eventType:
    | 'new_notification'
    | 'application_open'
    | 'deadline_approaching'
    | 'deadline_extended'
    | 'schedule_revised'
    | 'admit_card'
    | 'answer_key'
    | 'result'
    | 'postponed'
    | 'cancelled';
  title: string;
  body: string;
  deepLink: string;
  status: 'queued' | 'sent' | 'failed' | 'skipped_fcm_disabled';
  attempts: number;
  createdAt: string;
  lastError?: string;
}

export interface ExamCalendarMonitorSnapshot {
  totalSources: number;
  healthySources: number;
  failedSources: number;
  lastRunAt: string | null;
  lastFullRefreshAt: string | null;
  newlyDetectedNotices: number;
  pendingVerification: number;
  confirmedScheduleChanges: number;
  extractionFailures: number;
  duplicatesSkipped: number;
  notificationsQueued: number;
  notificationsSent: number;
  schedulerActive: boolean;
  scheduleTargets: {
    highPriorityMinutes: number;
    noticeCheckHours: number;
    fullRefreshHours: number;
  };
  sources: ExamSourceRegistryItem[];
  detections: ExamNoticeDetection[];
  notificationQueue: ExamNotificationQueueItem[];
  exams: LiveExaminationRecord[];
}

export interface ExamEvent {
  id: string;
  orgName: string;
  title: string;
  type: ExamEventType;
  category?: string;
  state?: string;
  eventDate: string;
  officialUrl: string;
  instructions?: string;
  verificationStatus: 'pending_review' | 'verified' | 'published';
  createdBy: string;
  scheduleStatus?: ExamScheduleStatus;
  applicationWindow?: string;
  examDateLabel?: string;
  resultDateLabel?: string;
  lastVerifiedAt?: string;
  scheduleRevised?: boolean;
  createdAt?: Timestamp | Date;
  updatedAt?: Timestamp | Date;
}

export interface SavedJob {
  userId: string;
  recId: string;
  title: string;
  orgName: string;
  category?: string;
  deadline?: string;
  collectionName?: string;
  notes?: string;
  createdAt?: Timestamp | Date;
}

export interface ApplicationItem {
  id: string;
  userId: string;
  recId?: string;
  title: string;
  orgName: string;
  status: ApplicationStatus;
  deadline?: string;
  reminderDate?: string;
  notes?: string;
  createdAt?: Timestamp | Date;
  updatedAt?: Timestamp | Date;
}

export type NotificationCategoryKey =
  | 'new_matching_jobs'
  | 'urgent_deadlines'
  | 'deadline_extensions'
  | 'missed_opportunities'
  | 'admit_cards'
  | 'answer_keys'
  | 'results'
  | 'interviews'
  | 'application_updates'
  | 'platform_announcements';

export interface NotificationItem {
  id: string;
  userId: string;
  title: string;
  body: string;
  type: string;
  category?: NotificationCategoryKey;
  linkRecId?: string;
  orgName?: string;
  matchedProfileNames?: string[];
  matchReason?: string;
  deadline?: string;
  missed?: boolean;
  publishedAt?: string;
  isRead: boolean;
  createdAt?: Timestamp | Date;
}

export interface JobAlertProfile {
  id: string;
  userId: string;
  name: string;
  enabled: boolean;
  careerFields: string[];
  targetRoles: string[];
  includeKeywords: string[];
  excludeRoles: string[];
  sectors: string[];
  qualification: string;
  experienceMax?: number;
  allIndia: boolean;
  preferredStates: string[];
  preferredCities: string[];
  remoteAllowed: boolean;
  createdVia: 'guided' | 'ai_assisted';
  createdAt?: Timestamp | Date | string;
  updatedAt?: Timestamp | Date | string;
}

export interface NotificationPreferences {
  userId: string;
  masterEnabled: boolean;
  pushOptIn: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  categories: Record<NotificationCategoryKey, boolean>;
  updatedAt?: Timestamp | Date | string;
}

export interface PrepAttempt {
  id: string;
  userId: string;
  subject: string;
  totalQuestions: number;
  correctAnswers: number;
  scorePercent: number;
  isAIGenerated: boolean;
  createdAt?: Timestamp | Date;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorEmail: string;
  actorRole?: UserRole | string;
  action: string;
  targetCollection: string;
  targetId: string;
  summary: string;
  result?: 'success' | 'denied' | 'failed';
  reason?: string;
  createdAt?: Timestamp | Date | string;
}

export type SecurityEventType =
  | 'login_success'
  | 'login_failed'
  | 'logout'
  | 'session_created'
  | 'session_expired'
  | 'email_verified'
  | 'password_reset_requested'
  | 'suspicious_activity'
  | 'rate_limit_violation'
  | 'admin_access_denied'
  | 'account_suspended'
  | 'account_reactivated'
  | 'role_changed';

export interface SecurityEvent {
  id: string;
  userId?: string;
  userEmail?: string;
  eventType: SecurityEventType;
  authProvider?: string;
  browserFamily?: string;
  os?: string;
  deviceCategory?: string;
  approxRegion?: string;
  summary: string;
  createdAt?: Timestamp | Date | string;
}

export interface ReportedIssue {
  id: string;
  reporterUid: string;
  reporterEmail: string;
  category: 'bug' | 'recruitment_error' | 'account' | 'security' | 'other';
  subject: string;
  description: string;
  targetId?: string;
  status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
  adminNotes?: string;
  resolvedBy?: string;
  createdAt?: Timestamp | Date | string;
  updatedAt?: Timestamp | Date | string;
}

export interface AdminUserRecord extends UserProfile {
  savedJobCount: number;
  applicationCount: number;
  profileCompletion: number;
  authProvider: 'google.com' | 'password' | 'other';
  providerIds?: string[];
  disabled?: boolean;
  lastSignInAt?: string | null;
  inFirebaseAuth?: boolean;
  profileMissingInFirestore?: boolean;
  nameUnavailable?: boolean;
  emailUnavailable?: boolean;
  emailVerificationUnavailable?: boolean;
  providerUnavailable?: boolean;
  profileIncomplete?: boolean;
  accountStatus: 'active' | 'suspended';
  emailVerified: boolean;
  isAllowlistedSuperAdmin: boolean;
}

export interface AdminDashboardMetrics {
  totalUsers: number | null;
  activeUsers: number | null;
  newToday: number | null;
  newThisWeek: number | null;
  newThisMonth: number | null;
  verifiedEmailUsers: number | null;
  unverifiedEmailUsers: number | null;
  unknownVerificationProfiles?: number | null;
  googleUsers: number | null;
  passwordUsers: number | null;
  otherProviderUsers: number | null;
  unknownProviderProfiles?: number | null;
  multiProviderUsers: number | null;
  disabledAccounts: number | null;
  enabledAccounts: number | null;
  activeSessions: number | null;
  failedLoginAttempts: number;
  suspendedAccounts: number | null;
  firestoreUserDocCount: number | null;
  discrepancy: number | null;
  incompleteProfilesCount?: number | null;
  missingCreatedAtCount?: number | null;
  statsIncomplete?: boolean;
  authListingAvailable?: boolean;
  userStatsAvailable: boolean;
  userStatsError: string | null;
  userStatsSource: 'firestore_profiles' | 'firebase_auth' | 'unavailable';
  userStatsLastSyncedAt: string | null;
  userStatsCached: boolean;
  totalRecruitments: number;
  activeRecruitments: number;
  expiredRecruitments: number;
  pendingVerification: number;
  successfulSyncs: number;
  failedSyncs: number;
  rateLimitViolations: number;
  deniedAdminAttempts: number;
  registrationSeries: Array<{ date: string; count: number }>;
  loginActivitySeries: Array<{ date: string; success: number; failed: number }>;
  roleBreakdown: Array<{ role: string; label: string; count: number }>;
  generatedAt: string;
}

export interface AdminUserDetail {
  user: AdminUserRecord;
  savedJobs: SavedJob[];
  applications: ApplicationItem[];
  prepAttemptsCount: number;
  notificationsCount: number;
  securityEvents: SecurityEvent[];
}

export type ApkIntegrityStatus = 'available' | 'missing' | 'integrity_failure' | 'error';

export type ApkStorageProvider =
  | 's3_compatible'
  | 'github_releases'
  | 'persistent_env_dir'
  | 'local_default'
  | 'gcs_bucket'
  | 'custom';

export interface AndroidAppRelease {
  id: string;
  packageName: string;
  versionName: string;
  versionCode: number;
  minSupportedVersionCode: number;
  isMandatory: boolean;
  supportedAndroid: string;
  releaseNotes: string;
  sha256: string;
  fileSizeBytes: number;
  fileName: string;
  signingVerified: boolean;
  signingCertSha256?: string;
  status: 'pending_approval' | 'approved' | 'published' | 'rolled_back' | 'archived';
  downloadCount: number;
  uploadedBy: string;
  approvedBy?: string;
  publishedBy?: string;
  publishedAt?: string;
  binaryPresent?: boolean;
  integrityStatus?: ApkIntegrityStatus;
  sha256Verified?: boolean;
  storageProvider?: ApkStorageProvider;
  durableAcrossRestarts?: boolean;
  storageVerifiedAt?: string;
  actualSha256?: string | null;
  storedFileSizeBytes?: number | null;
  integrityNote?: string;
  createdAt?: Timestamp | Date | string;
  updatedAt?: Timestamp | Date | string;
}

export interface ReleaseMissingBinaryItem {
  id: string;
  versionName: string;
  versionCode: number;
  fileName: string;
  sha256: string;
  status: AndroidAppRelease['status'];
  integrityStatus?: ApkIntegrityStatus;
  actualSha256?: string | null;
  reason?: string;
}

export interface ReleaseDiagnostics {
  authStatus: 'verified' | 'unauthenticated';
  adminAuthorizationStatus: 'super_admin' | 'operational_admin' | 'denied';
  databaseConnection: 'connected' | 'permission_denied' | 'error';
  collectionAccess: 'ok' | 'http_403' | 'fallback_published_only' | 'fallback_filtered_status' | 'error';
  storageStatus:
    | 'durable_storage_ready'
    | 'gcs_configured'
    | 'persistent_dir_ready'
    | 'missing_objects'
    | 'integrity_failure'
    | 'local_ephemeral_only';
  storageMode:
    | 's3_compatible'
    | 'github_releases'
    | 'gcs_bucket'
    | 'persistent_env_dir'
    | 'local_default';
  storageProvider?: ApkStorageProvider;
  durableAcrossRestarts?: boolean;
  storageDirectoryConfigured: boolean;
  gcsBucketConfigured: boolean;
  storageNote?: string;
  integrityFailureCount?: number;
  lastSuccessfulRefresh: string | null;
  totalRecoveredRecords: number;
  duplicatePublishedCount: number;
  missingBinaryObjects: ReleaseMissingBinaryItem[];
  recoveryStatus: string;
  note?: string;
}

export interface WebsiteAnnouncement {
  id: string;
  title: string;
  message: string;
  type: 'info' | 'alert' | 'exam' | 'result' | 'deadline' | 'app_update';
  ctaLabel?: string;
  ctaUrl?: string;
  priority: 'normal' | 'high';
  active: boolean;
  showOnHome: boolean;
  showInApp: boolean;
  expiresAt?: string;
  createdBy: string;
  createdAt?: Timestamp | Date | string;
  updatedAt?: Timestamp | Date | string;
}

export interface SyncManifest {
  websiteVersion: string;
  contentVersion: string;
  lastSyncAt: string | null;
  istToday: string;
  activeJobsCount: number;
  archivedJobsCount: number;
  closingSoonCount: number;
  examsCount: number;
  sourcesCount: number;
  announcementsCount: number;
  latestAndroidRelease: {
    versionName: string;
    versionCode: number;
    minSupportedVersionCode: number;
    isMandatory: boolean;
    downloadUrl: string;
    sha256: string;
    fileSizeBytes: number;
    supportedAndroid: string;
    releaseNotes: string;
    publishedAt: string | null;
  } | null;
}

export interface NotificationCampaign {
  id: string;
  title: string;
  body: string;
  category: string;
  deepLink: string;
  targetTopic: string;
  status: 'staged' | 'sent' | 'failed';
  fcmConfigured: boolean;
  createdBy: string;
  createdAt?: Timestamp | Date | string;
}

export type AppView =
  | 'home'
  | 'explore'
  | 'central'
  | 'state'
  | 'defence'
  | 'railways'
  | 'banking'
  | 'psu'
  | 'detail'
  | 'eligibility'
  | 'exams'
  | 'results'
  | 'prep'
  | 'tools'
  | 'sources'
  | 'dashboard'
  | 'saved'
  | 'tracker'
  | 'profile'
  | 'auth'
  | 'admin'
  | 'app_download'
  | 'privacy'
  | 'alerts'
  | 'compare';
