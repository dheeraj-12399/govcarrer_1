import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deleteApp, getApps } from 'firebase-admin/app';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import {
  classifyFirebaseAdminError,
  computeAuthUserStats,
  fetchAllFirebaseAuthUsersPaginated,
  getAdminAuthMode,
  getAuthCacheMetadata,
  getOrInitAdminApp,
  invalidateAuthUsersCache,
  normalizeFirebaseUserRecord,
  resolveAdminInitConfig,
} from '../server/firebaseAuthAdmin.ts';
import { getFcmStatus } from '../server/fcmService.ts';

function makeUser(overrides: Partial<UserRecord> & { uid: string }): UserRecord {
  return {
    uid: overrides.uid,
    email: overrides.email,
    emailVerified: overrides.emailVerified ?? false,
    displayName: overrides.displayName,
    photoURL: overrides.photoURL,
    disabled: overrides.disabled ?? false,
    providerData: overrides.providerData ?? [],
    metadata: overrides.metadata ?? {
      creationTime: '2026-12-31T10:00:00.000Z',
      lastSignInTime: '2027-01-01T06:00:00.000Z',
      lastRefreshTime: '2027-01-01T06:00:00.000Z',
      toJSON: () => ({}),
    },
    tokensValidAfterTime: undefined,
    tenantId: undefined,
    customClaims: undefined,
    toJSON: () => ({}),
  } as unknown as UserRecord;
}

async function resetAdminApps() {
  for (const app of getApps()) {
    await deleteApp(app);
  }
}

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function run() {
  const fixedNowMs = Date.parse('2027-01-01T12:00:00.000Z');

  // 1. Pagination test: 3 pages + duplicate UID across pages must NOT omit or double-count
  const pages: Array<{ users: UserRecord[]; pageToken?: string }> = [
    {
      pageToken: 'page-2',
      users: [
        makeUser({
          uid: 'uid-google-1',
          email: 'a@example.com',
          emailVerified: true,
          displayName: 'Alice Google',
          providerData: [{ uid: 'g1', providerId: 'google.com', email: 'a@example.com', displayName: 'Alice', photoURL: '', phoneNumber: '', toJSON: () => ({}) }],
          metadata: { creationTime: '2027-01-01T08:00:00.000Z', lastSignInTime: '2027-01-01T10:00:00.000Z', toJSON: () => ({}) },
        }),
        makeUser({
          uid: 'uid-multi-2',
          email: 'b@example.com',
          emailVerified: true,
          displayName: 'Bob Multi',
          providerData: [
            { uid: 'g2', providerId: 'google.com', email: 'b@example.com', displayName: 'Bob', photoURL: '', phoneNumber: '', toJSON: () => ({}) },
            { uid: 'b@example.com', providerId: 'password', email: 'b@example.com', displayName: 'Bob', photoURL: '', phoneNumber: '', toJSON: () => ({}) },
          ],
          metadata: { creationTime: '2026-12-28T08:00:00.000Z', lastSignInTime: '2026-12-29T10:00:00.000Z', toJSON: () => ({}) },
        }),
      ],
    },
    {
      pageToken: 'page-3',
      users: [
        makeUser({
          uid: 'uid-multi-2',
          email: 'b@example.com',
          emailVerified: true,
          providerData: [{ uid: 'g2', providerId: 'google.com', email: 'b@example.com', displayName: 'Bob', photoURL: '', phoneNumber: '', toJSON: () => ({}) }],
          metadata: { creationTime: '2026-12-28T08:00:00.000Z', lastSignInTime: '2026-12-29T10:00:00.000Z', toJSON: () => ({}) },
        }),
        makeUser({
          uid: 'uid-pass-3',
          email: 'c@example.com',
          emailVerified: false,
          providerData: [{ uid: 'c@example.com', providerId: 'password', email: 'c@example.com', displayName: '', photoURL: '', phoneNumber: '', toJSON: () => ({}) }],
          metadata: { creationTime: '2026-12-10T08:00:00.000Z', lastSignInTime: '2026-11-15T10:00:00.000Z', toJSON: () => ({}) },
        }),
      ],
    },
    {
      users: [
        makeUser({
          uid: 'uid-disabled-4',
          email: 'd@example.com',
          emailVerified: true,
          disabled: true,
          providerData: [{ uid: 'g4', providerId: 'google.com', email: 'd@example.com', displayName: 'Disabled', photoURL: '', phoneNumber: '', toJSON: () => ({}) }],
          metadata: { creationTime: '2026-10-01T08:00:00.000Z', lastSignInTime: '2026-12-31T10:00:00.000Z', toJSON: () => ({}) },
        }),
        makeUser({
          uid: 'uid-phone-5',
          emailVerified: false,
          providerData: [{ uid: '+919999999999', providerId: 'phone', email: '', displayName: '', photoURL: '', phoneNumber: '+919999999999', toJSON: () => ({}) }],
          metadata: { creationTime: '2026-12-30T08:00:00.000Z', lastSignInTime: '2026-12-31T10:00:00.000Z', toJSON: () => ({}) },
        }),
      ],
    },
  ];

  let callIdx = 0;
  const { users, pagesFetched } = await fetchAllFirebaseAuthUsersPaginated(async (_size, token) => {
    if (callIdx === 0) assert.equal(token, undefined);
    else if (callIdx === 1) assert.equal(token, 'page-2');
    else if (callIdx === 2) assert.equal(token, 'page-3');
    return pages[callIdx++];
  });

  assert.equal(pagesFetched, 3, 'Must traverse all 3 paginated pages');
  assert.equal(users.length, 5, 'Must contain exactly 5 unique Firebase Auth UIDs');

  const phoneUser = users.find((u) => u.uid === 'uid-phone-5')!;
  assert.equal(phoneUser.nameUnavailable, true);
  assert.equal(phoneUser.emailUnavailable, true);
  assert.equal(phoneUser.displayName, '');
  assert.equal(phoneUser.email, '');
  assert.equal(phoneUser.authProvider, 'other');

  const stats = computeAuthUserStats(users, fixedNowMs);
  assert.equal(stats.totalRegisteredUsers, 5, 'Total registered must be 5 unique UIDs');
  assert.equal(stats.activeUsers, 3, 'Only enabled users signed in <=30d ago');
  assert.equal(stats.newToday, 1);
  assert.equal(stats.newLast7Days, 3);
  assert.equal(stats.newLast30Days, 4);
  assert.equal(stats.verifiedEmailUsers, 3);
  assert.equal(stats.unverifiedEmailUsers, 2);
  assert.equal(stats.googleUsers, 3);
  assert.equal(stats.passwordUsers, 2);
  assert.equal(stats.otherProviderUsers, 1);
  assert.equal(stats.multiProviderUsers, 1);
  assert.equal(stats.disabledAccounts, 1);
  assert.equal(stats.enabledAccounts, 4);

  const unknownNormalized = normalizeFirebaseUserRecord(makeUser({ uid: 'uid-none', providerData: [] }));
  assert.equal(unknownNormalized.authProvider, 'other');

  const permErr = classifyFirebaseAdminError(new Error('7 PERMISSION_DENIED: Missing or insufficient permissions'));
  assert.equal(permErr.httpStatus, 503);
  assert.equal(permErr.isPermissionError, true);
  assert.equal(permErr.message, 'Unable to load user statistics');

  invalidateAuthUsersCache();
  assert.equal(getAuthCacheMetadata().hasCache, false);

  // Generate an ephemeral RSA key pair in memory for cert() tests (never committed or logged)
  const { privateKey: ephemeralPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const escapedPem = ephemeralPem.replace(/\n/g, '\\n');
  const testEmail = 'test-runner@skillful-braid-cqvh5.iam.gserviceaccount.com';

  // 2. Service-account credential initialization (cert mode) + cold-start registration-sync -> listUsers ordering
  await resetAdminApps();
  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      FIREBASE_CLIENT_EMAIL: testEmail,
      FIREBASE_PRIVATE_KEY: escapedPem,
    },
    async () => {
      assert.equal(getAdminAuthMode(), 'uninitialized');
      const resolved = resolveAdminInitConfig(process.env);
      assert.equal(resolved.mode, 'cert');
      assert.equal(resolved.projectId, 'skillful-braid-cqvh5');
      assert.equal(resolved.privateKey?.includes('\n'), true);

      // Simulate cold-start /api/auth/registration-sync invoking shared initializer first
      const firstApp = getOrInitAdminApp();
      assert.equal(getApps().length, 1);
      assert.equal(getAdminAuthMode(), 'cert');
      assert.equal(firstApp.options.projectId, 'skillful-braid-cqvh5');
      assert.ok(firstApp.options.credential, 'Cold-start app must carry cert credential');

      // Subsequent Auth user-list path reuses the exact same cert-authenticated singleton app
      const secondApp = getOrInitAdminApp();
      assert.equal(secondApp, firstApp, 'Must reuse existing initialized Firebase Admin app');
      assert.equal(getApps().length, 1, 'Must never create duplicate Firebase Admin apps');
      assert.equal(getAdminAuthMode(), 'cert');
      const auth = getAuth(secondApp);
      assert.equal(auth.app, firstApp, 'Auth instance must bind to the shared cert-initialized app');
    }
  );

  // 3. ADC fallback when service-account variables are absent + singleton reuse
  await resetAdminApps();
  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      FIREBASE_CLIENT_EMAIL: undefined,
      FIREBASE_PRIVATE_KEY: undefined,
    },
    async () => {
      assert.equal(getAdminAuthMode(), 'uninitialized');
      const app1 = getOrInitAdminApp();
      const app2 = getOrInitAdminApp();
      assert.equal(app1, app2, 'ADC mode must reuse singleton app');
      assert.equal(getApps().length, 1);
      assert.equal(getAdminAuthMode(), 'adc');
      assert.equal(app1.options.projectId, 'skillful-braid-cqvh5');
    }
  );

  // 4. Partial / malformed credentials return safe actionable errors without leaking secrets
  await resetAdminApps();
  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      FIREBASE_CLIENT_EMAIL: testEmail,
      FIREBASE_PRIVATE_KEY: undefined,
    },
    async () => {
      let caught: (Error & { code?: string }) | null = null;
      try {
        getOrInitAdminApp();
      } catch (err) {
        caught = err as Error & { code?: string };
      }
      assert.ok(caught, 'Partial creds (email only) must throw');
      assert.equal(caught?.code, 'app/invalid-credential');
      assert.equal(caught?.message.includes(testEmail), false, 'Error must not echo credential values');
      const classified = classifyFirebaseAdminError(caught);
      assert.equal(classified.httpStatus, 503);
      assert.equal(classified.code, 'app/invalid-credential');
      assert.equal(classified.detail.includes('FIREBASE_CLIENT_EMAIL'), true);
      assert.equal(classified.detail.includes('skillful-braid-cqvh5'), true);
    }
  );

  await resetAdminApps();
  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      FIREBASE_CLIENT_EMAIL: testEmail,
      FIREBASE_PRIVATE_KEY: 'SUPER_SECRET_INVALID_BLOB',
    },
    async () => {
      let caught: (Error & { code?: string }) | null = null;
      try {
        getOrInitAdminApp();
      } catch (err) {
        caught = err as Error & { code?: string };
      }
      assert.ok(caught, 'Malformed private key must throw');
      assert.equal(caught?.code, 'app/invalid-credential');
      assert.equal(caught?.message.includes('SUPER_SECRET_INVALID_BLOB'), false, 'Error must never leak raw key');
      const classified = classifyFirebaseAdminError(caught);
      assert.equal(classified.httpStatus, 503);
      assert.equal(classified.detail.includes('SUPER_SECRET_INVALID_BLOB'), false);
    }
  );

  // Also test a structurally PEM-wrapped but cryptographically corrupt key caught by cert()
  await resetAdminApps();
  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      FIREBASE_CLIENT_EMAIL: testEmail,
      FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nINVALID_DATA\\n-----END PRIVATE KEY-----',
    },
    async () => {
      let caught: (Error & { code?: string }) | null = null;
      try {
        getOrInitAdminApp();
      } catch (err) {
        caught = err as Error & { code?: string };
      }
      assert.ok(caught, 'Corrupt PEM key rejected by cert() must throw safe error');
      assert.equal(caught?.code, 'app/invalid-credential');
      assert.equal(caught?.message.includes('INVALID_DATA'), false);
    }
  );

  // 5. Verify server/adminApi.ts has no direct initializeApp() and uses zero-IAM verifyRegistrationToken
  const adminApiSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'adminApi.ts'), 'utf8');
  assert.equal(adminApiSource.includes('initializeApp('), false, 'adminApi.ts must not call initializeApp directly');
  assert.equal(
    adminApiSource.includes('getOrInitAdminApp('),
    false,
    'adminApi.ts must not invoke firebase-admin getOrInitAdminApp() in Free Starter Tier mode'
  );
  assert.equal(
    adminApiSource.includes('verifyRegistrationToken('),
    true,
    'adminApi.ts registration-sync must verify ID tokens via zero-IAM verifyRegistrationToken'
  );

  // 6. Verify FCM service falls back to firebase-applet-config.json projectId cleanly
  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      FIREBASE_CLIENT_EMAIL: undefined,
      FIREBASE_PRIVATE_KEY: undefined,
      FCM_ENABLED: 'false',
    },
    async () => {
      const fcm = getFcmStatus();
      assert.equal(fcm.projectId, 'skillful-braid-cqvh5');
      assert.equal(fcm.missingVars.includes('FIREBASE_PROJECT_ID'), false);
    }
  );
  await withEnv({ FIREBASE_PROJECT_ID: 'override-project-id' }, async () => {
    const fcm = getFcmStatus();
    assert.equal(fcm.projectId, 'override-project-id');
  });

  await resetAdminApps();

  console.log('ALL FIREBASE AUTH ADMIN & FCM INIT TESTS PASSED:', {
    pagesFetched,
    totalRegisteredUsers: stats.totalRegisteredUsers,
    activeUsers: stats.activeUsers,
    initModesVerified: ['cert', 'adc', 'singleton-reuse', 'cold-start-order'],
    errorHandlingVerified: ['partial-creds', 'malformed-key', 'corrupt-pem'],
    fcmProjectFallbackVerified: true,
  });
}

run().catch((err) => {
  console.error('FIREBASE AUTH ADMIN TEST FAILED:', err);
  process.exit(1);
});
