import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  FileCheck2,
  FileText,
  GitCompareArrows,
  Globe,
  Info,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { assessApplyFlow, buildReadinessChecklist } from '../lib/applyPortal';
import { evaluateEligibility } from '../lib/eligibility';
import { computeLifecycleState } from '../lib/lifecycle';
import type { Recruitment, UserProfile } from '../types/govcareer';

interface DetailPageProps {
  recruitment: Recruitment;
  isSaved: boolean;
  isCompared: boolean;
  compareCount: number;
  profile: UserProfile | null;
  onBack: () => void;
  onToggleSave: (rec: Recruitment) => void;
  onToggleCompare: (rec: Recruitment) => void;
  onOpenCompare: () => void;
  onTrackApplication: (rec: Recruitment, status?: 'interested' | 'applied') => Promise<void>;
  onGoEligibility: () => void;
}

export const DetailPage: React.FC<DetailPageProps> = ({
  recruitment,
  isSaved,
  isCompared,
  compareCount,
  profile,
  onBack,
  onToggleSave,
  onToggleCompare,
  onOpenCompare,
  onTrackApplication,
  onGoEligibility,
}) => {
  const [tracking, setTracking] = useState(false);
  const [confirmingApplied, setConfirmingApplied] = useState(false);
  const [trackedMsg, setTrackedMsg] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});

  const eligibility = useMemo(() => evaluateEligibility(profile || {}, recruitment), [profile, recruitment]);
  const lifecycle = useMemo(() => computeLifecycleState(recruitment), [recruitment]);
  const applyFlow = useMemo(() => assessApplyFlow(recruitment), [recruitment]);
  const checklist = useMemo(() => buildReadinessChecklist(recruitment), [recruitment]);

  const handleTrack = async (status: 'interested' | 'applied' = 'interested') => {
    if (status === 'applied') setConfirmingApplied(true);
    else setTracking(true);
    setTrackedMsg(null);
    try {
      await onTrackApplication(recruitment, status);
      setTrackedMsg(
        status === 'applied'
          ? 'Marked as Applied (self-confirmed). Future alerts for this vacancy will be suppressed.'
          : 'Added to your Application Tracker.'
      );
    } catch (e) {
      setTrackedMsg(e instanceof Error ? e.message : 'Sign in to track applications.');
    } finally {
      setTracking(false);
      setConfirmingApplied(false);
    }
  };

  const rows = [
    { label: 'Organisation', value: recruitment.orgName },
    { label: 'Post Name', value: recruitment.postName || recruitment.title },
    { label: 'Advertisement Number', value: recruitment.advtNo || 'Not specified' },
    { label: 'Category / Sector', value: [recruitment.category, recruitment.subCategory].filter(Boolean).join(' · ') },
    { label: 'Posting Location', value: recruitment.locationText || recruitment.state || (recruitment.jurisdiction === 'central' ? 'All India (Central)' : 'Not specified') },
    ...(recruitment.workMode ? [{ label: 'Work Mode', value: recruitment.workMode }] : []),
    { label: 'Total Vacancies', value: recruitment.vacancies ? recruitment.vacancies.toLocaleString('en-IN') : recruitment.vacanciesText || 'Refer official PDF' },
    { label: 'Minimum Qualification', value: recruitment.minQualification || 'Refer official PDF' },
    { label: 'Qualification Detail', value: recruitment.qualificationDetail || 'Refer official notification' },
    { label: 'Minimum Marks', value: recruitment.minMarksPercent ? `${recruitment.minMarksPercent}%` : 'Not specified' },
    { label: 'Age Limit', value: (recruitment.minAge || recruitment.maxAge) ? `${recruitment.minAge ?? '—'} to ${recruitment.maxAge ?? '—'} years` : 'Refer official PDF' },
    { label: 'Age Cutoff Date', value: recruitment.ageCutoffDate || 'Refer official PDF' },
    { label: 'Category Relaxation', value: recruitment.ageRelaxationNote || 'Standard govt rules per notice' },
    { label: 'Experience Required', value: recruitment.experienceYears ? `${recruitment.experienceYears} year(s)` : 'Freshers / Not specified' },
    { label: 'Pay Level / Salary', value: [recruitment.payLevel, recruitment.salaryLabel].filter(Boolean).join(' · ') || 'As notified' },
    { label: 'Application Fee', value: recruitment.applicationFee || 'Refer official PDF' },
    { label: 'Application Start', value: recruitment.startDate || 'Not specified' },
    ...(lifecycle.deadlineExtended && lifecycle.originalDeadline
      ? [{ label: 'Original Deadline', value: lifecycle.originalDeadline }]
      : []),
    {
      label: lifecycle.deadlineExtended ? 'Extended Effective Deadline (IST)' : 'Effective Deadline (IST)',
      value: lifecycle.effectiveDeadline || 'Refer official notice',
    },
    ...(recruitment.publicationDate ? [{ label: 'Publication Date', value: recruitment.publicationDate }] : []),
    ...(recruitment.lastVerifiedAt ? [{ label: 'Last Verified At', value: recruitment.lastVerifiedAt }] : []),
    ...(recruitment.sourceStatus ? [{ label: 'Source Status', value: recruitment.sourceStatus.replace('_', ' ') }] : []),
    { label: 'Examination Schedule', value: recruitment.examDate || 'To be announced' },
    { label: 'Selection Process', value: recruitment.selectionProcess || 'Refer official notification' },
  ];

  const completedCount = checklist.filter((i) => checkedIds[i.id]).length;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#77718B] hover:text-[#7050D8] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to listings
        </button>
        {compareCount > 0 && (
          <button
            onClick={onOpenCompare}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] text-xs font-semibold cursor-pointer"
          >
            <GitCompareArrows className="w-3.5 h-3.5" />
            Compare ({compareCount}/4)
          </button>
        )}
      </div>

      {/* Top Banner Card */}
      <div className="lavender-atmosphere rounded-3xl p-6 sm:p-8 lg:p-10 border border-[#D9C8FF] shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
          <div className="space-y-3 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#7050D8] font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>{lifecycle.statusLabel}</span>
              <span aria-hidden="true" className="text-[#B69AFF]">·</span>
              <span className="text-[#77718B] font-medium">{recruitment.orgName}</span>
              {recruitment.advtNo && (
                <>
                  <span aria-hidden="true" className="text-[#B69AFF]">·</span>
                  <span className="text-[#77718B] font-mono-num">Advt {recruitment.advtNo}</span>
                </>
              )}
            </div>
            <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-bold text-[#211B35] leading-tight">
              {recruitment.title}
            </h1>
            <p className="text-sm text-[#77718B]">
              {recruitment.category} · {recruitment.locationText || recruitment.state || 'All India'}
              {recruitment.extractedByAI ? ' · Reviewed from official text' : ''}
            </p>
            {(lifecycle.isArchived || lifecycle.isClosingSoon || lifecycle.deadlineExtended) && (
              <p
                className={`text-xs font-semibold ${
                  lifecycle.isArchived || lifecycle.isClosingSoon ? 'text-[#B91C1C]' : 'text-[#B45309]'
                }`}
              >
                {lifecycle.reason}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2.5 shrink-0">
            <button
              onClick={() => onToggleSave(recruitment)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border transition-colors cursor-pointer ${
                isSaved
                  ? 'bg-[#7050D8] text-white border-[#7050D8]'
                  : 'bg-white text-[#211B35] border-[#D9C8FF] hover:bg-[#F3EEFF]'
              }`}
            >
              {isSaved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
              {isSaved ? 'Saved' : 'Save'}
            </button>
            <button
              onClick={() => onToggleCompare(recruitment)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border transition-colors cursor-pointer ${
                isCompared
                  ? 'bg-[#E7DEFF] text-[#7050D8] border-[#7050D8]/40'
                  : 'bg-white text-[#211B35] border-[#D9C8FF] hover:bg-[#F3EEFF]'
              }`}
            >
              <GitCompareArrows className="w-4 h-4" />
              {isCompared ? 'In Compare' : 'Compare'}
            </button>
            <button
              onClick={() => void handleTrack('interested')}
              disabled={tracking}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-[#211B35] border border-[#D9C8FF] hover:bg-[#F3EEFF] text-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              <ClipboardCheck className="w-4 h-4 text-[#7050D8]" />
              {tracking ? 'Adding…' : 'Track'}
            </button>
          </div>
        </div>

        {/* Strict 6-State Apply Official Action Strip */}
        <div
          className={`mt-6 rounded-2xl p-4 sm:p-5 border flex flex-col md:flex-row md:items-center justify-between gap-4 ${
            applyFlow.state === 'open'
              ? 'bg-white border-[#BBF7D0]'
              : applyFlow.state === 'unverified_homepage' || applyFlow.state === 'opening_soon'
              ? 'bg-[#FFFBEB] border-[#FDE68A]'
              : 'bg-white border-[#E5E7EB]'
          }`}
        >
          <div className="space-y-1 max-w-2xl">
            <p
              className={`text-xs font-bold inline-flex items-center gap-1.5 ${
                applyFlow.state === 'open'
                  ? 'text-[#15803D]'
                  : applyFlow.state === 'unverified_homepage' || applyFlow.state === 'opening_soon'
                  ? 'text-[#92400E]'
                  : applyFlow.state === 'closed' || applyFlow.state === 'cancelled'
                  ? 'text-[#B91C1C]'
                  : 'text-[#77718B]'
              }`}
            >
              {applyFlow.state === 'open' ? (
                <ShieldCheck className="w-4 h-4" />
              ) : applyFlow.state === 'unverified_homepage' || applyFlow.state === 'opening_soon' ? (
                <AlertTriangle className="w-4 h-4" />
              ) : (
                <Info className="w-4 h-4" />
              )}
              {applyFlow.state === 'open'
                ? 'Verified Official Application Portal'
                : applyFlow.state === 'opening_soon'
                ? 'Applications Opening Soon'
                : applyFlow.state === 'closed'
                ? 'Application Window Closed'
                : applyFlow.state === 'cancelled'
                ? 'Recruitment Cancelled'
                : applyFlow.state === 'unverified_homepage'
                ? 'Official Website Only — Direct Form Not Verified'
                : 'Direct Official Application Link Unavailable'}
            </p>
            <p className="text-xs text-[#211B35]/85 leading-relaxed">{applyFlow.statusMessage}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {applyFlow.primaryUrl && (applyFlow.state === 'open' || applyFlow.state === 'unverified_homepage') ? (
              <a
                href={applyFlow.primaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-colors ${
                  applyFlow.state === 'open'
                    ? 'cta-violet text-white'
                    : 'bg-white border border-[#F59E0B] text-[#92400E] hover:bg-[#FEF3C7]'
                }`}
              >
                {applyFlow.primaryLabel}
                <ExternalLink className="w-4 h-4" />
              </a>
            ) : (
              <span className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#F3F4F6] text-[#6B7280] text-sm font-semibold">
                {applyFlow.primaryLabel}
              </span>
            )}
            {applyFlow.state !== 'closed' && applyFlow.state !== 'cancelled' && (
              <button
                type="button"
                disabled={confirmingApplied}
                onClick={() => void handleTrack('applied')}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] hover:bg-[#DCFCE7] text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {confirmingApplied ? 'Saving…' : 'Confirm I Applied'}
              </button>
            )}
          </div>
        </div>

        {trackedMsg && <p className="mt-4 text-xs font-semibold text-[#7050D8]">{trackedMsg}</p>}
      </div>

      {/* Main Content Split */}
      <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Structured Specification Table */}
        <div className="lg:col-span-8 space-y-6">
          <div className="elevated-card rounded-3xl p-6 sm:p-8">
            {recruitment.summary && (
              <div className="mb-6 pb-5 border-b border-[#7050D8]/12">
                <h2 className="font-display text-lg font-bold text-[#211B35] mb-2">Notification Summary</h2>
                <p className="text-sm text-[#211B35]/90 leading-relaxed">{recruitment.summary}</p>
              </div>
            )}
            <h2 className="font-display text-xl font-bold text-[#211B35] mb-5">
              Recruitment Specifications
            </h2>
            <dl className="divide-y divide-[#7050D8]/10">
              {rows.map((row) => (
                <div key={row.label} className="py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4">
                  <dt className="text-xs font-semibold text-[#77718B]">{row.label}</dt>
                  <dd className="sm:col-span-2 text-sm text-[#211B35] font-medium">{row.value}</dd>
                </div>
              ))}
            </dl>

            {/* Strictly Separated Official Links vs Reference Links */}
            <div className="mt-8 pt-6 border-t border-[#7050D8]/12 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wide text-[#7050D8]">
                Official Links & Reference Sources
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {applyFlow.officialApplication && (
                  <a
                    href={applyFlow.officialApplication.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-3.5 rounded-2xl border border-[#D9C8FF] bg-[#F3EEFF]/60 hover:bg-[#E7DEFF]/70 transition-colors flex items-start gap-2.5"
                  >
                    <ExternalLink className="w-4 h-4 text-[#7050D8] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#211B35]">{applyFlow.officialApplication.label}</p>
                      <p className="text-[11px] text-[#77718B] truncate">{applyFlow.officialApplication.hostname}</p>
                    </div>
                  </a>
                )}
                {applyFlow.officialNotification && (
                  <a
                    href={applyFlow.officialNotification.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-3.5 rounded-2xl border border-[#D9C8FF] bg-white hover:bg-[#FAF9FD] transition-colors flex items-start gap-2.5"
                  >
                    <FileText className="w-4 h-4 text-[#7050D8] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#211B35]">{applyFlow.officialNotification.label}</p>
                      <p className="text-[11px] text-[#77718B] truncate">{applyFlow.officialNotification.hostname}</p>
                    </div>
                  </a>
                )}
                {applyFlow.officialPage && applyFlow.officialPage.url !== applyFlow.officialApplication?.url && (
                  <a
                    href={applyFlow.officialPage.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-3.5 rounded-2xl border border-[#D9C8FF] bg-white hover:bg-[#FAF9FD] transition-colors flex items-start gap-2.5"
                  >
                    <Globe className="w-4 h-4 text-[#7050D8] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#211B35]">{applyFlow.officialPage.label}</p>
                      <p className="text-[11px] text-[#77718B] truncate">{applyFlow.officialPage.hostname}</p>
                    </div>
                  </a>
                )}
                {applyFlow.sourceReference && (
                  <a
                    href={applyFlow.sourceReference.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`p-3.5 rounded-2xl border transition-colors flex items-start gap-2.5 ${
                      applyFlow.sourceReference.isAggregator
                        ? 'border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7]'
                        : 'border-[#E5E7EB] bg-[#FAF9FD] hover:bg-[#F3EEFF]'
                    }`}
                  >
                    {applyFlow.sourceReference.isAggregator ? (
                      <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-4 h-4 text-[#77718B] shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#211B35]">
                        {applyFlow.sourceReference.isAggregator
                          ? 'Third-Party Reference (Not Official Portal)'
                          : 'Source Listing Reference'}
                      </p>
                      <p className="text-[11px] text-[#77718B] truncate">{applyFlow.sourceReference.hostname}</p>
                    </div>
                  </a>
                )}
              </div>
              {recruitment.sourceNote && (
                <p className="text-xs text-[#77718B] leading-relaxed">
                  Source verification note: {recruitment.sourceNote}
                </p>
              )}
            </div>

            {recruitment.amendmentHistory && recruitment.amendmentHistory.length > 0 && (
              <div className="mt-6 pt-5 border-t border-[#7050D8]/12">
                <h3 className="text-xs font-bold uppercase tracking-wide text-[#7050D8] mb-2.5">
                  Amendment & Deadline History
                </h3>
                <ul className="space-y-1.5 text-xs text-[#211B35]">
                  {recruitment.amendmentHistory.map((item, idx) => (
                    <li key={`${idx}-${item.slice(0, 16)}`} className="leading-relaxed">
                      • {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Vacancy-Grounded Application Readiness Checklist */}
          {checklist.length > 0 && (
            <div className="elevated-card rounded-3xl p-6 sm:p-8">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-2.5">
                  <FileCheck2 className="w-5 h-5 text-[#7050D8]" />
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#211B35]">
                      Application Readiness Checklist
                    </h2>
                    <p className="text-xs text-[#77718B]">
                      Built strictly from details stated in this notice — check the official PDF for exact scan/photo specifications.
                    </p>
                  </div>
                </div>
                <span className="text-xs font-bold font-mono-num text-[#7050D8] shrink-0">
                  {completedCount}/{checklist.length}
                </span>
              </div>
              <ul className="divide-y divide-[#7050D8]/10">
                {checklist.map((item) => {
                  const checked = Boolean(checkedIds[item.id]);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => setCheckedIds((p) => ({ ...p, [item.id]: !p[item.id] }))}
                        className="w-full py-3 text-left flex items-start gap-3 cursor-pointer"
                      >
                        <CheckCircle2
                          className={`w-4 h-4 shrink-0 mt-0.5 transition-colors ${
                            checked ? 'text-[#15803D]' : 'text-[#D9C8FF]'
                          }`}
                        />
                        <div>
                          <p className={`text-sm font-semibold ${checked ? 'line-through text-[#77718B]' : 'text-[#211B35]'}`}>
                            {item.label}
                          </p>
                          <p className="text-xs text-[#77718B] mt-0.5 leading-relaxed">{item.detail}</p>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* Right Sidebar: Eligibility + Authenticity */}
        <aside className="lg:col-span-4 space-y-5">
          <div className="elevated-card rounded-3xl p-6">
            <h3 className="font-display text-lg font-bold text-[#211B35]">
              Your Eligibility Check
            </h3>
            <p
              className={`mt-2 text-sm font-bold ${
                eligibility.status === 'eligible'
                  ? 'text-[#15803D]'
                  : eligibility.status === 'not_eligible'
                  ? 'text-[#B91C1C]'
                  : 'text-[#7050D8]'
              }`}
            >
              {eligibility.status === 'eligible'
                ? 'Eligible (Preliminary)'
                : eligibility.status === 'potentially_eligible'
                ? 'Potentially Eligible'
                : eligibility.status === 'not_eligible'
                ? 'Not Eligible'
                : 'Profile Information Needed'}
            </p>
            <p className="mt-1 text-xs text-[#77718B] leading-relaxed">{eligibility.summary}</p>

            <ul className="mt-4 space-y-3">
              {eligibility.checks.map((c) => (
                <li key={c.criterion} className="flex items-start gap-2.5 text-xs">
                  {c.passed === true ? (
                    <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                  ) : c.passed === false ? (
                    <XCircle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
                  ) : (
                    <Info className="w-4 h-4 text-[#7050D8] shrink-0 mt-0.5" />
                  )}
                  <div>
                    <p className="font-semibold text-[#211B35]">{c.criterion}</p>
                    <p className="text-[#77718B] mt-0.5 leading-relaxed">{c.detail}</p>
                  </div>
                </li>
              ))}
            </ul>

            <button
              onClick={onGoEligibility}
              className="mt-5 w-full py-2.5 rounded-xl bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] text-xs font-semibold cursor-pointer"
            >
              Open Full Eligibility Checker
            </button>
            <p className="mt-3 text-[11px] text-[#77718B] leading-relaxed">
              {eligibility.disclaimer}
            </p>
          </div>

          {applyFlow.authenticity && (
            <div className="elevated-card rounded-3xl p-6 space-y-3">
              <div className="flex items-center gap-2">
                {applyFlow.authenticity.verdict === 'official_pattern' ? (
                  <ShieldCheck className="w-5 h-5 text-[#15803D]" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-[#B45309]" />
                )}
                <h3 className="font-display text-base font-bold text-[#211B35]">
                  Authenticity Signals
                </h3>
              </div>
              <p
                className={`text-xs font-bold ${
                  applyFlow.authenticity.verdict === 'official_pattern'
                    ? 'text-[#15803D]'
                    : applyFlow.authenticity.verdict === 'caution'
                    ? 'text-[#B45309]'
                    : 'text-[#B91C1C]'
                }`}
              >
                {applyFlow.authenticity.verdict === 'official_pattern'
                  ? 'Matches institutional domain patterns'
                  : applyFlow.authenticity.verdict === 'caution'
                  ? 'Verify independently before applying'
                  : 'Risk indicators detected'}
              </p>
              <ul className="space-y-2 text-xs">
                {applyFlow.authenticity.signals.map((sig) => (
                  <li key={sig.label} className="text-[#211B35]">
                    <span className="font-semibold">{sig.label}:</span>{' '}
                    <span className="text-[#77718B]">{sig.detail}</span>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-[#77718B] leading-relaxed">
                {applyFlow.authenticity.caveat}
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
