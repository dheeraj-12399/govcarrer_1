import crypto from 'crypto';
import zlib from 'zlib';

export interface ParsedApkManifest {
  packageName: string;
  versionName: string;
  versionCode: number;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  compileSdkVersion: number | null;
}

export interface ParsedApkSigning {
  signingScheme: 'v3' | 'v2' | 'v1' | 'none';
  certSha1: string;
  certSha256: string;
  subject: string;
  issuer: string;
  validFrom: string | null;
  validTo: string | null;
  isDebugSigned: boolean;
  certExpired?: boolean;
  certNotYetValid?: boolean;
  signatureBlockMalformed?: boolean;
  cryptographicDigestVerified?: boolean;
}

export interface ApkInspectionResult {
  validArchive: boolean;
  fileSha256: string;
  fileSizeBytes: number;
  manifest: ParsedApkManifest | null;
  signing: ParsedApkSigning;
  errors: string[];
  warnings: string[];
  errorCodes: string[];
}

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const AXML_MAGIC = 0x00080003;
const CHUNK_STRING_POOL = 0x0001;
const CHUNK_START_ELEMENT = 0x0102;
const APK_SIG_V2_ID = 0x7109871a;
const APK_SIG_V3_ID = 0xf05368c0;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_CERT_BYTES = 256 * 1024;
const MAX_ZIP_ENTRIES = 25_000;

function readZipCentralDirectory(buf: Buffer): {
  entries: ZipEntry[];
  cdOffset: number;
  cdSize: number;
  error?: string;
} {
  if (buf.length < 1024) {
    return { entries: [], cdOffset: 0, cdSize: 0, error: 'File is too small to be a valid Android APK (< 1 KB).' };
  }
  if (buf.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    return { entries: [], cdOffset: 0, cdSize: 0, error: 'File does not start with a valid ZIP/APK signature.' };
  }

  const minEocd = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    return { entries: [], cdOffset: 0, cdSize: 0, error: 'APK archive is truncated or missing its ZIP central directory trailer.' };
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || cdSize === 0 || cdOffset + cdSize > buf.length || cdOffset >= eocdOffset) {
    return { entries: [], cdOffset: 0, cdSize: 0, error: 'APK ZIP central directory metadata is invalid or corrupted.' };
  }

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  const cap = Math.min(totalEntries, MAX_ZIP_ENTRIES);
  for (let i = 0; i < cap; i++) {
    if (pos + 46 > cdOffset + cdSize || pos + 46 > buf.length) break;
    if (buf.readUInt32LE(pos) !== CD_SIGNATURE) {
      return { entries: [], cdOffset, cdSize, error: 'APK ZIP central directory header is malformed.' };
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > buf.length) {
      return { entries: [], cdOffset, cdSize, error: 'APK ZIP entry filename exceeds archive bounds.' };
    }
    const name = buf.subarray(pos + 46, nameEnd).toString('utf8');
    entries.push({ name, method, compSize, uncompSize, localHeaderOffset });
    pos = nameEnd + extraLen + commentLen;
  }

  return { entries, cdOffset, cdSize };
}

function hasUnsafeZipEntryName(name: string): boolean {
  if (!name || name.includes('\0')) return true;
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:/.test(name)) return true;
  const normalized = name.replace(/\\/g, '/');
  return normalized.split('/').some((seg) => seg === '..');
}

function extractZipEntry(buf: Buffer, entry: ZipEntry, maxOutputBytes: number): Buffer | null {
  if (entry.uncompSize > maxOutputBytes) return null;
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== LOCAL_SIGNATURE) return null;
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > buf.length) return null;
  const slice = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    return slice.byteLength <= maxOutputBytes ? Buffer.from(slice) : null;
  }
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(slice, { maxOutputLength: maxOutputBytes });
    } catch {
      return null;
    }
  }
  return null;
}

function parseAxmlManifest(data: Buffer): ParsedApkManifest | null {
  if (data.length < 16 || data.readUInt32LE(0) !== AXML_MAGIC) return null;
  let pos = 8;
  const strings: string[] = [];
  const manifestAttrs: Record<string, string | number> = {};
  const usesSdkAttrs: Record<string, string | number> = {};

  while (pos + 8 <= data.length) {
    const chunkType = data.readUInt16LE(pos);
    const headerSize = data.readUInt16LE(pos + 2);
    const chunkSize = data.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > data.length) break;

    if (chunkType === CHUNK_STRING_POOL && pos + 28 <= data.length) {
      const stringCount = data.readUInt32LE(pos + 8);
      const flags = data.readUInt32LE(pos + 16);
      const stringsStart = data.readUInt32LE(pos + 20);
      const isUtf8 = Boolean(flags & (1 << 8));
      const poolBase = pos + stringsStart;
      const safeCount = Math.min(stringCount, 50_000);

      for (let i = 0; i < safeCount; i++) {
        const offPos = pos + headerSize + i * 4;
        if (offPos + 4 > data.length) break;
        const off = data.readUInt32LE(offPos);
        let p = poolBase + off;
        if (p >= pos + chunkSize) {
          strings.push('');
          continue;
        }
        if (isUtf8) {
          if (p >= data.length) {
            strings.push('');
            continue;
          }
          p += data[p] & 0x80 ? 2 : 1;
          if (p >= data.length) {
            strings.push('');
            continue;
          }
          let byteLen = data[p++];
          if (byteLen & 0x80) {
            if (p >= data.length) {
              strings.push('');
              continue;
            }
            byteLen = ((byteLen & 0x7f) << 8) | data[p++];
          }
          strings.push(data.subarray(p, Math.min(data.length, p + byteLen)).toString('utf8'));
        } else {
          if (p + 2 > data.length) {
            strings.push('');
            continue;
          }
          let u16Len = data.readUInt16LE(p);
          p += 2;
          if (u16Len & 0x8000) {
            if (p + 2 > data.length) {
              strings.push('');
              continue;
            }
            u16Len = ((u16Len & 0x7fff) << 16) | data.readUInt16LE(p);
            p += 2;
          }
          strings.push(data.subarray(p, Math.min(data.length, p + u16Len * 2)).toString('utf16le'));
        }
      }
    } else if (chunkType === CHUNK_START_ELEMENT && pos + 36 <= data.length) {
      const nameIdx = data.readUInt32LE(pos + 20);
      const attrStart = data.readUInt16LE(pos + 24);
      const attrSize = data.readUInt16LE(pos + 26);
      const attrCount = data.readUInt16LE(pos + 28);
      const tag = nameIdx < strings.length ? strings[nameIdx] : '';

      if ((tag === 'manifest' || tag === 'uses-sdk') && attrSize >= 20) {
        const target = tag === 'manifest' ? manifestAttrs : usesSdkAttrs;
        let apos = pos + 16 + attrStart;
        for (let i = 0; i < Math.min(attrCount, 100); i++) {
          if (apos + 20 > pos + chunkSize) break;
          const attrNameIdx = data.readUInt32LE(apos + 4);
          const rawValIdx = data.readUInt32LE(apos + 8);
          const valType = data[apos + 15];
          const valData = data.readUInt32LE(apos + 16);
          const key = attrNameIdx < strings.length ? strings[attrNameIdx] : '';
          if (key) {
            if (rawValIdx !== 0xffffffff && rawValIdx < strings.length) {
              target[key] = strings[rawValIdx];
            } else if (valType === 0x03 && valData < strings.length) {
              target[key] = strings[valData];
            } else if (valType === 0x10 || valType === 0x11) {
              target[key] = valData;
            }
          }
          apos += attrSize;
        }
      }
    }

    pos += chunkSize;
  }

  const pkg = typeof manifestAttrs.package === 'string' ? manifestAttrs.package.trim() : '';
  const vName = manifestAttrs.versionName !== undefined ? String(manifestAttrs.versionName).trim() : '';
  const vCodeRaw = Number(manifestAttrs.versionCode);
  const vCode = Number.isInteger(vCodeRaw) && vCodeRaw >= 1 ? vCodeRaw : 0;

  if (!pkg || !vCode) return null;

  const toNumOrNull = (val: string | number | undefined): number | null => {
    const n = Number(val);
    return Number.isInteger(n) && n >= 1 ? n : null;
  };

  return {
    packageName: pkg,
    versionName: vName || String(vCode),
    versionCode: vCode,
    minSdkVersion: toNumOrNull(usesSdkAttrs.minSdkVersion),
    targetSdkVersion: toNumOrNull(usesSdkAttrs.targetSdkVersion),
    compileSdkVersion: toNumOrNull(manifestAttrs.compileSdkVersion),
  };
}

function inspectCertificateDer(
  certDer: Buffer,
  scheme: ParsedApkSigning['signingScheme']
): ParsedApkSigning {
  const certSha1 = crypto.createHash('sha1').update(certDer).digest('hex');
  const certSha256 = crypto.createHash('sha256').update(certDer).digest('hex');
  try {
    const x509 = new crypto.X509Certificate(certDer);
    const subject = x509.subject.replace(/\n/g, ', ');
    const issuer = x509.issuer.replace(/\n/g, ', ');
    const isDebugSigned = /android debug/i.test(subject) || /android debug/i.test(issuer);
    const nowMs = Date.now();
    const validFromMs = x509.validFrom ? Date.parse(x509.validFrom) : Number.NaN;
    const validToMs = x509.validTo ? Date.parse(x509.validTo) : Number.NaN;
    const certNotYetValid = Number.isFinite(validFromMs) && nowMs < validFromMs;
    const certExpired = Number.isFinite(validToMs) && nowMs > validToMs;
    return {
      signingScheme: scheme,
      certSha1,
      certSha256,
      subject,
      issuer,
      validFrom: x509.validFrom || null,
      validTo: x509.validTo || null,
      isDebugSigned,
      certExpired,
      certNotYetValid,
      cryptographicDigestVerified: false,
    };
  } catch {
    return {
      signingScheme: scheme,
      certSha1,
      certSha256,
      subject: '',
      issuer: '',
      validFrom: null,
      validTo: null,
      isDebugSigned: false,
      signatureBlockMalformed: true,
      cryptographicDigestVerified: false,
    };
  }
}

function extractSigningBlockCert(
  buf: Buffer,
  cdOffset: number
): { signing: ParsedApkSigning | null; malformed: boolean } {
  if (cdOffset < 32 || cdOffset > buf.length) return { signing: null, malformed: false };
  const magic = buf.subarray(cdOffset - 16, cdOffset).toString('ascii');
  if (magic !== 'APK Sig Block 42') return { signing: null, malformed: false };

  const sizeEnd = Number(buf.readBigUInt64LE(cdOffset - 24));
  const blockStart = cdOffset - sizeEnd - 8;
  if (!Number.isSafeInteger(sizeEnd) || blockStart < 0 || blockStart + 24 >= cdOffset) {
    return { signing: null, malformed: true };
  }

  const sizeStart = Number(buf.readBigUInt64LE(blockStart));
  if (sizeStart !== sizeEnd) return { signing: null, malformed: true };

  let pos = blockStart + 8;
  const end = cdOffset - 24;
  let foundV2: Buffer | null = null;
  let foundV3: Buffer | null = null;

  while (pos + 12 <= end) {
    const pairLen = Number(buf.readBigUInt64LE(pos));
    pos += 8;
    if (!Number.isSafeInteger(pairLen) || pairLen < 4 || pos + pairLen > end) {
      return { signing: null, malformed: true };
    }
    const blockId = buf.readUInt32LE(pos);
    const val = buf.subarray(pos + 4, pos + pairLen);
    if (blockId === APK_SIG_V3_ID) foundV3 = val;
    if (blockId === APK_SIG_V2_ID) foundV2 = val;
    pos += pairLen;
  }

  const pick = foundV3 ? { val: foundV3, scheme: 'v3' as const } : foundV2 ? { val: foundV2, scheme: 'v2' as const } : null;
  if (!pick) return { signing: null, malformed: false };

  try {
    const v = pick.val;
    if (v.length < 16) return { signing: null, malformed: true };
    // signers sequence -> first signer -> signed_data -> digests -> certificates -> first cert DER
    const signersLen = v.readUInt32LE(0);
    if (4 + signersLen > v.length) return { signing: null, malformed: true };
    const signerLen = v.readUInt32LE(4);
    if (8 + signerLen > v.length) return { signing: null, malformed: true };
    const signedDataLen = v.readUInt32LE(8);
    const sdStart = 12;
    if (sdStart + signedDataLen > v.length) return { signing: null, malformed: true };
    const sd = v.subarray(sdStart, sdStart + signedDataLen);
    if (sd.length < 12) return { signing: null, malformed: true };
    const digestsLen = sd.readUInt32LE(0);
    const certsPos = 4 + digestsLen;
    if (certsPos + 8 > sd.length) return { signing: null, malformed: true };
    const certsLen = sd.readUInt32LE(certsPos);
    if (certsPos + 4 + certsLen > sd.length) return { signing: null, malformed: true };
    const firstCertLen = sd.readUInt32LE(certsPos + 4);
    const certStart = certsPos + 8;
    if (firstCertLen === 0 || firstCertLen > MAX_CERT_BYTES || certStart + firstCertLen > sd.length) {
      return { signing: null, malformed: true };
    }
    const inspected = inspectCertificateDer(
      Buffer.from(sd.subarray(certStart, certStart + firstCertLen)),
      pick.scheme
    );
    return { signing: inspected, malformed: Boolean(inspected.signatureBlockMalformed) };
  } catch {
    return { signing: null, malformed: true };
  }
}

export function inspectApkBuffer(buf: Buffer): ApkInspectionResult {
  const fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const errors: string[] = [];
  const warnings: string[] = [];
  const errorCodes: string[] = [];

  const addError = (code: string, message: string) => {
    errors.push(message);
    if (!errorCodes.includes(code)) errorCodes.push(code);
  };

  const noSig: ParsedApkSigning = {
    signingScheme: 'none',
    certSha1: '',
    certSha256: '',
    subject: '',
    issuer: '',
    validFrom: null,
    validTo: null,
    isDebugSigned: false,
    cryptographicDigestVerified: false,
  };

  const cd = readZipCentralDirectory(buf);
  if (cd.error) {
    return {
      validArchive: false,
      fileSha256,
      fileSizeBytes: buf.byteLength,
      manifest: null,
      signing: noSig,
      errors: [cd.error],
      warnings,
      errorCodes: ['INVALID_ARCHIVE'],
    };
  }

  const unsafeEntries = cd.entries.filter((e) => hasUnsafeZipEntryName(e.name));
  if (unsafeEntries.length > 0) {
    addError(
      'UNSAFE_ARCHIVE_ENTRY',
      `Archive contains unsafe path entry (${unsafeEntries[0].name.slice(0, 80)}).`
    );
  }

  const manifestEntries = cd.entries.filter((e) => e.name === 'AndroidManifest.xml');
  if (manifestEntries.length > 1) {
    addError(
      'DUPLICATE_MANIFEST',
      'Archive contains multiple AndroidManifest.xml entries and cannot be trusted.'
    );
  }
  const manifestEntry = manifestEntries[0];
  const hasDexOrRes = cd.entries.some(
    (e) => e.name === 'classes.dex' || e.name === 'resources.arsc' || /^classes\d+\.dex$/.test(e.name)
  );

  if (!manifestEntry) {
    addError('MISSING_MANIFEST', 'Archive is missing AndroidManifest.xml and is not a valid Android APK.');
  }
  if (!hasDexOrRes) {
    addError(
      'MISSING_CODE_OR_RESOURCES',
      'Archive is missing compiled app bytecode (classes.dex) or resources (resources.arsc).'
    );
  }

  let manifest: ParsedApkManifest | null = null;
  if (manifestEntry && manifestEntries.length === 1) {
    const manifestBuf = extractZipEntry(buf, manifestEntry, MAX_MANIFEST_BYTES);
    if (!manifestBuf) {
      addError('CORRUPT_MANIFEST', 'Unable to decompress AndroidManifest.xml from APK archive.');
    } else {
      manifest = parseAxmlManifest(manifestBuf);
      if (!manifest) {
        addError(
          'INVALID_MANIFEST',
          'Could not parse package ID, versionName, or versionCode from AndroidManifest.xml.'
        );
      }
    }
  }

  const sigResult = extractSigningBlockCert(buf, cd.cdOffset);
  let signing = sigResult.signing;
  if (sigResult.malformed) {
    addError(
      'MALFORMED_SIGNATURE_BLOCK',
      'APK Signature Scheme v2/v3 signing block is present but corrupted or malformed.'
    );
    signing = signing || { ...noSig, signatureBlockMalformed: true };
  } else if (!signing) {
    const v1Entry = cd.entries.find((e) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(e.name));
    if (v1Entry) {
      warnings.push(
        'APK uses legacy JAR v1 signature only; pure-Node inspection cannot extract or verify its signing certificate. Verify with apksigner before release.'
      );
      signing = { ...noSig, signingScheme: 'v1' };
    } else {
      signing = noSig;
      addError('UNSIGNED_APK', 'APK is unsigned (no APK Signature Scheme v2/v3 or v1 signature found).');
    }
  }

  if (signing.certExpired) {
    addError(
      'CERT_EXPIRED',
      `APK signing certificate expired on ${signing.validTo || 'an earlier date'}.`
    );
  }
  if (signing.certNotYetValid) {
    addError(
      'CERT_NOT_YET_VALID',
      `APK signing certificate is not valid until ${signing.validFrom || 'a future date'}.`
    );
  }

  if (signing.isDebugSigned) {
    warnings.push('APK is signed with an Android Debug certificate rather than a production release keystore.');
  } else if (signing.certSha256 && !signing.signatureBlockMalformed) {
    warnings.push(
      'Server verified archive structure and extracted X.509 certificate metadata. Full cryptographic digest verification requires apksigner in your release CI/Android Studio workflow.'
    );
  }

  const expectedPkg = (process.env.EXPECTED_ANDROID_PACKAGE_ID || 'in.govcareer.app').trim();
  const expectedCertSha1 = (process.env.EXPECTED_ANDROID_CERT_SHA1 || '').trim().toLowerCase().replace(/:/g, '');
  const expectedCert = (process.env.EXPECTED_ANDROID_CERT_SHA256 || '').trim().toLowerCase().replace(/:/g, '');

  if (manifest && expectedPkg && manifest.packageName !== expectedPkg) {
    warnings.push(
      `Embedded package ID "${manifest.packageName}" does not match expected package ID "${expectedPkg}".`
    );
  }
  if (expectedCertSha1 && !/^[a-f0-9]{40}$/.test(expectedCertSha1)) {
    addError(
      'INVALID_EXPECTED_CERT_SHA1',
      'EXPECTED_ANDROID_CERT_SHA1 must be a 40-character hexadecimal X.509 certificate SHA-1 fingerprint (do not enter a SHA-256 value).'
    );
  } else if (expectedCertSha1 && signing.certSha1 && signing.certSha1.toLowerCase() !== expectedCertSha1) {
    addError(
      'CERT_SHA1_MISMATCH',
      `Signing certificate SHA-1 mismatch: embedded ${signing.certSha1.slice(0, 12)}… does not match pinned Firebase/release SHA-1 ${expectedCertSha1.slice(0, 12)}….`
    );
  }
  if (expectedCert && !/^[a-f0-9]{64}$/.test(expectedCert)) {
    addError(
      'INVALID_EXPECTED_CERT_SHA256',
      'EXPECTED_ANDROID_CERT_SHA256 must be a 64-character hexadecimal X.509 certificate SHA-256 fingerprint (do not enter a SHA-1 value).'
    );
  } else if (expectedCert && signing.certSha256 && signing.certSha256.toLowerCase() !== expectedCert) {
    addError(
      'CERT_MISMATCH',
      `Signing certificate mismatch: embedded ${signing.certSha256.slice(0, 12)}… does not match pinned release certificate ${expectedCert.slice(0, 12)}….`
    );
  }

  return {
    validArchive: errors.length === 0,
    fileSha256,
    fileSizeBytes: buf.byteLength,
    manifest,
    signing,
    errors,
    warnings,
    errorCodes,
  };
}
