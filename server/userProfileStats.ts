import { isAllowlistedSuperAdminIdentity, normalizeEmail, ROLE_LABELS } from '../src/lib/adminConfig.ts';
import type { UserRole } from '../src/types/govcareer.ts';

export interface FirestoreProfileStats {
  totalRegisteredProfiles: number;
  activeProfiles: number;
  newToday: number;
  newLast7Days: number;
  newLast30Days: number;
  verifiedEmailProfiles: number;
  unverifiedEmailProfiles: number;
  unknownVerificationProfiles: number;
  googleProfiles: number;
  passwordProfiles: number;
  otherProviderProfiles: number;
  unknownProviderProfiles: number;
  suspendedProfiles: number;
  enabledProfiles: number;
  incompleteProfilesCount: number;
  missingCreatedAtCount: number;
  statsIncomplete: boolean;
  registrationSeries: Array<{ date: string; count: number }>;
  roleBreakdown: Array<{ role: string; label: string; count: number }>;
}

const STATS_CACHE_TTL_MS = 60_000;
let cachedProfileDocs: {
  docs: Record<string, unknown>[];
  fetchedAtMs: number;
  lastSyncedAt: string;
} | null = null;

export function invalidateProfileStatsCache(): void {
  cachedProfileDocs = null;
}

export function getCachedProfileDocs(forceRefresh = false): {
  docs: Record<string, unknown>[];
  cached: boolean;
  cacheAgeSeconds: number;
  lastSyncedAt: string;
} | null {
  if (forceRefresh || !cachedProfileDocs) return null;
  const ageMs = Date.now() - cachedProfileDocs.fetchedAtMs;
  if (ageMs >= STATS_CACHE_TTL_MS) return null;
  return {
    docs: cachedProfileDocs.docs,
    cached: true,
    cacheAgeSeconds: Math.max(0, Math.floor(ageMs / 1000)),
    lastSyncedAt: cachedProfileDocs.lastSyncedAt,
  };
}

export function setCachedProfileDocs(docs: Record<string, unknown>[]): { lastSyncedAt: string } {
  const lastSyncedAt = new Date().toISOString();
  cachedProfileDocs = {
    docs,
    fetchedAtMs: Date.now(),
    lastSyncedAt,
  };
  return { lastSyncedAt };
}

function toValidDate(raw: unknown): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d;
}

function safeRoleForDoc(email: string, rawRole: unknown): UserRole {
  if (isAllowlistedSuperAdminIdentity(email)) return 'super_admin';
  const r = String(rawRole || 'candidate');
  if (r === 'super_admin') return 'candidate';
  if (r === 'admin' || r === 'verifier' || r === 'moderator' || r === 'candidate') return r;
  return 'candidate';
}

/**
 * Computes honest, Starter Tier-compatible user statistics strictly from existing
 * Firestore `/users/{uid}` profile records.
 *
 * - Never invents missing emailVerified, authProvider, or createdAt values.
 * - Flags `statsIncomplete: true` whenever any profile lacks required metadata.
 * - Deduplicates strictly by Firebase UID.
 */
export function computeFirestoreProfileStats(
  rawDocs: Record<string, unknown>[],
  nowMs = Date.now()
): FirestoreProfileStats {
  const uniqueByUid = new Map<string, Record<string, unknown>>();
  for (const doc of rawDocs) {
    const uid = String(doc.uid || doc.id || '').trim();
    if (!uid) continue;
    if (!uniqueByUid.has(uid)) {
      uniqueByUid.set(uid, doc);
    }
  }

  const dayMs = 24 * 60 * 60 * 1000;
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);

  let activeProfiles = 0;
  let newToday = 0;
  let newLast7Days = 0;
  let newLast30Days = 0;
  let verifiedEmailProfiles = 0;
  let unverifiedEmailProfiles = 0;
  let unknownVerificationProfiles = 0;
  let googleProfiles = 0;
  let passwordProfiles = 0;
  let otherProviderProfiles = 0;
  let unknownProviderProfiles = 0;
  let suspendedProfiles = 0;
  let enabledProfiles = 0;
  let incompleteProfilesCount = 0;
  let missingCreatedAtCount = 0;

  const regByDay = new Map<string, number>();
  const roleCounts: Record<UserRole, number> = {
    super_admin: 0,
    admin: 0,
    verifier: 0,
    moderator: 0,
    candidate: 0,
  };

  for (const doc of uniqueByUid.values()) {
    const email = normalizeEmail(String(doc.email || ''));
    const isAllowlisted = isAllowlistedSuperAdminIdentity(email);
    const role = safeRoleForDoc(email, doc.role);
    roleCounts[role] = (roleCounts[role] || 0) + 1;

    const isSuspended = doc.accountStatus === 'suspended' && !isAllowlisted;
    if (isSuspended) suspendedProfiles += 1;
    else enabledProfiles += 1;

    const createdDate = toValidDate(doc.createdAt);
    const lastActiveDate =
      toValidDate(doc.lastActivityAt) ||
      toValidDate(doc.lastLoginAt) ||
      toValidDate(doc.updatedAt);

    if (!isSuspended && lastActiveDate) {
      const activeAgeMs = nowMs - lastActiveDate.getTime();
      if (activeAgeMs >= 0 && activeAgeMs <= 30 * dayMs) {
        activeProfiles += 1;
      }
    }

    let docIncomplete = false;

    if (!createdDate) {
      missingCreatedAtCount += 1;
      docIncomplete = true;
    } else {
      const createdKey = createdDate.toISOString().slice(0, 10);
      const ageMs = nowMs - createdDate.getTime();
      if (createdKey === todayKey) newToday += 1;
      if (ageMs >= 0 && ageMs <= 7 * dayMs) newLast7Days += 1;
      if (ageMs >= 0 && ageMs <= 30 * dayMs) newLast30Days += 1;
      regByDay.set(createdKey, (regByDay.get(createdKey) || 0) + 1);
    }

    if (typeof doc.emailVerified === 'boolean') {
      if (doc.emailVerified) verifiedEmailProfiles += 1;
      else unverifiedEmailProfiles += 1;
    } else {
      unknownVerificationProfiles += 1;
      docIncomplete = true;
    }

    const rawProvider = typeof doc.authProvider === 'string' ? doc.authProvider.trim() : '';
    if (!rawProvider) {
      unknownProviderProfiles += 1;
      docIncomplete = true;
    } else if (rawProvider === 'google.com') {
      googleProfiles += 1;
    } else if (rawProvider === 'password') {
      passwordProfiles += 1;
    } else {
      otherProviderProfiles += 1;
    }

    if (docIncomplete) {
      incompleteProfilesCount += 1;
    }
  }

  const registrationSeries: Array<{ date: string; count: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const key = new Date(nowMs - i * dayMs).toISOString().slice(0, 10);
    registrationSeries.push({ date: key.slice(5), count: regByDay.get(key) || 0 });
  }

  const roleBreakdown = (Object.entries(roleCounts) as Array<[UserRole, number]>).map(([role, count]) => ({
    role,
    label: ROLE_LABELS[role],
    count,
  }));

  return {
    totalRegisteredProfiles: uniqueByUid.size,
    activeProfiles,
    newToday,
    newLast7Days,
    newLast30Days,
    verifiedEmailProfiles,
    unverifiedEmailProfiles,
    unknownVerificationProfiles,
    googleProfiles,
    passwordProfiles,
    otherProviderProfiles,
    unknownProviderProfiles,
    suspendedProfiles,
    enabledProfiles,
    incompleteProfilesCount,
    missingCreatedAtCount,
    statsIncomplete: incompleteProfilesCount > 0,
    registrationSeries,
    roleBreakdown,
  };
}
