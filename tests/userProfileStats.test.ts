import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeFirestoreProfileStats,
  getCachedProfileDocs,
  invalidateProfileStatsCache,
  setCachedProfileDocs,
} from '../server/userProfileStats.ts';
import { buildFirestoreRunQueryRequest } from '../server/adminApi.ts';

function run() {
  const fixedNowMs = Date.parse('2027-01-01T12:00:00.000Z');

  // 1. Core profile stats: deduplication, allowlisted Super Admins, spoofed super_admin downgrade,
  //    active 30-day window, suspended exclusion, honest incomplete-metadata flagging.
  const docs: Record<string, unknown>[] = [
    // Allowlisted Super Admin #1 (complete, Google)
    {
      uid: 'sa-1',
      email: 'dheerajchukka886@gmail.com',
      role: 'super_admin',
      authProvider: 'google.com',
      emailVerified: true,
      accountStatus: 'active',
      createdAt: '2027-01-01T08:00:00.000Z',
      lastActivityAt: '2027-01-01T10:00:00.000Z',
    },
    // Allowlisted Super Admin #2 (mixed case, complete, Google)
    {
      uid: 'sa-2',
      email: '325103310057@GVPCE.AC.IN',
      role: 'candidate', // Allowlist still enforces super_admin role for exact verified identity
      authProvider: 'google.com',
      emailVerified: true,
      accountStatus: 'active',
      createdAt: '2026-12-28T08:00:00.000Z',
      lastLoginAt: '2026-12-30T10:00:00.000Z',
    },
    // Duplicate UID entry must NOT double-count
    {
      uid: 'sa-1',
      email: 'dheerajchukka886@gmail.com',
      role: 'super_admin',
      authProvider: 'password',
      emailVerified: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    // Non-allowlisted user spoofing role: 'super_admin' must be downgraded to 'candidate'
    {
      uid: 'spoof-1',
      email: 'attacker@example.com',
      role: 'super_admin',
      authProvider: 'password',
      emailVerified: false,
      accountStatus: 'active',
      createdAt: '2026-12-10T08:00:00.000Z',
      lastActivityAt: '2026-11-15T10:00:00.000Z', // > 30 days ago (inactive)
    },
    // Suspended regular user (active timestamp recent, must be excluded from activeProfiles)
    {
      uid: 'susp-1',
      email: 'suspended@example.com',
      role: 'candidate',
      authProvider: 'google.com',
      emailVerified: true,
      accountStatus: 'suspended',
      createdAt: '2026-10-01T08:00:00.000Z',
      lastActivityAt: '2026-12-31T10:00:00.000Z',
    },
    // Legacy/incomplete profile missing createdAt, authProvider, and emailVerified
    {
      uid: 'legacy-1',
      email: 'legacy@example.com',
      role: 'candidate',
      accountStatus: 'active',
      updatedAt: '2026-12-31T12:00:00.000Z',
    },
    // Other provider profile (e.g. phone/apple)
    {
      uid: 'other-1',
      email: 'other@example.com',
      role: 'verifier',
      authProvider: 'phone',
      emailVerified: true,
      accountStatus: 'active',
      createdAt: '2026-12-30T08:00:00.000Z',
      lastActivityAt: '2026-12-31T08:00:00.000Z',
    },
    // Document with empty UID must be skipped cleanly
    {
      uid: '   ',
      email: 'ghost@example.com',
    },
  ];

  const stats = computeFirestoreProfileStats(docs, fixedNowMs);

  assert.equal(stats.totalRegisteredProfiles, 6, 'Must deduplicate by UID and skip blank UIDs');
  assert.equal(stats.activeProfiles, 4, 'sa-1, sa-2, legacy-1, other-1 are enabled and active <=30d');
  assert.equal(stats.newToday, 1, 'Only sa-1 created on 2027-01-01');
  assert.equal(stats.newLast7Days, 3, 'sa-1, sa-2, other-1 created within 7 days');
  assert.equal(stats.newLast30Days, 4, 'sa-1, sa-2, spoof-1, other-1 created within 30 days');
  assert.equal(stats.verifiedEmailProfiles, 4, 'Must not fabricate emailVerified for legacy-1');
  assert.equal(stats.unverifiedEmailProfiles, 1, 'Only spoof-1 has emailVerified === false');
  assert.equal(stats.unknownVerificationProfiles, 1, 'legacy-1 must be counted as unknown verification');
  assert.equal(stats.googleProfiles, 3, 'sa-1, sa-2, susp-1');
  assert.equal(stats.passwordProfiles, 1, 'spoof-1');
  assert.equal(stats.otherProviderProfiles, 1, 'other-1');
  assert.equal(stats.unknownProviderProfiles, 1, 'legacy-1 must not be fabricated as google.com');
  assert.equal(stats.suspendedProfiles, 1, 'susp-1');
  assert.equal(stats.enabledProfiles, 5, 'All non-suspended profiles');
  assert.equal(stats.missingCreatedAtCount, 1, 'legacy-1 lacks createdAt');
  assert.equal(stats.incompleteProfilesCount, 1, 'legacy-1 is flagged incomplete');
  assert.equal(stats.statsIncomplete, true, 'statsIncomplete must be true when metadata is missing');
  assert.equal(stats.registrationSeries.length, 14, 'registrationSeries must contain 14 days');
  assert.equal(stats.registrationSeries[13].count, 1, 'Most recent day (today) must have count 1');

  const roleMap = new Map(stats.roleBreakdown.map((r) => [r.role, r.count]));
  assert.equal(roleMap.get('super_admin'), 2, 'Only the two allowlisted Super Admins may count as super_admin');
  assert.equal(roleMap.get('candidate'), 3, 'spoof-1 downgraded + susp-1 + legacy-1');
  assert.equal(roleMap.get('verifier'), 1, 'other-1');
  assert.equal(roleMap.get('admin'), 0);
  assert.equal(roleMap.get('moderator'), 0);

  // 2. Allowlisted Super Admin can never be marked suspended in stats even if Firestore doc says suspended
  const protectedAdminStats = computeFirestoreProfileStats(
    [
      {
        uid: 'sa-1',
        email: 'dheerajchukka886@gmail.com',
        role: 'super_admin',
        authProvider: 'google.com',
        emailVerified: true,
        accountStatus: 'suspended',
        createdAt: '2027-01-01T08:00:00.000Z',
        lastActivityAt: '2027-01-01T10:00:00.000Z',
      },
    ],
    fixedNowMs
  );
  assert.equal(protectedAdminStats.suspendedProfiles, 0);
  assert.equal(protectedAdminStats.enabledProfiles, 1);
  assert.equal(protectedAdminStats.statsIncomplete, false);

  // 3. Cache lifecycle (set, hit, bypass via forceRefresh, invalidate)
  invalidateProfileStatsCache();
  assert.equal(getCachedProfileDocs(), null);
  const { lastSyncedAt } = setCachedProfileDocs([{ uid: 'u1' }]);
  assert.ok(lastSyncedAt.includes('T'));
  const hit = getCachedProfileDocs();
  assert.ok(hit && hit.cached === true && hit.docs.length === 1);
  assert.equal(getCachedProfileDocs(true), null, 'forceRefresh must bypass cache');
  invalidateProfileStatsCache();
  assert.equal(getCachedProfileDocs(), null, 'invalidateProfileStatsCache must clear cache');

  // 4. Static security audit of server/adminApi.ts: zero IAM-requiring firebase-admin calls,
  //    strict requireSuperAdmin guard on all user directory/mutation routes.
  const adminApiSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'adminApi.ts'), 'utf8');
  const forbiddenRuntimePatterns = [
    /\bgetFirebaseAuthUsersSnapshot\s*\(/,
    /\bsetFirebaseAuthAccountDisabled\s*\(/,
    /\bgetOrInitAdminApp\s*\(/,
    /\binitializeApp\s*\(/,
    /\.listUsers\s*\(/,
    /\.updateUser\s*\(/,
    /\bcheckRevoked\b/,
    /verifyIdToken\s*\([^)]*,\s*true\s*\)/,
  ];
  for (const pattern of forbiddenRuntimePatterns) {
    assert.equal(
      pattern.test(adminApiSource),
      false,
      `server/adminApi.ts must not contain forbidden IAM/admin call matching ${pattern}`
    );
  }

  const superAdminRoutes = [
    "app.get('/api/admin/users/overview', requireAdmin, requireSuperAdmin",
    "app.get('/api/admin/users', requireAdmin, requireSuperAdmin",
    "app.get('/api/admin/users/stats', requireAdmin, requireSuperAdmin",
    "app.get('/api/admin/users/export', requireAdmin, requireSuperAdmin",
    "app.get('/api/admin/users/:uid', requireAdmin, requireSuperAdmin",
    "app.post('/api/admin/users/:uid/status', requireAdmin, requireSuperAdmin",
    "app.post('/api/admin/users/:uid/role', requireAdmin, requireSuperAdmin",
    "app.post('/api/admin/users/:uid/password-reset', requireAdmin, requireSuperAdmin",
  ];
  for (const routeSig of superAdminRoutes) {
    assert.equal(
      adminApiSource.includes(routeSig),
      true,
      `Missing requireSuperAdmin guard for route: ${routeSig}`
    );
  }

  // 5. Static security audit of firestore.rules
  const rulesSource = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.equal(
    rulesSource.includes('allow get: if isValidId(userId) && (isOwner(userId) || isSuperAdmin());'),
    true,
    'firestore.rules must restrict /users/{userId} get to owner or exact Super Admin'
  );
  assert.equal(
    rulesSource.includes('allow list: if isSuperAdmin();'),
    true,
    'firestore.rules must restrict /users list to exact Super Admin'
  );
  assert.equal(rulesSource.includes('function tokenAuthProvider()'), true);
  assert.equal(rulesSource.includes('incoming().keys().hasOnly(['), true);
  assert.equal(rulesSource.includes('incoming().createdAt == request.time'), true);
  assert.equal(rulesSource.includes("email.lower() == 'dheerajchukka886@gmail.com'"), true);
  assert.equal(rulesSource.includes("email.lower() == '325103310057@gvpce.ac.in'"), true);
  assert.equal(
    rulesSource.includes('allow list: if true;\n    }\n'),
    false,
    'No catch-all unrestricted list rule allowed'
  );

  // 6. Verify AuthContext no longer fabricates google.com from @gmail.com
  const authContextSource = fs.readFileSync(path.resolve(process.cwd(), 'src', 'context', 'AuthContext.tsx'), 'utf8');
  assert.equal(authContextSource.includes("endsWith('@gmail.com')"), false, 'AuthContext must not infer google.com from email domain');
  assert.equal(authContextSource.includes('/api/auth/registration-sync'), true, 'AuthContext must notify registration-sync after profile creation');

  // 7. Verify :runQuery request builder (prevents REST GET documents.list 403 on Enterprise Firestore)
  assert.equal(
    adminApiSource.includes('?pageSize='),
    false,
    'server/adminApi.ts must not use REST GET documents.list (?pageSize=) which returns 403 on this database'
  );
  const rootReq = buildFirestoreRunQueryRequest(
    'skillful-braid-cqvh5',
    'ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06',
    'users',
    300
  );
  assert.equal(
    rootReq.url,
    'https://firestore.googleapis.com/v1/projects/skillful-braid-cqvh5/databases/ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06/documents:runQuery'
  );
  assert.deepEqual(rootReq.body, {
    structuredQuery: {
      from: [{ collectionId: 'users' }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: 300,
    },
  });
  const cursorReq = buildFirestoreRunQueryRequest(
    'skillful-braid-cqvh5',
    'ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06',
    'users/u-123/savedJobs',
    100,
    'projects/skillful-braid-cqvh5/databases/ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06/documents/users/u-123/savedJobs/job-1'
  );
  assert.equal(
    cursorReq.url,
    'https://firestore.googleapis.com/v1/projects/skillful-braid-cqvh5/databases/ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06/documents/users/u-123:runQuery'
  );
  assert.deepEqual((cursorReq.body.structuredQuery as Record<string, unknown>).startAt, {
    values: [
      {
        referenceValue:
          'projects/skillful-braid-cqvh5/databases/ai-studio-4a2a3f80-957a-49b4-997d-5639cdc7ff06/documents/users/u-123/savedJobs/job-1',
      },
    ],
    before: false,
  });
  assert.throws(
    () => buildFirestoreRunQueryRequest('p', 'd', 'users/u-123', 10),
    /Invalid Firestore collection path/
  );

  console.log('ALL STARTER TIER USER PROFILE STATS & SECURITY TESTS PASSED:', {
    totalRegisteredProfiles: stats.totalRegisteredProfiles,
    activeProfiles: stats.activeProfiles,
    incompleteProfilesCount: stats.incompleteProfilesCount,
    statsIncomplete: stats.statsIncomplete,
    superAdminRoutesVerified: superAdminRoutes.length,
    forbiddenIamPatternsChecked: forbiddenRuntimePatterns.length,
    runQueryPaginationVerified: true,
  });
}

run();
