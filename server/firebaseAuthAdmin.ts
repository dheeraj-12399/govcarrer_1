import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FIREBASE_CONFIG = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', 'firebase-applet-config.json'), 'utf8')
) as {
  projectId: string;
  firestoreDatabaseId?: string;
};

export interface AuthUserNormalized {
  uid: string;
  displayName: string;
  nameUnavailable: boolean;
  email: string;
  emailUnavailable: boolean;
  photoURL: string;
  emailVerified: boolean;
  disabled: boolean;
  providerIds: string[];
  authProvider: 'google.com' | 'password' | 'other';
  createdAt: string | null;
  lastSignInAt: string | null;
  lastRefreshAt: string | null;
  inFirebaseAuth: true;
}

export interface AuthUserStats {
  totalRegisteredUsers: number;
  activeUsers: number;
  newToday: number;
  newLast7Days: number;
  newLast30Days: number;
  verifiedEmailUsers: number;
  unverifiedEmailUsers: number;
  googleUsers: number;
  passwordUsers: number;
  otherProviderUsers: number;
  multiProviderUsers: number;
  disabledAccounts: number;
  enabledAccounts: number;
  registrationSeries: Array<{ date: string; count: number }>;
  providerBreakdown: Record<string, number>;
}

export interface FirebaseAuthSnapshot {
  users: AuthUserNormalized[];
  stats: AuthUserStats;
  pagesFetched: number;
  lastSyncedAt: string;
  cached: boolean;
  cacheAgeSeconds: number;
  source: 'firebase_auth';
}

export interface ClassifiedFirebaseError {
  httpStatus: number;
  code: string;
  message: string;
  detail: string;
  isPermissionError: boolean;
}

const AUTH_USERS_CACHE_TTL_MS = 60_000; // 60s short TTL; bypassed on ?refresh=1 or invalidated on mutations
let cachedSnapshot: { data: Omit<FirebaseAuthSnapshot, 'cached' | 'cacheAgeSeconds'>; fetchedAtMs: number } | null =
  null;

export type AdminAuthMode = 'cert' | 'adc';

let lastAdminAuthMode: AdminAuthMode | null = null;

export interface ResolvedAdminInitConfig {
  projectId: string;
  mode: AdminAuthMode;
  clientEmail?: string;
  privateKey?: string;
}

export function resolveAdminInitConfig(env: NodeJS.ProcessEnv = process.env): ResolvedAdminInitConfig {
  const projectId = (env.FIREBASE_PROJECT_ID || FIREBASE_CONFIG.projectId || '').trim();
  const clientEmail = (env.FIREBASE_CLIENT_EMAIL || '').trim();
  const rawPrivateKey = env.FIREBASE_PRIVATE_KEY || '';
  const hasClientEmail = clientEmail.length > 0;
  const hasPrivateKey = rawPrivateKey.trim().length > 0;

  if (hasClientEmail !== hasPrivateKey) {
    const err = new Error(
      'Incomplete Firebase service-account configuration: both FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY must be set together.'
    ) as Error & { code?: string };
    err.code = 'app/invalid-credential';
    throw err;
  }

  if (hasClientEmail && hasPrivateKey) {
    const privateKey = rawPrivateKey.replace(/\\n/g, '\n').trim();
    if (!privateKey.includes('BEGIN PRIVATE KEY') || !privateKey.includes('END PRIVATE KEY')) {
      const err = new Error(
        'Malformed Firebase service-account private key configuration. Verify FIREBASE_PRIVATE_KEY PEM formatting.'
      ) as Error & { code?: string };
      err.code = 'app/invalid-credential';
      throw err;
    }
    return { projectId, mode: 'cert', clientEmail, privateKey };
  }

  // Prefer Application Default Credentials (AI Studio / GCP / Cloud Run) when env credentials are absent.
  return { projectId, mode: 'adc' };
}

export function getAdminAuthMode(): AdminAuthMode | 'uninitialized' {
  if (getApps().length === 0) return 'uninitialized';
  return lastAdminAuthMode || 'adc';
}

export function getOrInitAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }

  const config = resolveAdminInitConfig(process.env);
  if (config.mode === 'cert' && config.clientEmail && config.privateKey) {
    try {
      const app = initializeApp({
        credential: cert({
          projectId: config.projectId,
          clientEmail: config.clientEmail,
          privateKey: config.privateKey,
        }),
        projectId: config.projectId,
      });
      lastAdminAuthMode = 'cert';
      return app;
    } catch {
      const err = new Error(
        'Malformed Firebase service-account credential configuration. Verify FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY formatting.'
      ) as Error & { code?: string };
      err.code = 'app/invalid-credential';
      throw err;
    }
  }

  const app = initializeApp({ projectId: config.projectId });
  lastAdminAuthMode = 'adc';
  return app;
}

export function getAdminFirestore() {
  const app = getOrInitAdminApp();
  const dbId = (FIREBASE_CONFIG.firestoreDatabaseId || '').trim();
  if (dbId && dbId !== '(default)') {
    return getFirestore(app, dbId);
  }
  return getFirestore(app);
}

export function getConfiguredProjectId(): string {
  return (process.env.FIREBASE_PROJECT_ID || FIREBASE_CONFIG.projectId || '').trim();
}

export function getConfiguredDatabaseId(): string {
  return (FIREBASE_CONFIG.firestoreDatabaseId || '(default)').trim();
}

export function invalidateAuthUsersCache(): void {
  cachedSnapshot = null;
}

export function getAuthCacheMetadata(): { hasCache: boolean; lastSyncedAt: string | null; cacheAgeSeconds: number } {
  if (!cachedSnapshot) {
    return { hasCache: false, lastSyncedAt: null, cacheAgeSeconds: 0 };
  }
  return {
    hasCache: true,
    lastSyncedAt: cachedSnapshot.data.lastSyncedAt,
    cacheAgeSeconds: Math.max(0, Math.floor((Date.now() - cachedSnapshot.fetchedAtMs) / 1000)),
  };
}

export function normalizeAuthProviderIds(user: Pick<UserRecord, 'providerData'>): {
  providerIds: string[];
  authProvider: 'google.com' | 'password' | 'other';
} {
  const ids = Array.from(
    new Set(
      (user.providerData || [])
        .map((p) => (p.providerId || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  let authProvider: 'google.com' | 'password' | 'other' = 'other';
  if (ids.includes('google.com')) {
    authProvider = 'google.com';
  } else if (ids.includes('password')) {
    authProvider = 'password';
  }
  return { providerIds: ids, authProvider };
}

export function normalizeFirebaseUserRecord(record: UserRecord): AuthUserNormalized {
  const { providerIds, authProvider } = normalizeAuthProviderIds(record);
  const rawName = (record.displayName || '').trim();
  const rawEmail = (record.email || '').trim();
  const creationTime = record.metadata?.creationTime ? new Date(record.metadata.creationTime) : null;
  const lastSignInTime = record.metadata?.lastSignInTime ? new Date(record.metadata.lastSignInTime) : null;
  const lastRefreshTime = record.metadata?.lastRefreshTime ? new Date(record.metadata.lastRefreshTime) : null;

  return {
    uid: record.uid,
    displayName: rawName,
    nameUnavailable: !rawName,
    email: rawEmail,
    emailUnavailable: !rawEmail,
    photoURL: (record.photoURL || '').trim(),
    emailVerified: Boolean(record.emailVerified),
    disabled: Boolean(record.disabled),
    providerIds,
    authProvider,
    createdAt: creationTime && !Number.isNaN(creationTime.getTime()) ? creationTime.toISOString() : null,
    lastSignInAt: lastSignInTime && !Number.isNaN(lastSignInTime.getTime()) ? lastSignInTime.toISOString() : null,
    lastRefreshAt: lastRefreshTime && !Number.isNaN(lastRefreshTime.getTime()) ? lastRefreshTime.toISOString() : null,
    inFirebaseAuth: true,
  };
}

/**
 * Pure analytics computation over deduplicated Firebase Authentication user records.
 * - Avoids double-counting multi-provider accounts sharing a single Firebase UID.
 * - Clearly separates Total Registered Users from Active Users (non-disabled, signed in within 30 days).
 * - Never counts missing/unknown providers as Google Sign-In.
 */
export function computeAuthUserStats(
  rawUsers: AuthUserNormalized[],
  nowMs = Date.now()
): AuthUserStats {
  const uniqueByUid = new Map<string, AuthUserNormalized>();
  for (const u of rawUsers) {
    if (!u.uid) continue;
    if (!uniqueByUid.has(u.uid)) {
      uniqueByUid.set(u.uid, u);
    } else {
      // Merge providerIds defensively if ever called with overlapping pages
      const existing = uniqueByUid.get(u.uid)!;
      const mergedProviders = Array.from(new Set([...existing.providerIds, ...u.providerIds]));
      uniqueByUid.set(u.uid, { ...existing, providerIds: mergedProviders });
    }
  }

  const users = Array.from(uniqueByUid.values());
  const dayMs = 24 * 60 * 60 * 1000;
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);

  let activeUsers = 0;
  let newToday = 0;
  let newLast7Days = 0;
  let newLast30Days = 0;
  let verifiedEmailUsers = 0;
  let unverifiedEmailUsers = 0;
  let googleUsers = 0;
  let passwordUsers = 0;
  let otherProviderUsers = 0;
  let multiProviderUsers = 0;
  let disabledAccounts = 0;
  let enabledAccounts = 0;
  const regByDay = new Map<string, number>();
  const providerBreakdown: Record<string, number> = {};

  for (const u of users) {
    const createdMs = u.createdAt ? new Date(u.createdAt).getTime() : 0;
    const createdKey = u.createdAt ? u.createdAt.slice(0, 10) : '';
    const lastSignInMs = u.lastSignInAt ? new Date(u.lastSignInAt).getTime() : 0;

    if (u.disabled) {
      disabledAccounts += 1;
    } else {
      enabledAccounts += 1;
      if (lastSignInMs > 0 && !Number.isNaN(lastSignInMs) && nowMs - lastSignInMs <= 30 * dayMs) {
        activeUsers += 1;
      }
    }

    if (createdKey === todayKey) newToday += 1;
    if (createdMs > 0 && !Number.isNaN(createdMs)) {
      const ageMs = nowMs - createdMs;
      if (ageMs >= 0 && ageMs <= 7 * dayMs) newLast7Days += 1;
      if (ageMs >= 0 && ageMs <= 30 * dayMs) newLast30Days += 1;
      regByDay.set(createdKey, (regByDay.get(createdKey) || 0) + 1);
    }

    if (u.emailVerified) verifiedEmailUsers += 1;
    else unverifiedEmailUsers += 1;

    const providers = u.providerIds;
    if (providers.length > 1) {
      multiProviderUsers += 1;
    }
    const hasGoogle = providers.includes('google.com');
    const hasPassword = providers.includes('password');
    const hasOther = providers.length === 0 || providers.some((p) => p !== 'google.com' && p !== 'password');

    if (hasGoogle) googleUsers += 1;
    if (hasPassword) passwordUsers += 1;
    if (hasOther) otherProviderUsers += 1;

    if (providers.length === 0) {
      providerBreakdown['unknown'] = (providerBreakdown['unknown'] || 0) + 1;
    } else {
      for (const p of providers) {
        providerBreakdown[p] = (providerBreakdown[p] || 0) + 1;
      }
    }
  }

  const registrationSeries: Array<{ date: string; count: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const key = new Date(nowMs - i * dayMs).toISOString().slice(0, 10);
    registrationSeries.push({ date: key.slice(5), count: regByDay.get(key) || 0 });
  }

  return {
    totalRegisteredUsers: users.length,
    activeUsers,
    newToday,
    newLast7Days,
    newLast30Days,
    verifiedEmailUsers,
    unverifiedEmailUsers,
    googleUsers,
    passwordUsers,
    otherProviderUsers,
    multiProviderUsers,
    disabledAccounts,
    enabledAccounts,
    registrationSeries,
    providerBreakdown,
  };
}

/**
 * Fetches ALL Firebase Authentication users across paginated pages (max 1000 per call).
 * Deduplicates strictly by Firebase UID. Accepts an optional pageFetcher for deterministic unit tests.
 */
export async function fetchAllFirebaseAuthUsersPaginated(
  pageFetcher?: (pageSize: number, nextPageToken?: string) => Promise<{ users: UserRecord[]; pageToken?: string }>
): Promise<{ users: AuthUserNormalized[]; pagesFetched: number }> {
  const fetcher =
    pageFetcher ||
    (async (pageSize: number, nextPageToken?: string) => {
      const auth = getAuth(getOrInitAdminApp());
      return auth.listUsers(pageSize, nextPageToken);
    });

  const uniqueByUid = new Map<string, AuthUserNormalized>();
  let nextPageToken: string | undefined;
  let pagesFetched = 0;
  const maxPages = 1000; // Safety ceiling: up to 1,000,000 users

  while (pagesFetched < maxPages) {
    const result = await fetcher(1000, nextPageToken);
    pagesFetched += 1;
    for (const record of result.users || []) {
      if (!record?.uid) continue;
      if (!uniqueByUid.has(record.uid)) {
        uniqueByUid.set(record.uid, normalizeFirebaseUserRecord(record));
      }
    }
    if (!result.pageToken) break;
    nextPageToken = result.pageToken;
  }

  return {
    users: Array.from(uniqueByUid.values()),
    pagesFetched,
  };
}

export async function getFirebaseAuthUsersSnapshot(opts?: {
  forceRefresh?: boolean;
}): Promise<FirebaseAuthSnapshot> {
  const forceRefresh = Boolean(opts?.forceRefresh);
  if (!forceRefresh && cachedSnapshot && Date.now() - cachedSnapshot.fetchedAtMs < AUTH_USERS_CACHE_TTL_MS) {
    return {
      ...cachedSnapshot.data,
      cached: true,
      cacheAgeSeconds: Math.max(0, Math.floor((Date.now() - cachedSnapshot.fetchedAtMs) / 1000)),
    };
  }

  const { users, pagesFetched } = await fetchAllFirebaseAuthUsersPaginated();
  const stats = computeAuthUserStats(users);
  const lastSyncedAt = new Date().toISOString();

  const data: Omit<FirebaseAuthSnapshot, 'cached' | 'cacheAgeSeconds'> = {
    users,
    stats,
    pagesFetched,
    lastSyncedAt,
    source: 'firebase_auth',
  };
  cachedSnapshot = { data, fetchedAtMs: Date.now() };

  return {
    ...data,
    cached: false,
    cacheAgeSeconds: 0,
  };
}

export async function setFirebaseAuthAccountDisabled(uid: string, disabled: boolean): Promise<boolean> {
  const auth = getAuth(getOrInitAdminApp());
  await auth.updateUser(uid, { disabled });
  invalidateAuthUsersCache();
  return true;
}

export function classifyFirebaseAdminError(err: unknown): ClassifiedFirebaseError {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown Firebase error');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const combined = `${code} ${raw}`.toLowerCase();

  if (
    combined.includes('app/invalid-credential') ||
    combined.includes('incomplete firebase service-account') ||
    combined.includes('malformed firebase service-account') ||
    combined.includes('failed to parse private key') ||
    combined.includes('invalid pem')
  ) {
    return {
      httpStatus: 503,
      code: code || 'app/invalid-credential',
      message: 'Unable to load user statistics',
      detail:
        `Firebase Admin service-account credentials are missing or malformed for project "${getConfiguredProjectId()}". ` +
        'Verify FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY formatting (or remove both to use Application Default Credentials), then retry.',
      isPermissionError: true,
    };
  }

  if (
    combined.includes('permission') ||
    combined.includes('insufficient') ||
    combined.includes('serviceusage') ||
    combined.includes('identitytoolkit') ||
    combined.includes('403') ||
    combined.includes('credential') ||
    combined.includes('unauthenticated')
  ) {
    return {
      httpStatus: 503,
      code: code || 'firebase_auth_permission_denied',
      message: 'Unable to load user statistics',
      detail:
        `The backend service account does not yet have permission to read Firebase Authentication users in project "${getConfiguredProjectId()}". ` +
        'Grant the runtime service account roles/firebaseauth.viewer (or roles/firebaseauth.admin for enable/disable) and roles/serviceusage.serviceUsageConsumer, then retry.',
      isPermissionError: true,
    };
  }

  return {
    httpStatus: 502,
    code: code || 'firebase_auth_error',
    message: 'Unable to load user statistics',
    detail: raw.slice(0, 260),
    isPermissionError: false,
  };
}
