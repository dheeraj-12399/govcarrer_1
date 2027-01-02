import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import {
  createGitHubReleasesStorageAdapter,
  createLocalDirStorageAdapter,
  createS3CompatibleStorageAdapter,
  MAX_APK_STORAGE_BYTES,
  sanitizeApkObjectKey,
  sanitizeProviderError,
  type ApkObjectMeta,
  type ApkStorageAdapter,
  type ApkStorageRange,
} from '../server/apkStorage.ts';
import { registerPlatformRoutes } from '../server/platformApi.ts';

function buildMinimalAxml(pkg: string, versionName: string, versionCode: number, minSdk = 26, targetSdk = 35): Buffer {
  const strings = ['manifest', 'package', 'versionCode', 'versionName', 'uses-sdk', 'minSdkVersion', 'targetSdkVersion', pkg, versionName];
  const encodedStrings = strings.map((s) => {
    const utf8 = Buffer.from(s, 'utf8');
    return Buffer.concat([Buffer.from([s.length, utf8.length]), utf8, Buffer.from([0])]);
  });
  const offsets: number[] = [];
  let cursor = 0;
  for (const es of encodedStrings) {
    offsets.push(cursor);
    cursor += es.length;
  }
  const stringsBuf = Buffer.concat(encodedStrings);
  const pad = (4 - (stringsBuf.length % 4)) % 4;
  const paddedStrings = pad ? Buffer.concat([stringsBuf, Buffer.alloc(pad)]) : stringsBuf;
  const spSize = 28 + strings.length * 4 + paddedStrings.length;
  const sp = Buffer.alloc(spSize);
  sp.writeUInt16LE(0x0001, 0);
  sp.writeUInt16LE(28, 2);
  sp.writeUInt32LE(spSize, 4);
  sp.writeUInt32LE(strings.length, 8);
  sp.writeUInt32LE(1 << 8, 16);
  sp.writeUInt32LE(28 + strings.length * 4, 20);
  offsets.forEach((off, i) => sp.writeUInt32LE(off, 28 + i * 4));
  paddedStrings.copy(sp, 28 + strings.length * 4);

  const makeStartElem = (
    nameIdx: number,
    attrs: Array<{ nameIdx: number; rawStrIdx: number; valType: number; valData: number }>
  ): Buffer => {
    const total = 16 + 20 + attrs.length * 20;
    const buf = Buffer.alloc(total);
    buf.writeUInt16LE(0x0102, 0);
    buf.writeUInt16LE(16, 2);
    buf.writeUInt32LE(total, 4);
    buf.writeUInt32LE(1, 8);
    buf.writeUInt32LE(0xffffffff, 12);
    buf.writeUInt32LE(0xffffffff, 16);
    buf.writeUInt32LE(nameIdx, 20);
    buf.writeUInt16LE(20, 24);
    buf.writeUInt16LE(20, 26);
    buf.writeUInt16LE(attrs.length, 28);
    attrs.forEach((a, i) => {
      const p = 36 + i * 20;
      buf.writeUInt32LE(0xffffffff, p);
      buf.writeUInt32LE(a.nameIdx, p + 4);
      buf.writeUInt32LE(a.rawStrIdx, p + 8);
      buf.writeUInt16LE(8, p + 12);
      buf[p + 15] = a.valType;
      buf.writeUInt32LE(a.valData, p + 16);
    });
    return buf;
  };

  const manifestElem = makeStartElem(0, [
    { nameIdx: 1, rawStrIdx: 7, valType: 0x03, valData: 7 },
    { nameIdx: 2, rawStrIdx: 0xffffffff, valType: 0x10, valData: versionCode },
    { nameIdx: 3, rawStrIdx: 8, valType: 0x03, valData: 8 },
  ]);
  const usesSdkElem = makeStartElem(4, [
    { nameIdx: 5, rawStrIdx: 0xffffffff, valType: 0x10, valData: minSdk },
    { nameIdx: 6, rawStrIdx: 0xffffffff, valType: 0x10, valData: targetSdk },
  ]);
  const body = Buffer.concat([sp, manifestElem, usesSdkElem]);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(0x00080003, 0);
  header.writeUInt32LE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

function buildApkSigBlockV2(certDer: Buffer): Buffer {
  const certEntry = Buffer.alloc(4 + certDer.length);
  certEntry.writeUInt32LE(certDer.length, 0);
  certDer.copy(certEntry, 4);
  const certs = Buffer.alloc(4 + certEntry.length);
  certs.writeUInt32LE(certEntry.length, 0);
  certEntry.copy(certs, 4);
  const digests = Buffer.alloc(4);
  const signedDataBody = Buffer.concat([digests, certs]);
  const signedData = Buffer.alloc(4 + signedDataBody.length);
  signedData.writeUInt32LE(signedDataBody.length, 0);
  signedDataBody.copy(signedData, 4);
  const signer = Buffer.alloc(4 + signedData.length);
  signer.writeUInt32LE(signedData.length, 0);
  signedData.copy(signer, 4);
  const signers = Buffer.alloc(4 + signer.length);
  signers.writeUInt32LE(signer.length, 0);
  signer.copy(signers, 4);
  const pairLen = 4 + signers.length;
  const pair = Buffer.alloc(8 + pairLen);
  pair.writeBigUInt64LE(BigInt(pairLen), 0);
  pair.writeUInt32LE(0x7109871a, 8);
  signers.copy(pair, 12);
  const blockSizeField = BigInt(pair.length + 8 + 16);
  const out = Buffer.alloc(8 + pair.length + 8 + 16);
  out.writeBigUInt64LE(blockSizeField, 0);
  pair.copy(out, 8);
  out.writeBigUInt64LE(blockSizeField, 8 + pair.length);
  out.write('APK Sig Block 42', 8 + pair.length + 8, 'ascii');
  return out;
}

function buildTestApk(
  certDer: Buffer,
  versionName: string,
  versionCode: number,
  extraSeed = '',
  packageName = 'in.govcareer.app'
): Buffer {
  const entries = [
    { name: 'AndroidManifest.xml', data: buildMinimalAxml(packageName, versionName, versionCode) },
    { name: 'classes.dex', data: Buffer.concat([Buffer.from('dex\n035\0'), Buffer.alloc(1200, 0x41), Buffer.from(extraSeed)]) },
  ];
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nb = Buffer.from(e.name, 'utf8');
    const lh = Buffer.alloc(30 + nb.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(e.data.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    nb.copy(lh, 30);

    const cd = Buffer.alloc(46 + nb.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(e.data.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(nb.length, 28);
    cd.writeUInt32LE(offset, 42);
    nb.copy(cd, 46);
    localParts.push(lh, e.data);
    cdParts.push(cd);
    offset += lh.length + e.data.length;
  }
  const locals = Buffer.concat(localParts);
  const sig = buildApkSigBlockV2(certDer);
  const cd = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(locals.length + sig.length, 16);
  return Buffer.concat([locals, sig, cd, eocd]);
}

function generateCertDer(tmpDir: string): Buffer {
  const key = path.join(tmpDir, 'rel.key');
  const cert = path.join(tmpDir, 'rel.der');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048',
    '-keyout', key, '-out', cert, '-outform', 'DER',
    '-days', '365', '-nodes', '-subj', '/CN=GovCareer Release Test',
  ], { stdio: 'ignore' });
  return fs.readFileSync(cert);
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Simulated durable object store (survives app restarts & wiped local disk!)
function createInMemoryDurableStorage() {
  const objects = new Map<string, { data: Buffer; etag: string }>();
  let failNextPut = false;
  let corruptNextRead = false;
  let deleteCalls: string[] = [];

  const adapter: ApkStorageAdapter = {
    provider: 's3_compatible',
    getStatus() {
      return {
        provider: 's3_compatible',
        storageMode: 's3_compatible',
        durableAcrossRestarts: true,
        configured: true,
        directoryReady: true,
        gcsBucketConfigured: false,
        missingEnvVars: [],
        label: 'Simulated Durable Object Storage',
        note: 'Simulated external object store for tests.',
      };
    },
    async probeHealth() {
      return {
        provider: 's3_compatible',
        reachable: true,
        pushAllowed: true,
        checkedAt: new Date().toISOString(),
        detail: 'Simulated durable object storage reachable.',
      };
    },
    async putObject(key: string, data: Buffer) {
      if (failNextPut) {
        failNextPut = false;
        throw new Error('Simulated storage write failure');
      }
      const etag = `${sha256Hex(data).slice(0, 16)}-${Date.now()}`;
      objects.set(key, { data: Buffer.from(data), etag });
      return { sizeBytes: data.byteLength, etag };
    },
    async headObject(key: string): Promise<ApkObjectMeta> {
      const obj = objects.get(key);
      if (!obj) return { exists: false, sizeBytes: null };
      return { exists: true, sizeBytes: obj.data.byteLength, etag: obj.etag };
    },
    async getObjectStream(key: string, range?: ApkStorageRange | null) {
      const obj = objects.get(key);
      if (!obj) throw new Error('Object not found');
      let slice = range ? obj.data.subarray(range.start, range.end + 1) : obj.data;
      if (corruptNextRead) {
        corruptNextRead = false;
        slice = Buffer.from(slice);
        slice[slice.length - 1] ^= 0xff;
      }
      return Readable.from(slice);
    },
    async deleteObject(key: string) {
      deleteCalls.push(key);
      return objects.delete(key);
    },
  };

  return {
    adapter,
    objects,
    setFailNextPut: (v: boolean) => { failNextPut = v; },
    setCorruptNextRead: (v: boolean) => { corruptNextRead = v; },
    getDeleteCalls: () => deleteCalls,
    clearDeleteCalls: () => { deleteCalls = []; },
  };
}

interface FsFieldVal {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  nullValue?: null;
  timestampValue?: string;
}

function toFsDoc(projectId: string, databaseId: string, col: string, obj: Record<string, unknown>) {
  const fields: Record<string, FsFieldVal> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) fields[k] = { nullValue: null };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number') fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else fields[k] = { stringValue: String(v) };
  }
  return { name: `projects/${projectId}/databases/${databaseId}/documents/${col}/${String(obj.id || obj.uid)}`, fields };
}

function fromFsFields(fields: Record<string, FsFieldVal> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if ('stringValue' in v) out[k] = v.stringValue;
    else if ('integerValue' in v) out[k] = Number(v.integerValue);
    else if ('doubleValue' in v) out[k] = Number(v.doubleValue);
    else if ('booleanValue' in v) out[k] = v.booleanValue;
    else if ('timestampValue' in v) out[k] = v.timestampValue;
    else if ('nullValue' in v) out[k] = null;
  }
  return out;
}

async function startServer(
  storage: ApkStorageAdapter,
  projectId: string,
  databaseId: string
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  const requireAdmin: express.RequestHandler = (req, res, next) => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer super') {
      (req as unknown as { adminAuth: unknown }).adminAuth = {
        uid: 'uid-super', email: 'dheerajchukka886@gmail.com', role: 'super_admin', isSuperAdmin: true, token: 'super',
      };
      next();
      return;
    }
    if (auth === 'Bearer opadmin') {
      (req as unknown as { adminAuth: unknown }).adminAuth = {
        uid: 'uid-op', email: 'op@govcareer.in', role: 'admin', isSuperAdmin: false, token: 'opadmin',
      };
      next();
      return;
    }
    if (auth === 'Bearer user') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.status(401).json({ error: 'Unauthorized' });
  };

  registerPlatformRoutes(app, {
    projectId,
    databaseId,
    storage,
    getSyncStatus: () => ({
      baseUrl: 'https://govcareer.onrender.com',
      connected: true,
      isSyncing: false,
      syncIntervalMinutes: 15,
      endpoints: {
        health: { endpoint: '/api/health', ok: true, statusCode: 200, latencyMs: 10 },
        opportunities: { endpoint: '/api/opportunities', ok: true, statusCode: 200, latencyMs: 10 },
        sources: { endpoint: '/api/sources', ok: true, statusCode: 200, latencyMs: 10 },
        exams: { endpoint: '/api/exams', ok: true, statusCode: 200, latencyMs: 10 },
      },
      totalUpstream: 12,
      totalSynced: 12,
      activeCount: 10,
      archivedCount: 2,
      closingSoonCount: 1,
      sourcesSynced: 3,
      examsSynced: 5,
      newlyImported: 0,
      updatedCount: 0,
      duplicatesSkipped: 0,
      expiredArchived: 0,
      lastAttemptAt: '2027-01-01T00:00:00.000Z',
      lastSuccessAt: '2027-01-01T00:00:00.000Z',
      nextScheduledAt: '2027-01-01T00:15:00.000Z',
      failedSyncCount: 0,
      lastError: null,
      istToday: '2027-01-02',
      upstreamScheduler: {},
      logs: [],
    }),
    requireAdmin,
    verifyUserToken: async (token: string) => {
      if (token === 'suspended-user') return { uid: 'uid-susp', email: 'susp@example.com', emailVerified: true };
      if (token === 'active-user') return { uid: 'uid-act', email: 'act@example.com', emailVerified: true };
      return null;
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function run(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'govcareer-storage-qa-'));
  const projectId = 'skillful-braid-cqvh5';
  const databaseId = 'ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06';
  const certDer = generateCertDer(tmpDir);
  const apkV3 = buildTestApk(certDer, '1.1', 3, 'release-3');
  const apkV4 = buildTestApk(certDer, '1.2', 4, 'release-4');
  const apkV5 = buildTestApk(certDer, '1.3', 5, 'release-5');
  const apkV6 = buildTestApk(certDer, '1.4', 6, 'release-6');
  const shaV3 = sha256Hex(apkV3);

  const fsReleases = new Map<string, Record<string, unknown>>();
  const fsUsers = new Map<string, Record<string, unknown>>([
    ['uid-susp', { uid: 'uid-susp', accountStatus: 'suspended' }],
    ['uid-act', { uid: 'uid-act', accountStatus: 'active' }],
  ]);
  let failNextCommit = false;
  const origFetch = globalThis.fetch;

  const store = createInMemoryDurableStorage();

  // Mock Firestore REST + S3/GitHub endpoints cleanly
  const s3CapturedUrls: Array<{ method: string; url: string; auth: string }> = [];
  const ghCalls: Array<{ method: string; url: string }> = [];
  const ghUploaded = new Map<string, Buffer>();

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    // Firestore REST
    if (urlStr.startsWith('https://firestore.googleapis.com/')) {
      if (urlStr.endsWith(':runQuery')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          structuredQuery?: {
            from?: Array<{ collectionId: string }>;
            where?: { fieldFilter?: { field?: { fieldPath?: string }; value?: FsFieldVal } };
          };
        };
        const col = body.structuredQuery?.from?.[0]?.collectionId;
        if (col === 'appReleases') {
          let docs = Array.from(fsReleases.values());
          const filter = body.structuredQuery?.where?.fieldFilter;
          if (filter?.field?.fieldPath === 'status' && filter.value?.stringValue) {
            docs = docs.filter((d) => d.status === filter.value?.stringValue);
          }
          return new Response(JSON.stringify(docs.map((d) => ({ document: toFsDoc(projectId, databaseId, 'appReleases', d) }))), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (urlStr.endsWith(':commit')) {
        if (failNextCommit) {
          failNextCommit = false;
          return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Simulated Firestore outage' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const body = JSON.parse(String(init?.body || '{}')) as {
          writes?: Array<{
            update?: { name: string; fields?: Record<string, FsFieldVal> };
            updateMask?: { fieldPaths?: string[] };
          }>;
        };
        for (const w of body.writes || []) {
          if (!w.update) continue;
          const m = /documents\/([^/]+)\/([^/]+)$/.exec(w.update.name);
          if (!m) continue;
          const [, col, id] = m;
          if (col === 'appReleases') {
            const decoded = fromFsFields(w.update.fields);
            const prev = fsReleases.get(id) || {};
            if (w.updateMask?.fieldPaths) {
              fsReleases.set(id, { ...prev, ...decoded, id });
            } else {
              fsReleases.set(id, { ...decoded, id, createdAt: new Date().toISOString() });
            }
          }
        }
        return new Response(JSON.stringify({ writeResults: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const docMatch = /documents\/([^/]+)\/([^/?]+)$/.exec(urlStr);
      if (docMatch && method === 'GET') {
        const [, col, id] = docMatch;
        const map = col === 'appReleases' ? fsReleases : col === 'users' ? fsUsers : null;
        const doc = map?.get(id);
        if (!doc) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
        return new Response(JSON.stringify(toFsDoc(projectId, databaseId, col, doc)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }

    // S3 SigV4 mock
    if (urlStr.includes('r2.example.invalid')) {
      const headers = new Headers(init?.headers);
      s3CapturedUrls.push({ method, url: urlStr, auth: headers.get('authorization') || '' });
      if (method === 'PUT') return new Response('', { status: 200, headers: { ETag: '"abc123"' } });
      if (method === 'HEAD') return new Response('', { status: 200, headers: { 'Content-Length': '1234', ETag: '"abc123"' } });
      if (method === 'GET') return new Response(new Uint8Array(Buffer.from('mock-apk-bytes')), { status: 200 });
      if (method === 'DELETE') return new Response(null, { status: 204 });
    }

    // GitHub Releases API mock
    if (urlStr.startsWith('https://api.github.com/') || urlStr.startsWith('https://uploads.github.com/')) {
      ghCalls.push({ method, url: urlStr });
      if (urlStr.endsWith('/releases/tags/apk-binaries')) {
        return new Response(JSON.stringify({
          id: 99,
          upload_url: 'https://uploads.github.com/repos/owner/repo/releases/99/assets{?name,label}',
          assets: Array.from(ghUploaded.entries()).map(([name, data], idx) => ({
            id: 500 + idx,
            name,
            size: data.byteLength,
            url: `https://api.github.com/repos/owner/repo/releases/assets/${500 + idx}`,
            updated_at: '2027-01-02T00:00:00Z',
          })),
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (urlStr.startsWith('https://uploads.github.com/')) {
        const name = new URL(urlStr).searchParams.get('name') || 'unknown.apk';
        const data = Buffer.from(init?.body as Uint8Array);
        ghUploaded.set(name, data);
        return new Response(JSON.stringify({ id: 500, name, size: data.byteLength, updated_at: '2027-01-02T00:00:00Z' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/releases/assets/')) {
        if (method === 'DELETE') {
          ghUploaded.clear();
          return new Response(null, { status: 204 });
        }
        const first = ghUploaded.values().next().value as Buffer | undefined;
        return new Response(first ? new Uint8Array(first) : new Uint8Array(), { status: 200 });
      }
    }

    return origFetch(input as RequestInfo, init);
  }) as typeof fetch;

  let srv = await startServer(store.adapter, projectId, databaseId);
  try {
    // -----------------------------------------------------------------------
    // Helper checks: sanitizeApkObjectKey
    // -----------------------------------------------------------------------
    assert.equal(sanitizeApkObjectKey('../evil.apk'), null);
    assert.equal(sanitizeApkObjectKey('notes.txt'), null);
    assert.equal(sanitizeApkObjectKey('GovCareer-3-abcd1234.apk'), 'GovCareer-3-abcd1234.apk');

    // -----------------------------------------------------------------------
    // TEST 7: Failed storage upload -> NO metadata created in Firestore
    // -----------------------------------------------------------------------
    store.setFailNextPut(true);
    const failUploadRes = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=v3.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV3),
      }
    );
    assert.equal(failUploadRes.status, 502);
    assert.equal(fsReleases.size, 0, 'TEST 7: No Firestore metadata should exist after failed storage upload');

    // -----------------------------------------------------------------------
    // TEST 8: Firestore commit failure after binary stored -> orphan deleted!
    // -----------------------------------------------------------------------
    store.clearDeleteCalls();
    failNextCommit = true;
    const failCommitRes = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=v3.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV3),
      }
    );
    assert.equal(failCommitRes.status, 502);
    assert.equal(fsReleases.size, 0, 'TEST 8: No metadata committed');
    assert.equal(store.objects.size, 0, 'TEST 8: Orphan APK binary must be cleaned up');
    assert.equal(store.getDeleteCalls().length, 1, 'TEST 8: deleteObject must be invoked for orphan cleanup');

    // -----------------------------------------------------------------------
    // Upload corrupted read-back -> aborted & cleaned up
    // -----------------------------------------------------------------------
    store.clearDeleteCalls();
    store.setCorruptNextRead(true);
    const corruptUploadRes = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=v3.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV3),
      }
    );
    assert.equal(corruptUploadRes.status, 500);
    assert.equal(fsReleases.size, 0, 'Corrupted post-write read-back must not commit metadata');
    assert.equal(store.objects.size, 0, 'Corrupted post-write binary must be removed');

    // -----------------------------------------------------------------------
    // TEST 1: Successful upload -> AVAILABLE with sha256Verified: true
    // -----------------------------------------------------------------------
    const okUploadRes = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=GovCareer-1.1.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV3),
      }
    );
    assert.equal(okUploadRes.status, 201);
    const okUpload = (await okUploadRes.json()) as {
      release: { id: string; fileName: string; integrityStatus: string; sha256Verified: boolean; sha256: string };
    };
    assert.equal(okUpload.release.integrityStatus, 'available');
    assert.equal(okUpload.release.sha256Verified, true);
    assert.equal(okUpload.release.sha256, shaV3);
    const relId = okUpload.release.id;
    const fileName = okUpload.release.fileName;

    // -----------------------------------------------------------------------
    // TEST 12: Duplicate upload rejected (409 DUPLICATE_APK)
    // -----------------------------------------------------------------------
    const dupRes = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=dup.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV3),
      }
    );
    assert.equal(dupRes.status, 409);
    const dupJson = (await dupRes.json()) as { errorCodes?: string[] };
    assert.ok(dupJson.errorCodes?.includes('DUPLICATE_APK'));

    // -----------------------------------------------------------------------
    // Approve & publish v3 so download tests run against published release
    // -----------------------------------------------------------------------
    const appRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${relId}/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(appRes.status, 200);
    const pubRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${relId}/publish`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(pubRes.status, 200);

    // -----------------------------------------------------------------------
    // TEST 11: Download SHA-256 matches, MIME valid, Content-Length exact, Range 206 works
    // -----------------------------------------------------------------------
    const dlFull = await origFetch(`${srv.baseUrl}/api/app/releases/download`);
    assert.equal(dlFull.status, 200);
    assert.equal(dlFull.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(dlFull.headers.get('content-length'), String(apkV3.byteLength));
    assert.equal(dlFull.headers.get('x-checksum-sha256'), shaV3);
    const dlBytes = Buffer.from(await dlFull.arrayBuffer());
    assert.equal(sha256Hex(dlBytes), shaV3, 'TEST 11: Downloaded bytes must match stored SHA-256');

    const dlRange = await origFetch(`${srv.baseUrl}/api/app/download/latest`, {
      headers: { Range: 'bytes=0-15' },
    });
    assert.equal(dlRange.status, 206);
    assert.equal(dlRange.headers.get('content-range'), `bytes 0-15/${apkV3.byteLength}`);
    assert.equal((await dlRange.arrayBuffer()).byteLength, 16);

    // -----------------------------------------------------------------------
    // TEST 2: Missing binary -> MISSING (never AVAILABLE), download returns JSON 404
    // -----------------------------------------------------------------------
    store.objects.delete(fileName);
    const missingListRes = await origFetch(`${srv.baseUrl}/api/admin/releases`, {
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(missingListRes.status, 200);
    const missingList = (await missingListRes.json()) as {
      items: Array<{ id: string; integrityStatus: string; binaryPresent: boolean }>;
      diagnostics: { storageStatus: string };
    };
    assert.equal(missingList.items[0].integrityStatus, 'missing');
    assert.equal(missingList.items[0].binaryPresent, false);
    assert.equal(missingList.diagnostics.storageStatus, 'missing_objects');

    const dlMissing = await origFetch(`${srv.baseUrl}/api/app/download/latest`);
    assert.equal(dlMissing.status, 404);
    assert.ok((dlMissing.headers.get('content-type') || '').includes('application/json'));

    // -----------------------------------------------------------------------
    // TEST 3: Tampered / wrong binary hash -> INTEGRITY_FAILURE & download blocked
    // -----------------------------------------------------------------------
    const tampered = Buffer.from(apkV3);
    tampered[tampered.length - 5] ^= 0xaa;
    store.objects.set(fileName, { data: tampered, etag: 'tampered-etag' });
    const tamperVerifyRes = await origFetch(`${srv.baseUrl}/api/admin/releases/verify-storage`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(tamperVerifyRes.status, 200);
    const tamperVerify = (await tamperVerifyRes.json()) as {
      summary: { integrityFailureCount: number; availableCount: number };
      results: Array<{ integrityStatus: string; sha256Verified: boolean }>;
    };
    assert.equal(tamperVerify.summary.integrityFailureCount, 1);
    assert.equal(tamperVerify.results[0].integrityStatus, 'integrity_failure');
    assert.equal(tamperVerify.results[0].sha256Verified, false);

    const dlTampered = await origFetch(`${srv.baseUrl}/api/app/download/latest`);
    assert.equal(dlTampered.status, 503);
    assert.ok((dlTampered.headers.get('content-type') || '').includes('application/json'));

    // -----------------------------------------------------------------------
    // TEST 4: Restore exact binary -> AVAILABLE; wrong binary rejected (409)
    // -----------------------------------------------------------------------
    const wrongRestoreRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${relId}/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(apkV4),
    });
    assert.equal(wrongRestoreRes.status, 409);

    const rightRestoreRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${relId}/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(apkV3),
    });
    assert.equal(rightRestoreRes.status, 200);
    const rightRestore = (await rightRestoreRes.json()) as {
      release: { id: string; status: string; integrityStatus: string; sha256Verified: boolean };
    };
    assert.equal(rightRestore.release.id, relId);
    assert.equal(rightRestore.release.status, 'published', 'Restore must preserve historical status');
    assert.equal(rightRestore.release.integrityStatus, 'available');
    assert.equal(rightRestore.release.sha256Verified, true);

    // -----------------------------------------------------------------------
    // TEST 5 & 6: Server restart + redeploy (brand-new Express instance, cleared cache)
    // -----------------------------------------------------------------------
    await srv.close();
    srv = await startServer(store.adapter, projectId, databaseId);
    const afterRestartRes = await origFetch(`${srv.baseUrl}/api/admin/releases/verify-storage`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(afterRestartRes.status, 200);
    const afterRestart = (await afterRestartRes.json()) as { summary: { availableCount: number; missingCount: number } };
    assert.equal(afterRestart.summary.availableCount, 1);
    assert.equal(afterRestart.summary.missingCount, 0);

    // Also verify local ephemeral adapter loses object if directory wiped (TEST 6 contrast)
    const ephemDir = path.join(tmpDir, 'ephem-disk');
    const ephem = createLocalDirStorageAdapter(ephemDir, false, false);
    assert.equal(ephem.getStatus().durableAcrossRestarts, false);
    await ephem.putObject('test.apk', apkV3);
    assert.equal((await ephem.headObject('test.apk')).exists, true);
    fs.rmSync(ephemDir, { recursive: true, force: true });
    assert.equal((await ephem.headObject('test.apk')).exists, false);

    // -----------------------------------------------------------------------
    // TEST 9 & 10: Unauthorized vs Super Admin verification & restore
    // -----------------------------------------------------------------------
    for (const [hdr, expected] of [
      ['', 401],
      ['Bearer user', 403],
      ['Bearer opadmin', 403],
      ['Bearer super', 200],
    ] as const) {
      const r1 = await origFetch(`${srv.baseUrl}/api/admin/releases/verify-storage`, {
        method: 'POST',
        headers: hdr ? { Authorization: hdr } : {},
      });
      assert.equal(r1.status, expected, `verify-storage expected ${expected} for "${hdr}"`);
    }
    const opRestore = await origFetch(`${srv.baseUrl}/api/admin/releases/${relId}/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer opadmin', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(apkV3),
    });
    assert.equal(opRestore.status, 403);

    // -----------------------------------------------------------------------
    // TEST 13: Concurrent uploads serialized cleanly ([201, 409])
    // -----------------------------------------------------------------------
    const [c1, c2] = await Promise.all([
      origFetch(
        `${srv.baseUrl}/api/admin/releases/upload?fileName=c1.apk&versionName=1.2&versionCode=4&minSupportedVersionCode=1`,
        {
          method: 'POST',
          headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
          body: new Uint8Array(apkV4),
        }
      ),
      origFetch(
        `${srv.baseUrl}/api/admin/releases/upload?fileName=c2.apk&versionName=1.2&versionCode=4&minSupportedVersionCode=1`,
        {
          method: 'POST',
          headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
          body: new Uint8Array(apkV4),
        }
      ),
    ]);
    const codes = [c1.status, c2.status].sort((a, b) => a - b);
    assert.deepEqual(codes, [201, 409], 'TEST 13: Concurrent identical uploads must serialize to [201, 409]');

    // Upload another distinct build v5 + v6 works cleanly
    const u5 = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=v5.apk&versionName=1.3&versionCode=5&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV5),
      }
    );
    assert.equal(u5.status, 201);
    const u6 = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=v6.apk&versionName=1.4&versionCode=6&minSupportedVersionCode=1`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(apkV6),
      }
    );
    assert.equal(u6.status, 201);

    // -----------------------------------------------------------------------
    // Suspension enforcement on device registration endpoint
    // -----------------------------------------------------------------------
    const suspReg = await origFetch(`${srv.baseUrl}/api/notifications/register-device`, {
      method: 'POST',
      headers: { Authorization: 'Bearer suspended-user', 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_1234', platform: 'android', enabled: true }),
    });
    assert.equal(suspReg.status, 403, 'Suspended accounts must be blocked from registering devices');

    const actReg = await origFetch(`${srv.baseUrl}/api/notifications/register-device`, {
      method: 'POST',
      headers: { Authorization: 'Bearer active-user', 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_1234', platform: 'android', enabled: true }),
    });
    assert.equal(actReg.status, 200, 'Active verified accounts can register devices');

    // -----------------------------------------------------------------------
    // S3-Compatible (AWS SigV4) adapter smoke test
    // -----------------------------------------------------------------------
    const s3 = createS3CompatibleStorageAdapter({
      bucket: 'govcareer-apks',
      endpoint: 'https://r2.example.invalid',
      region: 'auto',
      accessKeyId: 'AKIA_TEST_ID',
      secretAccessKey: 'TEST_SECRET_KEY',
      prefix: 'releases',
    });
    assert.equal(s3.getStatus().durableAcrossRestarts, true);
    await s3.putObject('GovCareer-3-abcd1234.apk', Buffer.from('mock-apk-bytes'));
    const s3Head = await s3.headObject('GovCareer-3-abcd1234.apk');
    assert.equal(s3Head.exists, true);
    assert.equal(await s3.deleteObject('GovCareer-3-abcd1234.apk'), true);
    assert.ok(s3CapturedUrls.every((c) => c.auth.startsWith('AWS4-HMAC-SHA256 ')));

    // -----------------------------------------------------------------------
    // GitHub Releases adapter smoke test (free durable option)
    // -----------------------------------------------------------------------
    const gh = createGitHubReleasesStorageAdapter({
      repo: 'owner/repo',
      token: 'ghp_test_token',
      tag: 'apk-binaries',
    });
    assert.equal(gh.getStatus().durableAcrossRestarts, true);
    await gh.putObject('GovCareer-3-abcd1234.apk', Buffer.from('gh-apk-bytes'));
    const ghHead = await gh.headObject('GovCareer-3-abcd1234.apk');
    assert.equal(ghHead.exists, true);
    assert.equal(ghHead.sizeBytes, Buffer.from('gh-apk-bytes').byteLength);
    assert.equal(await gh.deleteObject('GovCareer-3-abcd1234.apk'), true);
    assert.ok(ghCalls.length >= 3);

    // -----------------------------------------------------------------------
    // Hardening tests: token scrubbing, oversize rejection, 401/403/422/429,
    // and live storageHealth in verify-storage + diagnostics
    // -----------------------------------------------------------------------
    const secretTok = 'github_pat_11ABCDEFGH_super_secret_token_value';
    const scrubbed = sanitizeProviderError(
      `Authorization: Bearer ${secretTok} failed with token ${secretTok}`,
      [secretTok]
    );
    assert.ok(!scrubbed.includes(secretTok), 'Token must never survive sanitizeProviderError');
    assert.ok(scrubbed.includes('[REDACTED]'));

    // Verify storageHealth surfaced on verify-storage & diagnostics
    const diagRes = await origFetch(`${srv.baseUrl}/api/admin/releases/diagnostics`, {
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(diagRes.status, 200);
    const diagJson = (await diagRes.json()) as { storageHealth?: { reachable: boolean; provider: string } };
    assert.equal(diagJson.storageHealth?.reachable, true);
    assert.equal(diagJson.storageHealth?.provider, 's3_compatible');

    const vsHealthRes = await origFetch(`${srv.baseUrl}/api/admin/releases/verify-storage`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(vsHealthRes.status, 200);
    const vsHealthJson = (await vsHealthRes.json()) as { storageHealth?: { reachable: boolean } };
    assert.equal(vsHealthJson.storageHealth?.reachable, true);

    // Invalid repo format & missing token rejected upfront
    assert.throws(() => createGitHubReleasesStorageAdapter({ repo: 'invalid', token: 'tok' }));
    assert.throws(() => createGitHubReleasesStorageAdapter({ repo: 'owner/repo', token: '   ' }));

    // Oversize APK rejected before network upload
    const oversized = Buffer.alloc(MAX_APK_STORAGE_BYTES + 1);
    await assert.rejects(
      () => gh.putObject('GovCareer-9-bigfile.apk', oversized),
      /exceeds allowed storage limit/i
    );

    // Mock GitHub 401, 403, 422 race recovery, 429 retry, and probeHealth()
    const baseMockFetch = globalThis.fetch;
    let ghScenario: 'ok' | '401' | '403' | '422_race' | '429_retry' = 'ok';
    let ghAttempts = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      if (urlStr.startsWith('https://api.github.com/repos/owner/healthrepo')) {
        if (ghScenario === '401') {
          return new Response(JSON.stringify({ message: `Bad credentials ${secretTok}` }), { status: 401 });
        }
        if (ghScenario === '403') {
          return new Response(JSON.stringify({ message: `Resource not accessible ${secretTok}` }), { status: 403 });
        }
        if (ghScenario === '422_race') {
          if (urlStr.endsWith('/releases/tags/apk-binaries')) {
            ghAttempts += 1;
            if (ghAttempts === 1) return new Response('', { status: 404 });
            return new Response(
              JSON.stringify({
                id: 123,
                upload_url: 'https://uploads.github.com/repos/owner/healthrepo/releases/123/assets{?name,label}',
                assets: [],
              }),
              { status: 200 }
            );
          }
          if (urlStr.endsWith('/releases') && method === 'POST') {
            return new Response(JSON.stringify({ message: 'already_exists' }), { status: 422 });
          }
        }
        if (ghScenario === '429_retry') {
          ghAttempts += 1;
          if (ghAttempts === 1) {
            return new Response('rate limit', { status: 429, headers: { 'retry-after': '0' } });
          }
          return new Response(
            JSON.stringify({
              id: 124,
              upload_url: 'https://uploads.github.com/repos/owner/healthrepo/releases/124/assets{?name,label}',
              assets: [{ id: 1, name: 'GovCareer-3-abcd1234.apk', size: 123, url: 'https://api.github.com/a/1' }],
            }),
            { status: 200, headers: { 'x-ratelimit-remaining': '4990' } }
          );
        }
        if (urlStr === 'https://api.github.com/repos/owner/healthrepo') {
          return new Response(JSON.stringify({ permissions: { push: true } }), {
            status: 200,
            headers: { 'x-ratelimit-remaining': '4999' },
          });
        }
        if (urlStr.endsWith('/releases/tags/apk-binaries')) {
          return new Response(JSON.stringify({ id: 77, upload_url: 'https://uploads.github.com/u', assets: [{ id: 1, name: 'a.apk', size: 10, url: 'u' }] }), {
            status: 200,
            headers: { 'x-ratelimit-remaining': '4998' },
          });
        }
      }
      return baseMockFetch(input as RequestInfo, init);
    }) as typeof fetch;

    try {
      const ghHealth = createGitHubReleasesStorageAdapter({
        repo: 'owner/healthrepo',
        token: secretTok,
        tag: 'apk-binaries',
      });

      const okHealth = await ghHealth.probeHealth!();
      assert.equal(okHealth.reachable, true);
      assert.equal(okHealth.pushAllowed, true);
      assert.equal(okHealth.releaseTagPresent, true);
      assert.equal(okHealth.assetCount, 1);
      assert.equal(okHealth.rateLimitRemaining, 4998);
      assert.ok(!JSON.stringify(okHealth).includes(secretTok));

      ghScenario = '401';
      const h401 = await ghHealth.probeHealth!();
      assert.equal(h401.reachable, false);
      assert.ok(h401.detail.includes('HTTP 401'));
      assert.ok(!h401.detail.includes(secretTok));

      ghScenario = '403';
      const h403 = await ghHealth.probeHealth!();
      assert.equal(h403.reachable, false);
      assert.ok(h403.detail.includes('HTTP 403'));
      assert.ok(!h403.detail.includes(secretTok));

      ghScenario = '422_race';
      ghAttempts = 0;
      const raceHead = await ghHealth.headObject('GovCareer-3-abcd1234.apk');
      assert.equal(raceHead.exists, false);
      assert.equal(ghAttempts, 2, '422 race on createRelease must re-fetch the tag cleanly');

      ghScenario = '429_retry';
      ghAttempts = 0;
      const ghRetry = createGitHubReleasesStorageAdapter({
        repo: 'owner/healthrepo',
        token: secretTok,
        tag: 'apk-binaries',
      });
      const retryHead = await ghRetry.headObject('GovCareer-3-abcd1234.apk');
      assert.equal(retryHead.exists, true);
      assert.equal(retryHead.sizeBytes, 123);
      assert.equal(ghAttempts, 2, '429 transient error on GET must retry cleanly');
    } finally {
      globalThis.fetch = baseMockFetch;
    }

    // -----------------------------------------------------------------------
    // Historical APK Release Recovery Acceptance Tests (4 exact Firestore IDs)
    // -----------------------------------------------------------------------
    const histApkV1 = buildTestApk(certDer, '1.0', 1, 'hist-original-v1');
    const histApkV2 = buildTestApk(certDer, '2', 2, 'hist-original-v2');
    const histShaV1 = sha256Hex(histApkV1);
    const histShaV2 = sha256Hex(histApkV2);

    const historicalSeed: Array<Record<string, unknown>> = [
      {
        id: 'rel-v2-1798651590175',
        packageName: 'in.govcareer.app',
        versionName: '2',
        versionCode: 2,
        minSupportedVersionCode: 1,
        fileName: 'GovCareer-2-d56cb604.apk',
        fileSizeBytes: histApkV2.byteLength,
        sha256: histShaV2,
        status: 'published',
        downloadCount: 17,
        signingVerified: true,
        uploadedBy: 'dheerajchukka886@gmail.com',
        createdAt: '2026-12-20T09:00:00.000Z',
      },
      {
        id: 'rel-v1-1798635714563',
        packageName: 'in.govcareer.app',
        versionName: '1.0',
        versionCode: 1,
        minSupportedVersionCode: 1,
        fileName: 'GovCareer-1-d56cb604.apk',
        fileSizeBytes: histApkV1.byteLength,
        sha256: histShaV1,
        status: 'archived',
        downloadCount: 5,
        signingVerified: true,
        uploadedBy: 'dheerajchukka886@gmail.com',
        createdAt: '2026-12-18T08:00:00.000Z',
      },
      {
        id: 'rel-v1-1798789884305',
        packageName: 'in.govcareer.app',
        versionName: '1',
        versionCode: 1,
        minSupportedVersionCode: 1,
        fileName: 'GovCareer-1-d56cb604.apk',
        fileSizeBytes: histApkV1.byteLength,
        sha256: histShaV1,
        status: 'archived',
        downloadCount: 2,
        signingVerified: true,
        uploadedBy: '325103310057@gvpce.ac.in',
        createdAt: '2026-12-19T10:00:00.000Z',
      },
      {
        id: 'rel-v1-1798647349306',
        packageName: 'in.govcareer.app',
        versionName: '1.0',
        versionCode: 1,
        minSupportedVersionCode: 1,
        fileName: 'GovCareer-1-d56cb604.apk',
        fileSizeBytes: histApkV1.byteLength,
        sha256: histShaV1,
        status: 'rolled_back',
        downloadCount: 1,
        signingVerified: true,
        uploadedBy: 'dheerajchukka886@gmail.com',
        createdAt: '2026-12-19T12:00:00.000Z',
      },
    ];
    for (const rec of historicalSeed) {
      fsReleases.set(String(rec.id), { ...rec });
    }

    // 1. All 4 historical records report Missing Binary & RBAC enforced on /verify
    for (const rec of historicalSeed) {
      const id = String(rec.id);
      const unauthV = await origFetch(`${srv.baseUrl}/api/admin/releases/${id}/verify`, { method: 'POST' });
      assert.equal(unauthV.status, 401);
      const userV = await origFetch(`${srv.baseUrl}/api/admin/releases/${id}/verify`, {
        method: 'POST',
        headers: { Authorization: 'Bearer user' },
      });
      assert.equal(userV.status, 403);
      const opV = await origFetch(`${srv.baseUrl}/api/admin/releases/${id}/verify`, {
        method: 'POST',
        headers: { Authorization: 'Bearer opadmin' },
      });
      assert.equal(opV.status, 403);
      const superV = await origFetch(`${srv.baseUrl}/api/admin/releases/${id}/verify`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super' },
      });
      assert.equal(superV.status, 200);
      const vj = (await superV.json()) as {
        verificationLabel: string;
        release: { id: string; integrityStatus: string; binaryPresent: boolean };
      };
      assert.equal(vj.release.id, id);
      assert.equal(vj.release.integrityStatus, 'missing');
      assert.equal(vj.release.binaryPresent, false);
      assert.equal(vj.verificationLabel, 'Missing Binary');
    }

    // 2. Wrong file (matching version/newer build), corrupted APK, & non-APK rejected
    const wrongMatch = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(apkV3),
    });
    assert.equal(wrongMatch.status, 409);
    assert.ok(((await wrongMatch.json()) as { errorCodes?: string[] }).errorCodes?.includes('RESTORE_SHA256_MISMATCH'));

    const corruptEocd = Buffer.from(histApkV2);
    corruptEocd[corruptEocd.length - 8] ^= 0x55;
    const corruptEocdResp = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(corruptEocd),
    });
    assert.equal(corruptEocdResp.status, 400);

    const bitFlippedApk = Buffer.from(histApkV2);
    bitFlippedApk[bitFlippedApk.indexOf(Buffer.from('hist-original-v2'))] ^= 0x01;
    const bitFlipResp = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(bitFlippedApk),
    });
    assert.equal(bitFlipResp.status, 409);
    assert.ok(((await bitFlipResp.json()) as { errorCodes?: string[] }).errorCodes?.includes('RESTORE_SHA256_MISMATCH'));

    const notApkResp = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(Buffer.from('not-an-apk-archive')),
    });
    assert.equal(notApkResp.status, 400);

    // 3. Package identity mismatch rejected even when SHA-256 & byte-size match!
    const wrongPkgApk = buildTestApk(certDer, '9.9', 99, 'wrong-pkg-seed');
    const wrongPkgId = 'rel-wrong-pkg-test';
    fsReleases.set(wrongPkgId, {
      id: wrongPkgId,
      packageName: 'in.other.app',
      versionName: '9.9',
      versionCode: 99,
      minSupportedVersionCode: 1,
      fileName: 'WrongPkg-99.apk',
      fileSizeBytes: wrongPkgApk.byteLength,
      sha256: sha256Hex(wrongPkgApk),
      status: 'archived',
      downloadCount: 0,
      signingVerified: true,
      uploadedBy: 'dheerajchukka886@gmail.com',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const pkgMismatchRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${wrongPkgId}/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(wrongPkgApk),
    });
    assert.equal(pkgMismatchRes.status, 409);
    assert.ok(((await pkgMismatchRes.json()) as { errorCodes?: string[] }).errorCodes?.includes('RESTORE_PACKAGE_MISMATCH'));
    fsReleases.delete(wrongPkgId);

    // 4. Version mismatch rejected even when SHA-256 & package match!
    const wrongVerId = 'rel-wrong-ver-test';
    fsReleases.set(wrongVerId, {
      id: wrongVerId,
      packageName: 'in.govcareer.app',
      versionName: '8.0',
      versionCode: 88,
      minSupportedVersionCode: 1,
      fileName: 'WrongVer-88.apk',
      fileSizeBytes: wrongPkgApk.byteLength,
      sha256: sha256Hex(wrongPkgApk),
      status: 'archived',
      downloadCount: 0,
      signingVerified: true,
      uploadedBy: 'dheerajchukka886@gmail.com',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const verMismatchRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${wrongVerId}/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(wrongPkgApk),
    });
    assert.equal(verMismatchRes.status, 409);
    assert.ok(((await verMismatchRes.json()) as { errorCodes?: string[] }).errorCodes?.includes('RESTORE_VERSION_MISMATCH'));
    fsReleases.delete(wrongVerId);

    // 5. Production ephemeral local disk refuses restore-binary (503 EPHEMERAL_STORAGE_BLOCKED)
    const prevNodeEnv = process.env.NODE_ENV;
    const ephemProdDir = path.join(tmpDir, 'ephem-prod');
    const ephemProdSrv = await startServer(createLocalDirStorageAdapter(ephemProdDir, false, false), projectId, databaseId);
    try {
      process.env.NODE_ENV = 'production';
      const blockedRes = await origFetch(
        `${ephemProdSrv.baseUrl}/api/admin/releases/rel-v2-1798651590175/restore-binary`,
        {
          method: 'POST',
          headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
          body: new Uint8Array(histApkV2),
        }
      );
      assert.equal(blockedRes.status, 503);
      assert.ok(((await blockedRes.json()) as { errorCodes?: string[] }).errorCodes?.includes('EPHEMERAL_STORAGE_BLOCKED'));
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      await ephemProdSrv.close();
    }

    // 6. Exact-match restore succeeds on durable store, preserves historical metadata, & survives restart
    const restoreV2 = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/restore-binary`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(histApkV2),
    });
    assert.equal(restoreV2.status, 200);
    const rv2Json = (await restoreV2.json()) as {
      verificationLabel: string;
      release: { id: string; status: string; downloadCount: number; sha256: string; createdAt: string };
    };
    assert.equal(rv2Json.verificationLabel, 'Restored and Verified');
    assert.equal(rv2Json.release.status, 'published');
    assert.equal(rv2Json.release.downloadCount, 17);
    assert.equal(rv2Json.release.sha256, histShaV2);
    assert.equal(rv2Json.release.createdAt, '2026-12-20T09:00:00.000Z');

    // Restart server & verify restored historical record stays Restored and Verified while unrecovered v1 stays Missing Binary
    await srv.close();
    srv = await startServer(store.adapter, projectId, databaseId);
    const postRestartV2 = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/verify`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(postRestartV2.status, 200);
    assert.equal(((await postRestartV2.json()) as { verificationLabel: string }).verificationLabel, 'Restored and Verified');

    const postRestartV1 = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v1-1798635714563/verify`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(postRestartV1.status, 200);
    assert.equal(((await postRestartV1.json()) as { verificationLabel: string }).verificationLabel, 'Missing Binary');

    // Confirm all 4 original historical Firestore records still exist intact
    for (const rec of historicalSeed) {
      const stored = fsReleases.get(String(rec.id));
      assert.ok(stored, `Historical record ${rec.id} must remain preserved`);
      assert.equal(stored.sha256, rec.sha256);
      assert.equal(stored.fileName, rec.fileName);
      assert.equal(stored.status, rec.status);
      assert.equal(stored.downloadCount, rec.downloadCount);
    }

    // TEST 14: Distinct X.509 cert SHA-1 vs SHA-256 vs fileSha256, pin enforcement, package ID validation, and approve/publish RBAC
    const expectedCertSha1 = crypto.createHash('sha1').update(certDer).digest('hex');
    const expectedCertSha256 = crypto.createHash('sha256').update(certDer).digest('hex');
    const candidateV10 = buildTestApk(certDer, '1.10', 10, 'cert-sha1-sha256-check');
    const candidateV10FileSha256 = sha256Hex(candidateV10);

    const valOkRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=v10.apk`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(candidateV10),
    });
    assert.equal(valOkRes.status, 200);
    const valOk = (await valOkRes.json()) as {
      valid: boolean;
      fileSha256: string;
      signing: { certSha1: string; certSha256: string };
      errorCodes: string[];
    };
    assert.equal(valOk.valid, true, `TEST 14: expected valid v10, got errors: ${valOk.errorCodes.join(',')}`);
    assert.equal(valOk.signing.certSha1, expectedCertSha1, 'TEST 14: certSha1 must match X.509 DER SHA-1');
    assert.equal(valOk.signing.certSha256, expectedCertSha256, 'TEST 14: certSha256 must match X.509 DER SHA-256');
    assert.notEqual(valOk.signing.certSha1, valOk.signing.certSha256, 'TEST 14: certSha1 and certSha256 must be distinct');
    assert.notEqual(valOk.signing.certSha256, candidateV10FileSha256, 'TEST 14: certSha256 must not equal APK file SHA-256');

    const wrongPkgCandidate = buildTestApk(certDer, '1.11', 11, 'wrong-pkg-validate', 'com.aistudio.govcareer.vknqrz');
    const valWrongPkgRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=wrong.apk`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(wrongPkgCandidate),
    });
    const valWrongPkg = (await valWrongPkgRes.json()) as { valid: boolean; errorCodes: string[] };
    assert.equal(valWrongPkg.valid, false);
    assert.ok(valWrongPkg.errorCodes.includes('PACKAGE_MISMATCH'), 'TEST 14: wrong package ID must emit PACKAGE_MISMATCH');

    const prevEnvSha1 = process.env.EXPECTED_ANDROID_CERT_SHA1;
    const prevEnvSha256 = process.env.EXPECTED_ANDROID_CERT_SHA256;
    try {
      process.env.EXPECTED_ANDROID_CERT_SHA1 = '00'.repeat(20);
      const valBadSha1Res = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=badsha1.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const valBadSha1 = (await valBadSha1Res.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(valBadSha1.valid, false);
      assert.ok(valBadSha1.errorCodes.includes('CERT_SHA1_MISMATCH'), 'TEST 14: mismatched SHA-1 pin must emit CERT_SHA1_MISMATCH');

      process.env.EXPECTED_ANDROID_CERT_SHA1 = expectedCertSha1;
      process.env.EXPECTED_ANDROID_CERT_SHA256 = 'ff'.repeat(32);
      const valBadSha256Res = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=badsha256.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const valBadSha256 = (await valBadSha256Res.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(valBadSha256.valid, false);
      assert.ok(valBadSha256.errorCodes.includes('CERT_MISMATCH'), 'TEST 14: mismatched SHA-256 pin must emit CERT_MISMATCH');

      process.env.EXPECTED_ANDROID_CERT_SHA256 = expectedCertSha256;
      const valBothMatchRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=bothmatch.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const valBothMatch = (await valBothMatchRes.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(valBothMatch.valid, true, `TEST 14: matching SHA-1 & SHA-256 pins must pass, got ${valBothMatch.errorCodes.join(',')}`);
    } finally {
      if (prevEnvSha1 === undefined) delete process.env.EXPECTED_ANDROID_CERT_SHA1;
      else process.env.EXPECTED_ANDROID_CERT_SHA1 = prevEnvSha1;
      if (prevEnvSha256 === undefined) delete process.env.EXPECTED_ANDROID_CERT_SHA256;
      else process.env.EXPECTED_ANDROID_CERT_SHA256 = prevEnvSha256;
    }

    // Non-Super Admin must be denied approve and publish (403)
    const opApproveRes = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer opadmin' },
    });
    assert.equal(opApproveRes.status, 403, 'TEST 14: opadmin must be forbidden from approving releases');
    const opPublishRes = await origFetch(`${srv.baseUrl}/api/admin/releases/rel-v2-1798651590175/publish`, {
      method: 'POST',
      headers: { Authorization: 'Bearer opadmin' },
    });
    assert.equal(opPublishRes.status, 403, 'TEST 14: opadmin must be forbidden from publishing releases');

    // TEST 15: com.govcareer.app rejection, swapped cert pins, fileSha256 never treated as cert, form metadata ignored, production ephemeral guard
    const legacyPkgCandidate = buildTestApk(certDer, '2.5.0', 12, 'legacy-com-govcareer', 'com.govcareer.app');
    const valLegacyPkgRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=legacy.apk`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
      body: new Uint8Array(legacyPkgCandidate),
    });
    const valLegacyPkg = (await valLegacyPkgRes.json()) as {
      valid: boolean;
      errorCodes: string[];
      expectedFirebaseAndroidAppId: string;
    };
    assert.equal(valLegacyPkg.valid, false);
    assert.ok(valLegacyPkg.errorCodes.includes('PACKAGE_MISMATCH'), 'TEST 15: com.govcareer.app must be rejected with PACKAGE_MISMATCH');
    assert.equal(valLegacyPkg.expectedFirebaseAndroidAppId, '1:54457537717:android:5dde66e6289a7eca979afc');

    // Swapped/malformed expected cert pins and fileSha256 masquerading as certSha256
    try {
      process.env.EXPECTED_ANDROID_CERT_SHA1 = expectedCertSha256; // 64-hex in SHA-1 slot
      const badSha1FmtRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=swapped1.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const badSha1Fmt = (await badSha1FmtRes.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(badSha1Fmt.valid, false);
      assert.ok(badSha1Fmt.errorCodes.includes('INVALID_EXPECTED_CERT_SHA1'), 'TEST 15: 64-hex in SHA-1 env must emit INVALID_EXPECTED_CERT_SHA1');

      delete process.env.EXPECTED_ANDROID_CERT_SHA1;
      process.env.EXPECTED_ANDROID_CERT_SHA256 = expectedCertSha1; // 40-hex in SHA-256 slot
      const badSha256FmtRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=swapped256.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const badSha256Fmt = (await badSha256FmtRes.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(badSha256Fmt.valid, false);
      assert.ok(badSha256Fmt.errorCodes.includes('INVALID_EXPECTED_CERT_SHA256'), 'TEST 15: 40-hex in SHA-256 env must emit INVALID_EXPECTED_CERT_SHA256');

      process.env.EXPECTED_ANDROID_CERT_SHA256 = candidateV10FileSha256; // file SHA-256 must NOT match cert SHA-256
      const fileHashAsCertRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=fileascert.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const fileHashAsCert = (await fileHashAsCertRes.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(fileHashAsCert.valid, false);
      assert.ok(fileHashAsCert.errorCodes.includes('CERT_MISMATCH'), 'TEST 15: APK file SHA-256 must never match X.509 cert SHA-256');
    } finally {
      delete process.env.EXPECTED_ANDROID_CERT_SHA1;
      delete process.env.EXPECTED_ANDROID_CERT_SHA256;
    }

    // Form-supplied packageName / versionName / versionCode / signingCertSha256 must be ignored in favor of embedded APK manifest & cert
    const spoofUploadApk = buildTestApk(certDer, '2.5.0', 12, 'authoritative-manifest-check');
    const spoofUploadRes = await origFetch(
      `${srv.baseUrl}/api/admin/releases/upload?fileName=spoof.apk&packageName=com.govcareer.app&versionName=9.9.9&versionCode=999&minSupportedVersionCode=1&signingCertSha256=${'aa'.repeat(32)}`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(spoofUploadApk),
      }
    );
    assert.equal(spoofUploadRes.status, 201, 'TEST 15: valid in.govcareer.app APK should upload ignoring spoofed query params');
    const spoofUpload = (await spoofUploadRes.json()) as {
      release: { id: string; packageName: string; versionName: string; versionCode: number; signingCertSha256: string; status: string };
    };
    assert.equal(spoofUpload.release.packageName, 'in.govcareer.app');
    assert.equal(spoofUpload.release.versionName, '2.5.0');
    assert.equal(spoofUpload.release.versionCode, 12);
    assert.equal(spoofUpload.release.signingCertSha256, expectedCertSha256);
    assert.equal(spoofUpload.release.status, 'pending_approval', 'TEST 15: upload must never auto-approve or auto-publish');

    // approve/publish must block a release whose signingCertSha256 equals its binary file sha256
    const badCertId = 'rel-cert-eq-filesha';
    fsReleases.set(badCertId, {
      id: badCertId,
      packageName: 'in.govcareer.app',
      versionName: '2.5.1',
      versionCode: 13,
      minSupportedVersionCode: 1,
      isMandatory: false,
      supportedAndroid: 'Android 8.0+ (API 26+)',
      releaseNotes: 'Bad cert test',
      sha256: candidateV10FileSha256,
      fileSizeBytes: candidateV10.byteLength,
      fileName: 'GovCareer-13-badcert.apk',
      signingVerified: true,
      signingCertSha256: candidateV10FileSha256,
      status: 'pending_approval',
      downloadCount: 0,
      uploadedBy: 'dheerajchukka886@gmail.com',
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    });
    const badCertApproveRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${badCertId}/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super' },
    });
    assert.equal(badCertApproveRes.status, 400, 'TEST 15: approve must reject signingCertSha256 === file sha256');
    fsReleases.delete(badCertId);

    // Production ephemeral storage guard must block validate, upload, and publish
    const ephDir = path.join(tmpDir, 'ephemeral-prod-guard');
    const ephAdapter = createLocalDirStorageAdapter(ephDir, false, false);
    const prevNodeEnv15 = process.env.NODE_ENV;
    await srv.close();
    process.env.NODE_ENV = 'production';
    srv = await startServer(ephAdapter, projectId, databaseId);
    try {
      const ephValRes = await origFetch(`${srv.baseUrl}/api/admin/releases/validate?fileName=eph.apk`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      const ephVal = (await ephValRes.json()) as { valid: boolean; errorCodes: string[] };
      assert.equal(ephVal.valid, false);
      assert.ok(ephVal.errorCodes.includes('EPHEMERAL_STORAGE_BLOCKED'), 'TEST 15: production validate must block ephemeral storage');

      const ephUpRes = await origFetch(`${srv.baseUrl}/api/admin/releases/upload?fileName=eph.apk&versionName=2.5.0&versionCode=14&minSupportedVersionCode=1`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super', 'Content-Type': 'application/vnd.android.package-archive' },
        body: new Uint8Array(candidateV10),
      });
      assert.equal(ephUpRes.status, 409);
      assert.ok(((await ephUpRes.json()) as { errorCodes?: string[] }).errorCodes?.includes('EPHEMERAL_STORAGE_BLOCKED'));

      const ephPubRes = await origFetch(`${srv.baseUrl}/api/admin/releases/${spoofUpload.release.id}/publish`, {
        method: 'POST',
        headers: { Authorization: 'Bearer super' },
      });
      assert.equal(ephPubRes.status, 503);
      assert.ok(((await ephPubRes.json()) as { errorCodes?: string[] }).errorCodes?.includes('EPHEMERAL_STORAGE_BLOCKED'));
    } finally {
      if (prevNodeEnv15 === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv15;
    }

    console.log('ALL apkStorageAndRepair tests passed (TEST 1–15 + 4 historical records + suspension + S3 SigV4 + GitHub Releases hardening)!');
  } finally {
    await srv.close();
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
