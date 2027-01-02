import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Copy,
  Database,
  Eye,
  FileCheck2,
  Loader2,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AndroidAppRelease,
  NotificationCampaign,
  ReleaseDiagnostics,
  SyncManifest,
  WebsiteAnnouncement,
} from '../../types/govcareer';

export type PlatformSubMode = 'releases' | 'announcements' | 'notifications';

interface AdminPlatformSectionProps {
  mode: PlatformSubMode;
  isSuperAdmin: boolean;
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onSuccessMessage: (msg: string) => void;
  onErrorMessage: (msg: string) => void;
  onRefreshAudit?: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

interface ApkValidationReport {
  valid: boolean;
  fileName?: string | null;
  validatedAt?: string;
  fileSha256: string;
  fileSizeBytes: number;
  manifest: {
    packageName: string;
    versionName: string;
    versionCode: number;
    minSdkVersion: number | null;
    targetSdkVersion: number | null;
    compileSdkVersion: number | null;
  } | null;
  signing: {
    signingScheme: 'v3' | 'v2' | 'v1' | 'none';
    certSha1?: string;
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
  };
  existingHighestVersionCode: number;
  expectedPackageId: string;
  certPinConfigured: boolean;
  historyCheckStatus?: 'ok' | 'unavailable';
  errors: string[];
  errorCodes?: string[];
  warnings: string[];
}

async function computeClientSha256Hex(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle) return '';
  const buf = await file.arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function sdkToLabel(minSdk: number | null | undefined): string {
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
  return 'Android 8.0+ (API 26+)';
}

export const AdminPlatformSection: React.FC<AdminPlatformSectionProps> = ({
  mode,
  isSuperAdmin,
  authFetch,
  onSuccessMessage,
  onErrorMessage,
  onRefreshAudit,
}) => {
  const [manifest, setManifest] = useState<SyncManifest | null>(null);
  const [releases, setReleases] = useState<AndroidAppRelease[]>([]);
  const [diagnostics, setDiagnostics] = useState<ReleaseDiagnostics | null>(null);
  const [announcements, setAnnouncements] = useState<WebsiteAnnouncement[]>([]);
  const [campaigns, setCampaigns] = useState<NotificationCampaign[]>([]);
  const [fcmConfigured, setFcmConfigured] = useState(false);
  const [loading, setLoading] = useState(false);
  const onErrorRef = useRef(onErrorMessage);
  useEffect(() => {
    onErrorRef.current = onErrorMessage;
  }, [onErrorMessage]);

  // APK upload state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileGenRef = useRef(0);
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [clientSha256, setClientSha256] = useState('');
  const [clientHashing, setClientHashing] = useState(false);
  const [versionName, setVersionName] = useState('');
  const [versionCode, setVersionCode] = useState('');
  const [minSupportedCode, setMinSupportedCode] = useState('1');
  const [isMandatory, setIsMandatory] = useState(false);
  const [supportedAndroid, setSupportedAndroid] = useState('Android 8.0+ (API 26+)');
  const [signingCertSha256, setSigningCertSha256] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [validating, setValidating] = useState(false);
  const [validationReport, setValidationReport] = useState<ApkValidationReport | null>(null);
  const [requestFailure, setRequestFailure] = useState<{ kind: 'network' | 'server'; message: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [verifyingStorage, setVerifyingStorage] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [restoredVerifiedIds, setRestoredVerifiedIds] = useState<Set<string>>(() => new Set());
  const [expandedShaIds, setExpandedShaIds] = useState<Set<string>>(() => new Set());
  const [copiedShaId, setCopiedShaId] = useState<string | null>(null);
  const [storageHealth, setStorageHealth] = useState<{
    provider: string;
    reachable: boolean;
    pushAllowed?: boolean | null;
    releaseTagPresent?: boolean | null;
    assetCount?: number | null;
    rateLimitRemaining?: number | null;
    checkedAt: string;
    detail: string;
  } | null>(null);
  const [verifySummary, setVerifySummary] = useState<{
    checkedAt: string;
    totalRecords: number;
    availableCount: number;
    missingCount: number;
    integrityFailureCount: number;
    errorCount: number;
    durableAcrossRestarts?: boolean;
  } | null>(null);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<AndroidAppRelease | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Release preview & policy modal state
  const [previewRelease, setPreviewRelease] = useState<AndroidAppRelease | null>(null);
  const [policyRelease, setPolicyRelease] = useState<AndroidAppRelease | null>(null);
  const [policyMandatory, setPolicyMandatory] = useState(false);
  const [policyMinCode, setPolicyMinCode] = useState('1');
  const [policyNotes, setPolicyNotes] = useState('');
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Announcement form state
  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annType, setAnnType] = useState<WebsiteAnnouncement['type']>('info');
  const [annPriority, setAnnPriority] = useState<WebsiteAnnouncement['priority']>('normal');
  const [annCtaLabel, setAnnCtaLabel] = useState('');
  const [annCtaUrl, setAnnCtaUrl] = useState('');
  const [annExpiresAt, setAnnExpiresAt] = useState('');
  const [annShowHome, setAnnShowHome] = useState(true);
  const [annShowApp, setAnnShowApp] = useState(true);
  const [savingAnn, setSavingAnn] = useState(false);

  // Campaign form state
  const [cmpTitle, setCmpTitle] = useState('');
  const [cmpBody, setCmpBody] = useState('');
  const [cmpCategory, setCmpCategory] = useState('recruitment');
  const [cmpTopic, setCmpTopic] = useState('all_jobs');
  const [cmpDeepLink, setCmpDeepLink] = useState('govcareer://explore');
  const [stagingCmp, setStagingCmp] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const manifestRes = await fetch('/api/app/sync/manifest', { cache: 'no-store' });
      if (manifestRes.ok) setManifest((await manifestRes.json()) as SyncManifest);

      if (mode === 'releases') {
        const res = await authFetch('/api/admin/releases');
        const data = await res.json().catch(() => ({}));
        if (data.diagnostics) {
          setDiagnostics(data.diagnostics as ReleaseDiagnostics);
        }
        if (data.storageHealth) {
          setStorageHealth(data.storageHealth);
        }
        if (!res.ok) {
          throw new Error(data.error || `Unable to load Android APK releases (HTTP ${res.status}).`);
        }
        setReleases(Array.isArray(data.items) ? (data.items as AndroidAppRelease[]) : []);
      } else if (mode === 'announcements') {
        const res = await authFetch('/api/admin/announcements');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Unable to load announcements (HTTP ${res.status}).`);
        }
        setAnnouncements(Array.isArray(data.items) ? (data.items as WebsiteAnnouncement[]) : []);
      } else if (mode === 'notifications') {
        const res = await authFetch('/api/admin/notifications/campaigns');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Unable to load notification campaigns (HTTP ${res.status}).`);
        }
        setCampaigns(Array.isArray(data.items) ? (data.items as NotificationCampaign[]) : []);
        setFcmConfigured(Boolean(data.fcmConfigured));
      }
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : 'Unable to load platform data.');
    } finally {
      setLoading(false);
    }
  }, [authFetch, mode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const resetFormAndReport = (clearMessages = true) => {
    setValidationReport(null);
    setRequestFailure(null);
    setClientSha256('');
    setClientHashing(false);
    setVersionName('');
    setVersionCode('');
    setMinSupportedCode('1');
    setIsMandatory(false);
    setSupportedAndroid('Android 8.0+ (API 26+)');
    setSigningCertSha256('');
    setReleaseNotes('');
    if (clearMessages) {
      onErrorMessage('');
      onSuccessMessage('');
    }
  };

  const handleResetApkSelection = () => {
    fileGenRef.current += 1;
    setApkFile(null);
    setValidating(false);
    setUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    resetFormAndReport(true);
  };

  const handleApkFileChange = (nextFile: File | null) => {
    const gen = ++fileGenRef.current;
    setApkFile(nextFile);
    setValidating(false);
    resetFormAndReport(true);
    if (!nextFile) return;

    setClientHashing(true);
    void computeClientSha256Hex(nextFile)
      .then((hash) => {
        if (fileGenRef.current === gen) {
          setClientSha256(hash);
        }
      })
      .catch(() => {
        if (fileGenRef.current === gen) {
          setClientSha256('');
        }
      })
      .finally(() => {
        if (fileGenRef.current === gen) {
          setClientHashing(false);
        }
      });
  };

  const handleValidateApk = async () => {
    if (!apkFile) {
      onErrorMessage('Select a signed Android .apk binary file first.');
      return;
    }
    if (!apkFile.name.toLowerCase().endsWith('.apk')) {
      onErrorMessage('Only .apk files are accepted.');
      return;
    }
    const gen = fileGenRef.current;
    setValidating(true);
    setValidationReport(null);
    setRequestFailure(null);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const buf = await apkFile.arrayBuffer();
      const qs = new URLSearchParams({ fileName: apkFile.name });
      const res = await authFetch(`/api/admin/releases/validate?${qs.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.android.package-archive' },
        body: buf,
      });
      const data = (await res.json().catch(() => null)) as (ApkValidationReport & { error?: string }) | null;
      if (fileGenRef.current !== gen) return;
      if (!data || typeof data !== 'object') {
        const msg = `Server returned an unreadable response (HTTP ${res.status}). No validation result was recorded.`;
        setRequestFailure({ kind: 'server', message: msg });
        onErrorMessage(msg);
        return;
      }
      if (Array.isArray(data.errors) && typeof data.fileSha256 === 'string') {
        setValidationReport({
          ...data,
          fileName: data.fileName || apkFile.name,
          validatedAt: data.validatedAt || new Date().toISOString(),
        });
      }
      if (!res.ok) {
        const msg = data.error || `APK validation request failed (HTTP ${res.status}).`;
        if (!Array.isArray(data.errors) || typeof data.fileSha256 !== 'string') {
          setRequestFailure({ kind: 'server', message: msg });
        }
        onErrorMessage(msg);
        return;
      }
      if (data.manifest) {
        setVersionName(data.manifest.versionName || '');
        setVersionCode(String(data.manifest.versionCode || ''));
        setSupportedAndroid(sdkToLabel(data.manifest.minSdkVersion));
        if (!minSupportedCode || Number(minSupportedCode) > data.manifest.versionCode) {
          setMinSupportedCode('1');
        }
      }
      if (data.signing?.certSha256) {
        setSigningCertSha256(data.signing.certSha256);
      }
      if (data.valid) {
        onSuccessMessage(
          `Validation passed for ${apkFile.name} (${data.manifest?.packageName} v${data.manifest?.versionName}, code ${data.manifest?.versionCode}). Ready to upload & stage.`
        );
      } else {
        onErrorMessage(data.errors?.[0] || 'APK failed validation checks. Review the latest report below.');
      }
    } catch (err) {
      if (fileGenRef.current !== gen) return;
      const msg =
        err instanceof Error && err.message
          ? `Network or request failure while validating APK: ${err.message}`
          : 'Network error while validating APK. Check your connection and retry.';
      setRequestFailure({ kind: 'network', message: msg });
      onErrorMessage(msg);
    } finally {
      if (fileGenRef.current === gen) {
        setValidating(false);
      }
    }
  };

  const handleUploadApk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apkFile) {
      onErrorMessage('Select a signed Android .apk binary file first.');
      return;
    }
    if (!apkFile.name.toLowerCase().endsWith('.apk')) {
      onErrorMessage('Only .apk files are accepted.');
      return;
    }
    const gen = fileGenRef.current;
    setUploading(true);
    setRequestFailure(null);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const qs = new URLSearchParams({
        fileName: apkFile.name,
        packageName: validationReport?.manifest?.packageName || 'in.govcareer.app',
        versionName: versionName.trim(),
        versionCode: versionCode.trim(),
        minSupportedVersionCode: minSupportedCode.trim() || '1',
        isMandatory: isMandatory ? 'true' : 'false',
        supportedAndroid: supportedAndroid.trim() || 'Android 8.0+ (API 26+)',
        releaseNotes: releaseNotes.trim() || 'Stability and synchronization improvements.',
        signingCertSha256: signingCertSha256.trim(),
      });
      const buf = await apkFile.arrayBuffer();
      const res = await authFetch(`/api/admin/releases/upload?${qs.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.android.package-archive' },
        body: buf,
      });
      const data = await res.json().catch(() => null);
      if (fileGenRef.current !== gen) return;
      if (!res.ok) {
        if (
          data &&
          typeof data === 'object' &&
          Array.isArray(data.errors) &&
          data.errors.length > 0 &&
          typeof data.fileSha256 === 'string'
        ) {
          setValidationReport({
            valid: false,
            fileName: data.fileName || apkFile.name,
            validatedAt: data.validatedAt || new Date().toISOString(),
            fileSha256: data.fileSha256,
            fileSizeBytes: typeof data.fileSizeBytes === 'number' ? data.fileSizeBytes : apkFile.size,
            manifest: data.manifest || null,
            signing: data.signing || {
              signingScheme: 'none',
              certSha1: '',
              certSha256: '',
              subject: '',
              issuer: '',
              validFrom: null,
              validTo: null,
              isDebugSigned: false,
            },
            existingHighestVersionCode:
              typeof data.existingHighestVersionCode === 'number' ? data.existingHighestVersionCode : 0,
            expectedPackageId: typeof data.expectedPackageId === 'string' ? data.expectedPackageId : 'in.govcareer.app',
            certPinConfigured: Boolean(data.certPinConfigured),
            historyCheckStatus: data.historyCheckStatus === 'unavailable' ? 'unavailable' : 'ok',
            errors: data.errors as string[],
            errorCodes: Array.isArray(data.errorCodes) ? (data.errorCodes as string[]) : [],
            warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : [],
          });
        } else {
          setValidationReport(null);
          setRequestFailure({
            kind: 'server',
            message: (data && data.error) || `APK upload request failed (HTTP ${res.status}).`,
          });
        }
        onErrorMessage((data && data.error) || `APK upload failed (HTTP ${res.status}).`);
        return;
      }
      const uploadedRel = data?.release as AndroidAppRelease | undefined;
      onSuccessMessage(
        `Uploaded APK ${apkFile.name} as v${uploadedRel?.versionName || versionName.trim()} (${uploadedRel?.versionCode || versionCode.trim()}) — manifest, certificate & SHA-256 checked and staged for approval.`
      );
      fileGenRef.current += 1;
      setApkFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      resetFormAndReport(false);
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      if (fileGenRef.current !== gen) return;
      const msg =
        err instanceof Error && err.message
          ? `Network or request failure while uploading APK: ${err.message}`
          : 'Network error while uploading APK. Check your connection and retry.';
      setRequestFailure({ kind: 'network', message: msg });
      onErrorMessage(msg);
    } finally {
      if (fileGenRef.current === gen) {
        setUploading(false);
      }
    }
  };

  const openPolicyEditor = (rel: AndroidAppRelease) => {
    setPolicyRelease(rel);
    setPolicyMandatory(Boolean(rel.isMandatory));
    setPolicyMinCode(String(rel.minSupportedVersionCode || 1));
    setPolicyNotes(rel.releaseNotes || '');
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyRelease) return;
    setSavingPolicy(true);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch(`/api/admin/releases/${encodeURIComponent(policyRelease.id)}/policy`, {
        method: 'PATCH',
        body: JSON.stringify({
          isMandatory: policyMandatory,
          minSupportedVersionCode: Number(policyMinCode),
          releaseNotes: policyNotes.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Unable to update release policy.');
      onSuccessMessage(`Updated update policy for v${policyRelease.versionName} (${policyRelease.versionCode}).`);
      setPolicyRelease(null);
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to update release policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleReleaseAction = async (id: string, action: 'approve' | 'publish' | 'rollback') => {
    setActionId(`${id}:${action}`);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch(`/api/admin/releases/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Unable to ${action} release.`);
      const fcmNote =
        action === 'publish' && data.fcmDispatch?.sent ? ' · FCM app_update push dispatched.' : '';
      onSuccessMessage(`Release ${id} ${action === 'rollback' ? 'rolled back' : `${action}d`}.${fcmNote}`);
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : `Unable to ${action} release.`);
    } finally {
      setActionId(null);
    }
  };

  const handleVerifyAllBinaries = async () => {
    if (!isSuperAdmin) return;
    setVerifyingStorage(true);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch('/api/admin/releases/verify-storage', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Storage verification failed (HTTP ${res.status}).`);
      if (Array.isArray(data.items)) setReleases(data.items as AndroidAppRelease[]);
      if (data.diagnostics) setDiagnostics(data.diagnostics as ReleaseDiagnostics);
      if (data.storageHealth) setStorageHealth(data.storageHealth);
      if (data.summary) setVerifySummary(data.summary);
      const s = data.summary;
      if (s) {
        onSuccessMessage(
          `Integrity check complete: ${s.availableCount} verified, ${s.missingCount} missing, ${s.integrityFailureCount} verification failure(s), ${s.errorCount} pending/error.`
        );
      }
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to verify release storage.');
    } finally {
      setVerifyingStorage(false);
    }
  };

  const handleVerifySingleRelease = async (rel: AndroidAppRelease) => {
    if (!isSuperAdmin) return;
    setVerifyingId(rel.id);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch(`/api/admin/releases/${encodeURIComponent(rel.id)}/verify`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Verification failed for ${rel.id} (HTTP ${res.status}).`);
      if (data.release) {
        const updated = data.release as AndroidAppRelease;
        setReleases((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      }
      const v = data.verification as { integrityStatus?: string; sha256Verified?: boolean; reason?: string } | undefined;
      if (v?.integrityStatus === 'available' && v.sha256Verified) {
        onSuccessMessage(`Release ${rel.id} verified against persistent storage (exact SHA-256 match).`);
      } else if (v?.integrityStatus === 'missing') {
        onErrorMessage(`Missing Binary: Original APK for ${rel.id} was not found in storage. Recover it from an authentic backup.`);
      } else if (v?.integrityStatus === 'integrity_failure') {
        onErrorMessage(`Verification Failed for ${rel.id}: ${v.reason || 'SHA-256 or byte-size mismatch.'}`);
      } else {
        onErrorMessage(`Verification Pending / Error for ${rel.id}: ${v?.reason || 'Unable to verify binary right now.'}`);
      }
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to verify release binary.');
    } finally {
      setVerifyingId(null);
    }
  };

  const toggleExpandSha = (id: string) => {
    setExpandedShaIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopySha = async (id: string, sha256: string) => {
    try {
      await navigator.clipboard.writeText(sha256);
      setCopiedShaId(id);
      setTimeout(() => setCopiedShaId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      onErrorMessage('Unable to copy checksum in this browser context.');
    }
  };

  const handleBeginRestore = (rel: AndroidAppRelease) => {
    setRestoreTarget(rel);
    if (restoreFileInputRef.current) {
      restoreFileInputRef.current.value = '';
      restoreFileInputRef.current.click();
    }
  };

  const handleRestoreFileSelected = async (file: File | null) => {
    const target = restoreTarget;
    setRestoreTarget(null);
    if (!file || !target) return;
    if (!file.name.toLowerCase().endsWith('.apk')) {
      onErrorMessage('Only .apk files can be used to restore a historical binary.');
      return;
    }
    setRestoringId(target.id);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const buf = await file.arrayBuffer();
      const res = await authFetch(`/api/admin/releases/${encodeURIComponent(target.id)}/restore-binary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.android.package-archive' },
        body: buf,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Binary restoration rejected (HTTP ${res.status}).`);
      }
      setRestoredVerifiedIds((prev) => {
        const next = new Set(prev);
        next.add(target.id);
        return next;
      });
      onSuccessMessage(
        data.alreadyPresent
          ? `Binary for ${target.id} is already present and SHA-256 verified.`
          : `Restored and Verified exact binary for ${target.id} (${target.fileName}) without modifying historical metadata.`
      );
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to restore APK binary.');
    } finally {
      setRestoringId(null);
      if (restoreFileInputRef.current) restoreFileInputRef.current.value = '';
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAnn(true);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch('/api/admin/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: annTitle.trim(),
          message: annMessage.trim(),
          type: annType,
          priority: annPriority,
          ctaLabel: annCtaLabel.trim(),
          ctaUrl: annCtaUrl.trim(),
          expiresAt: annExpiresAt.trim(),
          active: true,
          showOnHome: annShowHome,
          showInApp: annShowApp,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to publish announcement.');
      onSuccessMessage(`Announcement "${annTitle.trim()}" published to website & Android sync feed.`);
      setAnnTitle('');
      setAnnMessage('');
      setAnnCtaLabel('');
      setAnnCtaUrl('');
      setAnnExpiresAt('');
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to save announcement.');
    } finally {
      setSavingAnn(false);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    setActionId(id);
    try {
      const res = await authFetch(`/api/admin/announcements/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to delete announcement.');
      onSuccessMessage('Announcement removed.');
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to delete announcement.');
    } finally {
      setActionId(null);
    }
  };

  const handleStageCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setStagingCmp(true);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch('/api/admin/notifications/campaign', {
        method: 'POST',
        body: JSON.stringify({
          title: cmpTitle.trim(),
          body: cmpBody.trim(),
          category: cmpCategory,
          targetTopic: cmpTopic.trim(),
          deepLink: cmpDeepLink.trim() || 'govcareer://explore',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to stage campaign.');
      onSuccessMessage(data.note || 'Push notification campaign staged.');
      setCmpTitle('');
      setCmpBody('');
      await loadData();
      onRefreshAudit?.();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to stage campaign.');
    } finally {
      setStagingCmp(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Unified Version Matrix */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Website Version</p>
          <p className="mt-1 font-display text-xl font-bold text-[#211B35] font-mono-num">
            v{manifest?.websiteVersion || '2.4.0'}
          </p>
          <p className="text-[11px] text-[#77718B] mt-0.5">React + Express single backend</p>
        </div>
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Content Sync Version</p>
          <p className="mt-1 font-display text-xl font-bold text-[#7050D8] font-mono-num">
            {manifest?.contentVersion || '—'}
          </p>
          <p className="text-[11px] text-[#77718B] mt-0.5 font-mono-num">
            {manifest ? `${manifest.activeJobsCount} active · ${manifest.sourcesCount} sources` : 'Checking…'}
          </p>
        </div>
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Latest Android APK</p>
          {(() => {
            const publishedRecord = releases.find((r) => r.status === 'published');
            if (manifest?.latestAndroidRelease) {
              return (
                <>
                  <p className="mt-1 font-display text-xl font-bold text-[#211B35] font-mono-num">
                    v{manifest.latestAndroidRelease.versionName} ({manifest.latestAndroidRelease.versionCode})
                  </p>
                  <p className="text-[11px] text-[#77718B] mt-0.5">Live at /api/app/download/latest</p>
                </>
              );
            }
            if (publishedRecord) {
              return (
                <>
                  <p className="mt-1 font-display text-xl font-bold text-[#B45309] font-mono-num">
                    v{publishedRecord.versionName} ({publishedRecord.versionCode})
                  </p>
                  <p className="text-[11px] text-[#B91C1C] mt-0.5 font-semibold">
                    Metadata published · APK binary missing
                  </p>
                </>
              );
            }
            return (
              <>
                <p className="mt-1 font-display text-xl font-bold text-[#211B35] font-mono-num">
                  Not published
                </p>
                <p className="text-[11px] text-[#77718B] mt-0.5">Upload signed build below</p>
              </>
            );
          })()}
        </div>
      </div>

      {/* MODE 1: ANDROID APK RELEASES */}
      {mode === 'releases' && (
        <div className="space-y-6">
          {diagnostics && (
            <div className="rounded-3xl bg-white border border-[#7050D8]/12 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#7050D8]" />
                  <h3 className="font-display text-sm font-bold text-[#211B35]">
                    Release System Diagnostics
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {isSuperAdmin && (
                    <button
                      type="button"
                      disabled={verifyingStorage}
                      onClick={() => void handleVerifyAllBinaries()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F3EEFF] border border-[#D9C8FF] text-[#7050D8] text-[11px] font-semibold cursor-pointer hover:bg-[#EAE1FF] disabled:opacity-60"
                    >
                      {verifyingStorage ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3 h-3" />
                      )}
                      {verifyingStorage ? 'Verifying SHA-256…' : 'Verify All Binaries (SHA-256)'}
                    </button>
                  )}
                  <span className="text-[11px] text-[#77718B] font-mono-num">
                    Last refresh:{' '}
                    {diagnostics.lastSuccessfulRefresh
                      ? new Date(diagnostics.lastSuccessfulRefresh).toLocaleString()
                      : 'Not yet'}
                  </span>
                </div>
              </div>

              {(diagnostics.collectionAccess === 'fallback_published_only' ||
                diagnostics.missingBinaryObjects.some((m) => m.status === 'published') ||
                (diagnostics.integrityFailureCount || 0) > 0 ||
                diagnostics.durableAcrossRestarts === false ||
                diagnostics.duplicatePublishedCount > 1) && (
                <div
                  className={`rounded-2xl p-3.5 flex items-start gap-2.5 text-xs border ${
                    (diagnostics.integrityFailureCount || 0) > 0
                      ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                      : 'bg-[#FEF3C7] border-[#FDE68A] text-[#92400E]'
                  }`}
                >
                  <AlertTriangle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      (diagnostics.integrityFailureCount || 0) > 0 ? 'text-[#B91C1C]' : 'text-[#B45309]'
                    }`}
                  />
                  <div className="space-y-1">
                    <p className="font-semibold">{diagnostics.recoveryStatus}</p>
                    {diagnostics.note && <p className="text-[11px] opacity-90">{diagnostics.note}</p>}
                  </div>
                </div>
              )}

              {verifySummary && (
                <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 px-3.5 py-2.5 text-[11px] flex flex-wrap items-center justify-between gap-2 text-[#211B35]">
                  <span className="font-semibold">
                    Live SHA-256 audit ({new Date(verifySummary.checkedAt).toLocaleTimeString()}):
                  </span>
                  <span className="font-mono-num">
                    {verifySummary.availableCount} available · {verifySummary.missingCount} missing ·{' '}
                    {verifySummary.integrityFailureCount} integrity failure(s) · {verifySummary.errorCount} error(s)
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                  <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">Authentication</p>
                  <p className="mt-1 font-bold text-[#15803D] capitalize">{diagnostics.authStatus}</p>
                </div>
                <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                  <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">Admin Authorisation</p>
                  <p className="mt-1 font-bold text-[#211B35] capitalize">
                    {diagnostics.adminAuthorizationStatus.replace('_', ' ')}
                  </p>
                </div>
                <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                  <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">Firestore &amp; appReleases</p>
                  <p
                    className={`mt-1 font-bold ${
                      diagnostics.collectionAccess === 'ok'
                        ? 'text-[#15803D]'
                        : diagnostics.collectionAccess === 'http_403'
                        ? 'text-[#B91C1C]'
                        : 'text-[#B45309]'
                    }`}
                  >
                    {diagnostics.collectionAccess === 'ok'
                      ? 'Connected (Full Access)'
                      : diagnostics.collectionAccess === 'fallback_filtered_status'
                      ? 'Connected (Filtered Fallback)'
                      : diagnostics.collectionAccess === 'fallback_published_only'
                      ? 'Fallback (Published Only)'
                      : diagnostics.collectionAccess === 'http_403'
                      ? 'Denied (HTTP 403)'
                      : 'Connection Error'}
                  </p>
                </div>
                <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                  <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">APK Storage</p>
                  <p
                    className={`mt-1 font-bold ${
                      diagnostics.storageStatus === 'durable_storage_ready' ||
                      diagnostics.storageStatus === 'persistent_dir_ready'
                        ? 'text-[#15803D]'
                        : diagnostics.storageStatus === 'missing_objects' ||
                          diagnostics.storageStatus === 'integrity_failure'
                        ? 'text-[#B91C1C]'
                        : 'text-[#B45309]'
                    }`}
                  >
                    {diagnostics.storageStatus === 'integrity_failure'
                      ? 'Integrity Failure'
                      : diagnostics.storageStatus === 'missing_objects'
                      ? 'Binary Missing'
                      : diagnostics.storageMode === 'github_releases'
                      ? 'GitHub Releases (Durable)'
                      : diagnostics.storageMode === 's3_compatible'
                      ? 'S3-Compatible (Durable)'
                      : diagnostics.storageMode === 'persistent_env_dir'
                      ? 'Persistent Dir Ready'
                      : 'Ephemeral Local Disk'}
                  </p>
                </div>
              </div>

              {storageHealth && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                    storageHealth.reachable && storageHealth.pushAllowed !== false
                      ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                      : 'bg-[#FEF3C7] border-[#FDE68A] text-[#92400E]'
                  }`}
                >
                  <span className="font-semibold">
                    Storage Provider Health ({storageHealth.provider.replace(/_/g, ' ')}):{' '}
                    {storageHealth.reachable ? 'Reachable' : 'Unreachable'}
                    {storageHealth.pushAllowed === true
                      ? ' · Write Enabled'
                      : storageHealth.pushAllowed === false
                      ? ' · Write Blocked'
                      : ''}
                    {typeof storageHealth.rateLimitRemaining === 'number'
                      ? ` · Rate Limit ${storageHealth.rateLimitRemaining}`
                      : ''}
                  </span>
                  <span className="text-[11px] opacity-90">{storageHealth.detail}</span>
                </div>
              )}

              {diagnostics.missingBinaryObjects.length > 0 && (
                <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-3.5 text-[11px] text-[#B91C1C] space-y-2">
                  <p className="font-semibold">
                    Missing / Unverified APK Binary Objects ({diagnostics.missingBinaryObjects.length}):
                  </p>
                  <ul className="space-y-0.5 font-mono-num">
                    {diagnostics.missingBinaryObjects.map((m) => (
                      <li key={m.id}>
                        {m.id} · v{m.versionName} ({m.versionCode}) · {m.fileName} · {m.sha256.slice(0, 12)}… ·{' '}
                        <span className="font-sans font-semibold uppercase">
                          {m.integrityStatus === 'integrity_failure' ? 'VERIFICATION FAILED' : 'MISSING BINARY'}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-[#7F1D1D] leading-relaxed">
                    Historical Firestore records are preserved untouched. If an original APK is not available in an authentic backup, keep its status as <strong>Missing Binary</strong> — never fabricate a replacement, rename a newer build, or modify its recorded SHA-256 checksum.
                  </p>
                </div>
              )}
            </div>
          )}

          <form
            onSubmit={handleUploadApk}
            className="rounded-3xl bg-white border border-[#7050D8]/12 p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone className="w-5 h-5 text-[#7050D8]" />
                <h2 className="font-display text-lg font-bold text-[#211B35]">
                  Upload Signed Android APK Release
                </h2>
              </div>
              <button
                type="button"
                onClick={() => void loadData()}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#7050D8] hover:underline cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
            <p className="text-xs text-[#77718B] leading-relaxed">
              Target production identity: <span className="font-mono-num font-semibold text-[#211B35]">in.govcareer.app</span> · Firebase{' '}
              <span className="font-mono-num text-[#211B35]">skillful-braid-cqvh5</span> (<span className="font-mono-num text-[#211B35]">1:54457537717:android:5dde66e6289a7eca979afc</span>). Server inspects the embedded AndroidManifest.xml and X.509 signing certificate (v2/v3), rejects incompatible package IDs, mismatched signing keys, duplicates, and non-monotonic version codes, computes independent hashes, and requires explicit Approve → Publish steps.
            </p>

            {!isSuperAdmin ? (
              <div className="rounded-xl bg-[#FEF3C7] border border-[#FDE68A] p-3 text-xs font-semibold text-[#92400E]">
                Super Administrator access is required to upload, approve, or publish APK binaries.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <input
                    required
                    value={versionName}
                    onChange={(e) => setVersionName(e.target.value)}
                    placeholder="Version Name (e.g. 2.5.0)"
                    className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                  />
                  <input
                    required
                    type="number"
                    min={1}
                    value={versionCode}
                    onChange={(e) => setVersionCode(e.target.value)}
                    placeholder="Version Code (e.g. 3)"
                    className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                  />
                  <input
                    required
                    type="number"
                    min={1}
                    value={minSupportedCode}
                    onChange={(e) => setMinSupportedCode(e.target.value)}
                    placeholder="Min Supported Code"
                    className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                  />
                  <input
                    value={supportedAndroid}
                    onChange={(e) => setSupportedAndroid(e.target.value)}
                    placeholder="Android 8.0+ (API 26+)"
                    className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".apk,application/vnd.android.package-archive"
                    onChange={(e) => handleApkFileChange(e.target.files?.[0] || null)}
                    className="h-10 px-3 py-2 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                  />
                  <input
                    value={signingCertSha256}
                    onChange={(e) => setSigningCertSha256(e.target.value)}
                    placeholder="Display note (server always extracts cert & package from APK)"
                    className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs font-mono-num"
                  />
                </div>
                {apkFile && (
                  <div className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/20 p-3.5 flex flex-wrap items-start justify-between gap-3 text-xs">
                    <div className="space-y-1 min-w-0">
                      <p className="text-[10px] font-semibold text-[#7050D8] uppercase tracking-wider">
                        Currently Selected APK
                      </p>
                      <p className="font-semibold text-[#211B35] break-all">
                        {apkFile.name}{' '}
                        <span className="font-mono-num font-normal text-[#77718B]">
                          ({formatBytes(apkFile.size)})
                        </span>
                      </p>
                      <p className="text-[11px] font-mono-num text-[#77718B] break-all">
                        Client SHA-256:{' '}
                        <span className="text-[#211B35]">
                          {clientHashing
                            ? 'Computing…'
                            : clientSha256 || 'Unavailable in this browser context'}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={validating || uploading}
                      onClick={handleResetApkSelection}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#7050D8]/20 text-[#211B35] text-[11px] font-semibold cursor-pointer hover:bg-[#F3EEFF] disabled:opacity-50 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset / Choose Another APK
                    </button>
                  </div>
                )}
                <textarea
                  rows={3}
                  required
                  value={releaseNotes}
                  onChange={(e) => setReleaseNotes(e.target.value)}
                  placeholder="Release notes shown on the public /app download page and inside the Android update prompt…"
                  className="w-full p-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-[#211B35] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isMandatory}
                      onChange={(e) => setIsMandatory(e.target.checked)}
                      className="rounded border-[#D9C8FF] text-[#7050D8]"
                    />
                    Mandatory update (block older builds below min supported code)
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={validating || uploading || !apkFile}
                      onClick={() => void handleValidateApk()}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#F3EEFF] border border-[#D9C8FF] text-[#7050D8] text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {validating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileCheck2 className="w-3.5 h-3.5" />}
                      {validating ? 'Inspecting APK…' : 'Validate APK'}
                    </button>
                    <button
                      type="submit"
                      disabled={uploading || validating || !apkFile || Boolean(validationReport && !validationReport.valid)}
                      title={
                        validationReport && !validationReport.valid
                          ? 'Replace the rejected APK before uploading.'
                          : undefined
                      }
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      {uploading ? 'Uploading & Hashing…' : 'Upload & Stage APK'}
                    </button>
                  </div>
                </div>

                {requestFailure && (
                  <div className="rounded-2xl border border-[#FDE68A] bg-[#FEF3C7] p-4 flex items-start gap-2.5 text-xs text-[#92400E]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309]" />
                    <div className="space-y-0.5">
                      <p className="font-bold">
                        {requestFailure.kind === 'network'
                          ? 'Network / Request Failure (Not an APK Validation Result)'
                          : 'Server Error (Validation Incomplete)'}
                      </p>
                      <p>{requestFailure.message}</p>
                    </div>
                  </div>
                )}

                {validationReport && (
                  <div
                    className={`rounded-2xl border p-4 space-y-3 text-xs ${
                      validationReport.valid
                        ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                        : 'bg-[#FEF2F2] border-[#FECACA]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-[#77718B]">
                          Latest Validation Result
                          {validationReport.fileName ? ` · ${validationReport.fileName}` : ''}
                        </p>
                        <p
                          className={`font-bold ${
                            validationReport.valid ? 'text-[#15803D]' : 'text-[#B91C1C]'
                          }`}
                        >
                          {validationReport.valid
                            ? 'APK Validation Passed — Eligible to Upload & Stage'
                            : validationReport.historyCheckStatus === 'unavailable'
                            ? 'Validation Blocked — Release History Unavailable'
                            : 'APK Validation Failed — Upload Blocked'}
                        </p>
                      </div>
                      <span className="text-[11px] font-mono-num text-[#77718B] text-right">
                        {formatBytes(validationReport.fileSizeBytes)} · scheme {validationReport.signing.signingScheme}
                        {validationReport.validatedAt
                          ? ` · ${new Date(validationReport.validatedAt).toLocaleTimeString()}`
                          : ''}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      <div className="rounded-xl bg-white/80 border border-[#7050D8]/10 p-2.5">
                        <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">Package ID</p>
                        <p className="mt-0.5 font-mono-num font-semibold text-[#211B35] break-all">
                          {validationReport.manifest?.packageName || 'Missing'}
                        </p>
                        <p className="text-[10px] text-[#77718B]">Expected: {validationReport.expectedPackageId}</p>
                      </div>
                      <div className="rounded-xl bg-white/80 border border-[#7050D8]/10 p-2.5">
                        <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">Version</p>
                        <p className="mt-0.5 font-mono-num font-semibold text-[#211B35]">
                          {validationReport.manifest
                            ? `v${validationReport.manifest.versionName} (${validationReport.manifest.versionCode})`
                            : 'Missing'}
                        </p>
                        <p className="text-[10px] text-[#77718B]">
                          Highest existing code: {validationReport.existingHighestVersionCode}
                        </p>
                      </div>
                      <div className="rounded-xl bg-white/80 border border-[#7050D8]/10 p-2.5">
                        <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">SDK Levels</p>
                        <p className="mt-0.5 font-mono-num font-semibold text-[#211B35]">
                          min {validationReport.manifest?.minSdkVersion ?? '—'} · target{' '}
                          {validationReport.manifest?.targetSdkVersion ?? '—'}
                        </p>
                        <p className="text-[10px] text-[#77718B]">
                          {sdkToLabel(validationReport.manifest?.minSdkVersion)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-white/80 border border-[#7050D8]/10 p-2.5">
                        <p className="text-[10px] font-semibold text-[#77718B] uppercase tracking-wider">Signing Cert</p>
                        <p
                          className={`mt-0.5 font-semibold ${
                            validationReport.signing.isDebugSigned ||
                            validationReport.signing.certExpired ||
                            validationReport.signing.certNotYetValid ||
                            validationReport.signing.signatureBlockMalformed ||
                            !validationReport.signing.certSha256
                              ? 'text-[#B91C1C]'
                              : 'text-[#15803D]'
                          }`}
                        >
                          {validationReport.signing.isDebugSigned
                            ? 'Debug certificate (blocked)'
                            : validationReport.signing.signatureBlockMalformed
                            ? 'Malformed signature block'
                            : validationReport.signing.certExpired
                            ? 'Certificate expired (blocked)'
                            : validationReport.signing.certNotYetValid
                            ? 'Certificate not yet valid'
                            : validationReport.signing.certSha256
                            ? 'Release cert detected'
                            : validationReport.signing.signingScheme === 'v1'
                            ? 'Legacy v1 only (unverified)'
                            : 'No cert found'}
                        </p>
                        {validationReport.signing.certSha256 && (
                          <p
                            className="text-[10px] font-mono-num text-[#77718B] truncate"
                            title={`X.509 Cert SHA-256 (release continuity, distinct from File SHA-256): ${validationReport.signing.certSha256}`}
                          >
                            SHA-256: {validationReport.signing.certSha256.slice(0, 14)}…
                          </p>
                        )}
                        {validationReport.signing.certSha1 && (
                          <p
                            className="text-[10px] font-mono-num text-[#77718B] truncate"
                            title={`X.509 Cert SHA-1 (Firebase Console Android OAuth registration): ${validationReport.signing.certSha1}`}
                          >
                            SHA-1: {validationReport.signing.certSha1.slice(0, 14)}…
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white/80 border border-[#7050D8]/10 p-2.5 space-y-1 text-[11px] font-mono-num text-[#77718B] break-all">
                      {validationReport.fileSha256 && (
                        <p>
                          <span className="font-semibold text-[#211B35]">APK File SHA-256 (binary integrity):</span>{' '}
                          <span className="text-[#211B35]">{validationReport.fileSha256}</span>
                        </p>
                      )}
                      {validationReport.signing.certSha1 && (
                        <p>
                          <span className="font-semibold text-[#211B35]">Signing Cert SHA-1 (Firebase Android OAuth):</span>{' '}
                          <span className="text-[#211B35]">{validationReport.signing.certSha1}</span>
                        </p>
                      )}
                      {validationReport.signing.certSha256 && (
                        <p>
                          <span className="font-semibold text-[#211B35]">Signing Cert SHA-256 (signing continuity):</span>{' '}
                          <span className="text-[#211B35]">{validationReport.signing.certSha256}</span>
                        </p>
                      )}
                    </div>

                    {validationReport.errors.length > 0 && (
                      <ul className="list-disc list-inside space-y-1 text-[#B91C1C] font-medium">
                        {validationReport.errors.map((errMsg, idx) => (
                          <li key={idx}>{errMsg}</li>
                        ))}
                      </ul>
                    )}

                    {validationReport.warnings.length > 0 && (
                      <ul className="list-disc list-inside space-y-1 text-[#92400E]">
                        {validationReport.warnings.map((warnMsg, idx) => (
                          <li key={idx}>{warnMsg}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            )}
          </form>

          <div className="rounded-3xl bg-white border border-[#7050D8]/12 overflow-hidden">
            <div className="px-6 py-4 border-b border-[#7050D8]/10 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-[#211B35]">
                  Release History (Historical Records)
                </h3>
                <p className="text-[11px] text-[#77718B]">
                  Previously uploaded or published builds — separate from the currently selected APK above.
                </p>
              </div>
              <span className="text-xs text-[#77718B] font-mono-num">{releases.length} build(s)</span>
            </div>
            <input
              ref={restoreFileInputRef}
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              className="hidden"
              onChange={(e) => void handleRestoreFileSelected(e.target.files?.[0] || null)}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF9FD] text-[#77718B] font-semibold">
                  <tr>
                    <th className="py-3 px-4">Release &amp; Version</th>
                    <th className="py-3 px-4">APK File &amp; Storage</th>
                    <th className="py-3 px-4">Publication</th>
                    <th className="py-3 px-4">Binary &amp; SHA-256</th>
                    <th className="py-3 px-4">Downloads</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#7050D8]/10">
                  {releases.map((rel) => {
                    const integrity = rel.integrityStatus || (rel.binaryPresent === false ? 'missing' : 'available');
                    const isRowVerifying = verifyingStorage || verifyingId === rel.id;
                    const isExpandedSha = expandedShaIds.has(rel.id);
                    const isRestoredVerified =
                      integrity === 'available' && Boolean(rel.sha256Verified) && restoredVerifiedIds.has(rel.id);
                    const statusLabel = isRowVerifying
                      ? 'Verification Pending'
                      : integrity === 'integrity_failure'
                      ? 'Verification Failed'
                      : integrity === 'missing'
                      ? 'Missing Binary'
                      : integrity === 'error'
                      ? 'Verification Pending'
                      : isRestoredVerified
                      ? 'Restored and Verified'
                      : rel.sha256Verified
                      ? 'Restored and Verified'
                      : 'Verification Pending';
                    const statusClasses = isRowVerifying
                      ? 'bg-[#F3EEFF] text-[#7050D8]'
                      : integrity === 'integrity_failure' || integrity === 'missing'
                      ? 'bg-[#FEF2F2] text-[#B91C1C]'
                      : integrity === 'error' || !rel.sha256Verified
                      ? 'bg-[#FEF3C7] text-[#92400E]'
                      : 'bg-[#DCFCE7] text-[#15803D]';
                    const uploadedDate =
                      typeof rel.createdAt === 'string' && !Number.isNaN(Date.parse(rel.createdAt))
                        ? new Date(rel.createdAt).toLocaleString()
                        : '—';
                    return (
                      <tr key={rel.id}>
                        <td className="py-3 px-4">
                          <p className="font-bold text-[#211B35] font-mono-num">
                            v{rel.versionName} ({rel.versionCode})
                          </p>
                          <p className="text-[10px] font-mono-num text-[#77718B]">{rel.id}</p>
                          <p className="text-[10px] text-[#77718B]">
                            Uploaded {uploadedDate} · Min {rel.minSupportedVersionCode}
                          </p>
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-mono-num text-[#211B35] text-[11px]">{rel.fileName}</p>
                          <p className="text-[10px] text-[#77718B] font-mono-num">
                            {formatBytes(rel.fileSizeBytes)} ({rel.fileSizeBytes.toLocaleString()} bytes)
                          </p>
                          <p className="text-[10px] text-[#77718B]">
                            Storage:{' '}
                            <span className="font-semibold text-[#211B35]">
                              {rel.storageProvider ? rel.storageProvider.replace(/_/g, ' ') : 'unconfigured'}
                            </span>
                            {typeof rel.durableAcrossRestarts === 'boolean' && (
                              <span
                                className={
                                  rel.durableAcrossRestarts ? ' text-[#15803D]' : ' text-[#B45309] font-semibold'
                                }
                              >
                                {' '}
                                ({rel.durableAcrossRestarts ? 'durable' : 'ephemeral'})
                              </span>
                            )}
                          </p>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-semibold capitalize ${
                              rel.status === 'published'
                                ? 'bg-[#DCFCE7] text-[#15803D]'
                                : rel.status === 'approved'
                                ? 'bg-[#F3EEFF] text-[#7050D8]'
                                : rel.status === 'rolled_back'
                                ? 'bg-[#FEF2F2] text-[#B91C1C]'
                                : 'bg-[#FAF9FD] text-[#77718B]'
                            }`}
                          >
                            {rel.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-4 max-w-[260px]">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase ${statusClasses}`}
                          >
                            {statusLabel}
                          </span>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-mono-num text-[#77718B]">
                            <span className={isExpandedSha ? 'break-all text-[#211B35]' : ''}>
                              {isExpandedSha ? rel.sha256 : `${rel.sha256.slice(0, 14)}…`}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleExpandSha(rel.id)}
                              className="font-sans font-semibold text-[#7050D8] hover:underline cursor-pointer"
                            >
                              {isExpandedSha ? 'Hide' : 'Full'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCopySha(rel.id, rel.sha256)}
                              aria-label={`Copy SHA-256 for ${rel.id}`}
                              className="inline-flex items-center gap-0.5 font-sans font-semibold text-[#7050D8] hover:underline cursor-pointer"
                            >
                              <Copy className="w-2.5 h-2.5" />
                              {copiedShaId === rel.id ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                          {integrity === 'integrity_failure' && rel.actualSha256 && (
                            <p className="text-[10px] font-mono-num text-[#B91C1C] mt-0.5 break-all">
                              Actual: {isExpandedSha ? rel.actualSha256 : `${rel.actualSha256.slice(0, 14)}…`}
                            </p>
                          )}
                          {integrity === 'missing' && (
                            <p className="text-[10px] text-[#7F1D1D] mt-0.5 leading-snug">
                              Recover original APK from authentic backup; checksum unchanged.
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono-num text-[#211B35]">{rel.downloadCount || 0}</td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          {isSuperAdmin && (
                            <button
                              type="button"
                              disabled={isRowVerifying}
                              title="Read stored binary from persistent storage and verify exact SHA-256 and byte size."
                              onClick={() => void handleVerifySingleRelease(rel)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F3EEFF] border border-[#D9C8FF] text-[#7050D8] font-semibold cursor-pointer hover:bg-[#EAE1FF] disabled:opacity-50"
                            >
                              {isRowVerifying ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <ShieldCheck className="w-3.5 h-3.5" />
                              )}
                              Verify
                            </button>
                          )}
                          {isSuperAdmin && (integrity === 'missing' || integrity === 'integrity_failure') && (
                            <button
                              type="button"
                              disabled={restoringId === rel.id}
                              title="Upload the exact authentic historical APK matching this record's SHA-256, byte size, and package identity."
                              onClick={() => handleBeginRestore(rel)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#92400E] font-semibold cursor-pointer hover:bg-[#FDE68A]/70 disabled:opacity-50"
                            >
                              {restoringId === rel.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Upload className="w-3.5 h-3.5" />
                              )}
                              Restore Exact APK
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPreviewRelease(rel)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAF9FD] border border-[#7050D8]/15 text-[#211B35] font-semibold cursor-pointer hover:bg-[#F3EEFF]"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Preview
                          </button>
                          {isSuperAdmin && (
                            <button
                              type="button"
                              onClick={() => openPolicyEditor(rel)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAF9FD] border border-[#7050D8]/15 text-[#7050D8] font-semibold cursor-pointer hover:bg-[#F3EEFF]"
                            >
                              <SlidersHorizontal className="w-3.5 h-3.5" />
                              Policy
                            </button>
                          )}
                          {isSuperAdmin && rel.status === 'pending_approval' && (
                            <button
                              type="button"
                              disabled={
                                actionId === `${rel.id}:approve` ||
                                integrity !== 'available' ||
                                rel.signingVerified !== true
                              }
                              title={
                                rel.signingVerified !== true
                                  ? 'Unverified or debug-signed release cannot be approved.'
                                  : integrity !== 'available'
                                  ? 'APK binary is missing or failed integrity verification.'
                                  : undefined
                              }
                              onClick={() => void handleReleaseAction(rel.id, 'approve')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F3EEFF] text-[#7050D8] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              Approve
                            </button>
                          )}
                          {isSuperAdmin && (rel.status === 'approved' || rel.status === 'rolled_back') && (
                            <button
                              type="button"
                              disabled={
                                actionId === `${rel.id}:publish` ||
                                integrity !== 'available' ||
                                rel.signingVerified !== true
                              }
                              title={
                                rel.signingVerified !== true
                                  ? 'Unverified or debug-signed release cannot be published.'
                                  : integrity !== 'available'
                                  ? 'APK binary is missing or failed integrity verification.'
                                  : undefined
                              }
                              onClick={() => void handleReleaseAction(rel.id, 'publish')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cta-violet text-white font-semibold cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Publish
                            </button>
                          )}
                          {isSuperAdmin && rel.status === 'published' && (
                            <button
                              type="button"
                              disabled={actionId === `${rel.id}:rollback`}
                              onClick={() => void handleReleaseAction(rel.id, 'rollback')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FEF2F2] text-[#B91C1C] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Rollback
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {releases.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[#77718B]">
                        No Android APK releases uploaded yet. Compile a signed release from <span className="font-mono-num">/android</span> in Android Studio, then upload it above.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {previewRelease && (
            <div className="fixed inset-0 z-50 bg-[#211B35]/40 backdrop-blur-[2px] flex items-center justify-center p-4">
              <div className="w-full max-w-md rounded-3xl bg-white border border-[#7050D8]/15 shadow-xl p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold text-[#7050D8] uppercase tracking-wider">
                      Public App Download Preview
                    </p>
                    <h3 className="font-display text-xl font-bold text-[#211B35] mt-1">
                      GovCareer v{previewRelease.versionName}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewRelease(null)}
                    aria-label="Close preview"
                    className="p-1.5 rounded-xl text-[#77718B] hover:bg-[#FAF9FD] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                    <p className="text-[11px] text-[#77718B]">App size</p>
                    <p className="font-bold text-[#211B35] mt-0.5 font-mono-num">
                      {formatBytes(previewRelease.fileSizeBytes)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                    <p className="text-[11px] text-[#77718B]">Android requirement</p>
                    <p className="font-bold text-[#211B35] mt-0.5">
                      {previewRelease.supportedAndroid || 'Android 8.0+'}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                    <p className="text-[11px] text-[#77718B]">Update policy</p>
                    <p className="font-bold text-[#211B35] mt-0.5">
                      {previewRelease.isMandatory ? 'Required update' : 'Optional update'}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3">
                    <p className="text-[11px] text-[#77718B]">Release date</p>
                    <p className="font-bold text-[#211B35] mt-0.5">
                      {previewRelease.publishedAt
                        ? new Date(previewRelease.publishedAt).toLocaleDateString()
                        : 'Not yet published'}
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3.5 text-xs space-y-1">
                  <p className="font-semibold text-[#211B35]">What&apos;s new</p>
                  <p className="text-[#77718B] leading-relaxed whitespace-pre-wrap">
                    {previewRelease.releaseNotes || 'Stability and synchronization improvements.'}
                  </p>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-[#77718B]">
                    Preview only — no internal IDs or hashes shown publicly.
                  </span>
                  <button
                    type="button"
                    onClick={() => setPreviewRelease(null)}
                    className="px-4 py-2 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}

          {policyRelease && (
            <div className="fixed inset-0 z-50 bg-[#211B35]/40 backdrop-blur-[2px] flex items-center justify-center p-4">
              <form
                onSubmit={handleSavePolicy}
                className="w-full max-w-md rounded-3xl bg-white border border-[#7050D8]/15 shadow-xl p-6 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold text-[#7050D8] uppercase tracking-wider">
                      Update Policy Settings
                    </p>
                    <h3 className="font-display text-lg font-bold text-[#211B35] mt-0.5 font-mono-num">
                      v{policyRelease.versionName} ({policyRelease.versionCode})
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPolicyRelease(null)}
                    aria-label="Close policy editor"
                    className="p-1.5 rounded-xl text-[#77718B] hover:bg-[#FAF9FD] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <label className="flex items-center gap-2.5 rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/12 p-3 text-xs font-medium text-[#211B35] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={policyMandatory}
                    onChange={(e) => setPolicyMandatory(e.target.checked)}
                    className="rounded border-[#D9C8FF] text-[#7050D8]"
                  />
                  Mandatory update (blocks builds below minimum supported code)
                </label>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#211B35]">
                    Minimum supported versionCode (max {policyRelease.versionCode})
                  </label>
                  <input
                    required
                    type="number"
                    min={1}
                    max={policyRelease.versionCode}
                    value={policyMinCode}
                    onChange={(e) => setPolicyMinCode(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs font-mono-num"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#211B35]">Release notes</label>
                  <textarea
                    required
                    minLength={3}
                    rows={4}
                    value={policyNotes}
                    onChange={(e) => setPolicyNotes(e.target.value)}
                    className="w-full p-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPolicyRelease(null)}
                    className="px-4 py-2 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-[#211B35] text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingPolicy}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {savingPolicy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Save Policy
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* MODE 2: WEBSITE & IN-APP ANNOUNCEMENTS */}
      {mode === 'announcements' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateAnnouncement}
            className="rounded-3xl bg-white border border-[#7050D8]/12 p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Megaphone className="w-5 h-5 text-[#7050D8]" />
              <h2 className="font-display text-lg font-bold text-[#211B35]">
                Publish Announcement Banner
              </h2>
            </div>
            <p className="text-xs text-[#77718B]">
              Banners published here appear dynamically on the GovCareer website header and inside the native Android app feed (`/api/content/announcements`).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                required
                value={annTitle}
                onChange={(e) => setAnnTitle(e.target.value)}
                placeholder="Short Headline"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs sm:col-span-2"
              />
              <select
                value={annType}
                onChange={(e) => setAnnType(e.target.value as WebsiteAnnouncement['type'])}
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
              >
                <option value="info">General Info</option>
                <option value="alert">Important Alert</option>
                <option value="exam">Exam Update</option>
                <option value="result">Result Notice</option>
                <option value="deadline">Deadline Reminder</option>
                <option value="app_update">App Release</option>
              </select>
              <select
                value={annPriority}
                onChange={(e) => setAnnPriority(e.target.value as WebsiteAnnouncement['priority'])}
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
              >
                <option value="normal">Normal Priority</option>
                <option value="high">High Priority (Dark Banner)</option>
              </select>
            </div>
            <input
              required
              value={annMessage}
              onChange={(e) => setAnnMessage(e.target.value)}
              placeholder="Announcement body text (concise, factual, verifiable)"
              className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                value={annCtaLabel}
                onChange={(e) => setAnnCtaLabel(e.target.value)}
                placeholder="Optional Button Label (e.g. Download App)"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
              />
              <input
                value={annCtaUrl}
                onChange={(e) => setAnnCtaUrl(e.target.value)}
                placeholder="Optional Path or https:// URL (e.g. /app)"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
              />
              <input
                type="date"
                value={annExpiresAt}
                onChange={(e) => setAnnExpiresAt(e.target.value)}
                aria-label="Optional expiry date"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-4 text-xs text-[#211B35]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={annShowHome} onChange={(e) => setAnnShowHome(e.target.checked)} />
                  Show on Website
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={annShowApp} onChange={(e) => setAnnShowApp(e.target.checked)} />
                  Show in Android App
                </label>
              </div>
              <button
                type="submit"
                disabled={savingAnn}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {savingAnn && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Publish Announcement
              </button>
            </div>
          </form>

          <div className="rounded-3xl bg-white border border-[#7050D8]/12 divide-y divide-[#7050D8]/10">
            {announcements.map((a) => (
              <div key={a.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                <div className="min-w-0">
                  <p className="font-bold text-[#211B35]">{a.title}</p>
                  <p className="text-[#77718B] mt-0.5">{a.message}</p>
                  <p className="text-[11px] text-[#7050D8] mt-1">
                    {a.type} · {a.priority} · {a.showOnHome ? 'Web' : ''}{a.showOnHome && a.showInApp ? ' + ' : ''}{a.showInApp ? 'Android' : ''}
                    {a.expiresAt ? ` · expires ${a.expiresAt}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={actionId === a.id}
                  onClick={() => void handleDeleteAnnouncement(a.id)}
                  className="p-2 rounded-lg text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-50"
                  aria-label={`Delete ${a.title}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
            {announcements.length === 0 && (
              <p className="p-8 text-center text-xs text-[#77718B]">No active website or in-app announcements published.</p>
            )}
          </div>
        </div>
      )}

      {/* MODE 3: PUSH NOTIFICATION CAMPAIGNS */}
      {mode === 'notifications' && (
        <div className="space-y-6">
          <div className="rounded-2xl bg-[#F3EEFF]/60 border border-[#D9C8FF] p-4 flex items-start gap-3 text-xs">
            <BellRing className="w-4 h-4 text-[#7050D8] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold text-[#211B35]">
                FCM HTTP v1 Delivery Status:{' '}
                <span className={fcmConfigured ? 'text-[#15803D]' : 'text-[#B45309]'}>
                  {fcmConfigured ? 'HTTP v1 enabled & configured on server' : 'Audit queue staging mode (FCM HTTP v1 credentials not enabled)'}
                </span>
              </p>
              <p className="text-[#77718B] leading-relaxed">
                Android devices register tokens securely at <span className="font-mono-num">/api/notifications/register-device</span>. To enable live FCM HTTP v1 push dispatch on Render, configure <span className="font-mono-num">FIREBASE_PROJECT_ID</span>, <span className="font-mono-num">FIREBASE_CLIENT_EMAIL</span>, <span className="font-mono-num">FIREBASE_PRIVATE_KEY</span>, and <span className="font-mono-num">FCM_ENABLED=true</span> (never committed to Git).
              </p>
            </div>
          </div>

          <form
            onSubmit={handleStageCampaign}
            className="rounded-3xl bg-white border border-[#7050D8]/12 p-6 space-y-4"
          >
            <h2 className="font-display text-lg font-bold text-[#211B35]">
              Stage Notification Campaign
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                required
                value={cmpTitle}
                onChange={(e) => setCmpTitle(e.target.value)}
                placeholder="Push Title"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs sm:col-span-2"
              />
              <select
                value={cmpCategory}
                onChange={(e) => setCmpCategory(e.target.value)}
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
              >
                <option value="recruitment">New Verified Jobs</option>
                <option value="army_agniveer">Indian Army &amp; Agniveer</option>
                <option value="banking_railways">Banking &amp; Railways</option>
                <option value="deadline">Closing-Date Reminders</option>
                <option value="admit_card">Admit Cards</option>
                <option value="exam">Exam Announcements</option>
                <option value="answer_key">Answer Keys</option>
                <option value="result">Results</option>
                <option value="announcement">Important Announcements</option>
                <option value="app_update">App Update</option>
              </select>
              <input
                required
                value={cmpTopic}
                onChange={(e) => setCmpTopic(e.target.value)}
                placeholder="Topic (e.g. all_jobs, railways)"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs font-mono-num"
              />
            </div>
            <input
              required
              value={cmpBody}
              onChange={(e) => setCmpBody(e.target.value)}
              placeholder="Notification body message"
              className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                value={cmpDeepLink}
                onChange={(e) => setCmpDeepLink(e.target.value)}
                placeholder="Deep link (e.g. govcareer://explore)"
                className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs font-mono-num flex-1 min-w-[220px]"
              />
              <button
                type="submit"
                disabled={stagingCmp}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {stagingCmp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Stage Campaign
              </button>
            </div>
          </form>

          <div className="rounded-3xl bg-white border border-[#7050D8]/12 divide-y divide-[#7050D8]/10">
            {campaigns.map((c) => (
              <div key={c.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                <div className="min-w-0">
                  <p className="font-bold text-[#211B35]">{c.title}</p>
                  <p className="text-[#77718B] mt-0.5">{c.body}</p>
                  <p className="text-[11px] text-[#7050D8] font-mono-num mt-1">
                    topic: {c.targetTopic} · link: {c.deepLink}
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-[#F3EEFF] text-[#7050D8] font-semibold capitalize shrink-0">
                  {c.status}
                </span>
              </div>
            ))}
            {campaigns.length === 0 && (
              <p className="p-8 text-center text-xs text-[#77718B]">No notification campaigns staged yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
