import crypto from 'crypto';
import type express from 'express';
import { z } from 'zod';
import {
  ASSIGNABLE_NON_SUPER_ROLES,
  computeProfileCompletion,
  csvCell,
  isAllowlistedSuperAdminIdentity,
  normalizeEmail,
  parseUserAgentSummary,
  ROLE_LABELS,
  ROLE_PERMISSION_MATRIX,
} from '../src/lib/adminConfig.ts';
import type {
  AdminDashboardMetrics,
  AdminUserRecord,
  AuditLog,
  ReportedIssue,
  SecurityEvent,
  SecurityEventType,
  UpstreamSyncStatus,
  UserRole,
  Recruitment,
} from '../src/types/govcareer.ts';
import {
  computeFirestoreProfileStats,
  getCachedProfileDocs,
  invalidateProfileStatsCache,
  setCachedProfileDocs,
} from './userProfileStats.ts';

export interface VerifiedAdminContext {
  uid: string;
  email: string;
  role: UserRole;
  isSuperAdmin: boolean;
  emailVerified: boolean;
  authProvider: 'google.com' | 'password' | 'other';
  token: string;
}

interface FirestoreDoc {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface AdminApiOptions {
  projectId: string;
  databaseId: string;
  apiKey: string;
  getSyncStatus: () => UpstreamSyncStatus;
  getSyncedOpportunities: (includeArchived: boolean) => Recruitment[];
  requireAdmin: express.RequestHandler;
  verifyRegistrationToken: (
    token: string
  ) => Promise<{ uid: string; email: string; emailVerified: boolean } | null>;
}

// =========================================================================
// In-memory rate limiter, active session tracker, & security event buffer
// (Zero raw tokens or passwords stored — only SHA-256 session digests.)
// =========================================================================
const rateBuckets = new Map<string, number[]>();
const activeSessionDigests = new Map<string, { uid: string; email: string; lastSeen: number; provider: string }>();
const serverSecurityEvents: SecurityEvent[] = [];
const MAX_SERVER_EVENTS = 250;
const SESSION_TTL_MS = 60 * 60 * 1000;

export function recordServerSecurityEvent(event: Omit<SecurityEvent, 'id' | 'createdAt'>): SecurityEvent {
  const entry: SecurityEvent = {
    ...event,
    id: `srv-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    createdAt: new Date().toISOString(),
  };
  serverSecurityEvents.unshift(entry);
  if (serverSecurityEvents.length > MAX_SERVER_EVENTS) {
    serverSecurityEvents.length = MAX_SERVER_EVENTS;
  }
  return entry;
}

export function trackVerifiedSession(uid: string, email: string, iat: number | undefined, provider: string): void {
  const digest = crypto.createHash('sha256').update(`${uid}:${iat || 0}`).digest('hex').slice(0, 24);
  activeSessionDigests.set(digest, { uid, email, lastSeen: Date.now(), provider });
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [k, v] of activeSessionDigests.entries()) {
    if (v.lastSeen < cutoff) activeSessionDigests.delete(k);
  }
}

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const windowStart = now - windowMs;
  const list = (rateBuckets.get(key) || []).filter((ts) => ts > windowStart);
  if (list.length >= maxRequests) {
    rateBuckets.set(key, list);
    return false;
  }
  list.push(now);
  rateBuckets.set(key, list);
  return true;
}

// =========================================================================
// Firestore REST Value Helpers (enforces caller's verified Bearer token)
// =========================================================================
function decodeValue(val?: FirestoreValue): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) return (val.arrayValue.values || []).map((v) => decodeValue(v));
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = decodeValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeDoc(doc: FirestoreDoc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = decodeValue(v);
  }
  if (!out.id) {
    const segments = doc.name.split('/');
    out.id = segments[segments.length - 1];
  }
  return out;
}

function encodeValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = encodeValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function docResourceName(projectId: string, databaseId: string, relativePath: string): string {
  return `projects/${projectId}/databases/${databaseId}/documents/${relativePath.replace(/^\/+/, '')}`;
}

function firestoreBaseUrl(projectId: string, databaseId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents`;
}

export async function getFirestoreDocRest(
  projectId: string,
  databaseId: string,
  token: string,
  relativePath: string
): Promise<Record<string, unknown> | null> {
  const url = `${firestoreBaseUrl(projectId, databaseId)}/${relativePath.replace(/^\/+/, '')}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) {
    throw new Error(`Firestore read failed (${res.status}) for ${relativePath}`);
  }
  const doc = (await res.json()) as FirestoreDoc;
  return decodeDoc(doc);
}

export function buildFirestoreRunQueryRequest(
  projectId: string,
  databaseId: string,
  relativePath: string,
  pageSize: number,
  lastDocumentName?: string
): { url: string; body: Record<string, unknown> } {
  const segments = relativePath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
  if (segments.length === 0 || segments.length % 2 === 0) {
    throw new Error(`Invalid Firestore collection path: ${relativePath}`);
  }
  const collectionId = segments[segments.length - 1];
  const parentPath = segments.slice(0, -1).map(encodeURIComponent).join('/');
  const base = firestoreBaseUrl(projectId, databaseId);
  const url = parentPath ? `${base}/${parentPath}:runQuery` : `${base}:runQuery`;

  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: pageSize,
  };
  if (lastDocumentName) {
    structuredQuery.startAt = {
      values: [{ referenceValue: lastDocumentName }],
      before: false,
    };
  }
  return { url, body: { structuredQuery } };
}

function extractFirestoreErrorSummary(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as
      | { error?: { status?: string; message?: string } }
      | Array<{ error?: { status?: string; message?: string } }>;
    const errObj = Array.isArray(parsed) ? parsed.find((x) => x?.error)?.error : parsed?.error;
    if (errObj?.status || errObj?.message) {
      return [errObj.status, errObj.message].filter(Boolean).join(': ').slice(0, 180);
    }
  } catch {
    // Non-JSON error body
  }
  return rawBody.replace(/\s+/g, ' ').trim().slice(0, 180);
}

async function listFirestoreCollectionRest(
  projectId: string,
  databaseId: string,
  token: string,
  relativePath: string,
  maxDocs = 500,
  opts?: { throwOnForbidden?: boolean }
): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = [];
  let lastDocumentName: string | undefined;

  while (results.length < maxDocs) {
    const pageSize = Math.min(300, maxDocs - results.length);
    const { url, body } = buildFirestoreRunQueryRequest(
      projectId,
      databaseId,
      relativePath,
      pageSize,
      lastDocumentName
    );
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404) return results;
    if (!res.ok) {
      if (res.status === 403 && !opts?.throwOnForbidden) return results;
      const errText = await res.text().catch(() => '');
      const summary = extractFirestoreErrorSummary(errText);
      throw new Error(
        summary
          ? `Firestore query failed (${res.status}) for ${relativePath}: ${summary}`
          : `Firestore query failed (${res.status}) for ${relativePath}`
      );
    }
    const rows = (await res.json()) as Array<{ document?: FirestoreDoc; readTime?: string }>;
    const batchDocs: FirestoreDoc[] = [];
    for (const row of rows) {
      if (row.document) {
        batchDocs.push(row.document);
        results.push(decodeDoc(row.document));
      }
    }
    if (batchDocs.length < pageSize) break;
    const nextCursor = batchDocs[batchDocs.length - 1]?.name;
    if (!nextCursor || nextCursor === lastDocumentName) break;
    lastDocumentName = nextCursor;
  }
  return results;
}

async function commitFirestoreWrite(
  projectId: string,
  databaseId: string,
  token: string,
  writes: Array<Record<string, unknown>>
): Promise<void> {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore commit failed (${res.status}): ${txt.slice(0, 200)}`);
  }
}

async function writeImmutableAuditLog(
  projectId: string,
  databaseId: string,
  auth: VerifiedAdminContext,
  entry: {
    action: string;
    targetCollection: string;
    targetId: string;
    summary: string;
    result?: 'success' | 'denied' | 'failed';
    reason?: string;
  }
): Promise<void> {
  const id = `log-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const fields: Record<string, FirestoreValue> = {
    id: encodeValue(id),
    actorUid: encodeValue(auth.uid),
    actorEmail: encodeValue(auth.email.slice(0, 180)),
    actorRole: encodeValue(auth.role),
    action: encodeValue(entry.action.slice(0, 80)),
    targetCollection: encodeValue(entry.targetCollection.slice(0, 80)),
    targetId: encodeValue(entry.targetId.slice(0, 128)),
    summary: encodeValue(entry.summary.slice(0, 400)),
    result: encodeValue(entry.result || 'success'),
  };
  if (entry.reason) {
    fields.reason = encodeValue(entry.reason.slice(0, 400));
  }
  await commitFirestoreWrite(projectId, databaseId, auth.token, [
    {
      update: {
        name: docResourceName(projectId, databaseId, `auditLogs/${id}`),
        fields,
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
    },
  ]);
}

async function writeSecurityEventDoc(
  projectId: string,
  databaseId: string,
  token: string,
  entry: {
    userId?: string;
    userEmail?: string;
    eventType: SecurityEventType;
    authProvider?: string;
    browserFamily?: string;
    os?: string;
    deviceCategory?: string;
    approxRegion?: string;
    summary: string;
  }
): Promise<void> {
  const id = `sec-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const fields: Record<string, FirestoreValue> = {
    id: encodeValue(id),
    eventType: encodeValue(entry.eventType),
    summary: encodeValue(entry.summary.slice(0, 400)),
  };
  if (entry.userId) fields.userId = encodeValue(entry.userId.slice(0, 128));
  if (entry.userEmail) fields.userEmail = encodeValue(entry.userEmail.slice(0, 180));
  if (entry.authProvider) fields.authProvider = encodeValue(entry.authProvider.slice(0, 40));
  if (entry.browserFamily) fields.browserFamily = encodeValue(entry.browserFamily.slice(0, 40));
  if (entry.os) fields.os = encodeValue(entry.os.slice(0, 40));
  if (entry.deviceCategory) fields.deviceCategory = encodeValue(entry.deviceCategory.slice(0, 20));
  if (entry.approxRegion) fields.approxRegion = encodeValue(entry.approxRegion.slice(0, 80));

  await commitFirestoreWrite(projectId, databaseId, token, [
    {
      update: {
        name: docResourceName(projectId, databaseId, `securityEvents/${id}`),
        fields,
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
    },
  ]);
}

function toIsoDateKey(raw: unknown): string | null {
  if (!raw) return null;
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function toTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

function projectUserRecord(raw: Record<string, unknown>, savedCount?: number, appCount?: number): AdminUserRecord {
  const email = String(raw.email || '');
  const isAllowlisted = isAllowlistedSuperAdminIdentity(email);
  const rawRole = String(raw.role || 'candidate') as UserRole;
  // Strictly enforce: ONLY the two exact allowlisted accounts may ever appear as super_admin
  const safeRole: UserRole = isAllowlisted
    ? 'super_admin'
    : rawRole === 'super_admin'
      ? 'candidate'
      : (['candidate', 'moderator', 'verifier', 'admin'].includes(rawRole) ? rawRole : 'candidate');

  const rawProvider = typeof raw.authProvider === 'string' ? raw.authProvider.trim() : '';
  const providerUnavailable = !rawProvider;
  const authProvider: 'google.com' | 'password' | 'other' =
    rawProvider === 'password' ? 'password' : rawProvider === 'google.com' ? 'google.com' : 'other';

  const emailVerificationUnavailable = typeof raw.emailVerified !== 'boolean';
  const emailVerified = typeof raw.emailVerified === 'boolean' ? raw.emailVerified : false;
  const hasCreatedAt = Boolean(raw.createdAt && !Number.isNaN(new Date(String(raw.createdAt)).getTime()));
  const profileIncomplete = providerUnavailable || emailVerificationUnavailable || !hasCreatedAt;

  const partial: AdminUserRecord = {
    uid: String(raw.uid || raw.id || ''),
    email,
    displayName: String(raw.displayName || '').trim(),
    nameUnavailable: !String(raw.displayName || '').trim(),
    emailUnavailable: !email,
    emailVerificationUnavailable,
    providerUnavailable,
    profileIncomplete,
    photoURL: typeof raw.photoURL === 'string' ? raw.photoURL : '',
    role: safeRole,
    dob: typeof raw.dob === 'string' ? raw.dob : undefined,
    nationality: typeof raw.nationality === 'string' ? raw.nationality : undefined,
    state: typeof raw.state === 'string' ? raw.state : undefined,
    category: (typeof raw.category === 'string' ? raw.category : '') as AdminUserRecord['category'],
    highestQualification: typeof raw.highestQualification === 'string' ? raw.highestQualification : undefined,
    stream: typeof raw.stream === 'string' ? raw.stream : undefined,
    marksPercent: typeof raw.marksPercent === 'number' ? raw.marksPercent : undefined,
    experienceYears: typeof raw.experienceYears === 'number' ? raw.experienceYears : undefined,
    skills: Array.isArray(raw.skills) ? raw.skills.map(String) : [],
    preferredLocations: Array.isArray(raw.preferredLocations) ? raw.preferredLocations.map(String) : [],
    preferredCategories: Array.isArray(raw.preferredCategories) ? raw.preferredCategories.map(String) : [],
    notifyEmail: Boolean(raw.notifyEmail),
    notifyInApp: raw.notifyInApp !== false,
    authProvider,
    providerIds: providerUnavailable ? [] : [authProvider],
    emailVerified,
    accountStatus: raw.accountStatus === 'suspended' && !isAllowlisted ? 'suspended' : 'active',
    suspensionReason: typeof raw.suspensionReason === 'string' ? raw.suspensionReason : undefined,
    suspendedAt: typeof raw.suspendedAt === 'string' ? raw.suspendedAt : undefined,
    suspendedBy: typeof raw.suspendedBy === 'string' ? raw.suspendedBy : undefined,
    lastLoginAt: raw.lastLoginAt ? String(raw.lastLoginAt) : undefined,
    lastActivityAt: raw.lastActivityAt ? String(raw.lastActivityAt) : raw.updatedAt ? String(raw.updatedAt) : undefined,
    creationSource: typeof raw.creationSource === 'string' ? raw.creationSource : undefined,
    savedJobCount: typeof savedCount === 'number' ? savedCount : Number(raw.savedJobCount || 0),
    applicationCount: typeof appCount === 'number' ? appCount : Number(raw.applicationCount || 0),
    profileCompletion: 0,
    inFirebaseAuth: false,
    profileMissingInFirestore: false,
    isAllowlistedSuperAdmin: isAllowlisted,
    createdAt: raw.createdAt ? String(raw.createdAt) : undefined,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : undefined,
  };
  partial.profileCompletion =
    typeof raw.profileCompletion === 'number' && raw.profileCompletion >= 0 && raw.profileCompletion <= 100
      ? raw.profileCompletion
      : computeProfileCompletion(partial);
  return partial;
}

function getCaller(req: express.Request): VerifiedAdminContext {
  return (req as express.Request & { adminAuth: VerifiedAdminContext }).adminAuth;
}

function requirePermission(
  permission: keyof (typeof ROLE_PERMISSION_MATRIX)['super_admin']
): express.RequestHandler {
  return (req, res, next) => {
    const auth = getCaller(req);
    if (!auth || !ROLE_PERMISSION_MATRIX[auth.role]?.[permission]) {
      if (auth) {
        recordServerSecurityEvent({
          userId: auth.uid,
          userEmail: auth.email,
          eventType: 'admin_access_denied',
          authProvider: auth.authProvider,
          ...parseUserAgentSummary(req.headers['user-agent']),
          summary: `Denied ${req.method} ${req.path} (role: ${auth.role}, missing: ${permission})`,
        });
      }
      res.status(403).json({ error: 'Insufficient administrative permissions for this action.' });
      return;
    }
    next();
  };
}

function requireSuperAdmin(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const auth = getCaller(req);
  if (!auth || !auth.isSuperAdmin || !auth.emailVerified || !isAllowlistedSuperAdminIdentity(auth.email)) {
    if (auth) {
      recordServerSecurityEvent({
        userId: auth.uid,
        userEmail: auth.email,
        eventType: 'admin_access_denied',
        authProvider: auth.authProvider,
        ...parseUserAgentSummary(req.headers['user-agent']),
        summary: `Denied Super Admin route ${req.method} ${req.path} (role: ${auth.role})`,
      });
    }
    res.status(403).json({
      error: 'Access denied. This endpoint is restricted exclusively to the two authorised Super Administrators.',
    });
    return;
  }
  next();
}

async function loadFirestoreProfilesCached(
  projectId: string,
  databaseId: string,
  token: string,
  forceRefresh: boolean
): Promise<{
  docs: Record<string, unknown>[];
  cached: boolean;
  cacheAgeSeconds: number;
  lastSyncedAt: string;
}> {
  const hit = getCachedProfileDocs(forceRefresh);
  if (hit) return hit;
  const docs = await listFirestoreCollectionRest(projectId, databaseId, token, 'users', 10000, {
    throwOnForbidden: true,
  });
  const { lastSyncedAt } = setCachedProfileDocs(docs);
  return { docs, cached: false, cacheAgeSeconds: 0, lastSyncedAt };
}

function getApproxRegionHeader(req: express.Request): string {
  const country = req.headers['cf-ipcountry'] || req.headers['x-appengine-country'];
  const timezone = typeof req.body?.approxRegion === 'string' ? req.body.approxRegion.slice(0, 60) : '';
  if (typeof country === 'string' && country.length <= 8 && country !== 'XX') {
    return timezone ? `${country} · ${timezone}` : country;
  }
  return timezone || 'Unknown';
}

export function registerAdminRoutes(app: express.Express, opts: AdminApiOptions): void {
  const {
    projectId,
    databaseId,
    apiKey,
    getSyncStatus,
    getSyncedOpportunities,
    requireAdmin,
    verifyRegistrationToken,
  } = opts;

  // Lightweight rate limiter for all /api/admin/* endpoints
  app.use('/api/admin', (req, res, next) => {
    const clientKey = `admin:${req.ip || 'unknown'}`;
    if (!checkRateLimit(clientKey, 120, 60_000)) {
      recordServerSecurityEvent({
        eventType: 'rate_limit_violation',
        ...parseUserAgentSummary(req.headers['user-agent']),
        summary: `Rate limit exceeded on ${req.method} ${req.originalUrl}`,
      });
      res.status(429).json({ error: 'Too many administrative requests. Please slow down.' });
      return;
    }
    next();
  });

  // Public rate-limited auth telemetry endpoint (records failed logins / reset requests without storing secrets)
  const TelemetrySchema = z.object({
    eventType: z.enum(['login_failed', 'password_reset_requested', 'session_expired', 'suspicious_activity']),
    email: z.string().max(180).optional(),
    authProvider: z.string().max(40).optional(),
    approxRegion: z.string().max(80).optional(),
    summary: z.string().min(2).max(300),
  });

  app.post('/api/auth/telemetry', (req, res) => {
    const key = `auth-tel:${req.ip || 'unknown'}`;
    if (!checkRateLimit(key, 30, 60_000)) {
      recordServerSecurityEvent({
        eventType: 'rate_limit_violation',
        ...parseUserAgentSummary(req.headers['user-agent']),
        summary: 'Rate limit exceeded on auth telemetry endpoint',
      });
      res.status(429).json({ error: 'Rate limit exceeded.' });
      return;
    }
    const parsed = TelemetrySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid telemetry payload.' });
      return;
    }
    const ua = parseUserAgentSummary(req.headers['user-agent']);
    recordServerSecurityEvent({
      userEmail: parsed.data.email ? normalizeEmail(parsed.data.email) : undefined,
      eventType: parsed.data.eventType,
      authProvider: parsed.data.authProvider || 'google.com',
      ...ua,
      approxRegion: getApproxRegionHeader(req),
      summary: parsed.data.summary.slice(0, 300),
    });
    res.json({ ok: true });
  });

  // Rate-limited cache invalidation trigger after a client completes profile registration
  // Uses Google public-cert RS256 ID-token signature verification (zero IAM / zero firebase-admin).
  app.post('/api/auth/registration-sync', async (req, res) => {
    const key = `reg-sync:${req.ip || 'unknown'}`;
    if (!checkRateLimit(key, 20, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const idToken = authHeader.slice(7).trim();
      const verified = await verifyRegistrationToken(idToken);
      if (!verified?.uid) {
        res.status(401).json({ error: 'Invalid or expired authentication token.' });
        return;
      }
      invalidateProfileStatsCache();
      res.json({ ok: true, cacheInvalidated: true });
    } catch {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  });

  // 1. Verified caller identity & permissions check (never trust client-supplied role!)
  app.get('/api/admin/me', requireAdmin, (req, res) => {
    const auth = getCaller(req);
    res.json({
      uid: auth.uid,
      email: auth.email,
      role: auth.role,
      roleLabel: ROLE_LABELS[auth.role],
      isSuperAdmin: auth.isSuperAdmin,
      isAllowlistedSuperAdmin: isAllowlistedSuperAdminIdentity(auth.email),
      permissions: ROLE_PERMISSION_MATRIX[auth.role],
    });
  });

  // 2. Super Admin Dashboard Metrics (Free Starter Tier: Firestore registered profile records via verified ID token)
  app.get('/api/admin/dashboard', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    const forceRefresh = req.query.refresh === '1';
    try {
      const canReadUsers = auth.isSuperAdmin && auth.emailVerified && isAllowlistedSuperAdminIdentity(auth.email);
      const canReadSecurity = ROLE_PERMISSION_MATRIX[auth.role].viewSecurityAnalytics;

      const [fsUsersResult, secRaw, fsRecsRaw] = await Promise.all([
        canReadUsers
          ? loadFirestoreProfilesCached(projectId, databaseId, auth.token, forceRefresh).then(
              (snap) => ({ ok: true as const, snap }),
              (err) => ({
                ok: false as const,
                error: err instanceof Error ? err.message : 'Unable to read Firestore user profiles.',
              })
            )
          : Promise.resolve(null),
        canReadSecurity ? listFirestoreCollectionRest(projectId, databaseId, auth.token, 'securityEvents', 400) : Promise.resolve([]),
        listFirestoreCollectionRest(projectId, databaseId, auth.token, 'recruitments', 500).catch(() => []),
      ]);

      // Combine Firestore security events with server-captured telemetry
      const allSecEvents: SecurityEvent[] = [
        ...serverSecurityEvents,
        ...secRaw.map((e) => e as unknown as SecurityEvent),
      ];
      const failedLoginAttempts = allSecEvents.filter((e) => e.eventType === 'login_failed').length;
      const rateLimitViolations = allSecEvents.filter((e) => e.eventType === 'rate_limit_violation').length;
      const deniedAdminAttempts = allSecEvents.filter((e) => e.eventType === 'admin_access_denied').length;

      const nowMs = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      const loginMap = new Map<string, { success: number; failed: number }>();
      for (let i = 13; i >= 0; i--) {
        const key = new Date(nowMs - i * dayMs).toISOString().slice(0, 10);
        loginMap.set(key, { success: 0, failed: 0 });
      }
      for (const e of allSecEvents) {
        const dk = toIsoDateKey(e.createdAt);
        if (!dk || !loginMap.has(dk)) continue;
        const bucket = loginMap.get(dk)!;
        if (e.eventType === 'login_success') bucket.success += 1;
        if (e.eventType === 'login_failed') bucket.failed += 1;
      }
      const loginActivitySeries = Array.from(loginMap.entries()).map(([k, v]) => ({
        date: k.slice(5),
        success: v.success,
        failed: v.failed,
      }));

      // Recruitment counts: merge live upstream records + Firestore records
      const sync = getSyncStatus();
      const upItems = getSyncedOpportunities(true);
      const mergedRecs = new Map<string, { status: string }>();
      for (const r of upItems) {
        mergedRecs.set(r.id, { status: r.verificationStatus });
      }
      for (const r of fsRecsRaw) {
        const id = String(r.id || '');
        if (id) mergedRecs.set(id, { status: String(r.verificationStatus || 'pending_review') });
      }
      let activeRecruitments = 0;
      let expiredRecruitments = 0;
      let pendingVerification = 0;
      for (const item of mergedRecs.values()) {
        if (['verified', 'published', 'amended', 'closing_soon'].includes(item.status)) activeRecruitments += 1;
        else if (['expired', 'closed', 'cancelled'].includes(item.status)) expiredRecruitments += 1;
        else if (item.status === 'pending_review') pendingVerification += 1;
      }

      const successfulSyncs = sync.logs.filter((l) => l.ok).length;
      const failedSyncs = sync.failedSyncCount;

      const profilesAvailable = Boolean(fsUsersResult && fsUsersResult.ok);
      const profileSnap = fsUsersResult && fsUsersResult.ok ? fsUsersResult.snap : null;
      const stats = profileSnap ? computeFirestoreProfileStats(profileSnap.docs, nowMs) : null;

      const metrics: AdminDashboardMetrics = {
        totalUsers: stats ? stats.totalRegisteredProfiles : null,
        activeUsers: stats ? stats.activeProfiles : null,
        newToday: stats ? stats.newToday : null,
        newThisWeek: stats ? stats.newLast7Days : null,
        newThisMonth: stats ? stats.newLast30Days : null,
        verifiedEmailUsers: stats ? stats.verifiedEmailProfiles : null,
        unverifiedEmailUsers: stats ? stats.unverifiedEmailProfiles : null,
        unknownVerificationProfiles: stats ? stats.unknownVerificationProfiles : null,
        googleUsers: stats ? stats.googleProfiles : null,
        passwordUsers: stats ? stats.passwordProfiles : null,
        otherProviderUsers: stats ? stats.otherProviderProfiles : null,
        unknownProviderProfiles: stats ? stats.unknownProviderProfiles : null,
        multiProviderUsers: null,
        disabledAccounts: stats ? stats.suspendedProfiles : null,
        enabledAccounts: stats ? stats.enabledProfiles : null,
        activeSessions: activeSessionDigests.size,
        failedLoginAttempts,
        suspendedAccounts: stats ? stats.suspendedProfiles : null,
        firestoreUserDocCount: stats ? stats.totalRegisteredProfiles : null,
        discrepancy: null,
        incompleteProfilesCount: stats ? stats.incompleteProfilesCount : null,
        missingCreatedAtCount: stats ? stats.missingCreatedAtCount : null,
        statsIncomplete: stats ? stats.statsIncomplete : false,
        authListingAvailable: false,
        userStatsAvailable: profilesAvailable,
        userStatsError:
          fsUsersResult && !fsUsersResult.ok
            ? `Unable to load Firestore profile statistics: ${fsUsersResult.error}`
            : canReadUsers
              ? null
              : 'Restricted exclusively to the two authorised Super Administrators.',
        userStatsSource: profilesAvailable ? 'firestore_profiles' : 'unavailable',
        userStatsLastSyncedAt: profileSnap ? profileSnap.lastSyncedAt : null,
        userStatsCached: Boolean(profileSnap?.cached),
        totalRecruitments: mergedRecs.size,
        activeRecruitments,
        expiredRecruitments,
        pendingVerification,
        successfulSyncs,
        failedSyncs,
        rateLimitViolations,
        deniedAdminAttempts,
        registrationSeries: stats ? stats.registrationSeries : [],
        loginActivitySeries,
        roleBreakdown: stats ? stats.roleBreakdown : [],
        generatedAt: new Date().toISOString(),
      };

      res.json(metrics);
    } catch (err) {
      console.error('Admin dashboard error:', err);
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to compute dashboard metrics.' });
    }
  });

  // 2b. Dedicated User Overview (Starter Tier: Firestore registered profiles, Super Admin Allowlist ONLY)
  app.get('/api/admin/users/overview', requireAdmin, requireSuperAdmin, async (req, res) => {
    const auth = getCaller(req);
    const forceRefresh = req.query.refresh === '1';

    try {
      const snap = await loadFirestoreProfilesCached(projectId, databaseId, auth.token, forceRefresh);
      const stats = computeFirestoreProfileStats(snap.docs);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        firebaseAuthCount: null,
        firestoreUserDocCount: stats.totalRegisteredProfiles,
        discrepancy: null,
        stats,
        authListingAvailable: false,
        source: 'firestore_profiles',
        statsIncomplete: stats.statsIncomplete,
        incompleteProfilesCount: stats.incompleteProfilesCount,
        missingCreatedAtCount: stats.missingCreatedAtCount,
        note: 'Showing registered Firestore profile records (Free Starter Tier). Direct Firebase Authentication account listing requires Blaze/IAM.',
        lastSyncedAt: snap.lastSyncedAt,
        cached: snap.cached,
        cacheAgeSeconds: snap.cacheAgeSeconds,
      });
    } catch (err) {
      res.status(503).json({
        error: 'Unable to load user profile statistics',
        detail: err instanceof Error ? err.message : 'Firestore profile read failed.',
        firebaseAuthCount: null,
        firestoreUserDocCount: null,
        discrepancy: null,
        authListingAvailable: false,
        source: 'unavailable',
        lastSyncedAt: null,
        cached: false,
      });
    }
  });

  // 3. Searchable, filterable, sortable, paginated Registered Profile Directory (Super Admin ONLY)
  app.get('/api/admin/users', requireAdmin, requireSuperAdmin, async (req, res) => {
    const auth = getCaller(req);
    const forceRefresh = req.query.refresh === '1';

    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const roleFilter = typeof req.query.role === 'string' ? req.query.role.trim() : '';
      const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const providerFilter = typeof req.query.provider === 'string' ? req.query.provider.trim() : '';
      const verifiedFilter = typeof req.query.verified === 'string' ? req.query.verified.trim() : '';
      const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const sortOrder = req.query.sort === 'oldest' ? 'oldest' : 'newest';
      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));

      const snap = await loadFirestoreProfilesCached(projectId, databaseId, auth.token, forceRefresh);
      const stats = computeFirestoreProfileStats(snap.docs);

      let users = snap.docs.map((doc) => projectUserRecord(doc));

      if (q) {
        users = users.filter((u) =>
          [u.uid, u.displayName, u.email, u.state, u.highestQualification, u.role, u.authProvider]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q))
        );
      }
      if (roleFilter && roleFilter !== 'all') {
        users = users.filter((u) => u.role === roleFilter);
      }
      if (statusFilter && statusFilter !== 'all') {
        if (statusFilter === 'disabled' || statusFilter === 'suspended') {
          users = users.filter((u) => u.accountStatus === 'suspended');
        } else if (statusFilter === 'enabled' || statusFilter === 'active') {
          users = users.filter((u) => u.accountStatus === 'active');
        }
      }
      if (providerFilter && providerFilter !== 'all') {
        if (providerFilter === 'other') {
          users = users.filter((u) => u.providerUnavailable || u.authProvider === 'other');
        } else {
          users = users.filter((u) => !u.providerUnavailable && u.authProvider === providerFilter);
        }
      }
      if (verifiedFilter === 'true') {
        users = users.filter((u) => !u.emailVerificationUnavailable && u.emailVerified);
      } else if (verifiedFilter === 'false') {
        users = users.filter((u) => !u.emailVerificationUnavailable && !u.emailVerified);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
        users = users.filter((u) => {
          const dk = toIsoDateKey(u.createdAt);
          return Boolean(dk && dk >= dateFrom);
        });
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
        users = users.filter((u) => {
          const dk = toIsoDateKey(u.createdAt);
          return Boolean(dk && dk <= dateTo);
        });
      }

      users.sort((a, b) =>
        sortOrder === 'oldest'
          ? toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt)
          : toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt)
      );
      const total = users.length;
      const start = (page - 1) * pageSize;
      const items = users.slice(start, start + pageSize);

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        items,
        total,
        firebaseAuthTotal: null,
        firestoreUserDocCount: stats.totalRegisteredProfiles,
        discrepancy: null,
        statsIncomplete: stats.statsIncomplete,
        incompleteProfilesCount: stats.incompleteProfilesCount,
        missingCreatedAtCount: stats.missingCreatedAtCount,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        firebaseConnected: true,
        authListingAvailable: false,
        dataSource: 'firestore_profiles',
        cached: snap.cached,
        cacheAgeSeconds: snap.cacheAgeSeconds,
        lastSyncedAt: snap.lastSyncedAt,
      });
    } catch (err) {
      res.status(503).json({
        error: 'Unable to load user directory',
        detail: err instanceof Error ? err.message : 'Unable to query Firestore user profiles.',
        authListingAvailable: false,
        firebaseConnected: false,
        firestoreUserDocCount: null,
        dataSource: 'unavailable',
        lastSyncedAt: null,
      });
    }
  });

  // 3b. Dedicated Live Registered Profile Statistics Endpoint (Starter Tier, Super Admin ONLY)
  app.get('/api/admin/users/stats', requireAdmin, requireSuperAdmin, async (req, res) => {
    const auth = getCaller(req);
    const forceRefresh = req.query.refresh === '1';
    try {
      const snap = await loadFirestoreProfilesCached(projectId, databaseId, auth.token, forceRefresh);
      const stats = computeFirestoreProfileStats(snap.docs);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        totalUsers: stats.totalRegisteredProfiles,
        activeUsers: stats.activeProfiles,
        verifiedEmailUsers: stats.verifiedEmailProfiles,
        unverifiedEmailUsers: stats.unverifiedEmailProfiles,
        unknownVerificationProfiles: stats.unknownVerificationProfiles,
        googleUsers: stats.googleProfiles,
        passwordUsers: stats.passwordProfiles,
        otherProviderUsers: stats.otherProviderProfiles,
        unknownProviderProfiles: stats.unknownProviderProfiles,
        multiProviderUsers: null,
        disabledAccounts: stats.suspendedProfiles,
        enabledAccounts: stats.enabledProfiles,
        suspendedAccounts: stats.suspendedProfiles,
        newToday: stats.newToday,
        newThisWeek: stats.newLast7Days,
        newThisMonth: stats.newLast30Days,
        activeSessions: activeSessionDigests.size,
        firestoreUserDocCount: stats.totalRegisteredProfiles,
        firebaseAuthCount: null,
        discrepancy: null,
        incompleteProfilesCount: stats.incompleteProfilesCount,
        missingCreatedAtCount: stats.missingCreatedAtCount,
        statsIncomplete: stats.statsIncomplete,
        firebaseConnected: true,
        authListingAvailable: false,
        dataSource: 'firestore_profiles',
        cached: snap.cached,
        cacheAgeSeconds: snap.cacheAgeSeconds,
        lastSyncedAt: snap.lastSyncedAt,
      });
    } catch (err) {
      res.status(503).json({
        error: 'Unable to load user profile statistics',
        detail: err instanceof Error ? err.message : 'Unable to query Firestore user profiles.',
        firebaseConnected: false,
        authListingAvailable: false,
        firestoreUserDocCount: null,
        dataSource: 'unavailable',
        lastSyncedAt: null,
      });
    }
  });

  // 4. Permitted CSV Export (formula-neutralized + audit logged; Super Admin ONLY)
  app.get('/api/admin/users/export', requireAdmin, requireSuperAdmin, requirePermission('exportUserData'), async (req, res) => {
    const auth = getCaller(req);
    try {
      const rawUsers = await listFirestoreCollectionRest(projectId, databaseId, auth.token, 'users', 500);
      const users = rawUsers.map((u) => projectUserRecord(u));

      const header = [
        'User ID',
        'Full Name',
        'Email',
        'Role',
        'Account Status',
        'Auth Provider',
        'Email Verified',
        'Profile Completion %',
        'State',
        'Qualification',
        'Saved Jobs',
        'Tracked Applications',
        'Registered At',
        'Last Login At',
        'Last Activity At',
      ];
      const rows = users.map((u) =>
        [
          u.uid,
          u.displayName,
          u.email,
          u.role,
          u.accountStatus,
          u.authProvider,
          u.emailVerified ? 'Yes' : 'No',
          u.profileCompletion,
          u.state || '',
          u.highestQualification || '',
          u.savedJobCount,
          u.applicationCount,
          u.createdAt || '',
          u.lastLoginAt || '',
          u.lastActivityAt || '',
        ]
          .map(csvCell)
          .join(',')
      );

      await writeImmutableAuditLog(projectId, databaseId, auth, {
        action: 'EXPORT_USERS_CSV',
        targetCollection: 'users',
        targetId: 'directory-export',
        summary: `Exported ${users.length} permitted user directory record(s) to CSV.`,
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="govcareer-users-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send([header.map(csvCell).join(','), ...rows].join('\n'));
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to export user records.' });
    }
  });

  // 5. Individual User Profile Inspection (audit logged; Super Admin ONLY)
  app.get('/api/admin/users/:uid', requireAdmin, requireSuperAdmin, requirePermission('viewUsers'), async (req, res) => {
    const auth = getCaller(req);
    const uid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      res.status(400).json({ error: 'Invalid user identifier.' });
      return;
    }
    try {
      const rawUser = await getFirestoreDocRest(projectId, databaseId, auth.token, `users/${uid}`);
      if (!rawUser) {
        res.status(404).json({ error: 'User profile not found.' });
        return;
      }
      const [savedJobs, applications, prepAttempts, notifications, allSecEvents] = await Promise.all([
        listFirestoreCollectionRest(projectId, databaseId, auth.token, `users/${uid}/savedJobs`, 100),
        listFirestoreCollectionRest(projectId, databaseId, auth.token, `users/${uid}/applications`, 100),
        listFirestoreCollectionRest(projectId, databaseId, auth.token, `users/${uid}/prepAttempts`, 50),
        listFirestoreCollectionRest(projectId, databaseId, auth.token, `users/${uid}/notifications`, 50),
        listFirestoreCollectionRest(projectId, databaseId, auth.token, 'securityEvents', 300),
      ]);

      const user = projectUserRecord(rawUser, savedJobs.length, applications.length);
      const userEvents = [
        ...serverSecurityEvents.filter((e) => e.userId === uid || (e.userEmail && normalizeEmail(e.userEmail) === normalizeEmail(user.email))),
        ...allSecEvents
          .map((e) => e as unknown as SecurityEvent)
          .filter((e) => e.userId === uid || (e.userEmail && normalizeEmail(e.userEmail) === normalizeEmail(user.email))),
      ].sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

      await writeImmutableAuditLog(projectId, databaseId, auth, {
        action: 'VIEW_USER_PROFILE',
        targetCollection: 'users',
        targetId: uid,
        summary: `Inspected profile details for ${user.email}`,
      }).catch(() => undefined);

      res.json({
        user,
        savedJobs,
        applications,
        prepAttemptsCount: prepAttempts.length,
        notificationsCount: notifications.length,
        securityEvents: userEvents.slice(0, 60),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to load user profile.' });
    }
  });

  // 6. Suspend or Reactivate User Account
  const StatusChangeSchema = z.object({
    status: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(4).max(400),
  });

  app.post('/api/admin/users/:uid/status', requireAdmin, requireSuperAdmin, requirePermission('manageAccountStatus'), async (req, res) => {
    const auth = getCaller(req);
    const uid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      res.status(400).json({ error: 'Invalid user identifier.' });
      return;
    }
    const parsed = StatusChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'A valid status and documented reason (4–400 chars) are required.' });
      return;
    }
    try {
      const target = await getFirestoreDocRest(projectId, databaseId, auth.token, `users/${uid}`);
      if (!target) {
        res.status(404).json({ error: 'User account not found.' });
        return;
      }
      const targetEmail = String(target.email || '');
      if (isAllowlistedSuperAdminIdentity(targetEmail)) {
        res.status(403).json({ error: 'Authorised Super Administrator accounts cannot be suspended.' });
        return;
      }
      const nowIso = new Date().toISOString();
      const fields: Record<string, FirestoreValue> = {
        accountStatus: encodeValue(parsed.data.status),
        suspensionReason: encodeValue(parsed.data.status === 'suspended' ? parsed.data.reason : ''),
        suspendedAt: encodeValue(parsed.data.status === 'suspended' ? nowIso : ''),
        suspendedBy: encodeValue(parsed.data.status === 'suspended' ? auth.email : ''),
      };
      await commitFirestoreWrite(projectId, databaseId, auth.token, [
        {
          update: {
            name: docResourceName(projectId, databaseId, `users/${uid}`),
            fields,
          },
          updateMask: {
            fieldPaths: ['accountStatus', 'suspensionReason', 'suspendedAt', 'suspendedBy'],
          },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ]);

      const action = parsed.data.status === 'suspended' ? 'SUSPEND_USER' : 'REACTIVATE_USER';
      await writeImmutableAuditLog(projectId, databaseId, auth, {
        action,
        targetCollection: 'users',
        targetId: uid,
        summary: `${parsed.data.status === 'suspended' ? 'Suspended' : 'Reactivated'} account ${targetEmail}`,
        reason: parsed.data.reason,
      });
      await writeSecurityEventDoc(projectId, databaseId, auth.token, {
        userId: uid,
        userEmail: targetEmail,
        eventType: parsed.data.status === 'suspended' ? 'account_suspended' : 'account_reactivated',
        summary: `${parsed.data.status === 'suspended' ? 'Account suspended' : 'Account reactivated'} by ${auth.email}: ${parsed.data.reason}`,
      }).catch(() => undefined);

      // Free Starter Tier mode: account suspension is enforced via Firestore accountStatus
      // (checked by AuthContext sign-in guard, firestore.rules, and server API middleware).
      // Firebase Auth disable/enable (auth.updateUser) requires Blaze/IAM and is intentionally omitted.
      invalidateProfileStatsCache();
      res.json({
        ok: true,
        uid,
        status: parsed.data.status,
        authStatusSynced: false,
        suspensionMode: 'firestore_profile',
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to update account status.' });
    }
  });

  // 7. Role Assignment (Super Admin ONLY — strictly prevents creating extra Super Admins!)
  const RoleChangeSchema = z.object({
    role: z.enum(['candidate', 'moderator', 'verifier', 'admin', 'super_admin']),
    reason: z.string().trim().min(3).max(400).optional(),
  });

  app.post('/api/admin/users/:uid/role', requireAdmin, requireSuperAdmin, requirePermission('manageRoles'), async (req, res) => {
    const auth = getCaller(req);
    if (!auth.isSuperAdmin) {
      res.status(403).json({ error: 'Only authorised Super Administrators may manage roles.' });
      return;
    }
    const uid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      res.status(400).json({ error: 'Invalid user identifier.' });
      return;
    }
    const parsed = RoleChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid role assignment payload.' });
      return;
    }
    const nextRole = parsed.data.role;
    try {
      const target = await getFirestoreDocRest(projectId, databaseId, auth.token, `users/${uid}`);
      if (!target) {
        res.status(404).json({ error: 'User profile not found.' });
        return;
      }
      const targetEmail = String(target.email || '');
      const targetIsAllowlisted = isAllowlistedSuperAdminIdentity(targetEmail);

      if (nextRole === 'super_admin' && !targetIsAllowlisted) {
        res.status(403).json({
          error: 'Additional Super Admin accounts cannot be created. Only the two authorised identities may hold Super Admin status.',
        });
        return;
      }
      if (targetIsAllowlisted && nextRole !== 'super_admin') {
        res.status(403).json({ error: 'Allowlisted Super Administrator accounts cannot be demoted.' });
        return;
      }

      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: docResourceName(projectId, databaseId, `users/${uid}`),
            fields: { role: encodeValue(nextRole) },
          },
          updateMask: { fieldPaths: ['role'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ];

      if (nextRole === 'candidate') {
        writes.push({
          delete: docResourceName(projectId, databaseId, `admins/${uid}`),
        });
      } else if ((ASSIGNABLE_NON_SUPER_ROLES as readonly string[]).includes(nextRole) || (nextRole === 'super_admin' && targetIsAllowlisted)) {
        const existingAdmin = await getFirestoreDocRest(projectId, databaseId, auth.token, `admins/${uid}`);
        if (existingAdmin) {
          writes.push({
            update: {
              name: docResourceName(projectId, databaseId, `admins/${uid}`),
              fields: { role: encodeValue(nextRole) },
            },
            updateMask: { fieldPaths: ['role'] },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          });
        } else {
          writes.push({
            update: {
              name: docResourceName(projectId, databaseId, `admins/${uid}`),
              fields: {
                uid: encodeValue(uid),
                email: encodeValue(targetEmail),
                role: encodeValue(nextRole),
                grantedBy: encodeValue(auth.uid),
              },
            },
            currentDocument: { exists: false },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          });
        }
      }

      await commitFirestoreWrite(projectId, databaseId, auth.token, writes);

      await writeImmutableAuditLog(projectId, databaseId, auth, {
        action: 'CHANGE_USER_ROLE',
        targetCollection: 'users',
        targetId: uid,
        summary: `Changed ${targetEmail} role to ${ROLE_LABELS[nextRole]}`,
        reason: parsed.data.reason || 'Role updated via Super Admin Console',
      });
      await writeSecurityEventDoc(projectId, databaseId, auth.token, {
        userId: uid,
        userEmail: targetEmail,
        eventType: 'role_changed',
        summary: `Role updated to ${ROLE_LABELS[nextRole]} by ${auth.email}`,
      }).catch(() => undefined);

      invalidateProfileStatsCache();
      res.json({ ok: true, uid, role: nextRole });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to update user role.' });
    }
  });

  // 8. Secure password-reset initiation (never exposes passwords or tokens; Super Admin ONLY)
  app.post('/api/admin/users/:uid/password-reset', requireAdmin, requireSuperAdmin, requirePermission('manageAccountStatus'), async (req, res) => {
    const auth = getCaller(req);
    const uid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      res.status(400).json({ error: 'Invalid user identifier.' });
      return;
    }
    try {
      const target = await getFirestoreDocRest(projectId, databaseId, auth.token, `users/${uid}`);
      if (!target) {
        res.status(404).json({ error: 'User profile not found.' });
        return;
      }
      const user = projectUserRecord(target);
      if (user.authProvider !== 'password') {
        res.status(400).json({
          error: 'This account authenticates via Google OAuth. Password resets are managed directly by Google Account Security.',
        });
        return;
      }
      const resetRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: user.email }),
      });
      if (!resetRes.ok) {
        res.status(502).json({ error: 'Unable to dispatch password-reset email from authentication provider.' });
        return;
      }
      await writeImmutableAuditLog(projectId, databaseId, auth, {
        action: 'INITIATE_PASSWORD_RESET',
        targetCollection: 'users',
        targetId: uid,
        summary: `Initiated secure password-reset email for ${user.email}`,
      });
      await writeSecurityEventDoc(projectId, databaseId, auth.token, {
        userId: uid,
        userEmail: user.email,
        eventType: 'password_reset_requested',
        authProvider: 'password',
        summary: `Password reset email triggered by administrator ${auth.email}`,
      }).catch(() => undefined);

      res.json({ ok: true, message: `Password-reset instructions dispatched to ${user.email}.` });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to initiate password reset.' });
    }
  });

  // 9. Login & Security Monitoring Analytics
  app.get('/api/admin/security-events', requireAdmin, requirePermission('viewSecurityAnalytics'), async (req, res) => {
    const auth = getCaller(req);
    const eventType = typeof req.query.eventType === 'string' ? req.query.eventType.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    try {
      const fsEvents = await listFirestoreCollectionRest(projectId, databaseId, auth.token, 'securityEvents', 300);
      let combined: SecurityEvent[] = [
        ...serverSecurityEvents,
        ...fsEvents.map((e) => e as unknown as SecurityEvent),
      ];
      if (eventType && eventType !== 'all') {
        combined = combined.filter((e) => e.eventType === eventType);
      }
      if (q) {
        combined = combined.filter((e) =>
          [e.userEmail, e.userId, e.eventType, e.summary, e.browserFamily, e.os, e.deviceCategory]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q))
        );
      }
      combined.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

      res.json({
        items: combined.slice(0, 200),
        total: combined.length,
        activeSessions: activeSessionDigests.size,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to load security events.' });
    }
  });

  // 10. Immutable Audit Log Centre
  app.get('/api/admin/audit-logs', requireAdmin, requirePermission('viewAuditLogs'), async (req, res) => {
    const auth = getCaller(req);
    const action = typeof req.query.action === 'string' ? req.query.action.trim().toLowerCase() : '';
    const result = typeof req.query.result === 'string' ? req.query.result.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    try {
      const rawLogs = await listFirestoreCollectionRest(projectId, databaseId, auth.token, 'auditLogs', 400);
      let items = rawLogs.map((l) => l as unknown as AuditLog);
      if (action && action !== 'all') {
        items = items.filter((l) => String(l.action || '').toLowerCase() === action);
      }
      if (result && result !== 'all') {
        items = items.filter((l) => (l.result || 'success') === result);
      }
      if (q) {
        items = items.filter((l) =>
          [l.id, l.actorEmail, l.action, l.targetCollection, l.targetId, l.summary, l.reason]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q))
        );
      }
      items.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
      res.json({ items: items.slice(0, 250), total: items.length });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to load audit logs.' });
    }
  });

  const AuditCreateSchema = z.object({
    action: z.string().min(2).max(80),
    targetCollection: z.string().max(80),
    targetId: z.string().max(128),
    summary: z.string().max(400),
    result: z.enum(['success', 'denied', 'failed']).optional(),
    reason: z.string().max(400).optional(),
  });

  app.post('/api/admin/audit-logs', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    const parsed = AuditCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid audit log payload.' });
      return;
    }
    try {
      await writeImmutableAuditLog(projectId, databaseId, auth, parsed.data);
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to write audit log.' });
    }
  });

  // 11. User-Reported Issues Review Queue
  app.get('/api/admin/issues', requireAdmin, requirePermission('reviewIssues'), async (_req, res) => {
    const auth = getCaller(_req);
    try {
      const raw = await listFirestoreCollectionRest(projectId, databaseId, auth.token, 'reportedIssues', 200);
      const items = raw.map((i) => i as unknown as ReportedIssue);
      items.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
      res.json({ items, total: items.length });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to load reported issues.' });
    }
  });

  const IssuePatchSchema = z.object({
    status: z.enum(['open', 'reviewing', 'resolved', 'dismissed']),
    adminNotes: z.string().max(600).optional(),
  });

  app.patch('/api/admin/issues/:issueId', requireAdmin, requirePermission('reviewIssues'), async (req, res) => {
    const auth = getCaller(req);
    const issueId = String(req.params.issueId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(issueId)) {
      res.status(400).json({ error: 'Invalid issue identifier.' });
      return;
    }
    const parsed = IssuePatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid issue update payload.' });
      return;
    }
    try {
      await commitFirestoreWrite(projectId, databaseId, auth.token, [
        {
          update: {
            name: docResourceName(projectId, databaseId, `reportedIssues/${issueId}`),
            fields: {
              status: encodeValue(parsed.data.status),
              adminNotes: encodeValue((parsed.data.adminNotes || '').slice(0, 600)),
              resolvedBy: encodeValue(auth.email),
            },
          },
          updateMask: { fieldPaths: ['status', 'adminNotes', 'resolvedBy'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ]);
      await writeImmutableAuditLog(projectId, databaseId, auth, {
        action: 'UPDATE_REPORTED_ISSUE',
        targetCollection: 'reportedIssues',
        targetId: issueId,
        summary: `Set issue ${issueId} status to ${parsed.data.status}`,
        reason: parsed.data.adminNotes,
      });
      res.json({ ok: true, id: issueId, status: parsed.data.status });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to update reported issue.' });
    }
  });
}
