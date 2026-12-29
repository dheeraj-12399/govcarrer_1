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
  createdAt?: Timestamp | Date;
  updatedAt?: Timestamp | Date;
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

export interface NotificationItem {
  id: string;
  userId: string;
  title: string;
  body: string;
  type: string;
  linkRecId?: string;
  isRead: boolean;
  createdAt?: Timestamp | Date;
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
  action: string;
  targetCollection: string;
  targetId: string;
  summary: string;
  createdAt?: Timestamp | Date;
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
  | 'privacy';
