import React, { useEffect, useState } from 'react';
import {
  Activity,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  FilePlus2,
  Globe,
  History,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  INDIAN_STATES_AND_UTS,
  QUALIFICATIONS,
  RECRUITMENT_CATEGORIES,
} from '../data/indianCatalog';
import {
  applyLifecycleTransitions,
  deleteRecruitmentAdmin,
  extendRecruitmentDeadline,
  fetchAllExamEventsAdmin,
  fetchAllRecruitmentsAdmin,
  fetchAuditLogs,
  fetchSources,
  fetchUsersAdmin,
  initializeCanonicalDirectory,
  mirrorUpstreamToFirestore,
  updateSourceHealth,
  upsertExamEvent,
  upsertRecruitment,
} from '../services/firestoreService';
import { computeLifecycleState, type ExpiryTransition } from '../lib/lifecycle';
import type {
  AuditLog,
  ExamEvent,
  ExamEventType,
  OfficialSource,
  Recruitment,
  UpstreamSyncStatus,
  UserProfile,
  VerificationStatus,
} from '../types/govcareer';

interface AdminConsolePageProps {
  onDataChanged: () => Promise<void>;
}

type AdminTab = 'overview' | 'sync' | 'recruitments' | 'ai_extract' | 'exams' | 'sources' | 'users' | 'audit';

export const AdminConsolePage: React.FC<AdminConsolePageProps> = ({ onDataChanged }) => {
  const { user, isAdmin, isSuperAdmin } = useAuth();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [recruitments, setRecruitments] = useState<Recruitment[]>([]);
  const [events, setEvents] = useState<ExamEvent[]>([]);
  const [sources, setSources] = useState<OfficialSource[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Recruitment form
  const [editingId, setEditingId] = useState('');
  const [orgName, setOrgName] = useState('');
  const [title, setTitle] = useState('');
  const [postName, setPostName] = useState('');
  const [advtNo, setAdvtNo] = useState('');
  const [category, setCategory] = useState<string>('Central Government');
  const [jurisdiction, setJurisdiction] = useState<'central' | 'state'>('central');
  const [state, setState] = useState('All India');
  const [vacancies, setVacancies] = useState('');
  const [minQualification, setMinQualification] = useState('Graduate');
  const [qualificationDetail, setQualificationDetail] = useState('');
  const [minAge, setMinAge] = useState('18');
  const [maxAge, setMaxAge] = useState('30');
  const [ageCutoffDate, setAgeCutoffDate] = useState('');
  const [salaryLabel, setSalaryLabel] = useState('');
  const [payLevel, setPayLevel] = useState('');
  const [applicationFee, setApplicationFee] = useState('');
  const [deadline, setDeadline] = useState('');
  const [examDate, setExamDate] = useState('');
  const [selectionProcess, setSelectionProcess] = useState('');
  const [officialPageUrl, setOfficialPageUrl] = useState('');
  const [officialPdfUrl, setOfficialPdfUrl] = useState('');
  const [officialApplyUrl, setOfficialApplyUrl] = useState('');
  const [verificationStatus, setVerificationStatus] = useState<VerificationStatus>('pending_review');
  const [sourceNote, setSourceNote] = useState('');
  const [extractedByAI, setExtractedByAI] = useState(false);

  // AI Extract
  const [rawNotice, setRawNotice] = useState('');
  const [rawSourceUrl, setRawSourceUrl] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [missingFields, setMissingFields] = useState<string[]>([]);

  // Exam Event form
  const [evOrg, setEvOrg] = useState('');
  const [evTitle, setEvTitle] = useState('');
  const [evType, setEvType] = useState<ExamEventType>('exam');
  const [evDate, setEvDate] = useState('');
  const [evUrl, setEvUrl] = useState('');
  const [evInstructions, setEvInstructions] = useState('');

  // Source check & feed scan state
  const [checkingSourceId, setCheckingSourceId] = useState<string | null>(null);
  const [scanningSourceId, setScanningSourceId] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<{
    orgName: string;
    pageTitle: string;
    statusCode: number;
    statusText: string;
    captchaLikely?: boolean;
    discoveredLinks: Array<{ url: string; label: string; isPdf: boolean }>;
  } | null>(null);
  const [initLoading, setInitLoading] = useState(false);

  // IST Expiry sweep state
  const [sweeping, setSweeping] = useState(false);
  const [sweepResult, setSweepResult] = useState<{
    todayIST: string;
    summary: {
      total: number;
      active: number;
      closingSoon: number;
      extended: number;
      expired: number;
      cancelled: number;
      pendingReview: number;
    };
    transitions: ExpiryTransition[];
  } | null>(null);

  // Extend deadline modal state
  const [extendTarget, setExtendTarget] = useState<Recruitment | null>(null);
  const [extendDate, setExtendDate] = useState('');
  const [extendNote, setExtendNote] = useState('');
  const [extending, setExtending] = useState(false);

  // Optional upstream Render API status & full admin sync monitor
  const [upstreamStatus, setUpstreamStatus] = useState<{
    configured: boolean;
    baseUrl?: string;
    reachable: boolean;
    statusCode: number;
    activeCount?: number;
    archivedCount?: number;
    totalSynced?: number;
    message?: string;
  } | null>(null);
  const [syncTelemetry, setSyncTelemetry] = useState<UpstreamSyncStatus | null>(null);
  const [syncingNow, setSyncingNow] = useState(false);
  const [mirroring, setMirroring] = useState(false);

  const loadSyncTelemetry = async () => {
    if (!user) return;
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/upstream/sync/status', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as UpstreamSyncStatus;
        setSyncTelemetry(data);
      }
    } catch {
      // Leave null if unable to load telemetry
    }
  };

  const loadAll = async () => {
    setLoading(true);
    try {
      const [recs, evs, srcs, usrs, audit] = await Promise.all([
        fetchAllRecruitmentsAdmin(),
        fetchAllExamEventsAdmin(),
        fetchSources(),
        fetchUsersAdmin(),
        fetchAuditLogs(),
      ]);
      setRecruitments(recs);
      setEvents(evs);
      setSources(srcs);
      setUsers(usrs);
      setLogs(audit);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load admin records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      loadAll();
      loadSyncTelemetry();
      fetch('/api/upstream/status')
        .then((r) => r.json())
        .then((d) => setUpstreamStatus(d))
        .catch(() => setUpstreamStatus(null));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, user]);

  if (!user || !isAdmin) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <div className="elevated-card rounded-3xl p-10">
          <ShieldCheck className="w-10 h-10 text-[#7050D8] mx-auto mb-4" />
          <h1 className="font-display text-2xl font-bold text-[#211B35]">Administrator access required</h1>
          <p className="mt-2 text-sm text-[#77718B]">
            This control centre is restricted to verified GovCareer administrators and recruitment verifiers.
          </p>
        </div>
      </div>
    );
  }

  const resetRecForm = () => {
    setEditingId('');
    setOrgName('');
    setTitle('');
    setPostName('');
    setAdvtNo('');
    setCategory('Central Government');
    setJurisdiction('central');
    setState('All India');
    setVacancies('');
    setMinQualification('Graduate');
    setQualificationDetail('');
    setMinAge('18');
    setMaxAge('30');
    setAgeCutoffDate('');
    setSalaryLabel('');
    setPayLevel('');
    setApplicationFee('');
    setDeadline('');
    setExamDate('');
    setSelectionProcess('');
    setOfficialPageUrl('');
    setOfficialPdfUrl('');
    setOfficialApplyUrl('');
    setVerificationStatus('pending_review');
    setSourceNote('');
    setExtractedByAI(false);
    setMissingFields([]);
  };

  const handleSaveRecruitment = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage('');
    setErrorMsg('');
    try {
      await upsertRecruitment(
        {
          id: editingId,
          orgName: orgName.trim(),
          title: title.trim(),
          postName: postName.trim() || title.trim(),
          advtNo: advtNo.trim(),
          category,
          jurisdiction,
          state,
          vacancies: vacancies ? Number(vacancies) : 0,
          minQualification,
          qualificationDetail: qualificationDetail.trim(),
          minAge: minAge ? Number(minAge) : undefined,
          maxAge: maxAge ? Number(maxAge) : undefined,
          ageCutoffDate: ageCutoffDate.trim(),
          salaryLabel: salaryLabel.trim(),
          payLevel: payLevel.trim(),
          applicationFee: applicationFee.trim(),
          deadline: deadline.trim(),
          examDate: examDate.trim(),
          selectionProcess: selectionProcess.trim(),
          officialPageUrl: officialPageUrl.trim(),
          officialPdfUrl: officialPdfUrl.trim(),
          officialApplyUrl: officialApplyUrl.trim(),
          verificationStatus,
          sourceNote: sourceNote.trim(),
          extractedByAI,
          createdBy: user.uid,
        },
        !editingId,
        user.email || 'admin'
      );
      setMessage(editingId ? 'Recruitment record updated.' : 'Recruitment record saved.');
      resetRecForm();
      await loadAll();
      await onDataChanged();
      setTab('recruitments');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save recruitment record.');
    }
  };

  const handleExtractAI = async () => {
    setExtracting(true);
    setErrorMsg('');
    setMessage('');
    try {
      const res = await fetch('/api/ai/extract-notice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noticeText: rawNotice, sourceUrl: rawSourceUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Extraction failed.');
      const ext = data.extracted || {};
      setOrgName(ext.orgName || '');
      setTitle(ext.title || '');
      setPostName(ext.postName || '');
      setAdvtNo(ext.advtNo || '');
      setCategory(ext.category || 'Central Government');
      setJurisdiction(ext.jurisdiction === 'state' ? 'state' : 'central');
      setState(ext.state || 'All India');
      setVacancies(ext.vacancies ? String(ext.vacancies) : '');
      setMinQualification(ext.minQualification || 'Graduate');
      setQualificationDetail(ext.qualificationDetail || '');
      setMinAge(ext.minAge ? String(ext.minAge) : '');
      setMaxAge(ext.maxAge ? String(ext.maxAge) : '');
      setAgeCutoffDate(ext.ageCutoffDate || '');
      setSalaryLabel(ext.salaryLabel || '');
      setPayLevel(ext.payLevel || '');
      setApplicationFee(ext.applicationFee || '');
      setDeadline(ext.deadline || '');
      setExamDate(ext.examDate || '');
      setSelectionProcess(ext.selectionProcess || '');
      setOfficialPageUrl(rawSourceUrl || ext.officialApplyUrl || '');
      setOfficialPdfUrl(ext.officialPdfUrl || '');
      setOfficialApplyUrl(ext.officialApplyUrl || '');
      setVerificationStatus('pending_review');
      setSourceNote(ext.verificationNotes || 'Extracted from official text — verify every field before publishing.');
      setExtractedByAI(true);
      setMissingFields(Array.isArray(ext.missingFields) ? ext.missingFields : []);
      setMessage('AI extraction complete. Review every field carefully below before publishing.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to extract notice.');
    } finally {
      setExtracting(false);
    }
  };

  const handleInitDirectory = async () => {
    setInitLoading(true);
    setMessage('');
    setErrorMsg('');
    try {
      const count = await initializeCanonicalDirectory(user.uid, user.email || 'admin');
      setMessage(`Registered ${count} official Indian government authorities and sources in Firestore.`);
      await loadAll();
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to initialize directory.');
    } finally {
      setInitLoading(false);
    }
  };

  const handleCheckSource = async (src: OfficialSource) => {
    setCheckingSourceId(src.id);
    setMessage('');
    setErrorMsg('');
    try {
      const res = await fetch('/api/sources/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: src.recruitmentUrl }),
      });
      const data = await res.json();
      await updateSourceHealth(
        src.id,
        {
          healthStatus: data.reachable ? 'healthy' : 'unavailable',
          failureCount: data.reachable ? 0 : (src.failureCount || 0) + 1,
          notes: `HTTP ${data.statusCode || 'ERR'} (${data.responseTimeMs}ms) — ${data.statusText || 'Checked'} at ${data.checkedAt}`,
        },
        user.uid,
        user.email || 'admin'
      );
      setMessage(`${src.orgName}: HTTP ${data.statusCode || 'ERR'} (${data.responseTimeMs}ms)`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Source check failed.');
    } finally {
      setCheckingSourceId(null);
    }
  };

  const handleScanFeedLinks = async (src: OfficialSource) => {
    setScanningSourceId(src.id);
    setMessage('');
    setErrorMsg('');
    setScanResult(null);
    try {
      const res = await fetch('/api/sources/inspect-feed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: src.recruitmentUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Feed inspection failed.');
      setScanResult({
        orgName: src.orgName,
        pageTitle: data.pageTitle || '',
        statusCode: data.statusCode || 0,
        statusText: data.statusText || '',
        captchaLikely: Boolean(data.captchaLikely),
        discoveredLinks: Array.isArray(data.discoveredLinks) ? data.discoveredLinks : [],
      });
      setMessage(
        data.reachable
          ? `${src.orgName}: Found ${data.discoveredLinks?.length || 0} candidate official notice link(s).`
          : `${src.orgName}: ${data.statusText || 'Portal could not be scanned.'}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Feed link scan failed.');
    } finally {
      setScanningSourceId(null);
    }
  };

  const handleRunExpirySweep = async () => {
    setSweeping(true);
    setMessage('');
    setErrorMsg('');
    try {
      const payload = recruitments.map((r) => ({
        id: r.id,
        title: r.title,
        verificationStatus: r.verificationStatus,
        deadline: r.deadline,
        originalDeadline: r.originalDeadline,
        effectiveDeadline: r.effectiveDeadline,
        deadlineExtended: r.deadlineExtended,
      }));
      const res = await fetch('/api/lifecycle/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recruitments: payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Expiry evaluation failed.');
      setSweepResult(data);
      if (Array.isArray(data.transitions) && data.transitions.length > 0) {
        const applied = await applyLifecycleTransitions(
          data.transitions,
          user.uid,
          user.email || 'admin'
        );
        setMessage(
          `IST Expiry Sweep (${data.todayIST}): Applied ${applied} status transition(s) and preserved expired notices in archive.`
        );
        await loadAll();
        await onDataChanged();
      } else {
        setMessage(`IST Expiry Sweep (${data.todayIST}): All ${data.summary?.total || 0} records are already up to date.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to complete expiry sweep.');
    } finally {
      setSweeping(false);
    }
  };

  const handleConfirmExtendDeadline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extendTarget || !extendDate.trim()) return;
    setExtending(true);
    setMessage('');
    setErrorMsg('');
    try {
      await extendRecruitmentDeadline(
        extendTarget,
        extendDate.trim(),
        extendNote.trim(),
        user.uid,
        user.email || 'admin'
      );
      setMessage(`Extended deadline for "${extendTarget.title}" to ${extendDate.trim()} (IST).`);
      setExtendTarget(null);
      setExtendDate('');
      setExtendNote('');
      await loadAll();
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to extend deadline.');
    } finally {
      setExtending(false);
    }
  };

  const handleSyncNow = async () => {
    if (!user) return;
    setSyncingNow(true);
    setMessage('');
    setErrorMsg('');
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/upstream/sync/now', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Manual upstream sync failed.');
      if (data.status) setSyncTelemetry(data.status as UpstreamSyncStatus);
      await onDataChanged();
      if (data.ok) {
        setMessage(
          `Upstream sync complete: ${data.status.totalSynced} total records (${data.status.activeCount} active, ${data.status.archivedCount} archived, +${data.status.newlyImported} new, ${data.status.updatedCount} updated, ${data.status.duplicatesSkipped} unchanged).`
        );
      } else {
        setErrorMsg(data.status?.lastError || 'Upstream sync completed with errors.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to trigger upstream sync.');
    } finally {
      setSyncingNow(false);
    }
  };

  const handleMirrorToFirestore = async () => {
    if (!user) return;
    setMirroring(true);
    setMessage('');
    setErrorMsg('');
    try {
      const res = await fetch('/api/opportunities?includeArchived=true');
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.items) || data.items.length === 0) {
        throw new Error('No synchronized upstream records available to mirror.');
      }
      const result = await mirrorUpstreamToFirestore(data.items as Recruitment[], user.uid, user.email || 'admin');
      setMessage(`Mirrored ${result.saved} real recruitment record(s) into Firestore (${result.skippedNewerLocal} unchanged or newer local preserved).`);
      await loadAll();
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to mirror records into Firestore.');
    } finally {
      setMirroring(false);
    }
  };

  const handleSaveExamEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage('');
    setErrorMsg('');
    try {
      await upsertExamEvent(
        {
          id: '',
          orgName: evOrg.trim(),
          title: evTitle.trim(),
          type: evType,
          eventDate: evDate,
          officialUrl: evUrl.trim(),
          instructions: evInstructions.trim(),
          verificationStatus: 'published',
          createdBy: user.uid,
        },
        true,
        user.email || 'admin'
      );
      setEvOrg('');
      setEvTitle('');
      setEvDate('');
      setEvUrl('');
      setEvInstructions('');
      setMessage('Published verified examination/result release.');
      await loadAll();
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not publish exam event.');
    }
  };

  const pendingCount = recruitments.filter((r) => r.verificationStatus === 'pending_review').length;
  const publishedCount = recruitments.filter((r) =>
    ['verified', 'published', 'amended', 'closing_soon'].includes(r.verificationStatus)
  ).length;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <p className="text-xs font-semibold text-[#7050D8]">Control Centre</p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#211B35]">
            GovCareer Admin Console
          </h1>
        </div>
        <button
          onClick={loadAll}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-[#D9C8FF] text-xs font-semibold text-[#211B35] hover:bg-[#F3EEFF] self-start cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Data
        </button>
      </div>

      {/* Tab Bar */}
      <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#F3EEFF] w-fit mb-6">
        {[
          { id: 'overview' as const, label: 'Overview', icon: Activity },
          { id: 'sync' as const, label: `Upstream Sync${syncTelemetry ? ` (${syncTelemetry.activeCount})` : ''}`, icon: RefreshCw },
          { id: 'recruitments' as const, label: `Recruitments (${recruitments.length})`, icon: FilePlus2 },
          { id: 'ai_extract' as const, label: 'AI Extraction', icon: Sparkles },
          { id: 'exams' as const, label: 'Exams & Results', icon: Calendar },
          { id: 'sources' as const, label: `Sources (${sources.length})`, icon: Globe },
          { id: 'users' as const, label: `Users (${users.length})`, icon: Users },
          { id: 'audit' as const, label: 'Audit Logs', icon: History },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                tab === t.id ? 'bg-white text-[#7050D8] shadow-sm' : 'text-[#77718B] hover:text-[#211B35]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {message && (
        <div className="mb-5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] px-4 py-3 text-xs font-semibold text-[#15803D] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {message}
        </div>
      )}
      {errorMsg && (
        <div className="mb-5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-3 text-xs font-semibold text-[#B91C1C]">
          {errorMsg}
        </div>
      )}

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            {[
              { label: 'Registered Users', val: users.length },
              { label: 'Active Notices', val: publishedCount },
              { label: 'Pending Review', val: pendingCount },
              { label: 'Official Sources', val: sources.length },
              { label: 'Exam Releases', val: events.length },
            ].map((stat) => (
              <div key={stat.label} className="elevated-card rounded-2xl p-5">
                <p className="text-xs text-[#77718B]">{stat.label}</p>
                <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
                  {stat.val}
                </p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="elevated-card rounded-3xl p-6 space-y-3">
              <Database className="w-6 h-6 text-[#7050D8]" />
              <h2 className="font-display text-lg font-bold text-[#211B35]">Canonical Indian Directory</h2>
              <p className="text-sm text-[#77718B]">
                Register 30 official Indian recruitment organisations (UPSC, SSC, RRB, Army, Navy, Air Force, RBI, SBI, IBPS, ISRO, DRDO, PSUs, APPSC, TGPSC, etc.) and their official URLs into Firestore with accurate manual monitoring status.
              </p>
              <button
                onClick={handleInitDirectory}
                disabled={initLoading}
                className="px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {initLoading ? 'Synchronizing…' : 'Initialize / Sync Official Directory'}
              </button>
            </div>

            <div className="elevated-card rounded-3xl p-6 space-y-3">
              <Clock className="w-6 h-6 text-[#7050D8]" />
              <h2 className="font-display text-lg font-bold text-[#211B35]">IST Expiry & Archive Sweep</h2>
              <p className="text-sm text-[#77718B]">
                Evaluate every recruitment against today&apos;s date in Asia/Kolkata (IST), honouring extended deadlines. Expired notices are archived and logged — never deleted.
              </p>
              <button
                onClick={handleRunExpirySweep}
                disabled={sweeping}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {sweeping && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {sweeping ? 'Evaluating IST Deadlines…' : 'Run IST Expiry Sweep'}
              </button>
              {sweepResult && (
                <p className="text-xs text-[#77718B] font-mono-num">
                  {sweepResult.todayIST}: {sweepResult.summary.active} active · {sweepResult.summary.closingSoon} closing soon · {sweepResult.summary.extended} extended · {sweepResult.summary.expired} archived · {sweepResult.transitions.length} transition(s)
                </p>
              )}
            </div>

            <div className="elevated-card rounded-3xl p-6 space-y-3">
              <Sparkles className="w-6 h-6 text-[#7050D8]" />
              <h2 className="font-display text-lg font-bold text-[#211B35]">AI-Assisted Notice Verification</h2>
              <p className="text-sm text-[#77718B]">
                Paste text from an official recruitment PDF or press release to extract structured fields into the review queue. Every missing field stays blank for human verification before publication.
              </p>
              <button
                onClick={() => setTab('ai_extract')}
                className="px-5 py-2.5 rounded-xl bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] text-xs font-semibold cursor-pointer"
              >
                Open AI Extraction Tool
              </button>
            </div>
          </div>

          {upstreamStatus && (
            <div className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/15 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div>
                <p className="font-semibold text-[#211B35]">
                  Live Upstream Integration ({upstreamStatus.baseUrl || 'https://govcareer.onrender.com'})
                </p>
                <p className="text-[#77718B] mt-0.5">
                  {upstreamStatus.reachable
                    ? `Connected (HTTP ${upstreamStatus.statusCode}) · ${upstreamStatus.activeCount ?? 0} active · ${upstreamStatus.archivedCount ?? 0} archived · ${upstreamStatus.totalSynced ?? 0} synced.`
                    : upstreamStatus.message || `Unreachable (HTTP ${upstreamStatus.statusCode}).`}
                </p>
              </div>
              <button
                onClick={() => setTab('sync')}
                className="text-[#7050D8] font-semibold hover:underline whitespace-nowrap cursor-pointer"
              >
                Open Sync Monitor →
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'sync' && (
        <div className="space-y-6">
          <div className="elevated-card rounded-3xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#7050D8]">Live Upstream Synchronization Monitor</p>
              <h2 className="font-display text-xl font-bold text-[#211B35] mt-0.5">
                {syncTelemetry?.baseUrl || upstreamStatus?.baseUrl || 'https://govcareer.onrender.com'}
              </h2>
              <p className="text-xs text-[#77718B] mt-1">
                Status:{' '}
                <span className={`font-semibold ${syncTelemetry?.connected ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                  {syncTelemetry?.connected ? 'Connected & Active' : 'Disconnected / Pending'}
                </span>
                {syncTelemetry?.lastSuccessAt ? ` · Last sync: ${syncTelemetry.lastSuccessAt}` : ''}
                {syncTelemetry?.nextScheduledAt ? ` · Next scheduled: ${syncTelemetry.nextScheduledAt}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5 shrink-0">
              <button
                onClick={handleSyncNow}
                disabled={syncingNow}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {syncingNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                {syncingNow ? 'Syncing Upstream…' : 'Sync Now'}
              </button>
              <button
                onClick={handleMirrorToFirestore}
                disabled={mirroring}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {mirroring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {mirroring ? 'Mirroring…' : 'Mirror to Firestore'}
              </button>
            </div>
          </div>

          {syncTelemetry ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {[
                  { label: 'Total Upstream', val: syncTelemetry.totalUpstream },
                  { label: 'Total Synchronized', val: syncTelemetry.totalSynced },
                  { label: 'Active (IST)', val: syncTelemetry.activeCount },
                  { label: 'Expired / Archived', val: syncTelemetry.archivedCount },
                  { label: 'Newly Imported', val: syncTelemetry.newlyImported },
                  { label: 'Updated Records', val: syncTelemetry.updatedCount },
                  { label: 'Duplicates Skipped', val: syncTelemetry.duplicatesSkipped },
                  { label: 'Failed Sync Count', val: syncTelemetry.failedSyncCount },
                ].map((m) => (
                  <div key={m.label} className="elevated-card rounded-2xl p-4">
                    <p className="text-xs text-[#77718B]">{m.label}</p>
                    <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">{m.val}</p>
                  </div>
                ))}
              </div>

              <div className="elevated-card rounded-3xl overflow-hidden">
                <div className="px-6 py-4 border-b border-[#7050D8]/10">
                  <h3 className="font-display text-base font-bold text-[#211B35]">Upstream Endpoint Health</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FAF9FD] text-[#77718B] font-semibold">
                      <tr>
                        <th className="py-3 px-4">Endpoint</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">HTTP</th>
                        <th className="py-3 px-4">Latency</th>
                        <th className="py-3 px-4">Items / Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#7050D8]/10">
                      {Object.values(syncTelemetry.endpoints).map((ep) => (
                        <tr key={ep.endpoint}>
                          <td className="py-3 px-4 font-mono-num font-semibold text-[#211B35]">{ep.endpoint}</td>
                          <td className={`py-3 px-4 font-semibold ${ep.ok ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                            {ep.ok ? 'Healthy' : 'Error'}
                          </td>
                          <td className="py-3 px-4 font-mono-num text-[#77718B]">{ep.statusCode || '—'}</td>
                          <td className="py-3 px-4 font-mono-num text-[#77718B]">{ep.latencyMs}ms</td>
                          <td className="py-3 px-4 text-[#77718B]">
                            {ep.error ? ep.error : typeof ep.itemCount === 'number' ? `${ep.itemCount} records` : 'OK'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {syncTelemetry.upstreamScheduler && (
                <div className="glass-panel rounded-2xl p-5 text-xs space-y-1 text-[#77718B]">
                  <p className="font-bold text-[#211B35]">Upstream Source-Monitoring Scheduler (/api/health)</p>
                  <p>
                    Auto-expiry: <span className="font-semibold text-[#211B35]">{syncTelemetry.upstreamScheduler.autoExpiryEnabled ? 'Enabled' : 'Disabled'}</span>
                    {' · '}Upstream IST Date: <span className="font-mono-num font-semibold text-[#211B35]">{syncTelemetry.upstreamScheduler.istToday || syncTelemetry.istToday}</span>
                    {' · '}Official Sources: <span className="font-mono-num font-semibold text-[#211B35]">{syncTelemetry.upstreamScheduler.officialSources ?? syncTelemetry.sourcesSynced}</span>
                    {syncTelemetry.upstreamScheduler.lastLiveFeedSyncAt && (
                      <> · Last live feed sync: <span className="font-mono-num text-[#211B35]">{syncTelemetry.upstreamScheduler.lastLiveFeedSyncAt}</span></>
                    )}
                  </p>
                </div>
              )}

              <div className="elevated-card rounded-3xl divide-y divide-[#7050D8]/10">
                <div className="px-6 py-4">
                  <h3 className="font-display text-base font-bold text-[#211B35]">Synchronization Run Logs</h3>
                </div>
                {syncTelemetry.logs.map((entry, idx) => (
                  <div key={`${entry.at}-${idx}`} className="px-6 py-3.5 text-xs space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={`font-semibold ${entry.ok ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                        [{entry.trigger}] {entry.summary}
                      </span>
                      <span className="font-mono-num text-[#77718B]">{entry.at}</span>
                    </div>
                    {entry.error && <p className="text-[#B91C1C]">{entry.error}</p>}
                  </div>
                ))}
                {syncTelemetry.logs.length === 0 && (
                  <p className="px-6 py-6 text-xs text-[#77718B]">No synchronization runs recorded yet.</p>
                )}
              </div>
            </>
          ) : (
            <div className="elevated-card rounded-3xl p-8 text-center text-xs text-[#77718B]">
              Click &ldquo;Sync Now&rdquo; to inspect and pull live telemetry from the upstream GovCareer API.
            </div>
          )}
        </div>
      )}

      {(tab === 'recruitments' || tab === 'ai_extract') && (
        <div className="space-y-8">
          {tab === 'ai_extract' && (
            <div className="glass-panel rounded-3xl p-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#211B35]">
                Extract Fields from Official Notice Text
              </h2>
              <input
                type="url"
                value={rawSourceUrl}
                onChange={(e) => setRawSourceUrl(e.target.value)}
                placeholder="Official source URL (https://...)"
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
              <textarea
                rows={5}
                value={rawNotice}
                onChange={(e) => setRawNotice(e.target.value)}
                placeholder="Paste official recruitment notification text here…"
                className="w-full p-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
              <button
                type="button"
                onClick={handleExtractAI}
                disabled={extracting || rawNotice.trim().length < 30}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {extracting && <Loader2 className="w-4 h-4 animate-spin" />}
                {extracting ? 'Extracting with Gemini…' : 'Extract Structured Fields'}
              </button>
              {missingFields.length > 0 && (
                <p className="text-xs text-[#B45309]">
                  Missing / unspecified fields to verify manually: {missingFields.join(', ')}
                </p>
              )}
            </div>
          )}

          {/* Create / Edit Recruitment Form */}
          <form onSubmit={handleSaveRecruitment} className="elevated-card rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#211B35]">
                {editingId ? 'Edit Recruitment Record' : 'Publish / Stage Recruitment Notice'}
              </h2>
              {editingId && (
                <button type="button" onClick={resetRecForm} className="text-xs font-semibold text-[#77718B] cursor-pointer">
                  Cancel edit
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input required value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="Organisation (e.g. UPSC)" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Recruitment Title" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs lg:col-span-2" />
              <input value={advtNo} onChange={(e) => setAdvtNo(e.target.value)} placeholder="Advt / CEN Number" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <select value={category} onChange={(e) => setCategory(e.target.value)} className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs">
                {RECRUITMENT_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <select value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value as 'central' | 'state')} className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs">
                <option value="central">Central</option>
                <option value="state">State / UT</option>
              </select>
              <select value={state} onChange={(e) => setState(e.target.value)} className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs">
                {INDIAN_STATES_AND_UTS.map((st) => <option key={st} value={st}>{st}</option>)}
              </select>
              <input type="number" min={0} value={vacancies} onChange={(e) => setVacancies(e.target.value)} placeholder="Vacancies count" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <select value={minQualification} onChange={(e) => setMinQualification(e.target.value)} className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs">
                {QUALIFICATIONS.map((q) => <option key={q.value} value={q.value}>{q.value}</option>)}
              </select>
              <input type="number" value={minAge} onChange={(e) => setMinAge(e.target.value)} placeholder="Min Age" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input type="number" value={maxAge} onChange={(e) => setMaxAge(e.target.value)} placeholder="Max Age" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input value={ageCutoffDate} onChange={(e) => setAgeCutoffDate(e.target.value)} placeholder="Age Cutoff (YYYY-MM-DD)" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input value={payLevel} onChange={(e) => setPayLevel(e.target.value)} placeholder="Pay Level (e.g. Level 7)" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input value={salaryLabel} onChange={(e) => setSalaryLabel(e.target.value)} placeholder="Salary detail" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input value={applicationFee} onChange={(e) => setApplicationFee(e.target.value)} placeholder="Application Fee" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input value={deadline} onChange={(e) => setDeadline(e.target.value)} placeholder="Deadline (YYYY-MM-DD)" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input required type="url" value={officialPageUrl} onChange={(e) => setOfficialPageUrl(e.target.value)} placeholder="Official Recruitment URL (required)" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs sm:col-span-2" />
              <input type="url" value={officialPdfUrl} onChange={(e) => setOfficialPdfUrl(e.target.value)} placeholder="Official PDF URL" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <select value={verificationStatus} onChange={(e) => setVerificationStatus(e.target.value as VerificationStatus)} className="h-10 px-3 rounded-xl bg-[#F3EEFF] border border-[#D9C8FF] text-xs font-semibold text-[#7050D8]">
                <option value="pending_review">Pending Review (Draft)</option>
                <option value="verified">Verified</option>
                <option value="published">Published (Public)</option>
                <option value="closing_soon">Closing Soon</option>
                <option value="amended">Amended</option>
                <option value="closed">Closed / Archived</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
            <input value={selectionProcess} onChange={(e) => setSelectionProcess(e.target.value)} placeholder="Selection process (e.g. CBT + Skill Test + Document Verification)" className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
            <input value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} placeholder="Verification notes / source evidence" className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />

            <button type="submit" className="px-6 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer">
              {editingId ? 'Save Changes' : 'Save Recruitment Record'}
            </button>
          </form>

          {/* Table */}
          <div className="elevated-card rounded-3xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF9FD] text-[#77718B] font-semibold">
                  <tr>
                    <th className="py-3 px-4">Title</th>
                    <th className="py-3 px-4">Organisation</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Deadline</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#7050D8]/10">
                  {recruitments.map((r) => {
                    const lc = computeLifecycleState(r);
                    return (
                    <tr key={r.id}>
                      <td className="py-3 px-4 font-semibold text-[#211B35]">{r.title}</td>
                      <td className="py-3 px-4 text-[#77718B]">{r.orgName}</td>
                      <td className="py-3 px-4 font-semibold text-[#7050D8]">
                        {lc.statusLabel}
                        {lc.computedStatus !== r.verificationStatus && (
                          <span className="ml-1.5 text-[10px] font-normal text-[#B45309]">
                            (stored: {r.verificationStatus})
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-[#77718B]">
                        {lc.effectiveDeadline || '—'}
                        {lc.deadlineExtended && lc.originalDeadline && (
                          <span className="block text-[10px] line-through">{lc.originalDeadline}</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          onClick={() => {
                            setExtendTarget(r);
                            setExtendDate(lc.effectiveDeadline || '');
                            setExtendNote('');
                          }}
                          className="inline-flex items-center gap-1 text-[#B45309] font-semibold hover:underline cursor-pointer"
                        >
                          <CalendarPlus className="w-3.5 h-3.5" />
                          Extend
                        </button>
                        <button
                          onClick={() => {
                            setEditingId(r.id);
                            setOrgName(r.orgName);
                            setTitle(r.title);
                            setPostName(r.postName || '');
                            setAdvtNo(r.advtNo || '');
                            setCategory(r.category);
                            setJurisdiction(r.jurisdiction);
                            setState(r.state || 'All India');
                            setVacancies(r.vacancies ? String(r.vacancies) : '');
                            setMinQualification(r.minQualification || 'Graduate');
                            setQualificationDetail(r.qualificationDetail || '');
                            setMinAge(r.minAge ? String(r.minAge) : '');
                            setMaxAge(r.maxAge ? String(r.maxAge) : '');
                            setAgeCutoffDate(r.ageCutoffDate || '');
                            setSalaryLabel(r.salaryLabel || '');
                            setPayLevel(r.payLevel || '');
                            setApplicationFee(r.applicationFee || '');
                            setDeadline(r.deadline || '');
                            setExamDate(r.examDate || '');
                            setSelectionProcess(r.selectionProcess || '');
                            setOfficialPageUrl(r.officialPageUrl);
                            setOfficialPdfUrl(r.officialPdfUrl || '');
                            setOfficialApplyUrl(r.officialApplyUrl || '');
                            setVerificationStatus(r.verificationStatus);
                            setSourceNote(r.sourceNote || '');
                          }}
                          className="text-[#7050D8] font-semibold hover:underline cursor-pointer"
                        >
                          Edit
                        </button>
                        {isSuperAdmin && (
                          <button
                            onClick={async () => {
                              await deleteRecruitmentAdmin(r.id, user.uid, user.email || 'admin');
                              await loadAll();
                              await onDataChanged();
                            }}
                            className="text-[#B91C1C] font-semibold hover:underline cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                  })}
                  {recruitments.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-[#77718B]">
                        No recruitment records created yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'exams' && (
        <div className="space-y-6">
          <form onSubmit={handleSaveExamEvent} className="elevated-card rounded-3xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-[#211B35]">
              Publish Exam Date, Admit Card, Answer Key, or Result
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input required value={evOrg} onChange={(e) => setEvOrg(e.target.value)} placeholder="Organisation" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input required value={evTitle} onChange={(e) => setEvTitle(e.target.value)} placeholder="Release Title" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs lg:col-span-2" />
              <select value={evType} onChange={(e) => setEvType(e.target.value as ExamEventType)} className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs">
                <option value="exam">Exam Date</option>
                <option value="deadline">Application Deadline</option>
                <option value="correction">Correction Window</option>
                <option value="admit_card">Admit Card</option>
                <option value="answer_key">Answer Key</option>
                <option value="result">Result / Merit List</option>
                <option value="interview">Interview / DV</option>
              </select>
              <input required type="date" value={evDate} onChange={(e) => setEvDate(e.target.value)} className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
              <input required type="url" value={evUrl} onChange={(e) => setEvUrl(e.target.value)} placeholder="Official Link URL" className="h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs sm:col-span-2" />
              <button type="submit" className="h-10 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer">
                Publish Release
              </button>
            </div>
            <input value={evInstructions} onChange={(e) => setEvInstructions(e.target.value)} placeholder="Optional instructions for candidates" className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs" />
          </form>

          <div className="elevated-card rounded-3xl divide-y divide-[#7050D8]/10">
            {events.map((ev) => (
              <div key={ev.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                <div>
                  <p className="font-semibold text-[#211B35]">{ev.title}</p>
                  <p className="text-[#77718B]">{ev.orgName} · {ev.type.replace('_', ' ')}</p>
                </div>
                <span className="font-mono-num text-[#7050D8] font-semibold">{ev.eventDate}</span>
              </div>
            ))}
            {events.length === 0 && (
              <p className="p-8 text-center text-xs text-[#77718B]">No exam releases published yet.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-[#77718B]">Live SSRF-safe connectivity checks test official portals without bypassing CAPTCHAs.</p>
            <button
              onClick={handleInitDirectory}
              disabled={initLoading}
              className="px-4 py-2 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              {initLoading ? 'Syncing…' : 'Sync 30 Official Authorities'}
            </button>
          </div>
          <div className="elevated-card rounded-3xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF9FD] text-[#77718B] font-semibold">
                  <tr>
                    <th className="py-3 px-4">Authority</th>
                    <th className="py-3 px-4">Category</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Last Note</th>
                    <th className="py-3 px-4 text-right">Check</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#7050D8]/10">
                  {sources.map((src) => (
                    <tr key={src.id}>
                      <td className="py-3 px-4 font-semibold text-[#211B35]">{src.orgName}</td>
                      <td className="py-3 px-4 text-[#77718B]">{src.category}</td>
                      <td className="py-3 px-4 font-semibold capitalize text-[#7050D8]">{src.healthStatus.replace('_', ' ')}</td>
                      <td className="py-3 px-4 text-[#77718B] max-w-xs truncate">{src.notes || '—'}</td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          onClick={() => handleScanFeedLinks(src)}
                          disabled={scanningSourceId === src.id}
                          className="px-3 py-1.5 rounded-lg bg-white border border-[#D9C8FF] hover:bg-[#FAF9FD] text-[#211B35] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {scanningSourceId === src.id ? 'Scanning…' : 'Scan Links'}
                        </button>
                        <button
                          onClick={() => handleCheckSource(src)}
                          disabled={checkingSourceId === src.id}
                          className="px-3 py-1.5 rounded-lg bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {checkingSourceId === src.id ? 'Testing…' : 'Test URL'}
                        </button>
                      </td>
                    </tr>
                  ))}
                  {sources.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-[#77718B]">
                        No sources registered in Firestore yet. Click “Sync 30 Official Authorities” above.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {scanResult && (
            <div className="glass-panel rounded-3xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="font-display text-base font-bold text-[#211B35]">
                    Scanned Official Links — {scanResult.orgName}
                  </h3>
                  <p className="text-xs text-[#77718B] mt-0.5">
                    HTTP {scanResult.statusCode} · {scanResult.statusText}
                    {scanResult.pageTitle ? ` · ${scanResult.pageTitle}` : ''}
                  </p>
                </div>
                <button
                  onClick={() => setScanResult(null)}
                  aria-label="Close scanned links"
                  className="p-1.5 rounded-lg hover:bg-[#F3EEFF] text-[#77718B] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {scanResult.captchaLikely && (
                <p className="text-xs font-semibold text-[#B45309]">
                  This official portal appears to serve challenge or CAPTCHA protection. Automated link extraction may be incomplete — verify directly on the official website.
                </p>
              )}
              {scanResult.discoveredLinks.length > 0 ? (
                <ul className="divide-y divide-[#7050D8]/10">
                  {scanResult.discoveredLinks.map((lnk) => (
                    <li key={lnk.url} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#211B35] truncate flex items-center gap-1.5">
                          <Link2 className="w-3.5 h-3.5 text-[#7050D8] shrink-0" />
                          {lnk.label}
                          {lnk.isPdf && <span className="text-[10px] text-[#7050D8]">(PDF)</span>}
                        </p>
                        <p className="text-[#77718B] truncate">{lnk.url}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={lnk.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[#7050D8] font-semibold hover:underline"
                        >
                          Open <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            setOrgName(scanResult.orgName);
                            setOfficialPageUrl(lnk.url);
                            if (lnk.isPdf) setOfficialPdfUrl(lnk.url);
                            setRawSourceUrl(lnk.url);
                            setTab('recruitments');
                            setMessage(`Prefilled official ${lnk.isPdf ? 'PDF' : 'page'} URL into recruitment staging form.`);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] font-semibold cursor-pointer"
                        >
                          Stage Notice
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-[#77718B]">
                  No candidate notification or PDF links were extracted from this page response.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'users' && (
        <div className="elevated-card rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF9FD] text-[#77718B] font-semibold">
                <tr>
                  <th className="py-3 px-4">Name</th>
                  <th className="py-3 px-4">Email</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">State</th>
                  <th className="py-3 px-4">Qualification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#7050D8]/10">
                {users.map((u) => (
                  <tr key={u.uid}>
                    <td className="py-3 px-4 font-semibold text-[#211B35]">{u.displayName}</td>
                    <td className="py-3 px-4 text-[#77718B]">{u.email}</td>
                    <td className="py-3 px-4 capitalize text-[#7050D8] font-semibold">{u.role.replace('_', ' ')}</td>
                    <td className="py-3 px-4 text-[#77718B]">{u.state || '—'}</td>
                    <td className="py-3 px-4 text-[#77718B]">{u.highestQualification || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="elevated-card rounded-3xl divide-y divide-[#7050D8]/10">
          {logs.map((l) => (
            <div key={l.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div>
                <p className="font-semibold text-[#211B35]">{l.action} — {l.summary}</p>
                <p className="text-[#77718B]">{l.actorEmail} · {l.targetCollection}/{l.targetId}</p>
              </div>
            </div>
          ))}
          {logs.length === 0 && (
            <p className="p-8 text-center text-xs text-[#77718B]">No admin audit entries recorded yet.</p>
          )}
        </div>
      )}
      {extendTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#211B35]/45 backdrop-blur-sm p-4">
          <form
            onSubmit={handleConfirmExtendDeadline}
            className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl border border-[#D9C8FF] space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#211B35]">Extend Deadline / Amendment</h3>
                <p className="text-xs text-[#77718B] mt-0.5 line-clamp-2">{extendTarget.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setExtendTarget(null)}
                aria-label="Close deadline extension"
                className="p-1.5 rounded-lg hover:bg-[#F3EEFF] text-[#77718B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#77718B]">
              Original deadline:{' '}
              <span className="font-mono-num font-semibold text-[#211B35]">
                {extendTarget.originalDeadline || extendTarget.deadline || 'Unspecified'}
              </span>
            </p>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1">
                New Official Effective Deadline (IST)
              </label>
              <input
                required
                type="date"
                value={extendDate}
                onChange={(e) => setExtendDate(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/20 text-sm text-[#211B35]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1">
                Corrigendum / Amendment Reference Note
              </label>
              <textarea
                rows={3}
                value={extendNote}
                onChange={(e) => setExtendNote(e.target.value)}
                placeholder="e.g. Corrigendum No. 2 dated 29 Dec 2026 extending closing date"
                className="w-full p-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/20 text-xs text-[#211B35]"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setExtendTarget(null)}
                className="px-4 py-2 rounded-xl bg-[#FAF9FD] text-[#77718B] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={extending}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {extending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {extending ? 'Saving…' : 'Apply Extension'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
