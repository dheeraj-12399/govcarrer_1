import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarCheck2,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  Loader2,
  Pencil,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ExamCalendarMonitorSnapshot,
  ExamDateCertainty,
  ExamNoticeDetection,
  ExamScheduleStatus,
  LiveExaminationRecord,
} from '../../types/govcareer';

interface AdminExamCalendarSectionProps {
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onSuccessMessage: (msg: string) => void;
  onErrorMessage: (msg: string) => void;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function scheduleStatusColor(status: ExamScheduleStatus): string {
  switch (status) {
    case 'APPLICATION OPEN':
    case 'CONFIRMED':
    case 'ADMIT CARD AVAILABLE':
    case 'RESULT DECLARED':
      return 'text-[#047857]';
    case 'APPLICATION CLOSING SOON':
    case 'TENTATIVE':
    case 'POSTPONED':
      return 'text-[#B45309]';
    case 'CANCELLED':
      return 'text-[#B91C1C]';
    default:
      return 'text-[#77718B]';
  }
}

export const AdminExamCalendarSection: React.FC<AdminExamCalendarSectionProps> = ({
  authFetch,
  onSuccessMessage,
  onErrorMessage,
}) => {
  const [snapshot, setSnapshot] = useState<ExamCalendarMonitorSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [runningTier, setRunningTier] = useState<'30m' | '2h' | '24h' | 'all' | null>(null);
  const [recheckingId, setRecheckingId] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  // Notice analyzer state
  const [sourceUrl, setSourceUrl] = useState('');
  const [targetExamId, setTargetExamId] = useState('');
  const [noticeText, setNoticeText] = useState('');
  const [analyzing, setAnalyzing] = useState(false);

  // Edit exam modal state
  const [editingExam, setEditingExam] = useState<LiveExaminationRecord | null>(null);
  const [historyExam, setHistoryExam] = useState<LiveExaminationRecord | null>(null);
  const [savingExam, setSavingExam] = useState(false);
  const [editForm, setEditForm] = useState<{
    officialNotificationDate: string;
    applicationStartDate: string;
    applicationEndDate: string;
    applicationWindowText: string;
    correctionWindowText: string;
    admitCardDate: string;
    admitCardStatus: ExamDateCertainty;
    examStartDate: string;
    examEndDate: string;
    examDatesText: string;
    examCertainty: ExamDateCertainty;
    answerKeyDate: string;
    answerKeyStatus: ExamDateCertainty;
    resultDate: string;
    resultStatus: ExamDateCertainty;
    officialNotificationUrl: string;
    officialApplicationUrl: string;
    officialCalendarUrl: string;
    verificationStatus: LiveExaminationRecord['verificationStatus'];
    instructions: string;
    isPostponed: boolean;
    isCancelled: boolean;
    revisionNote: string;
    sourceUrl: string;
    reason: string;
  } | null>(null);

  const onErrorRef = useRef(onErrorMessage);
  useEffect(() => {
    onErrorRef.current = onErrorMessage;
  }, [onErrorMessage]);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/exam-calendar/monitor', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to load examination calendar monitor.');
      setSnapshot(data as ExamCalendarMonitorSnapshot);
    } catch (err) {
      onErrorRef.current(
        err instanceof Error ? err.message : 'Unable to load examination calendar monitor.'
      );
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const handleRunCheck = async (tier: '30m' | '2h' | '24h' | 'all') => {
    setRunningTier(tier);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch('/api/admin/exam-calendar/run-check', {
        method: 'POST',
        body: JSON.stringify({ tier }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to run monitoring check.');
      if (data.snapshot) setSnapshot(data.snapshot as ExamCalendarMonitorSnapshot);
      const summary = data.summary || {};
      onSuccessMessage(
        `Tier ${tier} check complete: ${summary.checked ?? 0} checked · ${summary.changed ?? 0} changed · ${summary.failed ?? 0} unreachable.`
      );
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Failed to run monitoring check.');
    } finally {
      setRunningTier(null);
    }
  };

  const handleRecheckSource = async (sourceId: string, sourceName: string) => {
    setRecheckingId(sourceId);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch(
        `/api/admin/exam-calendar/sources/${encodeURIComponent(sourceId)}/recheck`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Source recheck failed.');
      await loadSnapshot();
      onSuccessMessage(
        data.changed
          ? `${sourceName}: content hash changed — staged for verification.`
          : data.ok
            ? `${sourceName}: checked (no change detected).`
            : `${sourceName}: ${data.error || 'source temporarily unreachable; verified data preserved.'}`
      );
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Source recheck failed.');
    } finally {
      setRecheckingId(null);
    }
  };

  const handleAnalyzeNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceUrl.trim() || noticeText.trim().length < 20) {
      onErrorMessage('Enter a public official URL and at least 20 characters of notice text.');
      return;
    }
    setAnalyzing(true);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch('/api/admin/exam-calendar/notices/analyze', {
        method: 'POST',
        body: JSON.stringify({
          sourceUrl: sourceUrl.trim(),
          targetExamId: targetExamId || undefined,
          noticeText: noticeText.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to analyze official notice.');
      if (data.duplicate) {
        onSuccessMessage('Duplicate notice skipped — identical document hash already recorded.');
      } else {
        onSuccessMessage(
          'Notice extracted and staged for human verification. No live dates were auto-confirmed.'
        );
        setNoticeText('');
        setSourceUrl('');
        setTargetExamId('');
      }
      await loadSnapshot();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to analyze official notice.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleDetectionDecision = async (det: ExamNoticeDetection, decision: 'approve' | 'reject') => {
    setReviewingId(det.id);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch(
        `/api/admin/exam-calendar/detections/${encodeURIComponent(det.id)}/${decision}`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Unable to ${decision} notice.`);
      onSuccessMessage(
        decision === 'approve'
          ? `Approved ${det.examName} update — live calendar and change history updated.`
          : `Rejected staged notice for ${det.examName}.`
      );
      await loadSnapshot();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : `Unable to ${decision} notice.`);
    } finally {
      setReviewingId(null);
    }
  };

  const openEditExam = (exam: LiveExaminationRecord) => {
    setEditingExam(exam);
    setEditForm({
      officialNotificationDate: exam.officialNotificationDate || '',
      applicationStartDate: exam.applicationStartDate || '',
      applicationEndDate: exam.applicationEndDate || '',
      applicationWindowText: exam.applicationWindowText || '',
      correctionWindowText: exam.correctionWindowText || '',
      admitCardDate: exam.admitCardDate || '',
      admitCardStatus: exam.admitCardStatus || 'unannounced',
      examStartDate: exam.examStartDate || '',
      examEndDate: exam.examEndDate || '',
      examDatesText: exam.examDatesText || '',
      examCertainty: exam.examCertainty || 'unannounced',
      answerKeyDate: exam.answerKeyDate || '',
      answerKeyStatus: exam.answerKeyStatus || 'unannounced',
      resultDate: exam.resultDate || '',
      resultStatus: exam.resultStatus || 'unannounced',
      officialNotificationUrl: exam.officialNotificationUrl || '',
      officialApplicationUrl: exam.officialApplicationUrl || '',
      officialCalendarUrl: exam.officialCalendarUrl || '',
      verificationStatus: exam.verificationStatus,
      instructions: exam.instructions || '',
      isPostponed: Boolean(exam.isPostponed),
      isCancelled: Boolean(exam.isCancelled),
      revisionNote: exam.revisionNote || '',
      sourceUrl: exam.officialNotificationUrl || exam.officialCalendarUrl || '',
      reason: '',
    });
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingExam || !editForm) return;
    setSavingExam(true);
    onErrorMessage('');
    onSuccessMessage('');
    try {
      const res = await authFetch(
        `/api/admin/exam-calendar/exams/${encodeURIComponent(editingExam.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(editForm),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to update examination record.');
      onSuccessMessage(
        data.revisionsCount
          ? `Updated ${editingExam.shortName} (${data.revisionsCount} field change${data.revisionsCount === 1 ? '' : 's'} logged to history).`
          : `Saved ${editingExam.shortName}.`
      );
      setEditingExam(null);
      setEditForm(null);
      await loadSnapshot();
    } catch (err) {
      onErrorMessage(err instanceof Error ? err.message : 'Unable to update examination record.');
    } finally {
      setSavingExam(false);
    }
  };

  const pendingDetections = (snapshot?.detections || []).filter(
    (d) => d.status === 'pending_review'
  );
  const recentDetections = (snapshot?.detections || []).slice(0, 12);
  const exams = snapshot?.exams || [];
  const sources = snapshot?.sources || [];
  const notificationQueue = (snapshot?.notificationQueue || []).slice(0, 15);

  return (
    <div className="space-y-6">
      {/* Header & Tiered Monitoring Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 rounded-2xl bg-white border border-[#7050D8]/12 p-5">
        <div>
          <div className="flex items-center gap-2 text-[#211B35]">
            <CalendarCheck2 className="w-5 h-5 text-[#7050D8]" />
            <h2 className="font-display text-lg font-bold">Live Examination Monitor</h2>
          </div>
          <p className="text-xs text-[#77718B] mt-1">
            Official-source checks ({snapshot?.scheduleTargets.highPriorityMinutes ?? 30}m ·{' '}
            {snapshot?.scheduleTargets.noticeCheckHours ?? 2}h ·{' '}
            {snapshot?.scheduleTargets.fullRefreshHours ?? 24}h) · Last run:{' '}
            <span className="font-mono-num text-[#211B35]">
              {formatDateTime(snapshot?.lastRunAt)}
            </span>{' '}
            · AI extractions never auto-confirm dates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(['30m', '2h', '24h', 'all'] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              disabled={runningTier !== null}
              onClick={() => void handleRunCheck(tier)}
              className={`px-3 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer disabled:opacity-50 ${
                tier === 'all'
                  ? 'bg-[#7050D8] text-white border-[#7050D8] hover:bg-[#5E3FC4]'
                  : 'bg-white text-[#211B35] border-[#7050D8]/20 hover:bg-[#F3EEFF]'
              }`}
            >
              {runningTier === tier ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Checking…
                </span>
              ) : (
                `Run ${tier === 'all' ? 'All Tiers' : tier}`
              )}
            </button>
          ))}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSnapshot()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-[#7050D8]/20 text-[#7050D8] hover:bg-[#F3EEFF] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Monitoring KPI Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Monitored Sources</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
            {snapshot?.totalSources ?? 0}
          </p>
          <p className="text-[11px] text-[#77718B] mt-0.5 font-mono-num">
            {snapshot?.healthySources ?? 0} healthy · {snapshot?.failedSources ?? 0} unreachable
          </p>
        </div>
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Pending Verification</p>
          <p
            className={`mt-1 font-display text-2xl font-bold font-mono-num ${
              (snapshot?.pendingVerification ?? 0) > 0 ? 'text-[#B45309]' : 'text-[#211B35]'
            }`}
          >
            {snapshot?.pendingVerification ?? 0}
          </p>
          <p className="text-[11px] text-[#77718B] mt-0.5 font-mono-num">
            {snapshot?.newlyDetectedNotices ?? 0} newly detected
          </p>
        </div>
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Schedule Changes</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#7050D8] font-mono-num">
            {snapshot?.confirmedScheduleChanges ?? 0}
          </p>
          <p className="text-[11px] text-[#77718B] mt-0.5 font-mono-num">
            {snapshot?.duplicatesSkipped ?? 0} duplicates skipped · {snapshot?.extractionFailures ?? 0} failed
          </p>
        </div>
        <div className="rounded-2xl bg-white border border-[#7050D8]/12 p-4">
          <p className="text-[11px] font-semibold text-[#77718B]">Notification Queue</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
            {snapshot?.notificationsQueued ?? 0}
          </p>
          <p className="text-[11px] text-[#77718B] mt-0.5 font-mono-num">
            {snapshot?.notificationsSent ?? 0} sent via FCM
          </p>
        </div>
      </div>

      {/* Pending Verification Queue */}
      <div className="rounded-2xl bg-white border border-[#7050D8]/12 overflow-hidden">
        <div className="px-5 py-4 border-b border-[#7050D8]/10 flex items-center justify-between">
          <div>
            <h3 className="font-display text-sm font-bold text-[#211B35]">
              Staged Notice Extractions & Pending Verification
            </h3>
            <p className="text-[11px] text-[#77718B] mt-0.5">
              Every AI-extracted or parsed official update requires explicit admin approval before updating live exam dates.
            </p>
          </div>
          <span className="text-xs font-semibold font-mono-num text-[#77718B]">
            {pendingDetections.length} pending
          </span>
        </div>

        {recentDetections.length === 0 ? (
          <p className="p-6 text-center text-xs text-[#77718B]">
            No official notice detections staged yet. Run a monitoring check or paste an official notice below.
          </p>
        ) : (
          <div className="divide-y divide-[#7050D8]/10">
            {recentDetections.map((det) => (
              <div key={det.id} className="p-4 sm:p-5 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-[#211B35]">
                      {det.examName} {det.yearSession ? `(${det.yearSession})` : ''}
                    </p>
                    <p className="text-[11px] text-[#77718B] mt-0.5">
                      {det.authority} · {det.noticeKind} ·{' '}
                      {det.extractionMethod === 'gemini_ai' ? 'AI extracted' : 'Parser extracted'} ·{' '}
                      {formatDateTime(det.detectedAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                        det.status === 'approved'
                          ? 'text-[#047857]'
                          : det.status === 'rejected'
                            ? 'text-[#B91C1C]'
                            : det.status === 'pending_review'
                              ? 'text-[#B45309]'
                              : 'text-[#77718B]'
                      }`}
                    >
                      {det.status === 'approved' && <CheckCircle2 className="w-3.5 h-3.5" />}
                      {det.status === 'rejected' && <XCircle className="w-3.5 h-3.5" />}
                      {det.status === 'pending_review' && <Clock className="w-3.5 h-3.5" />}
                      {det.status.replace('_', ' ')}
                    </span>
                    <a
                      href={det.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#7050D8] hover:underline"
                    >
                      Source <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                {det.summary && <p className="text-xs text-[#211B35]/85">{det.summary}</p>}

                {det.proposedChanges.length > 0 && (
                  <div className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/12 p-3 space-y-1.5">
                    {det.proposedChanges.map((ch, idx) => (
                      <div key={`${det.id}-ch-${idx}`} className="text-xs text-[#211B35]">
                        <span className="font-semibold">{ch.label}:</span>{' '}
                        <span className="text-[#77718B] line-through">{ch.oldValue || 'Not announced'}</span>{' '}
                        → <span className="font-semibold text-[#7050D8]">{ch.newValue}</span>
                      </div>
                    ))}
                  </div>
                )}

                {det.status === 'pending_review' && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={reviewingId === det.id}
                      onClick={() => void handleDetectionDecision(det, 'approve')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#047857] text-white text-xs font-semibold hover:bg-[#065F46] cursor-pointer disabled:opacity-50"
                    >
                      {reviewingId === det.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      Approve & Publish Update
                    </button>
                    <button
                      type="button"
                      disabled={reviewingId === det.id}
                      onClick={() => void handleDetectionDecision(det, 'reject')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#B91C1C]/30 text-[#B91C1C] text-xs font-semibold hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Analyze Official Notice Form */}
      <form
        onSubmit={handleAnalyzeNotice}
        className="rounded-2xl bg-white border border-[#7050D8]/12 p-5 space-y-4"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#7050D8]" />
          <h3 className="font-display text-sm font-bold text-[#211B35]">
            Analyze Official Notification Text
          </h3>
        </div>
        <p className="text-xs text-[#77718B]">
          Paste an official PDF/notice announcement to extract candidate dates into the verification queue. Extracted values are never published automatically.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
              Official Source URL
            </label>
            <input
              type="url"
              required
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://upsc.gov.in/..."
              className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-xs text-[#211B35] focus:outline-none focus:ring-2 focus:ring-[#7050D8]/30"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
              Link to Existing Examination (optional)
            </label>
            <select
              value={targetExamId}
              onChange={(e) => setTargetExamId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-xs text-[#211B35] bg-white focus:outline-none focus:ring-2 focus:ring-[#7050D8]/30"
            >
              <option value="">Auto-detect or new notice</option>
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name} ({ex.yearSession})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
            Official Notice Content
          </label>
          <textarea
            rows={4}
            required
            value={noticeText}
            onChange={(e) => setNoticeText(e.target.value)}
            placeholder="Paste official notice text containing dates, corrigendum details, or schedule revisions..."
            className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-xs text-[#211B35] focus:outline-none focus:ring-2 focus:ring-[#7050D8]/30"
          />
        </div>

        <button
          type="submit"
          disabled={analyzing}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#7050D8] text-white text-xs font-semibold hover:bg-[#5E3FC4] cursor-pointer disabled:opacity-50"
        >
          {analyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {analyzing ? 'Extracting for Review…' : 'Extract & Stage for Verification'}
        </button>
      </form>

      {/* Live Examinations Management Table */}
      <div className="rounded-2xl bg-white border border-[#7050D8]/12 overflow-hidden">
        <div className="px-5 py-4 border-b border-[#7050D8]/10">
          <h3 className="font-display text-sm font-bold text-[#211B35]">
            Live Examinations ({exams.length})
          </h3>
          <p className="text-[11px] text-[#77718B] mt-0.5">
            Single backend source feeding Preparation Studio, Exams & Results, and the Android app.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#7050D8]/10 text-[11px] font-semibold text-[#77718B]">
                <th className="py-3 px-4">Examination</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Application Window</th>
                <th className="py-3 px-4">Exam Date(s)</th>
                <th className="py-3 px-4">Verified</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#7050D8]/10">
              {exams.map((ex) => (
                <tr key={ex.id} className="hover:bg-[#FAF9FD]">
                  <td className="py-3 px-4 align-top">
                    <p className="font-bold text-[#211B35]">{ex.name}</p>
                    <p className="text-[11px] text-[#77718B]">
                      {ex.conductingAuthority} · {ex.yearSession}
                      {ex.scheduleRevised ? ' · Schedule revised' : ''}
                    </p>
                  </td>
                  <td className="py-3 px-4 align-top">
                    <span className={`font-semibold ${scheduleStatusColor(ex.scheduleStatus)}`}>
                      {ex.scheduleStatus}
                    </span>
                  </td>
                  <td className="py-3 px-4 align-top text-[#211B35]">
                    {ex.applicationWindowText || 'Not yet announced'}
                  </td>
                  <td className="py-3 px-4 align-top text-[#211B35]">
                    {ex.examDatesText || 'Not yet announced'}
                  </td>
                  <td className="py-3 px-4 align-top text-[11px] text-[#77718B] font-mono-num">
                    {formatDateTime(ex.lastVerifiedAt)}
                  </td>
                  <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditExam(ex)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#7050D8]/20 text-[#211B35] font-semibold hover:bg-[#F3EEFF] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryExam(ex)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#7050D8]/20 text-[#77718B] font-semibold hover:bg-[#F3EEFF] hover:text-[#211B35] cursor-pointer"
                      >
                        <History className="w-3 h-3" /> {ex.dateHistory.length}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Official Source Registry */}
      <div className="rounded-2xl bg-white border border-[#7050D8]/12 overflow-hidden">
        <div className="px-5 py-4 border-b border-[#7050D8]/10">
          <h3 className="font-display text-sm font-bold text-[#211B35]">
            Monitored Official Sources ({sources.length})
          </h3>
          <p className="text-[11px] text-[#77718B] mt-0.5">
            SSRF-protected and robots.txt-aware checks; failures never overwrite or delete verified examination records.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#7050D8]/10 text-[11px] font-semibold text-[#77718B]">
                <th className="py-3 px-4">Source</th>
                <th className="py-3 px-4">Tier</th>
                <th className="py-3 px-4">Health</th>
                <th className="py-3 px-4">Last Checked</th>
                <th className="py-3 px-4 text-right">Recheck</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#7050D8]/10">
              {sources.map((src) => (
                <tr key={src.id} className="hover:bg-[#FAF9FD]">
                  <td className="py-3 px-4">
                    <p className="font-semibold text-[#211B35]">{src.name}</p>
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-[#7050D8] hover:underline inline-flex items-center gap-1"
                    >
                      {src.url} <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  </td>
                  <td className="py-3 px-4 font-mono-num text-[#211B35]">{src.tier}</td>
                  <td className="py-3 px-4">
                    {src.consecutiveFailures > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[#B45309] font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {src.lastHttpStatus ? `HTTP ${src.lastHttpStatus}` : 'Unreachable'}
                        {src.lastError ? ` · ${src.lastError.slice(0, 40)}` : ''}
                      </span>
                    ) : src.lastSuccessAt ? (
                      <span className="inline-flex items-center gap-1 text-[#047857] font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" /> HTTP {src.lastHttpStatus || 200}
                      </span>
                    ) : (
                      <span className="text-[#77718B]">Not checked yet</span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-[11px] text-[#77718B]">
                    {formatDateTime(src.lastCheckedAt)}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      disabled={recheckingId === src.id}
                      onClick={() => void handleRecheckSource(src.id, src.name)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#7050D8]/20 text-[#7050D8] font-semibold hover:bg-[#F3EEFF] cursor-pointer disabled:opacity-50"
                    >
                      {recheckingId === src.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      Recheck
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Deduplicated Notification Queue */}
      <div className="rounded-2xl bg-white border border-[#7050D8]/12 overflow-hidden">
        <div className="px-5 py-4 border-b border-[#7050D8]/10 flex items-center gap-2">
          <BellRing className="w-4 h-4 text-[#7050D8]" />
          <h3 className="font-display text-sm font-bold text-[#211B35]">
            Notification Queue Log ({snapshot?.notificationsQueued ?? 0})
          </h3>
        </div>
        {notificationQueue.length === 0 ? (
          <p className="p-6 text-center text-xs text-[#77718B]">
            No examination alert notifications queued yet. Approved schedule revisions enqueue deduplicated alerts automatically.
          </p>
        ) : (
          <div className="divide-y divide-[#7050D8]/10">
            {notificationQueue.map((item) => (
              <div key={item.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                <div>
                  <p className="font-semibold text-[#211B35]">{item.title}</p>
                  <p className="text-[11px] text-[#77718B]">
                    {item.eventType.replace(/_/g, ' ')} · {item.body}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p
                    className={`font-semibold ${
                      item.status === 'sent'
                        ? 'text-[#047857]'
                        : item.status === 'failed'
                          ? 'text-[#B91C1C]'
                          : 'text-[#77718B]'
                    }`}
                  >
                    {item.status.replace(/_/g, ' ')}
                  </p>
                  <p className="text-[11px] text-[#77718B] font-mono-num">
                    {formatDateTime(item.createdAt)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Edit Examination Modal */}
      {editingExam && editForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#211B35]/50 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl bg-white border border-[#7050D8]/15 shadow-2xl overflow-hidden my-8">
            <div className="px-5 py-4 border-b border-[#7050D8]/10 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-[#211B35]">
                  Edit {editingExam.name}
                </h3>
                <p className="text-[11px] text-[#77718B]">
                  All date modifications are recorded in dateHistory and mark Schedule Revised when changed.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingExam(null);
                  setEditForm(null);
                }}
                className="p-1.5 rounded-lg text-[#77718B] hover:bg-[#F3EEFF] cursor-pointer"
                aria-label="Close edit modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveExam} className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Notification Date
                  </label>
                  <input
                    type="text"
                    value={editForm.officialNotificationDate}
                    onChange={(e) => setEditForm({ ...editForm, officialNotificationDate: e.target.value })}
                    placeholder="YYYY-MM-DD"
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Verification Status
                  </label>
                  <select
                    value={editForm.verificationStatus}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        verificationStatus: e.target.value as LiveExaminationRecord['verificationStatus'],
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 bg-white text-[#211B35]"
                  >
                    <option value="confirmed">confirmed</option>
                    <option value="tentative">tentative</option>
                    <option value="pending_review">pending_review</option>
                    <option value="unannounced">unannounced</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Application Start Date
                  </label>
                  <input
                    type="text"
                    value={editForm.applicationStartDate}
                    onChange={(e) => setEditForm({ ...editForm, applicationStartDate: e.target.value })}
                    placeholder="YYYY-MM-DD"
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Application End Date
                  </label>
                  <input
                    type="text"
                    value={editForm.applicationEndDate}
                    onChange={(e) => setEditForm({ ...editForm, applicationEndDate: e.target.value })}
                    placeholder="YYYY-MM-DD"
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Application Window Display Text
                  </label>
                  <input
                    type="text"
                    value={editForm.applicationWindowText}
                    onChange={(e) => setEditForm({ ...editForm, applicationWindowText: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Correction Window
                  </label>
                  <input
                    type="text"
                    value={editForm.correctionWindowText}
                    onChange={(e) => setEditForm({ ...editForm, correctionWindowText: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Exam Certainty
                  </label>
                  <select
                    value={editForm.examCertainty}
                    onChange={(e) =>
                      setEditForm({ ...editForm, examCertainty: e.target.value as ExamDateCertainty })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 bg-white text-[#211B35]"
                  >
                    <option value="confirmed">confirmed</option>
                    <option value="tentative">tentative</option>
                    <option value="unannounced">unannounced</option>
                    <option value="postponed">postponed</option>
                    <option value="cancelled">cancelled</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Exam Start Date
                  </label>
                  <input
                    type="text"
                    value={editForm.examStartDate}
                    onChange={(e) => setEditForm({ ...editForm, examStartDate: e.target.value })}
                    placeholder="YYYY-MM-DD"
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Exam End Date
                  </label>
                  <input
                    type="text"
                    value={editForm.examEndDate}
                    onChange={(e) => setEditForm({ ...editForm, examEndDate: e.target.value })}
                    placeholder="YYYY-MM-DD"
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Exam Date(s) Display Text
                  </label>
                  <input
                    type="text"
                    value={editForm.examDatesText}
                    onChange={(e) => setEditForm({ ...editForm, examDatesText: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Admit Card Date
                  </label>
                  <input
                    type="text"
                    value={editForm.admitCardDate}
                    onChange={(e) => setEditForm({ ...editForm, admitCardDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Result Date
                  </label>
                  <input
                    type="text"
                    value={editForm.resultDate}
                    onChange={(e) => setEditForm({ ...editForm, resultDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-1">
                <label className="inline-flex items-center gap-2 font-semibold text-[#211B35]">
                  <input
                    type="checkbox"
                    checked={editForm.isPostponed}
                    onChange={(e) => setEditForm({ ...editForm, isPostponed: e.target.checked })}
                    className="rounded border-[#7050D8]/30"
                  />
                  Mark Postponed
                </label>
                <label className="inline-flex items-center gap-2 font-semibold text-[#B91C1C]">
                  <input
                    type="checkbox"
                    checked={editForm.isCancelled}
                    onChange={(e) => setEditForm({ ...editForm, isCancelled: e.target.checked })}
                    className="rounded border-[#B91C1C]/30"
                  />
                  Mark Cancelled
                </label>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                  Important Instructions
                </label>
                <textarea
                  rows={2}
                  value={editForm.instructions}
                  onChange={(e) => setEditForm({ ...editForm, instructions: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Official Reference URL
                  </label>
                  <input
                    type="url"
                    value={editForm.sourceUrl}
                    onChange={(e) => setEditForm({ ...editForm, sourceUrl: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                    Revision Reason / Note
                  </label>
                  <input
                    type="text"
                    value={editForm.revisionNote}
                    onChange={(e) =>
                      setEditForm({ ...editForm, revisionNote: e.target.value, reason: e.target.value })
                    }
                    placeholder="e.g., Official corrigendum dated..."
                    className="w-full px-3 py-2 rounded-xl border border-[#7050D8]/20 text-[#211B35]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#7050D8]/10">
                <button
                  type="button"
                  onClick={() => {
                    setEditingExam(null);
                    setEditForm(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-[#7050D8]/20 font-semibold text-[#77718B] hover:bg-[#FAF9FD] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingExam}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#7050D8] text-white font-semibold hover:bg-[#5E3FC4] cursor-pointer disabled:opacity-50"
                >
                  {savingExam && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save Verified Update
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Date Change History Modal */}
      {historyExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#211B35]/50 p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white border border-[#7050D8]/15 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#7050D8]/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[#7050D8]" />
                <h3 className="font-display text-sm font-bold text-[#211B35]">
                  Date-Change History · {historyExam.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHistoryExam(null)}
                className="p-1.5 rounded-lg text-[#77718B] hover:bg-[#F3EEFF] cursor-pointer"
                aria-label="Close history modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 max-h-[65vh] overflow-y-auto space-y-3 text-xs">
              {historyExam.dateHistory.length === 0 ? (
                <p className="text-center text-[#77718B] py-4">
                  No date revisions recorded since baseline verification.
                </p>
              ) : (
                historyExam.dateHistory.map((h) => (
                  <div key={h.id} className="rounded-xl bg-[#FAF9FD] border border-[#7050D8]/12 p-3 space-y-1">
                    <p className="font-bold text-[#211B35]">{h.label}</p>
                    <p>
                      <span className="text-[#77718B] line-through">{h.oldValue || 'Not announced'}</span>{' '}
                      → <span className="font-semibold text-[#7050D8]">{h.newValue}</span>
                    </p>
                    <p className="text-[11px] text-[#77718B]">
                      {h.changedBy} · {formatDateTime(h.changedAt)}
                      {h.reason ? ` · ${h.reason}` : ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
