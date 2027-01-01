import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectApkBuffer } from '../server/apkInspector.ts';

function run(): void {
  // 1. Reject empty buffer cleanly
  const emptyRes = inspectApkBuffer(Buffer.alloc(0));
  assert.equal(emptyRes.validArchive, false, 'Empty buffer must be rejected');
  assert.ok(emptyRes.errors.length > 0, 'Empty buffer must produce errors');
  assert.equal(emptyRes.manifest, null, 'Empty buffer must not return manifest');

  // 2. Reject truncated / non-ZIP buffer cleanly
  const junkRes = inspectApkBuffer(Buffer.from('not-an-apk-archive-payload'.repeat(60)));
  assert.equal(junkRes.validArchive, false, 'Non-ZIP payload must be rejected');
  assert.ok(junkRes.errors.length > 0, 'Non-ZIP payload must produce errors');

  // 3. Reject fake ZIP header with missing central directory
  const fakeZip = Buffer.alloc(2048);
  fakeZip.writeUInt32LE(0x04034b50, 0);
  const fakeRes = inspectApkBuffer(fakeZip);
  assert.equal(fakeRes.validArchive, false, 'Truncated ZIP must be rejected');
  assert.ok(fakeRes.errors.length > 0, 'Truncated ZIP must produce errors');

  // 4. Inspect real uploaded GovCareer APK on disk if present
  const realApkPath = path.resolve(process.cwd(), 'data/apks/GovCareer-1-d56cb604.apk');
  if (fs.existsSync(realApkPath)) {
    const apkBuf = fs.readFileSync(realApkPath);
    const res = inspectApkBuffer(apkBuf);

    assert.equal(res.validArchive, true, 'Real APK must be recognized as valid archive');
    assert.equal(
      res.fileSha256,
      'd56cb604d5434fa135fb725413b6688acce42e94b224bc63900f719492e1a5ea',
      'File SHA-256 must match forensic hash'
    );
    assert.equal(res.fileSizeBytes, 31_806_854, 'File size must match exact disk bytes');

    assert.ok(res.manifest, 'Manifest must be extracted from real APK');
    assert.equal(res.manifest.packageName, 'com.aistudio.govcareer.vknqrz');
    assert.equal(res.manifest.versionName, '1.0');
    assert.equal(res.manifest.versionCode, 1);
    assert.equal(res.manifest.minSdkVersion, 24);
    assert.equal(res.manifest.targetSdkVersion, 37);

    assert.equal(res.signing.signingScheme, 'v2');
    assert.equal(res.signing.isDebugSigned, true);
    assert.equal(
      res.signing.certSha256,
      'efb359d89d52da1a71cf8ad7ed76ffa9e810c3db7e039d221d91041694573453'
    );
    console.log('PASS: apkInspector tests (including real APK forensic assertions)');
  } else {
    console.log('PASS: apkInspector negative tests (real APK not present on disk)');
  }
}

run();
