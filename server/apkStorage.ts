import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import type { ApkIntegrityStatus, ApkStorageProvider } from '../src/types/govcareer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ApkStorageRange {
  start: number;
  end: number;
}

export interface ApkObjectMeta {
  exists: boolean;
  sizeBytes: number | null;
  etag?: string | null;
  mtimeMs?: number | null;
}

export interface ApkStorageStatus {
  provider: ApkStorageProvider;
  storageMode: 's3_compatible' | 'github_releases' | 'gcs_bucket' | 'persistent_env_dir' | 'local_default';
  durableAcrossRestarts: boolean;
  configured: boolean;
  directoryReady: boolean;
  gcsBucketConfigured: boolean;
  missingEnvVars: string[];
  label: string;
  note: string;
}

export const MAX_APK_STORAGE_BYTES = 120 * 1024 * 1024; // 120 MB (matches server express.raw limit)

export interface ApkStorageHealth {
  provider: ApkStorageProvider;
  reachable: boolean;
  pushAllowed?: boolean | null;
  releaseTagPresent?: boolean | null;
  assetCount?: number | null;
  rateLimitRemaining?: number | null;
  checkedAt: string;
  detail: string;
}

export interface ApkStorageAdapter {
  readonly provider: ApkStorageProvider;
  getStatus(): ApkStorageStatus;
  probeHealth?(): Promise<ApkStorageHealth>;
  putObject(key: string, data: Buffer): Promise<{ sizeBytes: number; etag?: string | null }>;
  headObject(key: string): Promise<ApkObjectMeta>;
  getObjectStream(key: string, range?: ApkStorageRange | null): Promise<NodeJS.ReadableStream>;
  deleteObject(key: string): Promise<boolean>;
}

/**
 * Redacts Bearer tokens, AWS credentials, and explicit secret strings from
 * upstream provider error snippets so secrets never leak into logs or responses.
 */
export function sanitizeProviderError(raw: string, secrets: string[] = []): string {
  let out = String(raw || '').replace(/\s+/g, ' ').trim();
  for (const s of secrets) {
    const trimmed = (s || '').trim();
    if (trimmed.length >= 6) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+=/]+/gi, 'Bearer [REDACTED]');
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})\b/g, '[REDACTED]');
  out = out.replace(/Credential=[^,\s]+/gi, 'Credential=[REDACTED]');
  out = out.replace(/Signature=[a-f0-9]{16,}/gi, 'Signature=[REDACTED]');
  return out.slice(0, 180);
}

interface RetryFetchOptions {
  maxRetries?: number;
  timeoutMs?: number;
  retryOnStatuses?: number[];
  baseDelayMs?: number;
}

async function fetchWithRetry(url: string, init: RequestInit, opts: RetryFetchOptions = {}): Promise<Response> {
  const maxRetries = opts.maxRetries ?? 2;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const retryStatuses = opts.retryOnStatuses ?? [429, 502, 503, 504];
  const baseDelayMs = opts.baseDelayMs ?? 200;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        clearTimeout(timer);
        if (attempt < maxRetries && retryStatuses.includes(res.status)) {
          const retryAfterRaw = res.headers.get('retry-after');
          const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
          const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec >= 0 && retryAfterSec <= 5
            ? retryAfterSec * 1000
            : baseDelayMs * Math.pow(2, attempt);
          await res.text().catch(() => undefined);
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        return res;
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt)));
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Upstream storage request failed.');
}

export interface ApkBinaryVerificationResult {
  key: string;
  integrityStatus: ApkIntegrityStatus;
  present: boolean;
  sha256Verified: boolean;
  storedFileSizeBytes: number | null;
  expectedSha256: string;
  actualSha256: string | null;
  storageProvider: ApkStorageProvider;
  durableAcrossRestarts: boolean;
  checkedAt: string;
  reason?: string;
}

/**
 * Sanitizes an APK object filename/key strictly preventing directory traversal,
 * hidden paths, control characters, and non-.apk extensions.
 */
export function sanitizeApkObjectKey(fileName: string): string | null {
  if (typeof fileName !== 'string') return null;
  const trimmed = fileName.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\0')) return null;
  const base = path.basename(trimmed).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!base || base.startsWith('.') || !base.toLowerCase().endsWith('.apk')) return null;
  return base;
}

export function computeStreamSha256(stream: NodeJS.ReadableStream): Promise<{ sha256: string; byteLength: number }> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let byteLength = 0;
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      byteLength += buf.byteLength;
      hash.update(buf);
    });
    stream.on('error', (err) => reject(err));
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), byteLength }));
  });
}

// ============================================================================
// 1. Local Directory Adapter (Persistent disk when APK_STORAGE_DIR mounted,
//    or ephemeral container disk when defaulting to data/apks)
// ============================================================================
export function createLocalDirStorageAdapter(
  rootDir: string,
  fromEnv: boolean,
  gcsEnvPresent = false
): ApkStorageAdapter {
  const resolvedRoot = path.resolve(rootDir);

  const ensureDir = (): void => {
    if (!fs.existsSync(resolvedRoot)) {
      fs.mkdirSync(resolvedRoot, { recursive: true });
    }
  };

  const resolveSafePath = (key: string): string | null => {
    const safeKey = sanitizeApkObjectKey(key);
    if (!safeKey) return null;
    const resolved = path.resolve(resolvedRoot, safeKey);
    if (!resolved.startsWith(resolvedRoot + path.sep)) return null;
    return resolved;
  };

  return {
    provider: fromEnv ? 'persistent_env_dir' : 'local_default',
    getStatus(): ApkStorageStatus {
      const exists = fs.existsSync(resolvedRoot);
      if (fromEnv) {
        return {
          provider: 'persistent_env_dir',
          storageMode: 'persistent_env_dir',
          durableAcrossRestarts: true,
          configured: exists,
          directoryReady: exists,
          gcsBucketConfigured: gcsEnvPresent,
          missingEnvVars: [],
          label: exists ? 'Persistent Dir Ready' : 'Persistent Dir Not Mounted',
          note: exists
            ? 'APK binaries are stored in APK_STORAGE_DIR. Confirm this path is mounted on a persistent disk so files survive redeploys.'
            : 'APK_STORAGE_DIR is set but the directory does not exist or is not mounted yet.',
        };
      }
      return {
        provider: 'local_default',
        storageMode: gcsEnvPresent ? 'gcs_bucket' : 'local_default',
        durableAcrossRestarts: false,
        configured: false,
        directoryReady: exists,
        gcsBucketConfigured: gcsEnvPresent,
        missingEnvVars: ['APK_GITHUB_REPO / APK_GITHUB_TOKEN (free) or APK_S3_BUCKET / APK_S3_ENDPOINT / APK_S3_ACCESS_KEY_ID / APK_S3_SECRET_ACCESS_KEY'],
        label: 'Ephemeral Local Disk',
        note: gcsEnvPresent
          ? 'GCS bucket env var is present, but no GCS upload/download adapter is active. Local disk is ephemeral across Render restarts. Configure GitHub Releases (free, no billing) or S3-compatible storage (e.g. Cloudflare R2) instead.'
          : 'Default local disk (data/apks) is wiped on every Render restart or redeploy. Configure durable free storage via APK_GITHUB_REPO + APK_GITHUB_TOKEN or APK_S3_* environment variables.',
      };
    },
    async probeHealth(): Promise<ApkStorageHealth> {
      const checkedAt = new Date().toISOString();
      const exists = fs.existsSync(resolvedRoot);
      if (!exists) {
        return {
          provider: fromEnv ? 'persistent_env_dir' : 'local_default',
          reachable: false,
          pushAllowed: false,
          checkedAt,
          detail: 'Storage directory does not exist yet.',
        };
      }
      try {
        await fs.promises.access(resolvedRoot, fs.constants.R_OK | fs.constants.W_OK);
        return {
          provider: fromEnv ? 'persistent_env_dir' : 'local_default',
          reachable: true,
          pushAllowed: true,
          checkedAt,
          detail: fromEnv
            ? 'Persistent storage directory is mounted and writable.'
            : 'Local directory is writable, but ephemeral across Render restarts/redeploys.',
        };
      } catch {
        return {
          provider: fromEnv ? 'persistent_env_dir' : 'local_default',
          reachable: false,
          pushAllowed: false,
          checkedAt,
          detail: 'Storage directory exists but is not readable/writable.',
        };
      }
    },
    async putObject(key: string, data: Buffer): Promise<{ sizeBytes: number; etag?: string | null }> {
      const targetPath = resolveSafePath(key);
      if (!targetPath) {
        throw new Error('Invalid APK object key.');
      }
      ensureDir();
      const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      if (!tempPath.startsWith(resolvedRoot + path.sep)) {
        throw new Error('Invalid temporary APK storage path.');
      }
      try {
        await fs.promises.writeFile(tempPath, data);
        await fs.promises.rename(tempPath, targetPath);
        const stat = await fs.promises.stat(targetPath);
        return { sizeBytes: stat.size, etag: `${stat.size}:${Math.trunc(stat.mtimeMs)}` };
      } catch (err) {
        await fs.promises.unlink(tempPath).catch(() => undefined);
        throw err;
      }
    },
    async headObject(key: string): Promise<ApkObjectMeta> {
      const targetPath = resolveSafePath(key);
      if (!targetPath) return { exists: false, sizeBytes: null };
      try {
        const stat = await fs.promises.stat(targetPath);
        if (!stat.isFile() || stat.size <= 0) {
          return { exists: false, sizeBytes: null };
        }
        return {
          exists: true,
          sizeBytes: stat.size,
          etag: `${stat.size}:${Math.trunc(stat.mtimeMs)}`,
          mtimeMs: stat.mtimeMs,
        };
      } catch {
        return { exists: false, sizeBytes: null };
      }
    },
    async getObjectStream(key: string, range?: ApkStorageRange | null): Promise<NodeJS.ReadableStream> {
      const targetPath = resolveSafePath(key);
      if (!targetPath) {
        throw new Error('Invalid APK object key.');
      }
      return range
        ? fs.createReadStream(targetPath, { start: range.start, end: range.end })
        : fs.createReadStream(targetPath);
    },
    async deleteObject(key: string): Promise<boolean> {
      const targetPath = resolveSafePath(key);
      if (!targetPath) return false;
      try {
        await fs.promises.unlink(targetPath);
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ============================================================================
// 2. S3-Compatible Object Storage Adapter (Zero Dependencies, AWS SigV4)
//    Works with Cloudflare R2, Backblaze B2, Supabase Storage S3, MinIO, S3
// ============================================================================
export interface S3CompatibleConfig {
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix?: string;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeRfc3986PathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function buildSigV4Headers(params: {
  method: 'PUT' | 'HEAD' | 'GET' | 'DELETE';
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  contentType?: string;
  contentLength?: number;
  range?: string;
  now?: Date;
}): Record<string, string> {
  const now = params.now || new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';

  const canonicalHeadersMap: Record<string, string> = {
    host: params.url.host,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) canonicalHeadersMap['content-type'] = params.contentType;
  if (params.contentLength !== undefined) canonicalHeadersMap['content-length'] = String(params.contentLength);
  if (params.range) canonicalHeadersMap['range'] = params.range;

  const sortedHeaderKeys = Object.keys(canonicalHeadersMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${canonicalHeadersMap[k].trim()}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalUri = params.url.pathname
    .split('/')
    .map((seg) => encodeRfc3986PathSegment(decodeURIComponent(seg)))
    .join('/');

  const canonicalRequest = [
    params.method,
    canonicalUri || '/',
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': params.payloadHash,
  };
  if (params.contentType) headers['Content-Type'] = params.contentType;
  if (params.contentLength !== undefined) headers['Content-Length'] = String(params.contentLength);
  if (params.range) headers['Range'] = params.range;
  return headers;
}

export function createS3CompatibleStorageAdapter(cfg: S3CompatibleConfig): ApkStorageAdapter {
  const cleanEndpoint = cfg.endpoint.replace(/\/+$/, '');
  const cleanPrefix = (cfg.prefix || 'apks').replace(/^\/+|\/+$/g, '');

  const buildObjectUrl = (key: string): URL => {
    const safeKey = sanitizeApkObjectKey(key);
    if (!safeKey) throw new Error('Invalid APK object key.');
    const pathParts = [cfg.bucket, ...(cleanPrefix ? cleanPrefix.split('/') : []), safeKey]
      .map((p) => encodeRfc3986PathSegment(p))
      .join('/');
    return new URL(`${cleanEndpoint}/${pathParts}`);
  };

  return {
    provider: 's3_compatible',
    getStatus(): ApkStorageStatus {
      return {
        provider: 's3_compatible',
        storageMode: 's3_compatible',
        durableAcrossRestarts: true,
        configured: true,
        directoryReady: true,
        gcsBucketConfigured: false,
        missingEnvVars: [],
        label: 'S3-Compatible Durable Storage',
        note: 'APK binaries persist in external S3-compatible object storage across restarts and redeploys.',
      };
    },
    async probeHealth(): Promise<ApkStorageHealth> {
      const checkedAt = new Date().toISOString();
      try {
        const bucketUrl = new URL(`${cleanEndpoint}/${encodeRfc3986PathSegment(cfg.bucket)}`);
        const headers = buildSigV4Headers({
          method: 'HEAD',
          url: bucketUrl,
          region: cfg.region || 'auto',
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
          payloadHash: sha256Hex(''),
        });
        const res = await fetchWithRetry(bucketUrl.toString(), { method: 'HEAD', headers }, { maxRetries: 1, timeoutMs: 12_000 });
        if (res.ok || res.status === 403 || res.status === 405) {
          return {
            provider: 's3_compatible',
            reachable: res.ok,
            pushAllowed: res.ok ? null : false,
            checkedAt,
            detail: res.ok
              ? 'S3-compatible bucket responded to authenticated HEAD check.'
              : `S3-compatible endpoint reachable but bucket HEAD returned HTTP ${res.status}. Verify bucket permissions.`,
          };
        }
        return {
          provider: 's3_compatible',
          reachable: false,
          checkedAt,
          detail: `S3-compatible bucket health check returned HTTP ${res.status}.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to reach S3-compatible endpoint.';
        return {
          provider: 's3_compatible',
          reachable: false,
          checkedAt,
          detail: sanitizeProviderError(msg, [cfg.accessKeyId, cfg.secretAccessKey]),
        };
      }
    },
    async putObject(key: string, data: Buffer): Promise<{ sizeBytes: number; etag?: string | null }> {
      if (data.byteLength <= 0 || data.byteLength > MAX_APK_STORAGE_BYTES) {
        throw new Error(`APK binary size (${data.byteLength} bytes) exceeds allowed storage limit (${MAX_APK_STORAGE_BYTES} bytes).`);
      }
      const url = buildObjectUrl(key);
      const payloadHash = sha256Hex(data);
      const headers = buildSigV4Headers({
        method: 'PUT',
        url,
        region: cfg.region || 'auto',
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        payloadHash,
        contentType: 'application/vnd.android.package-archive',
        contentLength: data.byteLength,
      });
      const res = await fetchWithRetry(
        url.toString(),
        {
          method: 'PUT',
          headers,
          body: new Uint8Array(data),
        },
        { maxRetries: 1, timeoutMs: 60_000 }
      );
      if (!res.ok) {
        const snippet = sanitizeProviderError(await res.text().catch(() => ''), [cfg.accessKeyId, cfg.secretAccessKey]);
        throw new Error(`Object storage upload failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`);
      }
      return {
        sizeBytes: data.byteLength,
        etag: res.headers.get('etag')?.replace(/"/g, '') || payloadHash,
      };
    },
    async headObject(key: string): Promise<ApkObjectMeta> {
      const url = buildObjectUrl(key);
      const headers = buildSigV4Headers({
        method: 'HEAD',
        url,
        region: cfg.region || 'auto',
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        payloadHash: sha256Hex(''),
      });
      const res = await fetchWithRetry(url.toString(), { method: 'HEAD', headers }, { maxRetries: 2, timeoutMs: 15_000 });
      if (res.status === 404) {
        return { exists: false, sizeBytes: null };
      }
      if (!res.ok) {
        throw new Error(`Object storage HEAD failed (HTTP ${res.status}).`);
      }
      const lenRaw = res.headers.get('content-length');
      const len = lenRaw ? Number(lenRaw) : null;
      const lastMod = res.headers.get('last-modified');
      return {
        exists: true,
        sizeBytes: Number.isFinite(len) && (len as number) > 0 ? (len as number) : null,
        etag: res.headers.get('etag')?.replace(/"/g, '') || null,
        mtimeMs: lastMod ? Date.parse(lastMod) || null : null,
      };
    },
    async getObjectStream(key: string, range?: ApkStorageRange | null): Promise<NodeJS.ReadableStream> {
      const url = buildObjectUrl(key);
      const rangeHeader = range ? `bytes=${range.start}-${range.end}` : undefined;
      const headers = buildSigV4Headers({
        method: 'GET',
        url,
        region: cfg.region || 'auto',
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        payloadHash: sha256Hex(''),
        range: rangeHeader,
      });
      const res = await fetchWithRetry(url.toString(), { method: 'GET', headers }, { maxRetries: 2, timeoutMs: 45_000 });
      if (!res.ok || !res.body) {
        throw new Error(`Object storage download failed (HTTP ${res.status}).`);
      }
      return Readable.fromWeb(res.body as unknown as import('stream/web').ReadableStream<Uint8Array>);
    },
    async deleteObject(key: string): Promise<boolean> {
      const url = buildObjectUrl(key);
      const headers = buildSigV4Headers({
        method: 'DELETE',
        url,
        region: cfg.region || 'auto',
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        payloadHash: sha256Hex(''),
      });
      const res = await fetchWithRetry(url.toString(), { method: 'DELETE', headers }, { maxRetries: 2, timeoutMs: 15_000 });
      return res.ok || res.status === 404;
    },
  };
}

// ============================================================================
// 3. GitHub Releases Asset Storage Adapter (100% Free, Zero Billing Required)
//    Stores APK assets on a single dedicated release tag via GitHub REST API.
// ============================================================================
export interface GitHubReleasesConfig {
  repo: string; // owner/repo
  token: string;
  tag?: string;
}

interface GitHubAsset {
  id: number;
  name: string;
  size: number;
  url: string;
  updated_at?: string;
  digest?: string | null;
}

interface GitHubReleaseResponse {
  id: number;
  upload_url: string;
  assets: GitHubAsset[];
}

export function createGitHubReleasesStorageAdapter(cfg: GitHubReleasesConfig): ApkStorageAdapter {
  const repo = cfg.repo.trim();
  const token = cfg.token.trim();
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('Invalid APK_GITHUB_REPO format. Expected "owner/repo".');
  }
  if (!token) {
    throw new Error('APK_GITHUB_TOKEN is required for GitHub Releases storage.');
  }
  const tag = (cfg.tag || 'apk-binaries').trim();
  const apiBase = `https://api.github.com/repos/${repo}`;
  const commonHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'GovCareer-Release-Server/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  let cachedRelease: { id: number; uploadUrl: string; assets: GitHubAsset[]; fetchedAt: number } | null = null;

  const describeGitHubError = (status: number, operation: string, rawBody = ''): string => {
    const cleanSnippet = sanitizeProviderError(rawBody, [token]);
    if (status === 401) {
      return `GitHub Releases ${operation} failed (HTTP 401): Invalid or expired APK_GITHUB_TOKEN.`;
    }
    if (status === 403) {
      return `GitHub Releases ${operation} failed (HTTP 403): Missing contents:write permission or GitHub API rate limit exceeded.${cleanSnippet ? ` (${cleanSnippet})` : ''}`;
    }
    if (status === 404) {
      return `GitHub Releases ${operation} failed (HTTP 404): Repository "${repo}" not found or token lacks access.`;
    }
    return `GitHub Releases ${operation} failed (HTTP ${status})${cleanSnippet ? `: ${cleanSnippet}` : ''}`;
  };

  const toCachedRelease = (data: GitHubReleaseResponse) => ({
    id: data.id,
    uploadUrl: data.upload_url.replace(/\{\?name,label\}$/, ''),
    assets: Array.isArray(data.assets) ? data.assets : [],
    fetchedAt: Date.now(),
  });

  const getRelease = async (force = false): Promise<{ id: number; uploadUrl: string; assets: GitHubAsset[] }> => {
    if (!force && cachedRelease && Date.now() - cachedRelease.fetchedAt < 15_000) {
      return cachedRelease;
    }
    const res = await fetchWithRetry(
      `${apiBase}/releases/tags/${encodeURIComponent(tag)}`,
      { headers: commonHeaders },
      { maxRetries: 2, timeoutMs: 15_000 }
    );
    if (res.ok) {
      const data = (await res.json()) as GitHubReleaseResponse;
      cachedRelease = toCachedRelease(data);
      return cachedRelease;
    }
    if (res.status === 404) {
      const createRes = await fetchWithRetry(
        `${apiBase}/releases`,
        {
          method: 'POST',
          headers: { ...commonHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tag_name: tag,
            name: 'GovCareer APK Binary Storage',
            body: 'Managed durable storage release tag for verified GovCareer Android APK binaries.',
            draft: false,
            prerelease: false,
          }),
        },
        { maxRetries: 0, timeoutMs: 15_000 }
      );
      if (createRes.status === 422) {
        // Concurrent request may have just created the tag; re-fetch once cleanly.
        const retryTag = await fetchWithRetry(
          `${apiBase}/releases/tags/${encodeURIComponent(tag)}`,
          { headers: commonHeaders },
          { maxRetries: 1, timeoutMs: 15_000 }
        );
        if (retryTag.ok) {
          cachedRelease = toCachedRelease((await retryTag.json()) as GitHubReleaseResponse);
          return cachedRelease;
        }
      }
      if (!createRes.ok) {
        const body = await createRes.text().catch(() => '');
        throw new Error(describeGitHubError(createRes.status, 'tag initialization', body));
      }
      cachedRelease = toCachedRelease((await createRes.json()) as GitHubReleaseResponse);
      return cachedRelease;
    }
    const errBody = await res.text().catch(() => '');
    throw new Error(describeGitHubError(res.status, 'lookup', errBody));
  };

  const findAsset = async (key: string, force = false): Promise<GitHubAsset | null> => {
    const safeKey = sanitizeApkObjectKey(key);
    if (!safeKey) return null;
    const rel = await getRelease(force);
    return rel.assets.find((a) => a.name === safeKey) || null;
  };

  return {
    provider: 'github_releases',
    getStatus(): ApkStorageStatus {
      return {
        provider: 'github_releases',
        storageMode: 'github_releases',
        durableAcrossRestarts: true,
        configured: true,
        directoryReady: true,
        gcsBucketConfigured: false,
        missingEnvVars: [],
        label: 'GitHub Releases Durable Storage',
        note: `APK binaries persist as release assets on GitHub (${repo}, tag "${tag}") and survive Render restarts and redeploys.`,
      };
    },
    async probeHealth(): Promise<ApkStorageHealth> {
      const checkedAt = new Date().toISOString();
      try {
        const repoRes = await fetchWithRetry(apiBase, { headers: commonHeaders }, { maxRetries: 1, timeoutMs: 12_000 });
        const rlHeader = repoRes.headers.get('x-ratelimit-remaining');
        const rateLimitRemaining = rlHeader !== null && /^\d+$/.test(rlHeader) ? Number(rlHeader) : null;
        if (!repoRes.ok) {
          const body = await repoRes.text().catch(() => '');
          return {
            provider: 'github_releases',
            reachable: false,
            pushAllowed: false,
            releaseTagPresent: null,
            assetCount: null,
            rateLimitRemaining,
            checkedAt,
            detail: describeGitHubError(repoRes.status, 'health check', body),
          };
        }
        const repoJson = (await repoRes.json()) as { permissions?: { push?: boolean } };
        const pushAllowed = typeof repoJson.permissions?.push === 'boolean' ? repoJson.permissions.push : null;

        const tagRes = await fetchWithRetry(
          `${apiBase}/releases/tags/${encodeURIComponent(tag)}`,
          { headers: commonHeaders },
          { maxRetries: 1, timeoutMs: 12_000 }
        );
        const tagRl = tagRes.headers.get('x-ratelimit-remaining');
        const finalRl = tagRl !== null && /^\d+$/.test(tagRl) ? Number(tagRl) : rateLimitRemaining;
        if (tagRes.ok) {
          const tagJson = (await tagRes.json()) as GitHubReleaseResponse;
          const assetCount = Array.isArray(tagJson.assets) ? tagJson.assets.length : 0;
          return {
            provider: 'github_releases',
            reachable: true,
            pushAllowed,
            releaseTagPresent: true,
            assetCount,
            rateLimitRemaining: finalRl,
            checkedAt,
            detail: `GitHub repo "${repo}" reachable; tag "${tag}" exists with ${assetCount} asset(s).${pushAllowed === false ? ' Token lacks push/write permission.' : ''}`,
          };
        }
        if (tagRes.status === 404) {
          return {
            provider: 'github_releases',
            reachable: true,
            pushAllowed,
            releaseTagPresent: false,
            assetCount: 0,
            rateLimitRemaining: finalRl,
            checkedAt,
            detail: `GitHub repo "${repo}" reachable; release tag "${tag}" will be created automatically on first verified upload.`,
          };
        }
        const tagBody = await tagRes.text().catch(() => '');
        return {
          provider: 'github_releases',
          reachable: false,
          pushAllowed,
          releaseTagPresent: null,
          assetCount: null,
          rateLimitRemaining: finalRl,
          checkedAt,
          detail: describeGitHubError(tagRes.status, 'release tag check', tagBody),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to reach GitHub API.';
        return {
          provider: 'github_releases',
          reachable: false,
          pushAllowed: null,
          releaseTagPresent: null,
          assetCount: null,
          rateLimitRemaining: null,
          checkedAt,
          detail: sanitizeProviderError(msg, [token]),
        };
      }
    },
    async putObject(key: string, data: Buffer): Promise<{ sizeBytes: number; etag?: string | null }> {
      const safeKey = sanitizeApkObjectKey(key);
      if (!safeKey) throw new Error('Invalid APK object key.');
      if (data.byteLength <= 0 || data.byteLength > MAX_APK_STORAGE_BYTES) {
        throw new Error(`APK binary size (${data.byteLength} bytes) exceeds allowed storage limit (${MAX_APK_STORAGE_BYTES} bytes).`);
      }
      const rel = await getRelease(true);
      const existing = rel.assets.find((a) => a.name === safeKey);
      if (existing) {
        throw new Error(`Asset "${safeKey}" already exists in GitHub Release storage.`);
      }
      const uploadUrl = `${rel.uploadUrl}?name=${encodeURIComponent(safeKey)}`;
      const res = await fetchWithRetry(
        uploadUrl,
        {
          method: 'POST',
          headers: {
            ...commonHeaders,
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Length': String(data.byteLength),
          },
          body: new Uint8Array(data),
        },
        { maxRetries: 0, timeoutMs: 90_000 }
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(describeGitHubError(res.status, 'asset upload', body));
      }
      const uploaded = (await res.json()) as GitHubAsset;
      cachedRelease = null;
      return {
        sizeBytes: uploaded.size || data.byteLength,
        etag: `${uploaded.id}:${uploaded.size}:${uploaded.updated_at || ''}`,
      };
    },
    async headObject(key: string): Promise<ApkObjectMeta> {
      const asset = await findAsset(key, false);
      if (!asset || asset.size <= 0) {
        return { exists: false, sizeBytes: null };
      }
      return {
        exists: true,
        sizeBytes: asset.size,
        etag: `${asset.id}:${asset.size}:${asset.updated_at || ''}`,
        mtimeMs: asset.updated_at ? Date.parse(asset.updated_at) || null : null,
      };
    },
    async getObjectStream(key: string, range?: ApkStorageRange | null): Promise<NodeJS.ReadableStream> {
      let asset = await findAsset(key, false);
      if (!asset) {
        throw new Error('APK binary asset not found in GitHub Releases storage.');
      }
      const headers: Record<string, string> = {
        ...commonHeaders,
        Accept: 'application/octet-stream',
      };
      if (range) headers.Range = `bytes=${range.start}-${range.end}`;
      let res = await fetchWithRetry(
        asset.url,
        { method: 'GET', headers, redirect: 'follow' },
        { maxRetries: 2, timeoutMs: 45_000 }
      );
      // Recover once if cached asset ID became stale
      if (res.status === 404) {
        asset = await findAsset(key, true);
        if (!asset) {
          throw new Error('APK binary asset not found in GitHub Releases storage.');
        }
        res = await fetchWithRetry(
          asset.url,
          { method: 'GET', headers, redirect: 'follow' },
          { maxRetries: 1, timeoutMs: 45_000 }
        );
      }
      if ((res.status !== 200 && res.status !== 206) || !res.body) {
        throw new Error(describeGitHubError(res.status, 'asset download'));
      }
      return Readable.fromWeb(res.body as unknown as import('stream/web').ReadableStream<Uint8Array>);
    },
    async deleteObject(key: string): Promise<boolean> {
      const asset = await findAsset(key, true);
      if (!asset) return true;
      const res = await fetchWithRetry(
        `${apiBase}/releases/assets/${asset.id}`,
        {
          method: 'DELETE',
          headers: commonHeaders,
        },
        { maxRetries: 2, timeoutMs: 15_000 }
      );
      cachedRelease = null;
      return res.ok || res.status === 404;
    },
  };
}

// ============================================================================
// 4. Default Environment Selector & Integrity Verifier with Caching
// ============================================================================
export function createDefaultApkStorage(): ApkStorageAdapter {
  const s3Bucket = (process.env.APK_S3_BUCKET || '').trim();
  const s3Endpoint = (process.env.APK_S3_ENDPOINT || '').trim();
  const s3AccessKey = (process.env.APK_S3_ACCESS_KEY_ID || '').trim();
  const s3SecretKey = (process.env.APK_S3_SECRET_ACCESS_KEY || '').trim();
  const s3Region = (process.env.APK_S3_REGION || 'auto').trim();
  const s3Prefix = (process.env.APK_S3_PREFIX || 'apks').trim();

  if (s3Bucket && s3Endpoint && s3AccessKey && s3SecretKey) {
    return createS3CompatibleStorageAdapter({
      bucket: s3Bucket,
      endpoint: s3Endpoint,
      region: s3Region,
      accessKeyId: s3AccessKey,
      secretAccessKey: s3SecretKey,
      prefix: s3Prefix,
    });
  }

  const ghRepo = (process.env.APK_GITHUB_REPO || '').trim();
  const ghToken = (process.env.APK_GITHUB_TOKEN || '').trim();
  const ghTag = (process.env.APK_GITHUB_RELEASE_TAG || 'apk-binaries').trim();
  if (ghRepo && ghToken && /^[^/\s]+\/[^/\s]+$/.test(ghRepo)) {
    return createGitHubReleasesStorageAdapter({
      repo: ghRepo,
      token: ghToken,
      tag: ghTag,
    });
  }

  const gcsEnvPresent = Boolean(
    (process.env.GCS_BUCKET && process.env.GCS_BUCKET.trim()) ||
    (process.env.APK_GCS_BUCKET && process.env.APK_GCS_BUCKET.trim())
  );
  const envDir = (process.env.APK_STORAGE_DIR || '').trim();
  const dir = envDir ? path.resolve(envDir) : path.resolve(__dirname, '..', 'data', 'apks');
  return createLocalDirStorageAdapter(dir, Boolean(envDir), gcsEnvPresent);
}

interface CachedDigestEntry {
  validator: string;
  sha256: string;
  byteLength: number;
}

export function createApkIntegrityVerifier(storage: ApkStorageAdapter) {
  const digestCache = new Map<string, CachedDigestEntry>();

  const clearCache = (key?: string): void => {
    if (key) digestCache.delete(key);
    else digestCache.clear();
  };

  const verifyBinary = async (
    fileName: string,
    expectedSha256: string,
    expectedSizeBytes?: number | null,
    opts?: { bypassCache?: boolean }
  ): Promise<ApkBinaryVerificationResult> => {
    const checkedAt = new Date().toISOString();
    const status = storage.getStatus();
    const safeKey = sanitizeApkObjectKey(fileName);
    const normExpectedSha = (expectedSha256 || '').trim().toLowerCase();

    if (!safeKey) {
      return {
        key: String(fileName || ''),
        integrityStatus: 'missing',
        present: false,
        sha256Verified: false,
        storedFileSizeBytes: null,
        expectedSha256: normExpectedSha,
        actualSha256: null,
        storageProvider: status.provider,
        durableAcrossRestarts: status.durableAcrossRestarts,
        checkedAt,
        reason: 'Invalid APK filename or object key.',
      };
    }

    try {
      const meta = await storage.headObject(safeKey);
      if (!meta.exists || !meta.sizeBytes || meta.sizeBytes <= 0) {
        digestCache.delete(safeKey);
        return {
          key: safeKey,
          integrityStatus: 'missing',
          present: false,
          sha256Verified: false,
          storedFileSizeBytes: null,
          expectedSha256: normExpectedSha,
          actualSha256: null,
          storageProvider: status.provider,
          durableAcrossRestarts: status.durableAcrossRestarts,
          checkedAt,
          reason: `APK binary object "${safeKey}" was not found in ${status.label}.`,
        };
      }

      if (expectedSizeBytes && expectedSizeBytes > 0 && meta.sizeBytes !== expectedSizeBytes) {
        digestCache.delete(safeKey);
        return {
          key: safeKey,
          integrityStatus: 'integrity_failure',
          present: true,
          sha256Verified: false,
          storedFileSizeBytes: meta.sizeBytes,
          expectedSha256: normExpectedSha,
          actualSha256: null,
          storageProvider: status.provider,
          durableAcrossRestarts: status.durableAcrossRestarts,
          checkedAt,
          reason: `Stored binary size (${meta.sizeBytes} bytes) does not match recorded size (${expectedSizeBytes} bytes).`,
        };
      }

      const validator = `${meta.sizeBytes}:${meta.etag || ''}:${meta.mtimeMs || ''}`;
      let actualSha256: string;
      let actualByteLength: number;
      const cached = digestCache.get(safeKey);

      if (!opts?.bypassCache && cached && cached.validator === validator) {
        actualSha256 = cached.sha256;
        actualByteLength = cached.byteLength;
      } else {
        const stream = await storage.getObjectStream(safeKey);
        const computed = await computeStreamSha256(stream);
        actualSha256 = computed.sha256.toLowerCase();
        actualByteLength = computed.byteLength;
        digestCache.set(safeKey, {
          validator,
          sha256: actualSha256,
          byteLength: actualByteLength,
        });
      }

      if (expectedSizeBytes && expectedSizeBytes > 0 && actualByteLength !== expectedSizeBytes) {
        return {
          key: safeKey,
          integrityStatus: 'integrity_failure',
          present: true,
          sha256Verified: false,
          storedFileSizeBytes: actualByteLength,
          expectedSha256: normExpectedSha,
          actualSha256,
          storageProvider: status.provider,
          durableAcrossRestarts: status.durableAcrossRestarts,
          checkedAt,
          reason: `Streamed binary size (${actualByteLength} bytes) does not match recorded size (${expectedSizeBytes} bytes).`,
        };
      }

      if (normExpectedSha && actualSha256 !== normExpectedSha) {
        return {
          key: safeKey,
          integrityStatus: 'integrity_failure',
          present: true,
          sha256Verified: false,
          storedFileSizeBytes: actualByteLength,
          expectedSha256: normExpectedSha,
          actualSha256,
          storageProvider: status.provider,
          durableAcrossRestarts: status.durableAcrossRestarts,
          checkedAt,
          reason: `SHA-256 mismatch: stored binary hashes to ${actualSha256.slice(0, 12)}…, expected ${normExpectedSha.slice(0, 12)}….`,
        };
      }

      return {
        key: safeKey,
        integrityStatus: 'available',
        present: true,
        sha256Verified: Boolean(normExpectedSha && actualSha256 === normExpectedSha),
        storedFileSizeBytes: actualByteLength,
        expectedSha256: normExpectedSha,
        actualSha256,
        storageProvider: status.provider,
        durableAcrossRestarts: status.durableAcrossRestarts,
        checkedAt,
      };
    } catch (err) {
      return {
        key: safeKey,
        integrityStatus: 'error',
        present: false,
        sha256Verified: false,
        storedFileSizeBytes: null,
        expectedSha256: normExpectedSha,
        actualSha256: null,
        storageProvider: status.provider,
        durableAcrossRestarts: status.durableAcrossRestarts,
        checkedAt,
        reason: err instanceof Error ? err.message : 'Unable to verify stored APK binary.',
      };
    }
  };

  return { verifyBinary, clearCache };
}
