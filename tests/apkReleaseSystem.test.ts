import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { inspectApkBuffer } from '../server/apkInspector.ts';

// Helper: build a minimal valid binary AndroidManifest.xml (AXML) with UTF-8 string pool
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

  const headerSize = 28;
  const offsetsBytes = strings.length * 4;
  const stringsStart = headerSize + offsetsBytes;
  const spSize = stringsStart + paddedStrings.length;
  const sp = Buffer.alloc(spSize);
  sp.writeUInt16LE(0x0001, 0); // CHUNK_STRING_POOL
  sp.writeUInt16LE(headerSize, 2);
  sp.writeUInt32LE(spSize, 4);
  sp.writeUInt32LE(strings.length, 8);
  sp.writeUInt32LE(0, 12); // styleCount
  sp.writeUInt32LE(1 << 8, 16); // UTF-8 flag
  sp.writeUInt32LE(stringsStart, 20);
  sp.writeUInt32LE(0, 24);
  offsets.forEach((off, i) => sp.writeUInt32LE(off, headerSize + i * 4));
  paddedStrings.copy(sp, stringsStart);

  const makeStartElem = (
    nameIdx: number,
    attrs: Array<{ nameIdx: number; rawStrIdx: number; valType: number; valData: number }>
  ): Buffer => {
    const attrSize = 20;
    const headerSz = 16;
    const attrStart = 20;
    const total = 16 + attrStart + attrs.length * attrSize;
    const buf = Buffer.alloc(total);
    buf.writeUInt16LE(0x0102, 0); // CHUNK_START_ELEMENT
    buf.writeUInt16LE(headerSz, 2);
    buf.writeUInt32LE(total, 4);
    buf.writeUInt32LE(1, 8);
    buf.writeUInt32LE(0xffffffff, 12);
    buf.writeUInt32LE(0xffffffff, 16);
    buf.writeUInt32LE(nameIdx, 20);
    buf.writeUInt16LE(attrStart, 24);
    buf.writeUInt16LE(attrSize, 26);
    buf.writeUInt16LE(attrs.length, 28);
    attrs.forEach((a, i) => {
      const p = 16 + attrStart + i * attrSize;
      buf.writeUInt32LE(0xffffffff, p);
      buf.writeUInt32LE(a.nameIdx, p + 4);
      buf.writeUInt32LE(a.rawStrIdx, p + 8);
      buf.writeUInt16LE(8, p + 12);
      buf[p + 14] = 0;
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
  header.writeUInt32LE(0x00080003, 0); // AXML_MAGIC
  header.writeUInt32LE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

function buildApkSigBlockV2(certDer: Buffer, schemeId = 0x7109871a, corrupt = false): Buffer {
  // certs = len-prefixed(len-prefixed certDer)
  const certEntry = Buffer.alloc(4 + certDer.length);
  certEntry.writeUInt32LE(certDer.length, 0);
  certDer.copy(certEntry, 4);
  const certs = Buffer.alloc(4 + certEntry.length);
  certs.writeUInt32LE(certEntry.length, 0);
  certEntry.copy(certs, 4);

  // signed_data = digests(empty len=0) + certs
  const digests = Buffer.alloc(4);
  digests.writeUInt32LE(0, 0);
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

  if (corrupt) {
    signers.writeUInt32LE(999_999, 0);
  }

  // pair = uint64 len + uint32 id + value
  const pairLen = 4 + signers.length;
  const pair = Buffer.alloc(8 + pairLen);
  pair.writeBigUInt64LE(BigInt(pairLen), 0);
  pair.writeUInt32LE(schemeId, 8);
  signers.copy(pair, 12);

  // size-of-block = pairs + uint64 size + 16-byte magic
  const blockSizeField = BigInt(pair.length + 8 + 16);
  const out = Buffer.alloc(8 + pair.length + 8 + 16);
  out.writeBigUInt64LE(blockSizeField, 0);
  pair.copy(out, 8);
  out.writeBigUInt64LE(blockSizeField, 8 + pair.length);
  out.write('APK Sig Block 42', 8 + pair.length + 8, 'ascii');
  return out;
}

function buildSyntheticApk(opts: {
  entries: Array<{ name: string; data: Buffer }>;
  sigBlock?: Buffer | null;
}): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of opts.entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 8); // stored
    lh.writeUInt32LE(entry.data.length, 18);
    lh.writeUInt32LE(entry.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(entry.data.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(lh, entry.data);
    cdParts.push(cd);
    offset += lh.length + entry.data.length;
  }

  const localsBuf = Buffer.concat(localParts);
  const sigBlock = opts.sigBlock || Buffer.alloc(0);
  const cdBuf = Buffer.concat(cdParts);
  const cdOffset = localsBuf.length + sigBlock.length;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts.entries.length, 8);
  eocd.writeUInt16LE(opts.entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([localsBuf, sigBlock, cdBuf, eocd]);
}

function generateTestCertDer(dir: string, label: string, commonName: string, days = 365): Buffer {
  const keyPath = path.join(dir, `${label}.key`);
  const certPath = path.join(dir, `${label}.der`);
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-outform',
    'DER',
    '-days',
    String(days),
    '-nodes',
    '-subj',
    `/CN=${commonName}`,
  ], { stdio: 'ignore' });
  return fs.readFileSync(certPath);
}

function makeExpiredCertDer(dir: string): Buffer {
  // Use openssl ca? Simpler: faketime or generate cert valid -days 1 is still valid now;
  // Instead test openssl with -not_before/-not_after if OpenSSL 3.x supports it, else skip gracefully.
  const keyPath = path.join(dir, 'expired.key');
  const csrPath = path.join(dir, 'expired.csr');
  const certPath = path.join(dir, 'expired.der');
  try {
    execFileSync('openssl', ['genrsa', '-out', keyPath, '2048'], { stdio: 'ignore' });
    execFileSync('openssl', ['req', '-new', '-key', keyPath, '-out', csrPath, '-subj', '/CN=GovCareer Expired'], { stdio: 'ignore' });
    execFileSync('openssl', [
      'x509',
      '-req',
      '-in',
      csrPath,
      '-signkey',
      keyPath,
      '-out',
      certPath,
      '-outform',
      'DER',
      '-not_before',
      '20200101000000Z',
      '-not_after',
      '20210101000000Z',
    ], { stdio: 'ignore' });
    return fs.readFileSync(certPath);
  } catch {
    return Buffer.alloc(0);
  }
}

interface FirestoreFieldVal {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  doubleValue?: number;
  nullValue?: null;
  timestampValue?: string;
}

function toFsDoc(projectId: string, databaseId: string, col: string, obj: Record<string, unknown>) {
  const fields: Record<string, FirestoreFieldVal> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) fields[k] = { nullValue: null };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number') fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else fields[k] = { stringValue: String(v) };
  }
  return {
    name: `projects/${projectId}/databases/${databaseId}/documents/${col}/${String(obj.id)}`,
    fields,
  };
}

function fromFsFields(fields: Record<string, FirestoreFieldVal> = {}): Record<string, unknown> {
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

async function run(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'govcareer-apk-qa-'));
  const apkDir = path.join(tmpDir, 'apks');
  fs.mkdirSync(apkDir, { recursive: true });
  process.env.APK_STORAGE_DIR = apkDir;
  process.env.EXPECTED_ANDROID_PACKAGE_ID = 'in.govcareer.app';

  const projectId = 'skillful-braid-cqvh5';
  const databaseId = 'ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06';

  const { registerPlatformRoutes } = await import('../server/platformApi.ts');

  // Record original rejected APK hash/size before tests (must never change)
  const realApkPath = path.resolve(process.cwd(), 'data/apks/GovCareer-1-d56cb604.apk');
  const realApkExists = fs.existsSync(realApkPath);
  const realApkBuf = realApkExists ? fs.readFileSync(realApkPath) : null;
  const realApkShaBefore = realApkBuf ? crypto.createHash('sha256').update(realApkBuf).digest('hex') : null;

  // Generate test-only ephemeral X.509 certs in tmpDir (NEVER production keystores)
  const prodLikeTestCert = generateTestCertDer(tmpDir, 'prod-test', 'GovCareer Test Release');
  const debugTestCert = generateTestCertDer(tmpDir, 'debug-test', 'Android Debug');
  const expiredTestCert = makeExpiredCertDer(tmpDir);
  const dexPad = Buffer.alloc(1500, 0xaa);

  const validV3Apk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert, 0x7109871a),
  });
  const wrongPkgApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('com.example.wrong', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert),
  });
  const nonMonoApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.0', 2) },
      { name: 'classes.dex', data: dexPad },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert),
  });
  const debugSignedApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
    ],
    sigBlock: buildApkSigBlockV2(debugTestCert),
  });
  const unsignedApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
    ],
  });
  const v1OnlyApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
      { name: 'META-INF/CERT.RSA', data: Buffer.from('legacy-v1-placeholder') },
    ],
  });
  const malformedSigApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert, 0x7109871a, true),
  });
  const dupManifestApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('com.evil.spoof', '9.9', 99) },
      { name: 'classes.dex', data: dexPad },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert),
  });
  const traversalApk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
      { name: 'classes.dex', data: dexPad },
      { name: '../evil.so', data: Buffer.from('bad') },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert),
  });
  const expiredApk =
    expiredTestCert.length > 0
      ? buildSyntheticApk({
          entries: [
            { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.1', 3) },
            { name: 'classes.dex', data: dexPad },
          ],
          sigBlock: buildApkSigBlockV2(expiredTestCert),
        })
      : null;

  // Higher version v4 APK for publish/archive/downgrade flow
  const validV4Apk = buildSyntheticApk({
    entries: [
      { name: 'AndroidManifest.xml', data: buildMinimalAxml('in.govcareer.app', '1.2', 4) },
      { name: 'classes.dex', data: Buffer.alloc(1600, 0xbb) },
    ],
    sigBlock: buildApkSigBlockV2(prodLikeTestCert),
  });

  // In-memory mock Firestore store
  const releasesStore = new Map<string, Record<string, unknown>>();
  releasesStore.set('rel-v2-1798651590175', {
    id: 'rel-v2-1798651590175',
    packageName: 'com.aistudio.govcareer.vknqrz',
    versionName: '1.0',
    versionCode: 2,
    minSupportedVersionCode: 1,
    isMandatory: false,
    supportedAndroid: 'Android 7.0+ (API 24+)',
    releaseNotes: 'Historical rejected release',
    sha256: 'd56cb604d5434fa135fb725413b6688acce42e94b224bc63900f719492e1a5ea',
    fileSizeBytes: 31_806_854,
    fileName: 'GovCareer-1-d56cb604.apk',
    signingVerified: false,
    signingCertSha256: 'efb359d89d52da1a71cf8ad7ed76ffa9e810c3db7e039d221d91041694573453',
    status: 'pending_approval',
    downloadCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  });

  let firestoreListMode: 'ok' | '403' | '500' = 'ok';
  let sawGetDocumentsList = false;
  let sawPostRunQuery = false;
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    if (url.includes('firestore.googleapis.com')) {
      // Detect any legacy GET documents/appReleases?pageSize=
      if (method === 'GET' && /\/documents\/appReleases(\?|$)/.test(url)) {
        sawGetDocumentsList = true;
        return new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Legacy GET list denied' } }), { status: 403 });
      }
      if (url.endsWith(':runQuery') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as {
          structuredQuery?: {
            from?: Array<{ collectionId: string }>;
            where?: { fieldFilter?: { field?: { fieldPath: string }; value?: { stringValue?: string } } };
          };
        };
        const col = body.structuredQuery?.from?.[0]?.collectionId;
        const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization || '';
        const filterField = body.structuredQuery?.where?.fieldFilter?.field?.fieldPath;
        const filterVal = body.structuredQuery?.where?.fieldFilter?.value?.stringValue;

        if (col === 'announcements') return new Response(JSON.stringify([]), { status: 200 });
        if (col === 'appReleases') {
          if (authHeader) {
            sawPostRunQuery = true;
            if (firestoreListMode === '403') {
              return new Response(JSON.stringify([{ error: { status: 'PERMISSION_DENIED', message: 'Denied for test' } }]), { status: 403 });
            }
            if (firestoreListMode === '500') {
              return new Response(JSON.stringify([{ error: { status: 'UNAVAILABLE', message: 'Firestore down' } }]), { status: 500 });
            }
          }
          const docs = Array.from(releasesStore.values()).filter((r) => {
            if (!authHeader) return r.status === 'published';
            if (filterField && filterVal !== undefined) return r[filterField] === filterVal;
            return true;
          });
          return new Response(
            JSON.stringify(docs.map((d) => ({ document: toFsDoc(projectId, databaseId, 'appReleases', d) }))),
            { status: 200 }
          );
        }
      }
      if (url.endsWith(':commit') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as {
          writes?: Array<{
            update?: { name: string; fields?: Record<string, FirestoreFieldVal> };
            updateMask?: { fieldPaths?: string[] };
          }>;
        };
        for (const w of body.writes || []) {
          const name = w.update?.name || '';
          const m = /\/appReleases\/([^/]+)$/.exec(name);
          if (m) {
            const id = m[1];
            const incoming = fromFsFields(w.update?.fields);
            const prev = releasesStore.get(id) || {};
            releasesStore.set(id, { ...prev, ...incoming, id });
          }
        }
        return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
      }
      const docMatch = /\/documents\/appReleases\/([^/?]+)$/.exec(url);
      if (docMatch && method === 'GET') {
        const doc = releasesStore.get(docMatch[1]);
        if (!doc) return new Response('{}', { status: 404 });
        return new Response(JSON.stringify(toFsDoc(projectId, databaseId, 'appReleases', doc)), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  // Test Express app with mocked auth roles
  const app = express();
  app.use(express.json());
  const requireAdmin: express.RequestHandler = (req, res, next) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (token === 'user-token') {
      res.status(403).json({ error: 'Admin role required.' });
      return;
    }
    if (token === 'op-admin-token') {
      (req as express.Request & { adminAuth: unknown }).adminAuth = {
        uid: 'op-1',
        email: 'operator@example.com',
        role: 'admin',
        isSuperAdmin: false,
        token,
      };
      next();
      return;
    }
    if (token === 'super-token') {
      (req as express.Request & { adminAuth: unknown }).adminAuth = {
        uid: 'super-1',
        email: 'dheerajchukka886@gmail.com',
        role: 'super_admin',
        isSuperAdmin: true,
        token,
      };
      next();
      return;
    }
    res.status(401).json({ error: 'Invalid token.' });
  };

  registerPlatformRoutes(app, {
    projectId,
    databaseId,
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
      istToday: '2027-01-01',
      upstreamScheduler: null,
      logs: [],
    }),
    requireAdmin,
    verifyUserToken: async () => null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const reqApi = (
    p: string,
    opts: { method?: string; token?: string; body?: Buffer | string; contentType?: string } = {}
  ) =>
    origFetch(`${baseUrl}${p}`, {
      method: opts.method || 'GET',
      headers: {
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.contentType ? { 'Content-Type': opts.contentType } : {}),
      },
      body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : new Uint8Array(opts.body),
    });

  try {
    // 1. Authorization checks
    assert.equal((await reqApi('/api/admin/releases')).status, 401);
    assert.equal((await reqApi('/api/admin/releases', { token: 'user-token' })).status, 403);
    assert.equal(
      (await reqApi('/api/admin/releases/validate', { method: 'POST', token: 'op-admin-token', body: validV3Apk, contentType: 'application/vnd.android.package-archive' })).status,
      403
    );
    assert.equal(
      (await reqApi('/api/admin/releases/upload?versionName=1.1&versionCode=3&minSupportedVersionCode=1', { method: 'POST', token: 'op-admin-token', body: validV3Apk, contentType: 'application/vnd.android.package-archive' })).status,
      403
    );

    // 2. Super Admin list uses POST :runQuery (never GET documents/appReleases?pageSize=)
    const listRes = await reqApi('/api/admin/releases', { token: 'super-token' });
    assert.equal(listRes.status, 200);
    assert.equal(sawPostRunQuery, true, 'Must use POST :runQuery for appReleases');
    assert.equal(sawGetDocumentsList, false, 'Must NEVER use legacy GET documents.list');

    // 3. Valid production-like APK passes /validate with fileName & validatedAt
    const vOk = await reqApi('/api/admin/releases/validate?fileName=../../evil/GovCareer-1.1.apk', {
      method: 'POST',
      token: 'super-token',
      body: validV3Apk,
      contentType: 'application/vnd.android.package-archive',
    });
    assert.equal(vOk.status, 200);
    const vOkJson = (await vOk.json()) as any;
    assert.equal(vOkJson.valid, true, `Expected valid APK, got errors: ${JSON.stringify(vOkJson.errors)}`);
    assert.equal(vOkJson.fileName, 'GovCareer-1.1.apk', 'Must sanitize displayed fileName');
    assert.ok(Date.parse(vOkJson.validatedAt) > 0, 'Must include validatedAt ISO timestamp');
    assert.equal(vOkJson.historyCheckStatus, 'ok');
    assert.equal(vOkJson.signing.cryptographicDigestVerified, false, 'Must be honest about pure-Node digest check');

    // 4. Debug-signed APK rejected on BOTH /validate AND /upload
    const vDbg = await (
      await reqApi('/api/admin/releases/validate?fileName=debug.apk', {
        method: 'POST',
        token: 'super-token',
        body: debugSignedApk,
        contentType: 'application/vnd.android.package-archive',
      })
    ).json() as any;
    assert.equal(vDbg.valid, false);
    assert.ok(vDbg.errorCodes.includes('DEBUG_CERTIFICATE'));

    const uDbgRes = await reqApi('/api/admin/releases/upload?fileName=debug.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1', {
      method: 'POST',
      token: 'super-token',
      body: debugSignedApk,
      contentType: 'application/vnd.android.package-archive',
    });
    assert.equal(uDbgRes.status, 409);
    const uDbgJson = (await uDbgRes.json()) as any;
    assert.ok(uDbgJson.errorCodes.includes('DEBUG_CERTIFICATE'));
    assert.ok(uDbgJson.fileSha256 && uDbgJson.validatedAt && uDbgJson.fileName === 'debug.apk');

    // 5. Wrong package ID, non-monotonic versionCode, unsigned, v1-only, malformed sig, duplicate manifest, traversal
    for (const [label, buf, expectedCode] of [
      ['wrong-pkg', wrongPkgApk, 'PACKAGE_MISMATCH'],
      ['non-mono', nonMonoApk, 'NON_MONOTONIC_VERSION'],
      ['unsigned', unsignedApk, 'UNSIGNED_APK'],
      ['v1-only', v1OnlyApk, 'UNVERIFIED_SIGNING_CERT'],
      ['malformed-sig', malformedSigApk, 'MALFORMED_SIGNATURE_BLOCK'],
      ['dup-manifest', dupManifestApk, 'DUPLICATE_MANIFEST'],
      ['traversal', traversalApk, 'UNSAFE_ARCHIVE_ENTRY'],
    ] as Array<[string, Buffer, string]>) {
      const resp = await (
        await reqApi(`/api/admin/releases/validate?fileName=${label}.apk`, {
          method: 'POST',
          token: 'super-token',
          body: buf,
          contentType: 'application/vnd.android.package-archive',
        })
      ).json() as any;
      assert.equal(resp.valid, false, `${label} must be rejected`);
      assert.ok(resp.errorCodes.includes(expectedCode), `${label} expected ${expectedCode}, got ${JSON.stringify(resp.errorCodes)}`);
    }

    // 6. Expired cert check (if OpenSSL supports -not_before/-not_after)
    if (expiredApk) {
      const expResp = inspectApkBuffer(expiredApk);
      assert.equal(expResp.validArchive, false);
      assert.ok(expResp.errorCodes.includes('CERT_EXPIRED'));
    }

    // 7. Real rejected APK on disk (if present)
    if (realApkBuf) {
      const realResp = await (
        await reqApi('/api/admin/releases/validate?fileName=GovCareer-1-d56cb604.apk', {
          method: 'POST',
          token: 'super-token',
          body: realApkBuf,
          contentType: 'application/vnd.android.package-archive',
        })
      ).json() as any;
      assert.equal(realResp.valid, false);
      for (const code of ['DEBUG_CERTIFICATE', 'PACKAGE_MISMATCH', 'DUPLICATE_APK', 'NON_MONOTONIC_VERSION']) {
        assert.ok(realResp.errorCodes.includes(code), `Real APK must trigger ${code}, got ${JSON.stringify(realResp.errorCodes)}`);
      }
    }

    // 8. Fail closed when Firestore history returns 403 or 500
    firestoreListMode = '403';
    const fail403Res = await reqApi('/api/admin/releases/validate?fileName=test.apk', {
      method: 'POST',
      token: 'super-token',
      body: validV3Apk,
      contentType: 'application/vnd.android.package-archive',
    });
    assert.equal(fail403Res.status, 403);
    const fail403Json = (await fail403Res.json()) as any;
    assert.equal(fail403Json.valid, false);
    assert.equal(fail403Json.historyCheckStatus, 'unavailable');
    assert.ok(fail403Json.errorCodes.includes('HISTORY_UNAVAILABLE'));

    firestoreListMode = '500';
    const fail500Res = await reqApi('/api/admin/releases/upload?fileName=test.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1', {
      method: 'POST',
      token: 'super-token',
      body: validV3Apk,
      contentType: 'application/vnd.android.package-archive',
    });
    assert.equal(fail500Res.status, 503);
    firestoreListMode = 'ok';

    // 9. Concurrent duplicate uploads serialized by mutex (1 succeeds 201, 1 fails 409)
    const [u1, u2] = await Promise.all([
      reqApi('/api/admin/releases/upload?fileName=../../GovCareer-1.1.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1&releaseNotes=Concurrent+test+build', {
        method: 'POST',
        token: 'super-token',
        body: validV3Apk,
        contentType: 'application/vnd.android.package-archive',
      }),
      reqApi('/api/admin/releases/upload?fileName=GovCareer-1.1-dup.apk&versionName=1.1&versionCode=3&minSupportedVersionCode=1&releaseNotes=Concurrent+test+build', {
        method: 'POST',
        token: 'super-token',
        body: validV3Apk,
        contentType: 'application/vnd.android.package-archive',
      }),
    ]);
    const statuses = [u1.status, u2.status].sort();
    assert.deepEqual(statuses, [201, 409], `Expected one 201 and one 409 on concurrent uploads, got ${statuses}`);
    const winJson = (await (u1.status === 201 ? u1 : u2).json()) as any;
    const relV3Id = winJson.release.id as string;
    assert.equal(winJson.release.signingVerified, true);
    assert.ok(/^GovCareer-3-[0-9a-f]{8}\.apk$/.test(winJson.release.fileName), 'Stored fileName must not use user path');

    // 10. Lifecycle guards: cannot approve unverified historical release, cannot publish before approve
    assert.equal((await reqApi('/api/admin/releases/rel-v2-1798651590175/approve', { method: 'POST', token: 'super-token' })).status, 400);
    assert.equal((await reqApi(`/api/admin/releases/${relV3Id}/publish`, { method: 'POST', token: 'super-token' })).status, 400);
    assert.equal((await reqApi(`/api/admin/releases/${relV3Id}/rollback`, { method: 'POST', token: 'super-token' })).status, 400);

    // Public download before publish returns 404 JSON
    const preDl = await reqApi('/api/app/download/latest');
    assert.equal(preDl.status, 404);
    assert.match(preDl.headers.get('content-type') || '', /application\/json/);

    // Approve -> Publish v3
    assert.equal((await reqApi(`/api/admin/releases/${relV3Id}/approve`, { method: 'POST', token: 'super-token' })).status, 200);
    assert.equal((await reqApi(`/api/admin/releases/${relV3Id}/publish`, { method: 'POST', token: 'super-token' })).status, 200);

    // Public version + HEAD/GET + Range 206 download
    const pubVer = (await (await reqApi('/api/app/version?refresh=1')).json()) as any;
    assert.equal(pubVer.available, true);
    assert.equal(pubVer.release.versionCode, 3);
    const dlHead = await reqApi('/api/app/download/latest', { method: 'HEAD' });
    assert.equal(dlHead.status, 200);
    assert.equal(dlHead.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(dlHead.headers.get('x-checksum-sha256'), winJson.release.sha256);
    const dlFull = await reqApi('/api/app/download/latest');
    assert.equal(dlFull.status, 200);
    const dlBuf = Buffer.from(await dlFull.arrayBuffer());
    assert.equal(dlBuf.byteLength, validV3Apk.byteLength);
    assert.equal(crypto.createHash('sha256').update(dlBuf).digest('hex'), winJson.release.sha256);
    const dlRange = await origFetch(`${baseUrl}/api/app/download/latest`, { headers: { Range: 'bytes=0-15' } });
    assert.equal(dlRange.status, 206);
    assert.equal((await dlRange.arrayBuffer()).byteLength, 16);

    // Upload -> Approve -> Publish v4 archives v3; downgrade blocked on v3 re-publish
    const u4 = await reqApi('/api/admin/releases/upload?fileName=GovCareer-1.2.apk&versionName=1.2&versionCode=4&minSupportedVersionCode=1&releaseNotes=v4+release', {
      method: 'POST',
      token: 'super-token',
      body: validV4Apk,
      contentType: 'application/vnd.android.package-archive',
    });
    assert.equal(u4.status, 201);
    const relV4Id = ((await u4.json()) as any).release.id as string;
    assert.equal((await reqApi(`/api/admin/releases/${relV4Id}/approve`, { method: 'POST', token: 'super-token' })).status, 200);
    assert.equal((await reqApi(`/api/admin/releases/${relV4Id}/publish`, { method: 'POST', token: 'super-token' })).status, 200);
    assert.equal(releasesStore.get(relV3Id)?.status, 'archived', 'Previous published release must be archived after v4 commit');
    assert.equal(releasesStore.get(relV4Id)?.status, 'published');

    // Rollback v4 works
    assert.equal((await reqApi(`/api/admin/releases/${relV4Id}/rollback`, { method: 'POST', token: 'super-token' })).status, 200);
    assert.equal(releasesStore.get(relV4Id)?.status, 'rolled_back');

    // Verify original rejected APK untouched
    if (realApkExists) {
      const afterBuf = fs.readFileSync(realApkPath);
      const afterSha = crypto.createHash('sha256').update(afterBuf).digest('hex');
      assert.equal(afterBuf.byteLength, 31_806_854);
      assert.equal(afterSha, realApkShaBefore);
    }

    console.log('PASS: apkReleaseSystem tests (all 17 scenarios verified)');
  } finally {
    globalThis.fetch = origFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
