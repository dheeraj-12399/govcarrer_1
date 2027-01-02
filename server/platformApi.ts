import crypto from 'crypto';
import express from 'express';
import path from 'path';
import { z } from 'zod';
import type {
  AndroidAppRelease,
  NotificationCampaign,
  ReleaseDiagnostics,
  ReleaseMissingBinaryItem,
  SyncManifest,
  UpstreamSyncStatus,
  WebsiteAnnouncement,
} from '../src/types/govcareer.ts';
import {
  buildFirestoreRunQueryRequest,
  checkRateLimit,
  getFirestoreDocRest,
  type VerifiedAdminContext,
} from './adminApi.ts';
import { isSafePublicUrl } from './upstreamSync.ts';
import { dispatchFcmTopicMessage, getFcmStatus } from './fcmService.ts';
import { inspectApkBuffer, type ApkInspectionResult } from './apkInspector.ts';
import {
  createApkIntegrityVerifier,
  createDefaultApkStorage,
  sanitizeApkObjectKey,
  type ApkBinaryVerificationResult,
  type ApkStorageAdapter,
  type ApkStorageStatus,
} from './apkStorage.ts';

const WEBSITE_VERSION = '2.4.0';

export function isValidApkArchive(buf: Buffer): { valid: boolean; reason?: string } {
  // Minimum realistic APK size and ZIP local file header magic (PK\x03\x04)
  if (buf.length < 1024) {
    return { valid: false, reason: 'File is too small to be a valid Android APK (< 1 KB).' };
  }
  if (buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
    return { valid: false, reason: 'File does not start with a valid ZIP/APK signature.' };
  }

  // Locate ZIP End of Central Directory (PK\x05\x06) within the trailing 65,557 bytes
  const minEocdOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i--) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    return { valid: false, reason: 'APK archive is truncated or missing its ZIP central directory trailer.' };
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || cdSize === 0 || cdOffset + cdSize > buf.length || cdOffset >= eocdOffset) {
    return { valid: false, reason: 'APK ZIP central directory metadata is invalid or corrupted.' };
  }

  // Parse central directory entry names with strict bounds and iteration caps
  let hasManifest = false;
  let hasDexOrResources = false;
  let pos = cdOffset;
  const maxEntries = Math.min(totalEntries, 20_000);
  for (let entryIdx = 0; entryIdx < maxEntries; entryIdx++) {
    if (pos + 46 > cdOffset + cdSize || pos + 46 > buf.length) break;
    if (
      buf[pos] !== 0x50 ||
      buf[pos + 1] !== 0x4b ||
      buf[pos + 2] !== 0x01 ||
      buf[pos + 3] !== 0x02
    ) {
      return { valid: false, reason: 'APK ZIP central directory header is malformed.' };
    }
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > buf.length) {
      return { valid: false, reason: 'APK ZIP entry filename exceeds archive bounds.' };
    }
    const entryName = buf.subarray(pos + 46, nameEnd).toString('utf8');
    if (entryName === 'AndroidManifest.xml') {
      hasManifest = true;
    } else if (entryName === 'classes.dex' || entryName === 'resources.arsc' || /^classes\d+\.dex$/.test(entryName)) {
      hasDexOrResources = true;
    }
    if (hasManifest && hasDexOrResources) break;
    pos = nameEnd + extraLen + commentLen;
  }

  if (!hasManifest) {
    return { valid: false, reason: 'Archive is missing AndroidManifest.xml and is not a valid Android APK.' };
  }
  if (!hasDexOrResources) {
    return { valid: false, reason: 'Archive is missing compiled app bytecode (classes.dex) or resources (resources.arsc).' };
  }

  return { valid: true };
}


function parseSingleByteRange(
  rangeHeader: string | undefined,
  totalSize: number
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).trim();
  // Reject multi-range requests cleanly by falling back to full response
  if (spec.includes(',')) return null;
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return 'unsatisfiable';
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return 'unsatisfiable';

  if (!startStr && endStr) {
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return 'unsatisfiable';
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number(startStr);
  const end = endStr ? Math.min(Number(endStr), totalSize - 1) : totalSize - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || start > end) {
    return 'unsatisfiable';
  }
  return { start, end };
}

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: null;
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

function encVal(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encVal(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = encVal(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function decVal(val?: FirestoreValue): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) return (val.arrayValue?.values || []).map(decVal);
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = decVal(v);
    }
    return out;
  }
  return undefined;
}

function decDoc(doc: { name: string; fields?: Record<string, FirestoreValue> }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = decVal(v);
  }
  if (!out.id) {
    const parts = doc.name.split('/');
    out.id = parts[parts.length - 1];
  }
  return out;
}

function fsBase(projectId: string, databaseId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents`;
}

function docName(projectId: string, databaseId: string, relPath: string): string {
  return `projects/${projectId}/databases/${databaseId}/documents/${relPath.replace(/^\/+/, '')}`;
}

async function runPublicFilteredQuery(
  projectId: string,
  databaseId: string,
  collectionId: string,
  fieldPath: string,
  value: { stringValue: string } | { booleanValue: boolean }
): Promise<{ ok: boolean; items: Record<string, unknown>[]; status?: number }> {
  const url = `${fsBase(projectId, databaseId)}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value,
          },
        },
        limit: 100,
      },
    }),
  });
  if (!res.ok) return { ok: false, items: [], status: res.status };
  const rows = (await res.json()) as Array<{
    document?: { name: string; fields?: Record<string, FirestoreValue> };
  }>;
  const items: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (row.document) items.push(decDoc(row.document));
  }
  return { ok: true, items };
}

async function runAuthenticatedFilteredQuery(
  projectId: string,
  databaseId: string,
  token: string,
  collectionId: string,
  fieldPath: string,
  value: { stringValue: string } | { booleanValue: boolean }
): Promise<{ ok: boolean; items: Record<string, unknown>[]; status?: number }> {
  const url = `${fsBase(projectId, databaseId)}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value,
          },
        },
        limit: 200,
      },
    }),
  });
  if (!res.ok) return { ok: false, items: [], status: res.status };
  const rows = (await res.json()) as Array<{
    document?: { name: string; fields?: Record<string, FirestoreValue> };
  }>;
  const items: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (row.document) items.push(decDoc(row.document));
  }
  return { ok: true, items };
}

class FirestoreRestError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function sanitizeDisplayFileName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const base = path.basename(raw.trim()).replace(/[\x00-\x1f\x7f]/g, '');
  if (!base) return null;
  return base.slice(0, 120);
}

let releaseMutationQueue: Promise<void> = Promise.resolve();
async function withReleaseMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  let releaseNext!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const prev = releaseMutationQueue;
  releaseMutationQueue = prev.then(() => gate);
  await prev;
  try {
    return await fn();
  } finally {
    releaseNext();
  }
}

function extractRestErrorSnippet(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as
      | { error?: { status?: string; message?: string } }
      | Array<{ error?: { status?: string; message?: string } }>;
    const errObj = Array.isArray(parsed) ? parsed.find((x) => x?.error)?.error : parsed?.error;
    if (errObj?.status || errObj?.message) {
      return [errObj.status, errObj.message].filter(Boolean).join(': ').slice(0, 180);
    }
  } catch {
    // Non-JSON body
  }
  return raw.replace(/\s+/g, ' ').trim().slice(0, 180);
}

async function listAdminCollectionStrict(
  projectId: string,
  databaseId: string,
  collectionPath: string,
  token: string,
  maxDocs = 500
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let lastDocumentName: string | undefined;

  while (items.length < maxDocs) {
    const pageSize = Math.min(300, maxDocs - items.length);
    const { url, body } = buildFirestoreRunQueryRequest(
      projectId,
      databaseId,
      collectionPath,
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
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const cleanSnippet = extractRestErrorSnippet(txt);
      throw new FirestoreRestError(
        `Firestore query failed for ${collectionPath} (HTTP ${res.status})${cleanSnippet ? `: ${cleanSnippet}` : ''}`,
        res.status
      );
    }
    const rows = (await res.json()) as Array<{
      document?: { name: string; fields?: Record<string, FirestoreValue> };
      readTime?: string;
    }>;
    const batchDocs: Array<{ name: string; fields?: Record<string, FirestoreValue> }> = [];
    for (const row of rows) {
      if (row.document) {
        batchDocs.push(row.document);
        items.push(decDoc(row.document));
      }
    }
    if (batchDocs.length < pageSize) break;
    const nextCursor = batchDocs[batchDocs.length - 1]?.name;
    if (!nextCursor || nextCursor === lastDocumentName) break;
    lastDocumentName = nextCursor;
  }
  return items;
}

const RELEASE_STATUSES: ReadonlyArray<AndroidAppRelease['status']> = [
  'published',
  'approved',
  'pending_approval',
  'rolled_back',
  'archived',
];

function buildReleaseDiagnostics(params: {
  auth: VerifiedAdminContext;
  databaseConnection: ReleaseDiagnostics['databaseConnection'];
  collectionAccess: ReleaseDiagnostics['collectionAccess'];
  items: AndroidAppRelease[];
  storageInfo: ApkStorageStatus;
  lastSuccessfulRefresh: string | null;
  note?: string;
}): ReleaseDiagnostics {
  const missingBinaryObjects: ReleaseMissingBinaryItem[] = params.items
    .filter((r) => r.integrityStatus === 'missing' || r.integrityStatus === 'integrity_failure' || r.binaryPresent === false)
    .map((r) => ({
      id: r.id,
      versionName: r.versionName,
      versionCode: r.versionCode,
      fileName: r.fileName,
      sha256: r.sha256,
      status: r.status,
      integrityStatus: r.integrityStatus || (r.binaryPresent === false ? 'missing' : 'available'),
      actualSha256: r.actualSha256 ?? null,
      reason: r.integrityNote,
    }));
  const publishedIssues = missingBinaryObjects.filter((m) => m.status === 'published');
  const integrityFailureCount = params.items.filter((r) => r.integrityStatus === 'integrity_failure').length;
  const duplicatePublishedCount = params.items.filter((r) => r.status === 'published').length;
  const { storageInfo } = params;

  const storageStatus: ReleaseDiagnostics['storageStatus'] =
    integrityFailureCount > 0
      ? 'integrity_failure'
      : publishedIssues.length > 0
      ? 'missing_objects'
      : storageInfo.provider === 's3_compatible' || storageInfo.provider === 'github_releases'
      ? 'durable_storage_ready'
      : storageInfo.provider === 'persistent_env_dir' && storageInfo.directoryReady
      ? 'persistent_dir_ready'
      : storageInfo.gcsBucketConfigured
      ? 'gcs_configured'
      : 'local_ephemeral_only';

  let recoveryStatus = '';
  if (params.items.length === 0 && params.collectionAccess === 'http_403') {
    recoveryStatus = 'Firestore denied access to appReleases (HTTP 403) and no fallback records were returned.';
  } else if (params.items.length === 0) {
    recoveryStatus = 'No release records exist in Firestore appReleases yet.';
  } else {
    const parts = [`${params.items.length} Firestore release record(s) loaded.`];
    if (params.collectionAccess === 'fallback_published_only') {
      parts.push('Loaded via published-status fallback query after HTTP 403 on full collection list.');
    } else if (params.collectionAccess === 'fallback_filtered_status') {
      parts.push('Loaded via status-filtered authenticated queries after HTTP 403 on unfiltered list.');
    }
    if (integrityFailureCount > 0) {
      parts.push(`${integrityFailureCount} APK binary object(s) failed SHA-256 or byte-size verification.`);
    }
    if (publishedIssues.length > 0) {
      const uniqueFiles = Array.from(new Set(publishedIssues.map((m) => m.fileName))).join(', ');
      parts.push(`Missing or unverified APK binary on ${storageInfo.label}: ${uniqueFiles}.`);
    }
    if (duplicatePublishedCount > 1) {
      parts.push(`${duplicatePublishedCount} historical records currently carry status "published" (kept intact; highest verified build selected).`);
    }
    if (!storageInfo.durableAcrossRestarts) {
      parts.push(`Warning: active storage (${storageInfo.label}) is ephemeral across restarts/redeploys.`);
    }
    recoveryStatus = parts.join(' ');
  }

  return {
    authStatus: 'verified',
    adminAuthorizationStatus: params.auth.isSuperAdmin
      ? 'super_admin'
      : params.auth.role === 'admin'
      ? 'operational_admin'
      : 'denied',
    databaseConnection: params.databaseConnection,
    collectionAccess: params.collectionAccess,
    storageStatus,
    storageMode: storageInfo.storageMode,
    storageProvider: storageInfo.provider,
    durableAcrossRestarts: storageInfo.durableAcrossRestarts,
    storageDirectoryConfigured: storageInfo.directoryReady,
    gcsBucketConfigured: storageInfo.gcsBucketConfigured,
    storageNote: storageInfo.note,
    integrityFailureCount,
    lastSuccessfulRefresh: params.lastSuccessfulRefresh,
    totalRecoveredRecords: params.items.length,
    duplicatePublishedCount,
    missingBinaryObjects,
    recoveryStatus,
    note: params.note || (!storageInfo.durableAcrossRestarts ? storageInfo.note : undefined),
  };
}

async function commitWrites(
  projectId: string,
  databaseId: string,
  token: string,
  writes: Array<Record<string, unknown>>
): Promise<void> {
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents:commit`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
    }
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore write failed (${res.status}): ${txt.slice(0, 180)}`);
  }
}

async function writeAudit(
  projectId: string,
  databaseId: string,
  auth: VerifiedAdminContext,
  action: string,
  targetCollection: string,
  targetId: string,
  summary: string
): Promise<void> {
  const id = `log-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await commitWrites(projectId, databaseId, auth.token, [
    {
      update: {
        name: docName(projectId, databaseId, `auditLogs/${id}`),
        fields: {
          id: encVal(id),
          actorUid: encVal(auth.uid),
          actorEmail: encVal(auth.email.slice(0, 180)),
          actorRole: encVal(auth.role),
          action: encVal(action.slice(0, 80)),
          targetCollection: encVal(targetCollection.slice(0, 80)),
          targetId: encVal(targetId.slice(0, 128)),
          summary: encVal(summary.slice(0, 400)),
          result: encVal('success'),
        },
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
    },
  ]).catch(() => undefined);
}

// Local server-side mirror cache for public read latency (strictly populated from real Firestore/uploads)
const releaseCache = new Map<string, AndroidAppRelease>();
let cachedAnnouncements: WebsiteAnnouncement[] = [];
let lastCacheRefreshMs = 0;
let lastSuccessfulReleaseRefreshAt: string | null = null;
const CACHE_TTL_MS = 30_000;

function toEpochMs(raw: unknown): number {
  if (!raw) return 0;
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

async function refreshPublicCaches(projectId: string, databaseId: string, force = false): Promise<void> {
  if (!force && Date.now() - lastCacheRefreshMs < CACHE_TTL_MS) return;
  lastCacheRefreshMs = Date.now();
  try {
    // Strictly filtered queries matching firestore.rules public list constraints
    const [annRes, relRes] = await Promise.all([
      runPublicFilteredQuery(projectId, databaseId, 'announcements', 'active', { booleanValue: true }),
      runPublicFilteredQuery(projectId, databaseId, 'appReleases', 'status', { stringValue: 'published' }),
    ]);
    if (annRes.ok) {
      cachedAnnouncements = annRes.items
        .map((a) => a as unknown as WebsiteAnnouncement)
        .filter((a) => a.active !== false)
        .sort((a, b) => (a.priority === 'high' ? -1 : 1) - (b.priority === 'high' ? -1 : 1));
    }
    if (relRes.ok) {
      lastSuccessfulReleaseRefreshAt = new Date().toISOString();
      const publishedIds = new Set<string>();
      for (const r of relRes.items) {
        const rel = r as unknown as AndroidAppRelease;
        if (!rel.id) continue;
        publishedIds.add(rel.id);
        const existing = releaseCache.get(rel.id);
        // Preserve higher in-memory downloadCount until Firestore updates it
        const mergedDownloadCount = Math.max(existing?.downloadCount || 0, rel.downloadCount || 0);
        releaseCache.set(rel.id, { ...rel, downloadCount: mergedDownloadCount });
      }
      // Keep non-published admin entries intact; only demote cache entries no longer published in Firestore
      for (const [cachedId, cached] of Array.from(releaseCache.entries())) {
        if (cached.status === 'published' && !publishedIds.has(cachedId)) {
          releaseCache.set(cachedId, { ...cached, status: 'archived' });
        }
      }
    }
  } catch {
    // Preserve last known state on transient Firestore read failure
  }
}

function getLatestPublishedRelease(): AndroidAppRelease | null {
  const expectedPkg = (process.env.EXPECTED_ANDROID_PACKAGE_ID || 'in.govcareer.app').trim();
  const published = Array.from(releaseCache.values()).filter(
    (r) =>
      r.status === 'published' &&
      r.signingVerified === true &&
      (!expectedPkg || r.packageName === expectedPkg)
  );
  if (published.length === 0) return null;
  // Deterministic selection: highest versionCode -> signingVerified -> newest publishedAt -> newest createdAt
  published.sort((a, b) => {
    const codeDiff = (b.versionCode || 0) - (a.versionCode || 0);
    if (codeDiff !== 0) return codeDiff;
    const signDiff = Number(Boolean(b.signingVerified)) - Number(Boolean(a.signingVerified));
    if (signDiff !== 0) return signDiff;
    const pubDiff = toEpochMs(b.publishedAt) - toEpochMs(a.publishedAt);
    if (pubDiff !== 0) return pubDiff;
    return toEpochMs(b.createdAt) - toEpochMs(a.createdAt);
  });
  return published[0];
}

function getCaller(req: express.Request): VerifiedAdminContext {
  return (req as express.Request & { adminAuth: VerifiedAdminContext }).adminAuth;
}

const ReleaseUploadMetaSchema = z.object({
  packageName: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/).max(160).default('in.govcareer.app'),
  versionName: z.string().min(1).max(40).regex(/^[0-9A-Za-z._-]+$/),
  versionCode: z.coerce.number().int().min(1).max(1000000000),
  minSupportedVersionCode: z.coerce.number().int().min(1).max(1000000000),
  isMandatory: z.enum(['true', 'false']).optional().default('false').transform((v) => v === 'true'),
  supportedAndroid: z.string().min(1).max(40).optional().default('Android 8.0+ (API 26+)'),
  releaseNotes: z.string().min(3).max(2000).optional().default('Stability and synchronization improvements.'),
  signingCertSha256: z.string().max(96).optional().default(''),
});

const AnnouncementInputSchema = z.object({
  title: z.string().trim().min(2).max(140),
  message: z.string().trim().min(2).max(500),
  type: z.enum(['info', 'alert', 'exam', 'result', 'deadline', 'app_update']).default('info'),
  ctaLabel: z.string().trim().max(60).optional().default(''),
  ctaUrl: z.string().trim().max(400).optional().default(''),
  priority: z.enum(['normal', 'high']).default('normal'),
  active: z.boolean().default(true),
  showOnHome: z.boolean().default(true),
  showInApp: z.boolean().default(true),
  expiresAt: z.string().trim().max(40).optional().default(''),
});

const CampaignInputSchema = z.object({
  title: z.string().trim().min(2).max(140),
  body: z.string().trim().min(2).max(500),
  category: z.string().trim().min(2).max(60),
  deepLink: z.string().trim().max(200).optional().default('govcareer://explore'),
  targetTopic: z.string().trim().min(2).max(80).regex(/^[a-zA-Z0-9_.-]+$/),
});

const DeviceRegSchema = z.object({
  deviceId: z.string().trim().min(4).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  platform: z.enum(['android', 'web', 'ios']).default('android'),
  fcmToken: z.string().trim().max(512).optional().default(''),
  appVersion: z.string().trim().max(40).optional().default(''),
  topics: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
  enabled: z.boolean().default(true),
});

export interface PlatformApiOptions {
  projectId: string;
  databaseId: string;
  getSyncStatus: () => UpstreamSyncStatus;
  requireAdmin: express.RequestHandler;
  verifyUserToken: (token: string) => Promise<{ uid: string; email: string; emailVerified: boolean } | null>;
  storage?: ApkStorageAdapter;
}

export function registerPlatformRoutes(app: express.Express, opts: PlatformApiOptions): void {
  const { projectId, databaseId, getSyncStatus, requireAdmin, verifyUserToken } = opts;
  const storage = opts.storage || createDefaultApkStorage();
  const verifier = createApkIntegrityVerifier(storage);

  const applyVerificationToRelease = (
    rel: AndroidAppRelease,
    v: ApkBinaryVerificationResult
  ): AndroidAppRelease => ({
    ...rel,
    binaryPresent: v.integrityStatus === 'available',
    integrityStatus: v.integrityStatus,
    sha256Verified: v.sha256Verified,
    storageProvider: v.storageProvider,
    durableAcrossRestarts: v.durableAcrossRestarts,
    storageVerifiedAt: v.checkedAt,
    actualSha256: v.actualSha256,
    storedFileSizeBytes: v.storedFileSizeBytes,
    integrityNote: v.reason,
  });

  // =========================================================================
  // 1. Unified Sync Manifest & Versioning (Website ↔ Native Android)
  // =========================================================================
  app.get('/api/app/sync/manifest', async (_req, res) => {
    await refreshPublicCaches(projectId, databaseId);
    const sync = getSyncStatus();
    const latest = getLatestPublishedRelease();
    const contentSeed = `${sync.istToday}|${sync.activeCount}|${sync.archivedCount}|${sync.examsSynced}|${sync.sourcesSynced}|${sync.lastSuccessAt || ''}|${cachedAnnouncements.length}`;
    const contentVersion = `c-${crypto.createHash('sha256').update(contentSeed).digest('hex').slice(0, 12)}`;

    let latestReleaseManifest: SyncManifest['latestAndroidRelease'] = null;
    if (latest) {
      const check = await verifier.verifyBinary(latest.fileName, latest.sha256, latest.fileSizeBytes);
      if (check.integrityStatus === 'available') {
        latestReleaseManifest = {
          versionName: latest.versionName,
          versionCode: latest.versionCode,
          minSupportedVersionCode: latest.minSupportedVersionCode,
          isMandatory: Boolean(latest.isMandatory),
          downloadUrl: `/api/app/download/latest`,
          sha256: latest.sha256,
          fileSizeBytes: check.storedFileSizeBytes ?? latest.fileSizeBytes,
          supportedAndroid: latest.supportedAndroid || 'Android 8.0+ (API 26+)',
          releaseNotes: latest.releaseNotes,
          publishedAt: latest.publishedAt || null,
        };
      }
    }

    const manifest: SyncManifest = {
      websiteVersion: WEBSITE_VERSION,
      contentVersion,
      lastSyncAt: sync.lastSuccessAt,
      istToday: sync.istToday,
      activeJobsCount: sync.activeCount,
      archivedJobsCount: sync.archivedCount,
      closingSoonCount: sync.closingSoonCount,
      examsCount: sync.examsSynced,
      sourcesCount: sync.sourcesSynced,
      announcementsCount: cachedAnnouncements.length,
      latestAndroidRelease: latestReleaseManifest,
    };
    res.json(manifest);
  });

  // =========================================================================
  // 2. Public Android Release Version Check & Direct APK Download
  // =========================================================================
  const handlePublicLatestVersion: express.RequestHandler = async (req, res) => {
    const wantsRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const allowForce = wantsRefresh && checkRateLimit(`ver-refresh:${req.ip || 'unknown'}`, 12, 60_000);
    await refreshPublicCaches(projectId, databaseId, allowForce);
    const latest = getLatestPublishedRelease();
    if (!latest) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        available: false,
        websiteVersion: WEBSITE_VERSION,
        message: 'No approved Android APK release has been published yet. Use the PWA or check back after the administrator uploads the signed release build.',
      });
      return;
    }
    const check = await verifier.verifyBinary(latest.fileName, latest.sha256, latest.fileSizeBytes);
    const binaryPresent = check.integrityStatus === 'available';
    const authoritativeSize = check.storedFileSizeBytes ?? latest.fileSizeBytes;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      available: binaryPresent,
      websiteVersion: WEBSITE_VERSION,
      release: {
        id: latest.id,
        packageName: latest.packageName,
        versionName: latest.versionName,
        versionCode: latest.versionCode,
        minSupportedVersionCode: latest.minSupportedVersionCode,
        isMandatory: latest.isMandatory,
        supportedAndroid: latest.supportedAndroid,
        releaseNotes: latest.releaseNotes,
        sha256: latest.sha256,
        fileSizeBytes: authoritativeSize,
        fileName: latest.fileName,
        signingVerified: latest.signingVerified,
        signingCertSha256: latest.signingCertSha256 || '',
        downloadCount: latest.downloadCount || 0,
        publishedAt: latest.publishedAt || null,
        binaryPresent,
        downloadUrl: '/api/app/download/latest',
      },
      ...(binaryPresent
        ? {}
        : {
            message:
              'The official GovCareer Android app download is temporarily unavailable. Please check back soon.',
          }),
    });
  };

  app.get('/api/app/version', handlePublicLatestVersion);
  app.get('/api/app/releases/latest', handlePublicLatestVersion);

  const resolveDownloadableApk = async (): Promise<
    | { ok: true; latest: AndroidAppRelease; objectKey: string; fileSize: number; downloadFilename: string }
    | { ok: false; status: number; error: string }
  > => {
    await refreshPublicCaches(projectId, databaseId);
    const latest = getLatestPublishedRelease();
    if (!latest) {
      return { ok: false, status: 404, error: 'No approved Android APK release is published yet.' };
    }
    const objectKey = sanitizeApkObjectKey(latest.fileName);
    if (!objectKey) {
      return { ok: false, status: 404, error: 'Approved APK file is unavailable on this server instance.' };
    }
    const check = await verifier.verifyBinary(objectKey, latest.sha256, latest.fileSizeBytes);
    if (check.integrityStatus === 'missing') {
      return { ok: false, status: 404, error: 'Approved APK binary is temporarily unavailable from server storage.' };
    }
    if (check.integrityStatus === 'integrity_failure') {
      return { ok: false, status: 503, error: 'Approved APK failed integrity verification and download is blocked for safety.' };
    }
    if (check.integrityStatus === 'error' || !check.storedFileSizeBytes) {
      return { ok: false, status: 503, error: 'Unable to retrieve the approved APK binary from storage right now.' };
    }
    const cleanVer = latest.versionName.replace(/[^0-9A-Za-z._-]/g, '') || String(latest.versionCode);
    return {
      ok: true,
      latest,
      objectKey,
      fileSize: check.storedFileSizeBytes,
      downloadFilename: `GovCareer-v${cleanVer}.apk`,
    };
  };

  const applyApkDownloadHeaders = (
    res: express.Response,
    latest: AndroidAppRelease,
    downloadFilename: string
  ): void => {
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Checksum-SHA256', latest.sha256);
    res.setHeader('ETag', `"${latest.sha256}"`);
    res.setHeader('Cache-Control', 'no-store');
  };

  const handleHeadLatestApk: express.RequestHandler = async (_req, res) => {
    const resolved = await resolveDownloadableApk();
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    applyApkDownloadHeaders(res, resolved.latest, resolved.downloadFilename);
    res.setHeader('Content-Length', String(resolved.fileSize));
    res.status(200).end();
  };

  const handleGetLatestApk: express.RequestHandler = async (req, res) => {
    const resolved = await resolveDownloadableApk();
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const { latest, objectKey, fileSize, downloadFilename } = resolved;

    const parsedRange = parseSingleByteRange(req.headers.range, fileSize);
    if (parsedRange === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      res.status(416).json({ error: 'Requested byte range is not satisfiable.' });
      return;
    }

    let stream: NodeJS.ReadableStream;
    try {
      stream = await storage.getObjectStream(objectKey, parsedRange);
    } catch {
      res.status(503).json({ error: 'Failed to open APK stream from storage.' });
      return;
    }

    applyApkDownloadHeaders(res, latest, downloadFilename);
    const isInitialOrFull = !parsedRange || parsedRange.start === 0;

    if (parsedRange) {
      const chunkLength = parsedRange.end - parsedRange.start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${fileSize}`);
      res.setHeader('Content-Length', String(chunkLength));
    } else {
      res.status(200);
      res.setHeader('Content-Length', String(fileSize));
    }

    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to read APK file from server storage.' });
      } else {
        res.destroy();
      }
    });

    res.on('close', () => {
      if (!res.writableEnded && 'destroy' in stream && typeof stream.destroy === 'function') {
        stream.destroy();
      }
    });

    res.on('finish', () => {
      if (isInitialOrFull && res.writableEnded) {
        latest.downloadCount = (latest.downloadCount || 0) + 1;
        releaseCache.set(latest.id, latest);
      }
    });

    stream.pipe(res);
  };

  app.head('/api/app/download/latest', handleHeadLatestApk);
  app.get('/api/app/download/latest', handleGetLatestApk);
  app.head('/api/app/releases/download', handleHeadLatestApk);
  app.get('/api/app/releases/download', handleGetLatestApk);

  // =========================================================================
  // 3. Super Admin APK Release Management & Diagnostics
  // =========================================================================
  const enrichAndSortReleases = async (
    rawDocs: Record<string, unknown>[],
    optsEnrich?: { bypassCache?: boolean }
  ): Promise<AndroidAppRelease[]> => {
    const byId = new Map<string, AndroidAppRelease>();
    const rawReleases = rawDocs
      .map((r) => r as unknown as AndroidAppRelease)
      .filter((rel) => Boolean(rel && rel.id));

    const verifications = await Promise.all(
      rawReleases.map((rel) =>
        verifier.verifyBinary(rel.fileName, rel.sha256, rel.fileSizeBytes, {
          bypassCache: optsEnrich?.bypassCache,
        })
      )
    );

    for (let i = 0; i < rawReleases.length; i++) {
      const rel = rawReleases[i];
      const existing = releaseCache.get(rel.id);
      const mergedDownloadCount = Math.max(existing?.downloadCount || 0, rel.downloadCount || 0);
      const enriched = applyVerificationToRelease(
        { ...rel, downloadCount: mergedDownloadCount },
        verifications[i]
      );
      releaseCache.set(rel.id, enriched);
      byId.set(rel.id, enriched);
    }

    const items = Array.from(byId.values());
    items.sort((a, b) => {
      const codeDiff = (b.versionCode || 0) - (a.versionCode || 0);
      if (codeDiff !== 0) return codeDiff;
      const signDiff = Number(Boolean(b.signingVerified)) - Number(Boolean(a.signingVerified));
      if (signDiff !== 0) return signDiff;
      return toEpochMs(b.createdAt) - toEpochMs(a.createdAt);
    });
    return items;
  };

  const fetchAdminReleasesWithDiagnostics = async (
    auth: VerifiedAdminContext,
    optsFetch?: { bypassCache?: boolean }
  ): Promise<{ items: AndroidAppRelease[]; diagnostics: ReleaseDiagnostics; httpStatus: number; error?: string }> => {
    const storageInfo = storage.getStatus();
    if (!auth.isSuperAdmin && auth.role !== 'admin') {
      const diagnostics = buildReleaseDiagnostics({
        auth,
        databaseConnection: 'connected',
        collectionAccess: 'http_403',
        items: [],
        storageInfo,
        lastSuccessfulRefresh: lastSuccessfulReleaseRefreshAt,
        note: 'Only Super Admin and Operational Admin roles can list all APK releases.',
      });
      return {
        items: [],
        diagnostics,
        httpStatus: 403,
        error: 'Operational Admin or Super Admin role is required to view all APK releases.',
      };
    }

    // Attempt 1: Strict full collection list using caller's verified Firebase ID token
    try {
      const fsReleases = await listAdminCollectionStrict(projectId, databaseId, 'appReleases', auth.token);
      lastSuccessfulReleaseRefreshAt = new Date().toISOString();
      const items = await enrichAndSortReleases(fsReleases, optsFetch);
      const diagnostics = buildReleaseDiagnostics({
        auth,
        databaseConnection: 'connected',
        collectionAccess: 'ok',
        items,
        storageInfo,
        lastSuccessfulRefresh: lastSuccessfulReleaseRefreshAt,
      });
      return { items, diagnostics, httpStatus: 200 };
    } catch (err) {
      const isForbidden = err instanceof FirestoreRestError && err.status === 403;
      const errMsg = err instanceof Error ? err.message : 'Unable to list releases.';

      if (isForbidden) {
        // Attempt 2: Status-filtered authenticated :runQuery (never weakens security rules)
        const settled = await Promise.all(
          RELEASE_STATUSES.map((status) =>
            runAuthenticatedFilteredQuery(projectId, databaseId, auth.token, 'appReleases', 'status', {
              stringValue: status,
            }).catch(() => ({ ok: false, items: [] as Record<string, unknown>[], status: 500 }))
          )
        );
        const anyNonPublishedOk = settled.slice(1).some((r) => r.ok);
        const recoveredDocs = settled.flatMap((r) => (r.ok ? r.items : []));
        if (anyNonPublishedOk && recoveredDocs.length > 0) {
          lastSuccessfulReleaseRefreshAt = new Date().toISOString();
          const items = await enrichAndSortReleases(recoveredDocs, optsFetch);
          const diagnostics = buildReleaseDiagnostics({
            auth,
            databaseConnection: 'connected',
            collectionAccess: 'fallback_filtered_status',
            items,
            storageInfo,
            lastSuccessfulRefresh: lastSuccessfulReleaseRefreshAt,
            note: 'Unfiltered list returned HTTP 403; records were recovered via status-filtered authenticated queries. Ensure updated firestore.rules are deployed.',
          });
          return { items, diagnostics, httpStatus: 200 };
        }

        // Attempt 3: Public read-only published-status query so real published builds are still visible
        const pubRes = await runPublicFilteredQuery(projectId, databaseId, 'appReleases', 'status', {
          stringValue: 'published',
        }).catch(() => ({ ok: false, items: [] as Record<string, unknown>[], status: 500 }));
        if (pubRes.ok) {
          lastSuccessfulReleaseRefreshAt = new Date().toISOString();
          const items = await enrichAndSortReleases(pubRes.items, optsFetch);
          const diagnostics = buildReleaseDiagnostics({
            auth,
            databaseConnection: 'permission_denied',
            collectionAccess: 'fallback_published_only',
            items,
            storageInfo,
            lastSuccessfulRefresh: lastSuccessfulReleaseRefreshAt,
            note: 'Firestore returned HTTP 403 on full appReleases access. Showing published records recovered via read-only status query while pending/archived records remain hidden until rules/token claims match.',
          });
          return { items, diagnostics, httpStatus: 200 };
        }

        const diagnostics = buildReleaseDiagnostics({
          auth,
          databaseConnection: 'permission_denied',
          collectionAccess: 'http_403',
          items: [],
          storageInfo,
          lastSuccessfulRefresh: lastSuccessfulReleaseRefreshAt,
          note: 'Sign out and sign back in to refresh your verified ID token, and verify firestore.rules are deployed.',
        });
        return { items: [], diagnostics, httpStatus: 502, error: errMsg };
      }

      const diagnostics = buildReleaseDiagnostics({
        auth,
        databaseConnection: 'error',
        collectionAccess: 'error',
        items: [],
        storageInfo,
        lastSuccessfulRefresh: lastSuccessfulReleaseRefreshAt,
        note: 'Firestore request failed unexpectedly. Retry shortly.',
      });
      return { items: [], diagnostics, httpStatus: 502, error: errMsg };
    }
  };

  const handleAdminListReleases: express.RequestHandler = async (req, res) => {
    const auth = getCaller(req);
    const result = await fetchAdminReleasesWithDiagnostics(auth);
    res.setHeader('Cache-Control', 'no-store');
    if (result.httpStatus >= 400) {
      res.status(result.httpStatus).json({
        error: result.error || 'Unable to list releases.',
        diagnostics: result.diagnostics,
      });
      return;
    }
    const missingBinaryCount = result.items.filter((r) => r.status === 'published' && !r.binaryPresent).length;
    const storageInfo = storage.getStatus();
    res.json({
      items: result.items,
      websiteVersion: WEBSITE_VERSION,
      storageConfigured: storageInfo.configured,
      storageMode: result.diagnostics.storageMode,
      storageProvider: storageInfo.provider,
      durableAcrossRestarts: storageInfo.durableAcrossRestarts,
      missingBinaryCount,
      diagnostics: result.diagnostics,
    });
  };

  app.get('/api/admin/releases', requireAdmin, handleAdminListReleases);
  app.get('/api/admin/app-releases', requireAdmin, handleAdminListReleases);

  app.get('/api/admin/releases/diagnostics', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    const [result, storageHealth] = await Promise.all([
      fetchAdminReleasesWithDiagnostics(auth),
      storage.probeHealth
        ? storage.probeHealth().catch(() => ({
            provider: storage.provider,
            reachable: false,
            checkedAt: new Date().toISOString(),
            detail: 'Storage health probe failed unexpectedly.',
          }))
        : Promise.resolve(null),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.httpStatus >= 400 ? result.httpStatus : 200).json({
      websiteVersion: WEBSITE_VERSION,
      diagnostics: result.diagnostics,
      ...(storageHealth ? { storageHealth } : {}),
      ...(result.error ? { error: result.error } : {}),
    });
  });

  const ReleasePolicySchema = z.object({
    isMandatory: z.boolean(),
    minSupportedVersionCode: z.coerce.number().int().min(1).max(1000000000),
    releaseNotes: z.string().trim().min(3).max(2000),
  });

  const EXPECTED_PACKAGE_ID = (process.env.EXPECTED_ANDROID_PACKAGE_ID || 'in.govcareer.app').trim();
  const EXPECTED_FIREBASE_PROJECT_ID = 'skillful-braid-cqvh5';
  const EXPECTED_FIREBASE_PROJECT_NUMBER = '54457537717';
  const EXPECTED_FIREBASE_ANDROID_APP_ID = '1:54457537717:android:5dde66e6289a7eca979afc';
  const EXPECTED_CERT_SHA1 = (process.env.EXPECTED_ANDROID_CERT_SHA1 || '')
    .trim()
    .toLowerCase()
    .replace(/:/g, '');
  const EXPECTED_CERT_SHA256 = (process.env.EXPECTED_ANDROID_CERT_SHA256 || '')
    .trim()
    .toLowerCase()
    .replace(/:/g, '');

  const sdkToAndroidLabel = (minSdk: number | null | undefined, fallback: string): string => {
    const map: Record<number, string> = {
      24: 'Android 7.0+',
      25: 'Android 7.1+',
      26: 'Android 8.0+',
      27: 'Android 8.1+',
      28: 'Android 9+',
      29: 'Android 10+',
      30: 'Android 11+',
      31: 'Android 12+',
      33: 'Android 13+',
      34: 'Android 14+',
      35: 'Android 15+',
    };
    if (minSdk && map[minSdk]) return `${map[minSdk]} (API ${minSdk}+)`;
    if (minSdk) return `Android (API ${minSdk}+)`;
    return fallback || 'Android 8.0+ (API 26+)';
  };

  const validateApkAgainstHistory = async (
    buf: Buffer,
    auth: VerifiedAdminContext
  ): Promise<{
    inspection: ApkInspectionResult;
    blockingErrors: string[];
    errorCodes: string[];
    warnings: string[];
    existingHighestVersionCode: number;
    existingVerifiedCertSha256: string;
    historyCheckStatus: 'ok' | 'unavailable';
    historyHttpStatus: number;
  }> => {
    const inspection = inspectApkBuffer(buf);
    const blockingErrors = [...inspection.errors];
    const errorCodes = [...inspection.errorCodes];
    const warnings = [...inspection.warnings];

    const addBlocking = (code: string, message: string) => {
      blockingErrors.push(message);
      if (!errorCodes.includes(code)) errorCodes.push(code);
    };

    if (inspection.signing.isDebugSigned) {
      addBlocking(
        'DEBUG_CERTIFICATE',
        'Debug certificate rejected: APK is signed with an Android Debug certificate. Production releases must be signed with your production release keystore.'
      );
    } else if (
      inspection.validArchive &&
      (inspection.signing.signingScheme === 'v1' || !inspection.signing.certSha256)
    ) {
      addBlocking(
        'UNVERIFIED_SIGNING_CERT',
        'Unverified signing certificate: production releases require an APK Signature Scheme v2 or v3 certificate that the server can inspect.'
      );
    }

    if (inspection.manifest && EXPECTED_PACKAGE_ID && inspection.manifest.packageName !== EXPECTED_PACKAGE_ID) {
      addBlocking(
        'PACKAGE_MISMATCH',
        `Incompatible package ID: APK embeds "${inspection.manifest.packageName}", expected "${EXPECTED_PACKAGE_ID}".`
      );
    }

    if (process.env.NODE_ENV === 'production' && !storage.getStatus().durableAcrossRestarts) {
      addBlocking(
        'EPHEMERAL_STORAGE_BLOCKED',
        'Durable APK storage is not configured in production. Configure GitHub Releases or S3-compatible storage before validating or uploading production APKs.'
      );
    }

    const historyRes = await fetchAdminReleasesWithDiagnostics(auth);
    const historyAccess = historyRes.diagnostics.collectionAccess;
    const historyUnavailable =
      historyRes.httpStatus >= 400 ||
      historyAccess === 'http_403' ||
      historyAccess === 'error' ||
      historyAccess === 'fallback_published_only';

    if (historyUnavailable) {
      addBlocking(
        'HISTORY_UNAVAILABLE',
        historyRes.error ||
          historyRes.diagnostics.note ||
          'Unable to verify full release history in Firestore. Validation and upload are blocked until appReleases access succeeds.'
      );
      const denied =
        historyAccess === 'http_403' ||
        historyAccess === 'fallback_published_only' ||
        historyRes.diagnostics.databaseConnection === 'permission_denied';
      return {
        inspection,
        blockingErrors,
        errorCodes,
        warnings,
        existingHighestVersionCode: 0,
        existingVerifiedCertSha256: '',
        historyCheckStatus: 'unavailable',
        historyHttpStatus: denied ? 403 : historyRes.httpStatus >= 400 ? historyRes.httpStatus : 503,
      };
    }

    const history = historyRes.items;
    const highestVersionCode = history.reduce((max, r) => Math.max(max, Number(r.versionCode || 0)), 0);
    const existingVerifiedCert =
      history.find((r) => r.signingVerified && r.signingCertSha256 && r.signingCertSha256 !== r.sha256)?.signingCertSha256 || '';

    const expectedSha1 = (process.env.EXPECTED_ANDROID_CERT_SHA1 || EXPECTED_CERT_SHA1)
      .trim()
      .toLowerCase()
      .replace(/:/g, '');
    if (expectedSha1 && !/^[a-f0-9]{40}$/.test(expectedSha1)) {
      addBlocking(
        'INVALID_EXPECTED_CERT_SHA1',
        'EXPECTED_ANDROID_CERT_SHA1 must be a 40-character hexadecimal X.509 certificate SHA-1 fingerprint.'
      );
    } else if (expectedSha1 && inspection.signing.certSha1 && inspection.signing.certSha1.toLowerCase() !== expectedSha1) {
      addBlocking(
        'CERT_SHA1_MISMATCH',
        `Signing certificate SHA-1 mismatch: embedded ${inspection.signing.certSha1.slice(0, 12)}… does not match pinned SHA-1 ${expectedSha1.slice(0, 12)}….`
      );
    }

    const envSha256 = (process.env.EXPECTED_ANDROID_CERT_SHA256 || EXPECTED_CERT_SHA256)
      .trim()
      .toLowerCase()
      .replace(/:/g, '');
    if (envSha256 && !/^[a-f0-9]{64}$/.test(envSha256)) {
      addBlocking(
        'INVALID_EXPECTED_CERT_SHA256',
        'EXPECTED_ANDROID_CERT_SHA256 must be a 64-character hexadecimal X.509 certificate SHA-256 fingerprint.'
      );
    } else {
      const certToCheck = envSha256 || existingVerifiedCert.toLowerCase();
      if (certToCheck && inspection.signing.certSha256 && inspection.signing.certSha256.toLowerCase() !== certToCheck) {
        addBlocking(
          'CERT_MISMATCH',
          `Signing certificate mismatch: embedded ${inspection.signing.certSha256.slice(0, 12)}… does not match existing release key ${certToCheck.slice(0, 12)}….`
        );
      }
    }

    const duplicateSha = history.find((r) => r.sha256 && r.sha256.toLowerCase() === inspection.fileSha256.toLowerCase());
    if (duplicateSha) {
      addBlocking(
        'DUPLICATE_APK',
        `Duplicate APK binary: this exact SHA-256 already exists in release ${duplicateSha.id} (v${duplicateSha.versionName}, code ${duplicateSha.versionCode}).`
      );
    }

    if (inspection.manifest && inspection.manifest.versionCode <= highestVersionCode) {
      addBlocking(
        'NON_MONOTONIC_VERSION',
        `Non-monotonic versionCode: APK embeds versionCode ${inspection.manifest.versionCode}, which must exceed the highest existing versionCode (${highestVersionCode}).`
      );
    }

    return {
      inspection,
      blockingErrors,
      errorCodes,
      warnings,
      existingHighestVersionCode: highestVersionCode,
      existingVerifiedCertSha256: existingVerifiedCert,
      historyCheckStatus: 'ok',
      historyHttpStatus: 200,
    };
  };

  const buildValidationResponsePayload = (
    check: Awaited<ReturnType<typeof validateApkAgainstHistory>>,
    displayFileName: string | null,
    validatedAt: string
  ) => ({
    valid: check.blockingErrors.length === 0,
    fileName: displayFileName,
    validatedAt,
    fileSha256: check.inspection.fileSha256,
    fileSizeBytes: check.inspection.fileSizeBytes,
    manifest: check.inspection.manifest,
    signing: check.inspection.signing,
    existingHighestVersionCode: check.existingHighestVersionCode,
    expectedPackageId: EXPECTED_PACKAGE_ID,
    expectedFirebaseProjectId: EXPECTED_FIREBASE_PROJECT_ID,
    expectedFirebaseProjectNumber: EXPECTED_FIREBASE_PROJECT_NUMBER,
    expectedFirebaseAndroidAppId: EXPECTED_FIREBASE_ANDROID_APP_ID,
    certPinConfigured: Boolean(EXPECTED_CERT_SHA256 || process.env.EXPECTED_ANDROID_CERT_SHA256 || check.existingVerifiedCertSha256),
    certSha1PinConfigured: Boolean(EXPECTED_CERT_SHA1 || process.env.EXPECTED_ANDROID_CERT_SHA1),
    historyCheckStatus: check.historyCheckStatus,
    errors: check.blockingErrors,
    errorCodes: check.errorCodes,
    warnings: check.warnings,
  });

  app.post(
    '/api/admin/releases/validate',
    requireAdmin,
    express.raw({
      type: ['application/octet-stream', 'application/vnd.android.package-archive'],
      limit: '120mb',
    }),
    async (req, res) => {
      const auth = getCaller(req);
      if (!auth.isSuperAdmin) {
        res.status(403).json({ error: 'Only authorised Super Administrators may validate APK releases.' });
        return;
      }
      const displayFileName = sanitizeDisplayFileName(req.query.fileName);
      const validatedAt = new Date().toISOString();
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const check = await validateApkAgainstHistory(buf, auth);
      res.setHeader('Cache-Control', 'no-store');
      const payload = buildValidationResponsePayload(check, displayFileName, validatedAt);
      if (check.historyCheckStatus === 'unavailable') {
        res.status(check.historyHttpStatus === 403 ? 403 : 503).json({
          error: check.blockingErrors.find((e) => /history|Firestore/i.test(e)) || check.blockingErrors[0] || 'Release history unavailable.',
          ...payload,
        });
        return;
      }
      res.json(payload);
    }
  );

  app.post(
    '/api/admin/releases/upload',
    requireAdmin,
    express.raw({
      type: ['application/octet-stream', 'application/vnd.android.package-archive'],
      limit: '120mb',
    }),
    async (req, res) => {
      const auth = getCaller(req);
      if (!auth.isSuperAdmin) {
        res.status(403).json({ error: 'Only authorised Super Administrators may upload Android APK releases.' });
        return;
      }
      const displayFileName = sanitizeDisplayFileName(req.query.fileName);
      const validatedAt = new Date().toISOString();
      const metaParsed = ReleaseUploadMetaSchema.safeParse(req.query);
      if (!metaParsed.success) {
        res.status(400).json({
          error: `Invalid release metadata: ${metaParsed.error.issues[0]?.message || 'check query parameters'}.`,
          errorCodes: ['INVALID_METADATA'],
          fileName: displayFileName,
          validatedAt,
        });
        return;
      }
      const meta = metaParsed.data;
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const archiveCheck = isValidApkArchive(buf);
      if (!archiveCheck.valid) {
        const msg = `Invalid APK file: ${archiveCheck.reason || 'Uploaded binary must be a valid Android APK archive.'}`;
        res.status(400).json({
          valid: false,
          error: msg,
          errors: [msg],
          errorCodes: ['INVALID_ARCHIVE'],
          warnings: [],
          fileName: displayFileName,
          validatedAt,
          fileSha256: crypto.createHash('sha256').update(buf).digest('hex'),
          fileSizeBytes: buf.byteLength,
          manifest: null,
          signing: {
            signingScheme: 'none',
            certSha1: '',
            certSha256: '',
            subject: '',
            issuer: '',
            validFrom: null,
            validTo: null,
            isDebugSigned: false,
            cryptographicDigestVerified: false,
          },
          existingHighestVersionCode: 0,
          expectedPackageId: EXPECTED_PACKAGE_ID,
          certPinConfigured: Boolean(EXPECTED_CERT_SHA256 || process.env.EXPECTED_ANDROID_CERT_SHA256),
          certSha1PinConfigured: Boolean(EXPECTED_CERT_SHA1 || process.env.EXPECTED_ANDROID_CERT_SHA1),
          historyCheckStatus: 'ok',
        });
        return;
      }

      await withReleaseMutationLock(async () => {
        const check = await validateApkAgainstHistory(buf, auth);
        if (check.historyCheckStatus === 'unavailable') {
          res.status(check.historyHttpStatus === 403 ? 403 : 503).json({
            error:
              check.blockingErrors.find((e) => /history|Firestore/i.test(e)) ||
              check.blockingErrors[0] ||
              'Release history unavailable. Upload blocked.',
            ...buildValidationResponsePayload(check, displayFileName, validatedAt),
          });
          return;
        }
        if (check.blockingErrors.length > 0 || !check.inspection.manifest) {
          res.status(409).json({
            error: check.blockingErrors[0] || 'APK failed release validation.',
            ...buildValidationResponsePayload(check, displayFileName, validatedAt),
          });
          return;
        }

        // Always trust embedded AndroidManifest.xml and signing certificate over manually typed form inputs
        const manifest = check.inspection.manifest;
        const signing = check.inspection.signing;
        const sha256 = check.inspection.fileSha256;
        const authoritativeAndroidReq = sdkToAndroidLabel(manifest.minSdkVersion, meta.supportedAndroid);

        if (meta.minSupportedVersionCode > manifest.versionCode) {
          const msg = `minSupportedVersionCode (${meta.minSupportedVersionCode}) cannot exceed embedded APK versionCode (${manifest.versionCode}).`;
          res.status(400).json({
            valid: false,
            error: msg,
            errors: [msg],
            errorCodes: ['INVALID_MIN_SUPPORTED_VERSION'],
            warnings: check.warnings,
            fileName: displayFileName,
            validatedAt,
            fileSha256: sha256,
            fileSizeBytes: buf.byteLength,
            manifest,
            signing,
            existingHighestVersionCode: check.existingHighestVersionCode,
            expectedPackageId: EXPECTED_PACKAGE_ID,
            certPinConfigured: Boolean(EXPECTED_CERT_SHA256 || check.existingVerifiedCertSha256),
            historyCheckStatus: check.historyCheckStatus,
          });
          return;
        }

        const releaseId = `rel-v${manifest.versionCode}-${Date.now()}`;
        const fileName = sanitizeApkObjectKey(`GovCareer-${manifest.versionCode}-${sha256.slice(0, 8)}.apk`);
        if (!fileName) {
          res.status(400).json({ error: 'Invalid target APK filename.', errorCodes: ['INVALID_TARGET_PATH'] });
          return;
        }

        try {
          const existingObj = await storage.headObject(fileName);
          if (existingObj.exists) {
            res.status(409).json({
              error: `Duplicate APK binary already exists on storage (${fileName}). Upload rejected to preserve existing files.`,
              errorCodes: ['DUPLICATE_APK_FILE'],
              fileName: displayFileName,
              validatedAt,
            });
            return;
          }
        } catch (err) {
          res.status(502).json({
            error: err instanceof Error ? err.message : 'Unable to check APK storage before upload.',
            errorCodes: ['STORAGE_CHECK_FAILED'],
          });
          return;
        }

        let verifiedWrite: ApkBinaryVerificationResult;
        try {
          await storage.putObject(fileName, buf);
          verifier.clearCache(fileName);
          verifiedWrite = await verifier.verifyBinary(fileName, sha256, buf.byteLength, { bypassCache: true });
          if (verifiedWrite.integrityStatus !== 'available' || !verifiedWrite.sha256Verified) {
            await storage.deleteObject(fileName).catch(() => undefined);
            verifier.clearCache(fileName);
            res.status(500).json({
              error: verifiedWrite.reason || 'Post-write APK integrity verification failed. Upload aborted and temporary object removed.',
              errorCodes: ['POST_WRITE_VERIFY_FAILED'],
            });
            return;
          }
        } catch (err) {
          await storage.deleteObject(fileName).catch(() => undefined);
          verifier.clearCache(fileName);
          res.status(502).json({
            error: err instanceof Error ? err.message : 'Unable to persist APK binary to storage.',
            errorCodes: ['STORAGE_WRITE_FAILED'],
          });
          return;
        }

        const signingVerified = Boolean(
          signing.certSha256 &&
            !signing.isDebugSigned &&
            !signing.certExpired &&
            !signing.certNotYetValid &&
            !signing.signatureBlockMalformed &&
            (signing.signingScheme === 'v2' || signing.signingScheme === 'v3')
        );

        const release: AndroidAppRelease = {
          id: releaseId,
          packageName: manifest.packageName,
          versionName: manifest.versionName,
          versionCode: manifest.versionCode,
          minSupportedVersionCode: Math.min(meta.minSupportedVersionCode, manifest.versionCode),
          isMandatory: meta.isMandatory,
          supportedAndroid: authoritativeAndroidReq,
          releaseNotes: meta.releaseNotes,
          sha256,
          fileSizeBytes: buf.byteLength,
          fileName,
          signingVerified,
          signingCertSha256: signing.certSha256 || '',
          status: 'pending_approval',
          downloadCount: 0,
          uploadedBy: auth.email,
        };

        try {
          await commitWrites(projectId, databaseId, auth.token, [
            {
              update: {
                name: docName(projectId, databaseId, `appReleases/${releaseId}`),
                fields: {
                  id: encVal(release.id),
                  packageName: encVal(release.packageName),
                  versionName: encVal(release.versionName),
                  versionCode: encVal(release.versionCode),
                  minSupportedVersionCode: encVal(release.minSupportedVersionCode),
                  isMandatory: encVal(release.isMandatory),
                  supportedAndroid: encVal(release.supportedAndroid),
                  releaseNotes: encVal(release.releaseNotes),
                  sha256: encVal(release.sha256),
                  fileSizeBytes: encVal(release.fileSizeBytes),
                  fileName: encVal(release.fileName),
                  signingVerified: encVal(release.signingVerified),
                  signingCertSha256: encVal(release.signingCertSha256 || ''),
                  status: encVal('pending_approval'),
                  downloadCount: encVal(0),
                  uploadedBy: encVal(auth.email),
                },
              },
              currentDocument: { exists: false },
              updateTransforms: [
                { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
                { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
              ],
            },
          ]);
          const enrichedRelease = applyVerificationToRelease(release, verifiedWrite);
          releaseCache.set(releaseId, enrichedRelease);
          await writeAudit(
            projectId,
            databaseId,
            auth,
            'APK_UPLOAD',
            'appReleases',
            releaseId,
            `Uploaded verified APK ${manifest.packageName} v${manifest.versionName} (${manifest.versionCode}) to ${verifiedWrite.storageProvider}, cert ${signing.certSha256 ? signing.certSha256.slice(0, 12) : 'none'}…, file SHA-256 ${sha256.slice(0, 12)}…`
          );
          res.status(201).json({
            ok: true,
            fileName: displayFileName,
            validatedAt,
            release: enrichedRelease,
            storageProvider: verifiedWrite.storageProvider,
            durableAcrossRestarts: verifiedWrite.durableAcrossRestarts,
            warnings: check.warnings,
            signing: check.inspection.signing,
          });
        } catch (err) {
          // Safe orphan cleanup: never leave an uncommitted binary object stranded after Firestore write failure
          await storage.deleteObject(fileName).catch(() => undefined);
          verifier.clearCache(fileName);
          res.status(502).json({
            error: err instanceof Error ? err.message : 'Unable to save release metadata.',
            errorCodes: ['FIRESTORE_COMMIT_FAILED'],
          });
        }
      });
    }
  );

  app.patch('/api/admin/releases/:id/policy', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    if (!auth.isSuperAdmin) {
      res.status(403).json({ error: 'Only authorised Super Administrators may modify release update policy.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }
    const parsed = ReleasePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid release policy payload.' });
      return;
    }
    const existingDoc = await getFirestoreDocRest(projectId, databaseId, auth.token, `appReleases/${id}`);
    if (!existingDoc) {
      res.status(404).json({ error: 'Release record not found.' });
      return;
    }
    const release = existingDoc as unknown as AndroidAppRelease;
    if (parsed.data.minSupportedVersionCode > release.versionCode) {
      res.status(400).json({
        error: `minSupportedVersionCode (${parsed.data.minSupportedVersionCode}) cannot exceed this release's versionCode (${release.versionCode}).`,
      });
      return;
    }
    try {
      await commitWrites(projectId, databaseId, auth.token, [
        {
          update: {
            name: docName(projectId, databaseId, `appReleases/${id}`),
            fields: {
              isMandatory: encVal(parsed.data.isMandatory),
              minSupportedVersionCode: encVal(parsed.data.minSupportedVersionCode),
              releaseNotes: encVal(parsed.data.releaseNotes),
            },
          },
          updateMask: { fieldPaths: ['isMandatory', 'minSupportedVersionCode', 'releaseNotes'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ]);
      const verifyResult = await verifier.verifyBinary(release.fileName, release.sha256, release.fileSizeBytes);
      const updated = applyVerificationToRelease(
        {
          ...release,
          isMandatory: parsed.data.isMandatory,
          minSupportedVersionCode: parsed.data.minSupportedVersionCode,
          releaseNotes: parsed.data.releaseNotes,
        },
        verifyResult
      );
      releaseCache.set(id, updated);
      lastCacheRefreshMs = 0;
      await writeAudit(
        projectId,
        databaseId,
        auth,
        'APK_POLICY_UPDATE',
        'appReleases',
        id,
        `Updated policy on v${release.versionName} (${release.versionCode}): ${parsed.data.isMandatory ? 'mandatory' : 'optional'}, minSupportedCode=${parsed.data.minSupportedVersionCode}`
      );
      res.json({ ok: true, release: updated });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to update release policy.' });
    }
  });

  // Live Super Admin binary integrity audit (bypasses SHA-256 cache; never mutates historical records)
  // Registered BEFORE /:id/:action so Express never intercepts restore-binary as a generic action.
  app.post('/api/admin/releases/verify-storage', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    if (!auth.isSuperAdmin) {
      res.status(403).json({ error: 'Only authorised Super Administrators may run storage integrity verification.' });
      return;
    }
    const checkedAt = new Date().toISOString();
    const [result, storageHealth] = await Promise.all([
      fetchAdminReleasesWithDiagnostics(auth, { bypassCache: true }),
      storage.probeHealth
        ? storage.probeHealth().catch(() => ({
            provider: storage.provider,
            reachable: false,
            checkedAt,
            detail: 'Storage health probe failed unexpectedly.',
          }))
        : Promise.resolve(null),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    if (result.httpStatus >= 400) {
      res.status(result.httpStatus).json({
        error: result.error || 'Unable to verify release storage.',
        diagnostics: result.diagnostics,
        ...(storageHealth ? { storageHealth } : {}),
      });
      return;
    }

    const summary = {
      checkedAt,
      totalRecords: result.items.length,
      availableCount: result.items.filter((r) => r.integrityStatus === 'available').length,
      missingCount: result.items.filter((r) => r.integrityStatus === 'missing').length,
      integrityFailureCount: result.items.filter((r) => r.integrityStatus === 'integrity_failure').length,
      errorCount: result.items.filter((r) => r.integrityStatus === 'error').length,
      storageProvider: result.diagnostics.storageProvider,
      storageMode: result.diagnostics.storageMode,
      durableAcrossRestarts: result.diagnostics.durableAcrossRestarts,
    };

    const results = result.items.map((r) => ({
      id: r.id,
      versionName: r.versionName,
      versionCode: r.versionCode,
      fileName: r.fileName,
      status: r.status,
      integrityStatus: r.integrityStatus || 'missing',
      sha256Verified: Boolean(r.sha256Verified),
      expectedSha256: r.sha256,
      actualSha256: r.actualSha256 ?? null,
      expectedSizeBytes: r.fileSizeBytes,
      storedSizeBytes: r.storedFileSizeBytes ?? null,
      storageProvider: r.storageProvider,
      checkedAt: r.storageVerifiedAt || checkedAt,
      reason: r.integrityNote || null,
    }));

    await writeAudit(
      projectId,
      databaseId,
      auth,
      'APK_STORAGE_VERIFY',
      'appReleases',
      'all',
      `Verified ${summary.totalRecords} release record(s): ${summary.availableCount} available, ${summary.missingCount} missing, ${summary.integrityFailureCount} integrity failure(s)`
    );

    res.json({
      ok: true,
      summary,
      results,
      items: result.items,
      diagnostics: result.diagnostics,
      ...(storageHealth ? { storageHealth } : {}),
    });
  });

  // Single historical release live verification (Super Admin only; bypasses SHA-256 cache; never mutates historical records)
  app.post('/api/admin/releases/:id/verify', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    if (!auth.isSuperAdmin) {
      res.status(403).json({ error: 'Only authorised Super Administrators may verify historical APK releases.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }
    const existingDoc = await getFirestoreDocRest(projectId, databaseId, auth.token, `appReleases/${id}`);
    if (!existingDoc) {
      res.status(404).json({ error: 'Historical release record not found.' });
      return;
    }
    const release = existingDoc as unknown as AndroidAppRelease;
    const verification = await verifier.verifyBinary(release.fileName, release.sha256, release.fileSizeBytes, {
      bypassCache: true,
    });
    const verifiedRelease = applyVerificationToRelease(release, verification);
    releaseCache.set(id, verifiedRelease);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      release: verifiedRelease,
      verification,
      verificationLabel:
        verification.integrityStatus === 'available' && verification.sha256Verified
          ? 'Restored and Verified'
          : verification.integrityStatus === 'integrity_failure'
          ? 'Verification Failed'
          : verification.integrityStatus === 'missing'
          ? 'Missing Binary'
          : 'Verification Pending',
    });
  });

  // Authorized exact-binary restoration for historical records missing their binary object.
  // Strictly refuses any file whose SHA-256, byte size, or embedded package/version identity does not match the historical Firestore record.
  app.post(
    '/api/admin/releases/:id/restore-binary',
    requireAdmin,
    express.raw({
      type: ['application/octet-stream', 'application/vnd.android.package-archive'],
      limit: '120mb',
    }),
    async (req, res) => {
      const auth = getCaller(req);
      if (!auth.isSuperAdmin) {
        res.status(403).json({ error: 'Only authorised Super Administrators may restore missing APK binaries.' });
        return;
      }
      const id = String(req.params.id || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
        res.status(400).json({ error: 'Invalid release ID.' });
        return;
      }
      const storageStatus = storage.getStatus();
      if (process.env.NODE_ENV === 'production' && !storageStatus.durableAcrossRestarts) {
        res.status(503).json({
          error: 'Durable APK storage is not configured in production. Configure APK_GITHUB_* or APK_S3_* before restoring historical binaries (ephemeral local disk is blocked).',
          errorCodes: ['EPHEMERAL_STORAGE_BLOCKED'],
        });
        return;
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const archiveCheck = isValidApkArchive(buf);
      if (!archiveCheck.valid) {
        res.status(400).json({
          error: `Invalid APK file: ${archiveCheck.reason || 'Uploaded binary must be a valid Android APK archive.'}`,
          errorCodes: ['INVALID_ARCHIVE'],
        });
        return;
      }

      await withReleaseMutationLock(async () => {
        const existingDoc = await getFirestoreDocRest(projectId, databaseId, auth.token, `appReleases/${id}`);
        if (!existingDoc) {
          res.status(404).json({ error: 'Historical release record not found.' });
          return;
        }
        const release = existingDoc as unknown as AndroidAppRelease;
        const objectKey = sanitizeApkObjectKey(release.fileName);
        if (!objectKey) {
          res.status(400).json({ error: 'Historical release has an invalid target APK filename.' });
          return;
        }
        const expectedSha = (release.sha256 || '').trim().toLowerCase();
        const uploadedSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();

        if (!expectedSha || uploadedSha !== expectedSha) {
          res.status(409).json({
            error: `SHA-256 mismatch: uploaded binary (${uploadedSha.slice(0, 12)}…) does not match historical release ${release.id} (${expectedSha.slice(0, 12)}…). Restoration refused to preserve historical integrity.`,
            errorCodes: ['RESTORE_SHA256_MISMATCH'],
            expectedSha256: expectedSha,
            actualSha256: uploadedSha,
          });
          return;
        }
        if (release.fileSizeBytes && buf.byteLength !== release.fileSizeBytes) {
          res.status(409).json({
            error: `Byte-size mismatch: uploaded binary (${buf.byteLength} bytes) does not match historical release ${release.id} (${release.fileSizeBytes} bytes).`,
            errorCodes: ['RESTORE_SIZE_MISMATCH'],
          });
          return;
        }

        // Verify embedded AndroidManifest.xml package identity and version match the historical record
        const inspection = inspectApkBuffer(buf);
        if (inspection.manifest) {
          if (release.packageName && inspection.manifest.packageName !== release.packageName) {
            res.status(409).json({
              error: `Package identity mismatch: APK embeds "${inspection.manifest.packageName}", historical release ${release.id} recorded "${release.packageName}".`,
              errorCodes: ['RESTORE_PACKAGE_MISMATCH'],
            });
            return;
          }
          if (release.versionCode && inspection.manifest.versionCode !== release.versionCode) {
            res.status(409).json({
              error: `Version mismatch: APK embeds versionCode ${inspection.manifest.versionCode}, historical release ${release.id} recorded ${release.versionCode}.`,
              errorCodes: ['RESTORE_VERSION_MISMATCH'],
            });
            return;
          }
        }

        // Only replace missing or corrupted objects; never overwrite an already verified object unnecessarily
        const currentCheck = await verifier.verifyBinary(objectKey, expectedSha, release.fileSizeBytes, {
          bypassCache: true,
        });
        if (currentCheck.integrityStatus === 'available' && currentCheck.sha256Verified) {
          const unchanged = applyVerificationToRelease(release, currentCheck);
          releaseCache.set(id, unchanged);
          res.json({
            ok: true,
            alreadyPresent: true,
            verificationLabel: 'Restored and Verified',
            release: unchanged,
            verification: currentCheck,
          });
          return;
        }

        try {
          // If a corrupted/wrong-hash object exists at the same key, remove it before writing the verified binary
          if (currentCheck.present) {
            await storage.deleteObject(objectKey).catch(() => undefined);
          }
          await storage.putObject(objectKey, buf);
          verifier.clearCache(objectKey);
          const postVerify = await verifier.verifyBinary(objectKey, expectedSha, release.fileSizeBytes, {
            bypassCache: true,
          });
          if (postVerify.integrityStatus !== 'available' || !postVerify.sha256Verified) {
            await storage.deleteObject(objectKey).catch(() => undefined);
            verifier.clearCache(objectKey);
            res.status(500).json({
              error: postVerify.reason || 'Post-restore SHA-256 verification failed.',
              errorCodes: ['POST_RESTORE_VERIFY_FAILED'],
            });
            return;
          }
          const restored = applyVerificationToRelease(release, postVerify);
          releaseCache.set(id, restored);
          lastCacheRefreshMs = 0;

          await writeAudit(
            projectId,
            databaseId,
            auth,
            'APK_BINARY_RESTORE',
            'appReleases',
            id,
            `Restored verified APK binary ${objectKey} (SHA-256 ${expectedSha.slice(0, 12)}…) into ${postVerify.storageProvider} without modifying historical metadata`
          );

          res.json({
            ok: true,
            alreadyPresent: false,
            verificationLabel: 'Restored and Verified',
            release: restored,
            verification: postVerify,
          });
        } catch (err) {
          res.status(502).json({
            error: err instanceof Error ? err.message : 'Unable to restore APK binary to storage.',
            errorCodes: ['RESTORE_STORAGE_FAILED'],
          });
        }
      });
    }
  );

  app.post('/api/admin/releases/:id/:action', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    if (!auth.isSuperAdmin) {
      res.status(403).json({ error: 'Only authorised Super Administrators may approve, publish, or roll back releases.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    const action = String(req.params.action || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !['approve', 'publish', 'rollback'].includes(action)) {
      res.status(400).json({ error: 'Invalid release ID or action.' });
      return;
    }

    await withReleaseMutationLock(async () => {
      const existingDoc = await getFirestoreDocRest(projectId, databaseId, auth.token, `appReleases/${id}`);
      if (!existingDoc) {
        res.status(404).json({ error: 'Release record not found.' });
        return;
      }
      const release = existingDoc as unknown as AndroidAppRelease;
      const nowIso = new Date().toISOString();
      let nextStatus: AndroidAppRelease['status'] = release.status;
      const patchFields: Record<string, FirestoreValue> = {};
      const maskPaths = ['status'];

      const verifyStoredBinaryIntegrity = async (): Promise<{ ok: true } | { ok: false; status: number; error: string }> => {
        const verified = await verifier.verifyBinary(release.fileName, release.sha256, release.fileSizeBytes, {
          bypassCache: true,
        });
        if (verified.integrityStatus === 'missing') {
          return { ok: false, status: 400, error: 'APK binary missing from server storage. Restore or re-upload before proceeding.' };
        }
        if (verified.integrityStatus === 'integrity_failure') {
          return { ok: false, status: 400, error: verified.reason || 'Stored APK SHA-256 or byte-size mismatch detected. Action blocked for security.' };
        }
        if (verified.integrityStatus === 'error') {
          return { ok: false, status: 500, error: verified.reason || 'Unable to verify stored APK integrity.' };
        }
        return { ok: true };
      };

      if (action === 'approve') {
        if (release.status !== 'pending_approval') {
          res.status(400).json({ error: `Cannot approve a release with status "${release.status}". Only pending_approval releases can be approved.` });
          return;
        }
        if (release.signingVerified !== true) {
          res.status(400).json({ error: 'Cannot approve an unverified or debug-signed APK release.' });
          return;
        }
        if (
          release.signingCertSha256 &&
          release.sha256 &&
          release.signingCertSha256.toLowerCase() === release.sha256.toLowerCase()
        ) {
          res.status(400).json({ error: 'Cannot approve release: signingCertSha256 matches APK file SHA-256 instead of an X.509 certificate fingerprint.' });
          return;
        }
        if (EXPECTED_PACKAGE_ID && release.packageName !== EXPECTED_PACKAGE_ID) {
          res.status(400).json({ error: `Cannot approve incompatible package ID "${release.packageName}". Expected "${EXPECTED_PACKAGE_ID}".` });
          return;
        }
        const integrity = await verifyStoredBinaryIntegrity();
        if (!integrity.ok) {
          res.status(integrity.status).json({ error: integrity.error });
          return;
        }
        nextStatus = 'approved';
        patchFields.status = encVal('approved');
        patchFields.approvedBy = encVal(auth.email);
        maskPaths.push('approvedBy');
      } else if (action === 'publish') {
        if (process.env.NODE_ENV === 'production' && !storage.getStatus().durableAcrossRestarts) {
          res.status(503).json({
            error: 'Durable APK storage is not configured in production. Refusing to publish from ephemeral local disk.',
            errorCodes: ['EPHEMERAL_STORAGE_BLOCKED'],
          });
          return;
        }
        if (release.status !== 'approved' && release.status !== 'rolled_back') {
          res.status(400).json({ error: 'Approve the release before publishing.' });
          return;
        }
        if (release.signingVerified !== true) {
          res.status(400).json({ error: 'Cannot publish an unverified or debug-signed APK release.' });
          return;
        }
        if (
          release.signingCertSha256 &&
          release.sha256 &&
          release.signingCertSha256.toLowerCase() === release.sha256.toLowerCase()
        ) {
          res.status(400).json({ error: 'Cannot publish release: signingCertSha256 matches APK file SHA-256 instead of an X.509 certificate fingerprint.' });
          return;
        }
        if (EXPECTED_PACKAGE_ID && release.packageName !== EXPECTED_PACKAGE_ID) {
          res.status(400).json({ error: `Cannot publish incompatible package ID "${release.packageName}". Expected "${EXPECTED_PACKAGE_ID}".` });
          return;
        }
        const integrity = await verifyStoredBinaryIntegrity();
        if (!integrity.ok) {
          res.status(integrity.status).json({ error: integrity.error });
          return;
        }
        nextStatus = 'published';
        patchFields.status = encVal('published');
        patchFields.publishedBy = encVal(auth.email);
        patchFields.publishedAt = encVal(nowIso);
        maskPaths.push('publishedBy', 'publishedAt');
      } else if (action === 'rollback') {
        if (release.status !== 'published') {
          res.status(400).json({ error: 'Only a currently published release can be rolled back.' });
          return;
        }
        nextStatus = 'rolled_back';
        patchFields.status = encVal('rolled_back');
      }

      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: docName(projectId, databaseId, `appReleases/${id}`),
            fields: patchFields,
          },
          updateMask: { fieldPaths: maskPaths },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ];

      const releasesToArchive: AndroidAppRelease[] = [];
      if (action === 'publish') {
        const histResult = await fetchAdminReleasesWithDiagnostics(auth);
        const histAccess = histResult.diagnostics.collectionAccess;
        if (
          histResult.httpStatus >= 400 ||
          histAccess === 'http_403' ||
          histAccess === 'error' ||
          histAccess === 'fallback_published_only'
        ) {
          const denied =
            histAccess === 'http_403' ||
            histAccess === 'fallback_published_only' ||
            histResult.diagnostics.databaseConnection === 'permission_denied';
          res.status(denied ? 403 : 503).json({
            error:
              histResult.error ||
              histResult.diagnostics.note ||
              'Unable to verify full release history in Firestore before publishing. Try again shortly.',
          });
          return;
        }
        const higherPublished = histResult.items
          .filter((other) => other.id && other.id !== id && other.status === 'published' && (other.versionCode || 0) > (release.versionCode || 0))
          .sort((a, b) => (b.versionCode || 0) - (a.versionCode || 0))[0];
        if (higherPublished && !(req.body?.confirmDowngrade === true && req.query.allowRollback === '1')) {
          res.status(409).json({
            error: `Blocked downgrade: versionCode ${release.versionCode} (v${release.versionName}) is lower than currently published versionCode ${higherPublished.versionCode} (v${higherPublished.versionName}).`,
          });
          return;
        }
        for (const other of histResult.items) {
          if (other.id && other.id !== id && other.status === 'published') {
            writes.push({
              update: {
                name: docName(projectId, databaseId, `appReleases/${other.id}`),
                fields: { status: encVal('archived') },
              },
              updateMask: { fieldPaths: ['status'] },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            });
            releasesToArchive.push(other);
          }
        }
      }

      try {
        await commitWrites(projectId, databaseId, auth.token, writes);
        for (const archived of releasesToArchive) {
          releaseCache.set(archived.id, { ...archived, status: 'archived' });
        }
        const updated: AndroidAppRelease = {
          ...release,
          status: nextStatus,
          ...(action === 'approve' ? { approvedBy: auth.email } : {}),
          ...(action === 'publish' ? { publishedBy: auth.email, publishedAt: nowIso } : {}),
        };
        releaseCache.set(id, updated);
        lastCacheRefreshMs = 0;

        // Best-effort deduplicated FCM HTTP v1 push notification on publish
        let fcmDispatch: Awaited<ReturnType<typeof dispatchFcmTopicMessage>> | null = null;
        if (action === 'publish') {
          const fcmStatus = getFcmStatus();
          if (fcmStatus.enabled && fcmStatus.configured) {
            fcmDispatch = await dispatchFcmTopicMessage({
              title: `GovCareer v${release.versionName} Available`,
              body: (release.releaseNotes || 'A new verified GovCareer Android update is ready.').slice(0, 180),
              category: 'app_update',
              deepLink: 'govcareer://update',
              targetTopic: 'app_update',
              dedupeKey: `app_update_v${release.versionCode}_${(release.sha256 || id).slice(0, 8)}`,
            }).catch(() => null);
          }
        }

        await writeAudit(
          projectId,
          databaseId,
          auth,
          `APK_${action.toUpperCase()}`,
          'appReleases',
          id,
          `${action} APK v${release.versionName} (${release.versionCode})${fcmDispatch?.sent ? ' · FCM app_update push sent' : ''}`
        );
        res.json({ ok: true, release: updated, fcmDispatch });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to update release.' });
      }
    });
  });

  // =========================================================================
  // 4. Website-Managed Announcements & Banners (Public Read + Admin CRUD)
  // =========================================================================
  app.get('/api/content/announcements', async (_req, res) => {
    await refreshPublicCaches(projectId, databaseId);
    const nowIso = new Date().toISOString();
    const active = cachedAnnouncements.filter(
      (a) => a.active && (!a.expiresAt || a.expiresAt >= nowIso.slice(0, 10))
    );
    res.json({ items: active, total: active.length });
  });

  app.get('/api/admin/announcements', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    try {
      const items = await listAdminCollectionStrict(projectId, databaseId, 'announcements', auth.token);
      res.json({ items });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to list announcements.' });
    }
  });

  app.post('/api/admin/announcements', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    const parsed = AnnouncementInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid announcement.' });
      return;
    }
    const data = parsed.data;
    if (data.ctaUrl && !isSafePublicUrl(data.ctaUrl) && !data.ctaUrl.startsWith('/')) {
      res.status(400).json({ error: 'CTA URL must be a valid relative path or public http/https URL.' });
      return;
    }
    const id = `ann-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    try {
      await commitWrites(projectId, databaseId, auth.token, [
        {
          update: {
            name: docName(projectId, databaseId, `announcements/${id}`),
            fields: {
              id: encVal(id),
              title: encVal(data.title),
              message: encVal(data.message),
              type: encVal(data.type),
              ctaLabel: encVal(data.ctaLabel || ''),
              ctaUrl: encVal(data.ctaUrl || ''),
              priority: encVal(data.priority),
              active: encVal(data.active),
              showOnHome: encVal(data.showOnHome),
              showInApp: encVal(data.showInApp),
              expiresAt: encVal(data.expiresAt || ''),
              createdBy: encVal(auth.email),
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ]);
      await refreshPublicCaches(projectId, databaseId, true);
      await writeAudit(projectId, databaseId, auth, 'CREATE_ANNOUNCEMENT', 'announcements', id, `Published announcement: ${data.title}`);
      res.status(201).json({ ok: true, id });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to save announcement.' });
    }
  });

  app.delete('/api/admin/announcements/:id', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    const id = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'Invalid announcement ID.' });
      return;
    }
    try {
      await commitWrites(projectId, databaseId, auth.token, [
        { delete: docName(projectId, databaseId, `announcements/${id}`) },
      ]);
      await refreshPublicCaches(projectId, databaseId, true);
      await writeAudit(projectId, databaseId, auth, 'DELETE_ANNOUNCEMENT', 'announcements', id, `Removed announcement ${id}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to delete announcement.' });
    }
  });

  // =========================================================================
  // 5. Push Notification Device Registration & Admin Campaign Staging
  // =========================================================================
  app.post('/api/notifications/register-device', async (req, res) => {
    if (!checkRateLimit(`dev-reg:${req.ip || 'unknown'}`, 30, 60_000)) {
      res.status(429).json({ error: 'Too many device registration requests.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const verified = await verifyUserToken(token);
    if (!verified || !verified.emailVerified) {
      res.status(401).json({ error: 'Verified authentication token required.' });
      return;
    }
    const userDoc = await getFirestoreDocRest(projectId, databaseId, token, `users/${verified.uid}`).catch(() => null);
    if (userDoc && userDoc.accountStatus === 'suspended') {
      res.status(403).json({ error: 'This account is suspended and cannot register devices.' });
      return;
    }
    const parsed = DeviceRegSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid device registration payload.' });
      return;
    }
    const d = parsed.data;
    try {
      await commitWrites(projectId, databaseId, token, [
        {
          update: {
            name: docName(projectId, databaseId, `users/${verified.uid}/devices/${d.deviceId}`),
            fields: {
              deviceId: encVal(d.deviceId),
              userId: encVal(verified.uid),
              platform: encVal(d.platform),
              fcmToken: encVal(d.fcmToken || ''),
              appVersion: encVal(d.appVersion || ''),
              topics: encVal(d.topics || []),
              enabled: encVal(d.enabled),
            },
          },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ]);
      res.json({ ok: true, deviceId: d.deviceId });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to register device.' });
    }
  });

  app.post('/api/notifications/unregister-device', async (req, res) => {
    if (!checkRateLimit(`dev-unreg:${req.ip || 'unknown'}`, 30, 60_000)) {
      res.status(429).json({ error: 'Too many requests.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const verified = await verifyUserToken(token);
    if (!verified || !verified.emailVerified) {
      res.status(401).json({ error: 'Verified authentication token required.' });
      return;
    }
    const deviceId = String(req.body?.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(deviceId)) {
      res.status(400).json({ error: 'Invalid deviceId.' });
      return;
    }
    try {
      await commitWrites(projectId, databaseId, token, [
        {
          update: {
            name: docName(projectId, databaseId, `users/${verified.uid}/devices/${deviceId}`),
            fields: {
              deviceId: encVal(deviceId),
              userId: encVal(verified.uid),
              fcmToken: encVal(''),
              enabled: encVal(false),
            },
          },
          updateMask: { fieldPaths: ['deviceId', 'userId', 'fcmToken', 'enabled'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ]);
      res.json({ ok: true, deviceId });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to unregister device.' });
    }
  });

  app.get('/api/admin/notifications/campaigns', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    try {
      const items = await listAdminCollectionStrict(projectId, databaseId, 'notificationCampaigns', auth.token);
      const fcmStatus = getFcmStatus();
      res.json({
        items,
        fcmConfigured: fcmStatus.enabled && fcmStatus.configured,
        fcmStatus,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to list notification campaigns.' });
    }
  });

  app.post('/api/admin/notifications/campaign', requireAdmin, async (req, res) => {
    const auth = getCaller(req);
    const parsed = CampaignInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid campaign payload.' });
      return;
    }
    const d = parsed.data;
    const fcmStatus = getFcmStatus();
    const fcmConfigured = fcmStatus.enabled && fcmStatus.configured;
    const id = `cmp-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;

    let dispatchResult: Awaited<ReturnType<typeof dispatchFcmTopicMessage>> | null = null;
    if (fcmConfigured) {
      dispatchResult = await dispatchFcmTopicMessage({
        title: d.title,
        body: d.body,
        category: d.category,
        deepLink: d.deepLink,
        targetTopic: d.targetTopic,
        dedupeKey: id,
      });
    }

    const finalStatus: NotificationCampaign['status'] = dispatchResult?.sent
      ? 'sent'
      : dispatchResult && !dispatchResult.sent
      ? 'failed'
      : 'staged';

    const campaign: NotificationCampaign = {
      id,
      title: d.title,
      body: d.body,
      category: d.category,
      deepLink: d.deepLink,
      targetTopic: d.targetTopic,
      status: finalStatus,
      fcmConfigured,
      createdBy: auth.email,
    };

    try {
      await commitWrites(projectId, databaseId, auth.token, [
        {
          update: {
            name: docName(projectId, databaseId, `notificationCampaigns/${id}`),
            fields: {
              id: encVal(campaign.id),
              title: encVal(campaign.title),
              body: encVal(campaign.body),
              category: encVal(campaign.category),
              deepLink: encVal(campaign.deepLink),
              targetTopic: encVal(campaign.targetTopic),
              status: encVal(finalStatus),
              fcmConfigured: encVal(fcmConfigured),
              createdBy: encVal(auth.email),
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ]);
      await writeAudit(
        projectId,
        databaseId,
        auth,
        dispatchResult?.sent ? 'SEND_NOTIFICATION_CAMPAIGN' : 'STAGE_NOTIFICATION_CAMPAIGN',
        'notificationCampaigns',
        id,
        `${dispatchResult?.sent ? 'Sent via FCM HTTP v1' : 'Staged'} notification "${d.title}" for topic ${d.targetTopic}`
      );
      res.status(201).json({
        ok: true,
        campaign,
        dispatch: dispatchResult,
        fcmStatus,
        note: dispatchResult?.sent
          ? `Delivered to FCM HTTP v1 topic "${d.targetTopic}" (attempts: ${dispatchResult.attempts}).`
          : dispatchResult?.error
          ? `Campaign saved, FCM HTTP v1 dispatch failed: ${dispatchResult.error}`
          : `Campaign saved in audit queue. Configure ${fcmStatus.missingVars.join(', ') || 'FCM HTTP v1 credentials'} on the server to enable live push delivery.`,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to save campaign.' });
    }
  });
}
