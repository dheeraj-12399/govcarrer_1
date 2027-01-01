import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Calendar,
  CalendarCheck2,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { collection, deleteDoc, doc, getDocs, limit, query, serverTimestamp, setDoc } from 'firebase/firestore';
import { useAuth } from '../context/AuthContext';
import { db } from '../lib/firebase';
import { fetchPrepAttempts, recordPrepAttempt } from '../services/firestoreService';
import type { ExamScheduleStatus, LiveExaminationRecord, PrepAttempt } from '../types/govcareer';

interface PracticeQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

const SUBJECTS = [
  'Quantitative Aptitude',
  'Logical Reasoning',
  'General Awareness & Polity',
  'General Science',
  'English Comprehension',
  'Computer Knowledge',
  'Indian Economy & Banking',
  'Engineering Fundamentals',
];

const LOCAL_CALENDAR_KEY = 'govcareer_followed_exams_v1';
const LOCAL_ATTEMPTS_KEY = 'govcareer_prep_attempts_v1';

const STATUS_META: Record<ExamScheduleStatus, { label: string; colorClass: string; note: string }> = {
  CONFIRMED: { label: 'CONFIRMED', colorClass: 'text-[#15803D]', note: 'Published by official authority' },
  'EXAMINATION SCHEDULED': { label: 'EXAMINATION SCHEDULED', colorClass: 'text-[#15803D]', note: 'Official exam date published' },
  'APPLICATION OPEN': { label: 'APPLICATION OPEN', colorClass: 'text-[#7050D8]', note: 'Registration active' },
  'APPLICATION CLOSING SOON': { label: 'APPLICATION CLOSING SOON', colorClass: 'text-[#B45309]', note: 'Closing date approaching' },
  'ADMIT CARD AVAILABLE': { label: 'ADMIT CARD AVAILABLE', colorClass: 'text-[#15803D]', note: 'Official admit card released' },
  'RESULT DECLARED': { label: 'RESULT DECLARED', colorClass: 'text-[#15803D]', note: 'Official result published' },
  TENTATIVE: { label: 'TENTATIVE', colorClass: 'text-[#B45309]', note: 'Published tentative window' },
  'NOT YET ANNOUNCED': { label: 'NOT YET ANNOUNCED', colorClass: 'text-[#77718B]', note: 'Awaiting official notification' },
  POSTPONED: { label: 'POSTPONED', colorClass: 'text-[#B91C1C]', note: 'Official postponement notice issued' },
  CANCELLED: { label: 'CANCELLED', colorClass: 'text-[#B91C1C]', note: 'Official cancellation notice issued' },
};

function formatIstTimestamp(iso?: string | null): string {
  if (!iso) return 'Not yet checked';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }) + ' IST';
}

function downloadIcsFile(exam: LiveExaminationRecord): void {
  const startIso = exam.examStartDate || exam.applicationEndDate || exam.officialNotificationDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso)) return;
  const dtStart = startIso.replace(/-/g, '');
  const endObj = new Date(`${startIso}T00:00:00Z`);
  endObj.setUTCDate(endObj.getUTCDate() + 1);
  const dtEnd = endObj.toISOString().slice(0, 10).replace(/-/g, '');
  const summary = `${exam.shortName} — ${exam.nextImportantLabel || 'Official Milestone'}`;
  const description = [
    `${exam.name} (${exam.conductingAuthority})`,
    `Application: ${exam.applicationWindowText}`,
    `Exam: ${exam.examDatesText}`,
    exam.resultDate ? `Result: ${exam.resultDate}` : '',
    `Official source: ${exam.officialNotificationUrl || exam.officialCalendarUrl}`,
  ]
    .filter(Boolean)
    .join('\\n');

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//GovCareer//Live Examination Calendar//EN',
    'BEGIN:VEVENT',
    `UID:${exam.id}@govcareer.app`,
    `DTSTART;VALUE=DATE:${dtStart}`,
    `DTEND;VALUE=DATE:${dtEnd}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    `URL:${exam.officialNotificationUrl || exam.officialCalendarUrl}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${exam.id}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const PrepStudioPage: React.FC = () => {
  const { user, profile } = useAuth();
  const [activeTab, setActiveTab] = useState<'calendar' | 'my_calendar' | 'coach' | 'quiz' | 'syllabus'>('calendar');

  // Live Examination Calendar state
  const [liveExams, setLiveExams] = useState<LiveExaminationRecord[]>([]);
  const [examsLoading, setExamsLoading] = useState(true);
  const [examsError, setExamsError] = useState('');
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [monitoredSourcesCount, setMonitoredSourcesCount] = useState<number>(0);
  const [istToday, setIstToday] = useState('');

  // Filters
  const [search, setSearch] = useState('');
  const [authorityFilter, setAuthorityFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [qualFilter, setQualFilter] = useState('all');

  // Personal Exam Calendar (localStorage + Firestore owner-scoped savedJobs sync)
  const [followedIds, setFollowedIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(LOCAL_CALENDAR_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [syncNotice, setSyncNotice] = useState('');

  // AI Coach state
  const [mode, setMode] = useState<'study_plan' | 'explain' | 'interview' | 'guidance' | 'revision'>('study_plan');
  const [examTarget, setExamTarget] = useState('GATE 2027');
  const [prompt, setPrompt] = useState('');
  const [coachReply, setCoachReply] = useState('');
  const [coachDisclaimer, setCoachDisclaimer] = useState('');
  const [coachError, setCoachError] = useState('');
  const [coachLoading, setCoachLoading] = useState(false);

  // Practice Quiz & Analytics state
  const [subject, setSubject] = useState(SUBJECTS[0]);
  const [difficulty, setDifficulty] = useState<'foundation' | 'intermediate' | 'advanced'>('intermediate');
  const [count, setCount] = useState(5);
  const [questions, setQuestions] = useState<PracticeQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizError, setQuizError] = useState('');
  const [quizDisclaimer, setQuizDisclaimer] = useState('');
  const [attempts, setAttempts] = useState<PrepAttempt[]>(() => {
    try {
      const raw = localStorage.getItem(LOCAL_ATTEMPTS_KEY);
      return raw ? (JSON.parse(raw) as PrepAttempt[]) : [];
    } catch {
      return [];
    }
  });

  // Syllabus selector
  const [selectedSyllabusExamId, setSelectedSyllabusExamId] = useState('exam-gate-2027');

  const fetchLiveCalendar = useCallback(async () => {
    setExamsLoading(true);
    setExamsError('');
    try {
      const res = await fetch('/api/exams/live', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to fetch live examination calendar.');
      const items = Array.isArray(data.items) ? (data.items as LiveExaminationRecord[]) : [];
      setLiveExams(items);
      setLastCheckedAt(data.lastCheckedAt || null);
      setMonitoredSourcesCount(Number(data.monitoredSourcesCount || 0));
      setIstToday(data.istToday || '');
      if (items.length > 0 && !items.some((e) => e.id === selectedSyllabusExamId)) {
        setSelectedSyllabusExamId(items[0].id);
      }
    } catch (err) {
      setExamsError(err instanceof Error ? err.message : 'Unable to reach examination calendar service.');
    } finally {
      setExamsLoading(false);
    }
  }, [selectedSyllabusExamId]);

  useEffect(() => {
    void fetchLiveCalendar();
  }, [fetchLiveCalendar]);

  // Sync followed exams & prep attempts from Firestore for signed-in users
  useEffect(() => {
    if (!user) return;
    let active = true;
    (async () => {
      try {
        const snap = await getDocs(query(collection(db, 'users', user.uid, 'savedJobs'), limit(200)));
        if (!active) return;
        const remoteFollowed: string[] = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          if (d.collectionName === 'followed_exams' && typeof d.recId === 'string') {
            remoteFollowed.push(d.recId);
          }
        });
        if (remoteFollowed.length > 0) {
          setFollowedIds((prev) => {
            const merged = Array.from(new Set([...prev, ...remoteFollowed]));
            try {
              localStorage.setItem(LOCAL_CALENDAR_KEY, JSON.stringify(merged));
            } catch {
              // ignore storage error
            }
            return merged;
          });
        }
      } catch {
        // Fallback smoothly to localStorage
      }
      try {
        const remoteAttempts = await fetchPrepAttempts(user.uid);
        if (active && remoteAttempts.length > 0) setAttempts(remoteAttempts);
      } catch {
        // keep local attempts
      }
    })();
    return () => {
      active = false;
    };
  }, [user]);

  const toggleFollowExam = async (exam: LiveExaminationRecord) => {
    const isCurrentlyFollowed = followedIds.includes(exam.id);
    const next = isCurrentlyFollowed
      ? followedIds.filter((id) => id !== exam.id)
      : [...followedIds, exam.id];
    setFollowedIds(next);
    try {
      localStorage.setItem(LOCAL_CALENDAR_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
    setSyncNotice(
      isCurrentlyFollowed
        ? `Removed ${exam.shortName} from your exam calendar.`
        : `Added ${exam.shortName} to your exam calendar${user ? ' (syncing across web & Android).' : ' (sign in to sync across devices).'}`
    );
    window.setTimeout(() => setSyncNotice(''), 3500);

    if (user && user.emailVerified) {
      try {
        const ref = doc(db, 'users', user.uid, 'savedJobs', exam.id);
        if (isCurrentlyFollowed) {
          await deleteDoc(ref);
        } else {
          await setDoc(ref, {
            userId: user.uid,
            recId: exam.id,
            title: exam.name.slice(0, 200),
            orgName: exam.conductingAuthority.slice(0, 140),
            category: exam.category.slice(0, 60),
            deadline: (exam.examStartDate || exam.applicationEndDate || '').slice(0, 40),
            collectionName: 'followed_exams',
            notes: exam.scheduleStatus,
            createdAt: serverTimestamp(),
          });
        }
      } catch {
        // Local persistence still succeeded
      }
    }
  };

  const handlePrepareNow = (exam: LiveExaminationRecord) => {
    setExamTarget(exam.shortName);
    const countdownText =
      exam.daysUntilNext !== null && exam.daysUntilNext !== undefined && exam.daysUntilNext >= 0
        ? ` (${exam.nextImportantLabel}: ${exam.nextImportantDate}, ${exam.daysUntilNext} days away)`
        : '';
    setMode('study_plan');
    setPrompt(
      `Create a focused daily study and revision plan for ${exam.name}${countdownText}. Break down the core topics (${exam.syllabusTopics.slice(0, 4).join(', ')}), daily targets, and mock-test milestones.`
    );
    setActiveTab('coach');
  };

  const authorities = useMemo(
    () => Array.from(new Set(liveExams.map((e) => e.authorityKey))).sort(),
    [liveExams]
  );
  const categories = useMemo(
    () => Array.from(new Set(liveExams.map((e) => e.category))).sort(),
    [liveExams]
  );
  const qualifications = useMemo(
    () => Array.from(new Set(liveExams.flatMap((e) => e.qualifications || []))).sort(),
    [liveExams]
  );

  const filteredExams = useMemo(() => {
    return liveExams.filter((exam) => {
      if (authorityFilter !== 'all' && exam.authorityKey !== authorityFilter) return false;
      if (categoryFilter !== 'all' && exam.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && exam.scheduleStatus !== statusFilter) return false;
      if (qualFilter !== 'all' && !(exam.qualifications || []).includes(qualFilter)) return false;
      if (search.trim()) {
        const kw = search.toLowerCase();
        return (
          exam.name.toLowerCase().includes(kw) ||
          exam.shortName.toLowerCase().includes(kw) ||
          exam.conductingAuthority.toLowerCase().includes(kw) ||
          exam.category.toLowerCase().includes(kw)
        );
      }
      return true;
    });
  }, [liveExams, authorityFilter, categoryFilter, statusFilter, qualFilter, search]);

  const followedExams = useMemo(
    () =>
      liveExams
        .filter((e) => followedIds.includes(e.id))
        .sort((a, b) => (a.daysUntilNext ?? 9999) - (b.daysUntilNext ?? 9999)),
    [liveExams, followedIds]
  );

  // Weak-topic analytics derived from real practice attempts
  const subjectAnalytics = useMemo(() => {
    const map = new Map<string, { subject: string; totalQ: number; correctQ: number; attempts: number }>();
    for (const att of attempts) {
      const cur = map.get(att.subject) || { subject: att.subject, totalQ: 0, correctQ: 0, attempts: 0 };
      cur.totalQ += att.totalQuestions;
      cur.correctQ += att.correctAnswers;
      cur.attempts += 1;
      map.set(att.subject, cur);
    }
    return Array.from(map.values())
      .map((s) => ({
        ...s,
        accuracy: s.totalQ > 0 ? Math.round((s.correctQ / s.totalQ) * 100) : 0,
      }))
      .sort((a, b) => a.accuracy - b.accuracy);
  }, [attempts]);

  const handleAskCoach = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setCoachLoading(true);
    setCoachError('');
    setCoachReply('');
    try {
      const res = await fetch('/api/ai/prep-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          examTarget,
          prompt,
          qualification: profile?.highestQualification || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed.');
      setCoachReply(data.reply);
      setCoachDisclaimer(data.disclaimer || '');
    } catch (err) {
      setCoachError(err instanceof Error ? err.message : 'Unable to reach AI assistant.');
    } finally {
      setCoachLoading(false);
    }
  };

  const handleGenerateQuiz = async () => {
    setQuizLoading(true);
    setQuizError('');
    setQuestions([]);
    setAnswers({});
    setSubmitted(false);
    try {
      const res = await fetch('/api/ai/generate-practice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, examTarget, difficulty, count }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate practice quiz.');
      setQuestions(data.questions || []);
      setQuizDisclaimer(
        data.disclaimer || 'Independently generated AI practice questions (not official previous-year question papers).'
      );
    } catch (err) {
      setQuizError(err instanceof Error ? err.message : 'Could not generate quiz.');
    } finally {
      setQuizLoading(false);
    }
  };

  const handleSubmitQuiz = async () => {
    setSubmitted(true);
    const correct = questions.reduce((sum, q, idx) => sum + (answers[idx] === q.correctIndex ? 1 : 0), 0);
    if (questions.length === 0) return;

    const newLocalAttempt: PrepAttempt = {
      id: `local-${Date.now()}`,
      userId: user?.uid || 'guest',
      subject,
      totalQuestions: questions.length,
      correctAnswers: correct,
      scorePercent: Math.round((correct / questions.length) * 100),
      isAIGenerated: true,
    };
    setAttempts((prev) => {
      const next = [newLocalAttempt, ...prev].slice(0, 30);
      try {
        localStorage.setItem(LOCAL_ATTEMPTS_KEY, JSON.stringify(next));
      } catch {
        // ignore storage error
      }
      return next;
    });

    if (user) {
      try {
        await recordPrepAttempt(user.uid, {
          subject,
          totalQuestions: questions.length,
          correctAnswers: correct,
          isAIGenerated: true,
        });
      } catch (err) {
        console.error('Could not save prep attempt:', err);
      }
    }
  };

  const correctCount = questions.reduce((sum, q, idx) => sum + (answers[idx] === q.correctIndex ? 1 : 0), 0);
  const openCount = liveExams.filter(
    (e) => e.scheduleStatus === 'APPLICATION OPEN' || e.scheduleStatus === 'APPLICATION CLOSING SOON'
  ).length;
  const scheduledCount = liveExams.filter(
    (e) => e.scheduleStatus === 'EXAMINATION SCHEDULED' || e.scheduleStatus === 'CONFIRMED'
  ).length;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 mb-8">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold text-[#7050D8]">
            Preparation Studio · Official 2027 Examination Calendar
          </p>
          <h1 className="mt-1 font-display text-3xl sm:text-4xl font-bold text-[#211B35] tracking-tight text-balance">
            Live Examination Calendar &amp; Study Studio
          </h1>
          <p className="mt-2 text-sm text-[#77718B] leading-relaxed">
            Track official 2027 application windows, exam dates, admit cards, results, and schedule revisions sourced from conducting authorities — paired with focused study plans and topic-wise practice.
          </p>
          <p className="mt-2 text-xs text-[#77718B] font-mono-num">
            {monitoredSourcesCount} official sources monitored
            {' · '}
            Last checked: {formatIstTimestamp(lastCheckedAt)}
            {istToday ? ` · IST ${istToday}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchLiveCalendar()}
          disabled={examsLoading}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-[#7050D8]/15 text-xs font-semibold text-[#211B35] hover:bg-[#F3EEFF] cursor-pointer whitespace-nowrap shrink-0 self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${examsLoading ? 'animate-spin' : ''}`} />
          Refresh Calendar
        </button>
      </div>

      {/* Compact Summary Strip (unboxed editorial figures) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pb-6 mb-8 border-b border-[#7050D8]/12">
        <div>
          <p className="text-xs text-[#77718B]">Tracked 2027 Exams</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
            {liveExams.length}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#77718B]">Applications Open</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#7050D8] font-mono-num">
            {openCount}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#77718B]">Confirmed Schedules</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#15803D] font-mono-num">
            {scheduledCount}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#77718B]">Saved to My Calendar</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
            {followedExams.length}
          </p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#F3EEFF] w-fit mb-6">
        {[
          { id: 'calendar' as const, label: 'Live Exam Calendar' },
          { id: 'my_calendar' as const, label: `My Calendar (${followedExams.length})` },
          { id: 'coach' as const, label: 'AI Study Coach' },
          { id: 'quiz' as const, label: 'Practice & Analytics' },
          { id: 'syllabus' as const, label: 'Syllabus Map' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              activeTab === t.id ? 'bg-white text-[#7050D8] shadow-sm' : 'text-[#77718B] hover:text-[#211B35]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {syncNotice && (
        <div className="mb-6 rounded-xl bg-[#F3EEFF] border border-[#D9C8FF] px-4 py-2.5 text-xs font-semibold text-[#7050D8]">
          {syncNotice}
        </div>
      )}

      {/* TAB 1: LIVE EXAMINATION CALENDAR */}
      {activeTab === 'calendar' && (
        <div className="space-y-6">
          {/* Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="relative lg:col-span-2">
              <Search className="w-4 h-4 text-[#77718B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search GATE, CUET, UPSC, SSC, IBPS…"
                className="w-full h-10 pl-9 pr-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
              />
            </div>
            <select
              value={authorityFilter}
              onChange={(e) => setAuthorityFilter(e.target.value)}
              aria-label="Filter by authority"
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            >
              <option value="all">All Authorities</option>
              {authorities.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            >
              <option value="all">All Statuses</option>
              <option value="APPLICATION OPEN">Application Open</option>
              <option value="APPLICATION CLOSING SOON">Closing Soon</option>
              <option value="EXAMINATION SCHEDULED">Examination Scheduled</option>
              <option value="TENTATIVE">Tentative</option>
              <option value="NOT YET ANNOUNCED">Not Yet Announced</option>
              <option value="POSTPONED">Postponed</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
            <select
              value={qualFilter}
              onChange={(e) => setQualFilter(e.target.value)}
              aria-label="Filter by qualification"
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            >
              <option value="all">All Qualifications</option>
              {qualifications.map((q) => (
                <option key={q} value={q}>{q}</option>
              ))}
            </select>
          </div>

          {categoryFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className="text-xs font-semibold text-[#7050D8] hover:underline cursor-pointer"
            >
              Clear category filter: {categoryFilter}
            </button>
          )}

          {examsError && (
            <div className="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] p-4 text-xs text-[#B91C1C]">
              {examsError}
            </div>
          )}

          {examsLoading ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-64 rounded-3xl bg-white border border-[#7050D8]/10 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {filteredExams.map((exam) => {
                const meta = STATUS_META[exam.scheduleStatus] || STATUS_META['NOT YET ANNOUNCED'];
                const isFollowed = followedIds.includes(exam.id);
                const hasVerifiedApply = Boolean(
                  exam.officialApplicationUrl &&
                    (exam.scheduleStatus === 'APPLICATION OPEN' || exam.scheduleStatus === 'APPLICATION CLOSING SOON')
                );
                const showCountdown =
                  exam.daysUntilNext !== null &&
                  exam.daysUntilNext !== undefined &&
                  exam.daysUntilNext >= 0 &&
                  exam.verificationStatus !== 'unannounced';

                return (
                  <article
                    key={exam.id}
                    className="rounded-3xl bg-white border border-[#7050D8]/12 p-6 flex flex-col justify-between gap-5"
                  >
                    <div className="space-y-4">
                      {/* Header metadata line (clean unboxed text) */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-[#77718B]">
                          {exam.conductingAuthority}
                          <span aria-hidden="true"> · </span>
                          {exam.yearSession}
                        </span>
                        <span className={`font-semibold inline-flex items-center gap-1 ${meta.colorClass}`}>
                          {exam.scheduleStatus === 'POSTPONED' || exam.scheduleStatus === 'CANCELLED' ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : exam.verificationStatus === 'confirmed' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <Clock className="w-3.5 h-3.5" />
                          )}
                          {meta.label}
                        </span>
                      </div>

                      <div>
                        <h2 className="font-display text-xl font-bold text-[#211B35] leading-snug">
                          {exam.name}
                        </h2>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[#77718B]">
                          <button
                            type="button"
                            onClick={() => setCategoryFilter(exam.category)}
                            className="hover:text-[#7050D8] cursor-pointer"
                          >
                            {exam.category}
                          </button>
                          <span aria-hidden="true">·</span>
                          <span>{(exam.qualifications || []).slice(0, 3).join(', ')}</span>
                        </div>
                      </div>

                      {/* Revised schedule callout */}
                      {exam.scheduleRevised && (
                        <div className="rounded-xl bg-[#FEF3C7] border border-[#FDE68A] p-3 text-xs text-[#92400E] space-y-1">
                          <p className="font-bold flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            Schedule Revised
                          </p>
                          <p>{exam.revisionNote || 'An updated schedule has been verified from the official portal.'}</p>
                        </div>
                      )}

                      {/* Next milestone & live countdown */}
                      {showCountdown && (
                        <div className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/10 px-4 py-3 flex items-center justify-between gap-3">
                          <div>
                            <p className="text-[11px] font-semibold text-[#77718B]">{exam.nextImportantLabel}</p>
                            <p className="text-sm font-bold text-[#211B35] font-mono-num">{exam.nextImportantDate}</p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-display text-lg font-bold text-[#7050D8] font-mono-num">
                              {exam.daysUntilNext === 0 ? 'Today' : `${exam.daysUntilNext}d left`}
                            </p>
                            <p className="text-[10px] text-[#77718B]">
                              {exam.verificationStatus === 'tentative' ? 'Tentative' : 'Confirmed'}
                            </p>
                          </div>
                        </div>
                      )}

                      {/* Structured Milestone Rows (tabular alignment) */}
                      <dl className="divide-y divide-[#7050D8]/8 text-xs">
                        {exam.officialNotificationDate && (
                          <div className="py-2 flex justify-between gap-4">
                            <dt className="text-[#77718B] shrink-0">Notification</dt>
                            <dd className="font-medium text-[#211B35] text-right font-mono-num">
                              {exam.officialNotificationDate}
                            </dd>
                          </div>
                        )}
                        <div className="py-2 flex justify-between gap-4">
                          <dt className="text-[#77718B] shrink-0">Application</dt>
                          <dd className="font-medium text-[#211B35] text-right">
                            {exam.applicationWindowText}
                          </dd>
                        </div>
                        {exam.lateApplicationWindowText && (
                          <div className="py-2 flex justify-between gap-4">
                            <dt className="text-[#77718B] shrink-0">Late Fee Window</dt>
                            <dd className="font-medium text-[#211B35] text-right">
                              {exam.lateApplicationWindowText}
                            </dd>
                          </div>
                        )}
                        {exam.correctionWindowText && (
                          <div className="py-2 flex justify-between gap-4">
                            <dt className="text-[#77718B] shrink-0">Correction Window</dt>
                            <dd className="font-medium text-[#211B35] text-right">
                              {exam.correctionWindowText}
                            </dd>
                          </div>
                        )}
                        <div className="py-2 flex justify-between gap-4">
                          <dt className="text-[#77718B] shrink-0">Examination</dt>
                          <dd className="font-semibold text-[#211B35] text-right">
                            {exam.examDatesText}
                          </dd>
                        </div>
                        <div className="py-2 flex justify-between gap-4">
                          <dt className="text-[#77718B] shrink-0">Admit Card</dt>
                          <dd className={`text-right ${exam.admitCardDate ? 'font-medium text-[#211B35]' : 'text-[#77718B]'}`}>
                            {exam.admitCardDate || 'Not yet announced by the conducting authority.'}
                          </dd>
                        </div>
                        <div className="py-2 flex justify-between gap-4">
                          <dt className="text-[#77718B] shrink-0">Result</dt>
                          <dd className={`text-right ${exam.resultDate ? 'font-semibold text-[#15803D]' : 'text-[#77718B]'}`}>
                            {exam.resultDate || 'Not yet announced by the conducting authority.'}
                          </dd>
                        </div>
                      </dl>

                      {exam.instructions && (
                        <p className="text-xs text-[#77718B] leading-relaxed">{exam.instructions}</p>
                      )}
                    </div>

                    <div className="space-y-3 pt-2 border-t border-[#7050D8]/10">
                      <p className="text-[11px] text-[#77718B] font-mono-num">
                        Verified: {formatIstTimestamp(exam.lastVerifiedAt)}
                        {' · '}
                        Checked: {formatIstTimestamp(exam.lastCheckedAt)}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={exam.officialNotificationUrl || exam.officialCalendarUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs font-semibold text-[#211B35] hover:bg-[#F3EEFF] whitespace-nowrap"
                        >
                          Official Notification
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                        {hasVerifiedApply && (
                          <a
                            href={exam.officialApplicationUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F3EEFF] text-xs font-semibold text-[#7050D8] hover:bg-[#E7DEFF] whitespace-nowrap"
                          >
                            Apply Online
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => void toggleFollowExam(exam)}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap border ${
                            isFollowed
                              ? 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]'
                              : 'bg-white border-[#7050D8]/15 text-[#211B35] hover:bg-[#FAF9FD]'
                          }`}
                        >
                          {isFollowed ? <CalendarCheck2 className="w-3.5 h-3.5" /> : <CalendarPlus className="w-3.5 h-3.5" />}
                          {isFollowed ? 'In My Calendar' : 'Add to Calendar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePrepareNow(exam)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          Prepare Now
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
              {filteredExams.length === 0 && (
                <div className="lg:col-span-2 rounded-3xl bg-white border border-[#7050D8]/12 p-10 text-center">
                  <Calendar className="w-8 h-8 text-[#7050D8] mx-auto mb-3" />
                  <p className="text-sm font-bold text-[#211B35]">No examinations match your active filters.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setAuthorityFilter('all');
                      setCategoryFilter('all');
                      setStatusFilter('all');
                      setQualFilter('all');
                    }}
                    className="mt-3 text-xs font-semibold text-[#7050D8] hover:underline cursor-pointer"
                  >
                    Reset all filters
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PERSONAL EXAM CALENDAR */}
      {activeTab === 'my_calendar' && (
        <div className="space-y-6">
          <div className="rounded-2xl bg-[#F3EEFF]/60 border border-[#D9C8FF] p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <p className="text-[#211B35]">
              {user
                ? 'Signed in — your saved examinations synchronize automatically between GovCareer web and the Android app.'
                : 'Sign in with Google to synchronize your personal exam calendar across web and Android devices.'}
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('calendar')}
              className="font-semibold text-[#7050D8] hover:underline cursor-pointer"
            >
              Browse all 2027 exams
            </button>
          </div>

          {followedExams.length === 0 ? (
            <div className="rounded-3xl bg-white border border-[#7050D8]/12 p-10 text-center space-y-3">
              <CalendarPlus className="w-8 h-8 text-[#7050D8] mx-auto" />
              <h2 className="font-display text-lg font-bold text-[#211B35]">Your personal exam calendar is empty</h2>
              <p className="text-xs text-[#77718B] max-w-md mx-auto">
                Click &ldquo;Add to Calendar&rdquo; on any exam card to track deadlines, countdowns, admit cards, results, and schedule revisions in one place.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('calendar')}
                className="px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer"
              >
                Explore Live Exam Calendar
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#7050D8]/10 rounded-3xl bg-white border border-[#7050D8]/12 overflow-hidden">
              {followedExams.map((exam) => (
                <div key={exam.id} className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#7050D8]">
                      {exam.scheduleStatus} · {exam.conductingAuthority}
                      {exam.scheduleRevised ? ' · Schedule Revised' : ''}
                    </p>
                    <h3 className="text-base font-bold text-[#211B35]">{exam.name}</h3>
                    <p className="text-xs text-[#77718B]">
                      Exam: <span className="text-[#211B35] font-medium">{exam.examDatesText}</span>
                      {' · '}
                      Result: <span className="text-[#211B35] font-medium">{exam.resultDate || 'Not yet announced'}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {exam.daysUntilNext !== null && exam.daysUntilNext !== undefined && exam.daysUntilNext >= 0 && (
                      <span className="text-xs font-bold text-[#7050D8] font-mono-num mr-2">
                        {exam.daysUntilNext === 0 ? 'Today' : `${exam.daysUntilNext} days left`}
                      </span>
                    )}
                    {(exam.examStartDate || exam.applicationEndDate) && (
                      <button
                        type="button"
                        onClick={() => downloadIcsFile(exam)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-xs font-semibold text-[#211B35] cursor-pointer hover:bg-[#F3EEFF]"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Export .ics
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handlePrepareNow(exam)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer"
                    >
                      Prepare Now
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleFollowExam(exam)}
                      className="px-3 py-2 rounded-xl text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: AI STUDY COACH */}
      {activeTab === 'coach' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <form onSubmit={handleAskCoach} className="lg:col-span-5 glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center gap-2 text-[#7050D8]">
              <Sparkles className="w-4 h-4" />
              <h2 className="font-display text-lg font-bold text-[#211B35]">AI Study Coach</h2>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Guidance Mode</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as typeof mode)}
                className="w-full h-11 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35]"
              >
                <option value="study_plan">Personalised Study Plan &amp; Daily Targets</option>
                <option value="explain">Topic Concept Explanation</option>
                <option value="revision">Revision Reminder Strategy</option>
                <option value="interview">Interview Preparation</option>
                <option value="guidance">Career Path Guidance</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Target Examination</label>
              <select
                value={liveExams.some((e) => e.shortName === examTarget) ? examTarget : 'custom'}
                onChange={(e) => {
                  if (e.target.value !== 'custom') setExamTarget(e.target.value);
                }}
                className="w-full h-11 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35] mb-2"
              >
                {liveExams.map((e) => (
                  <option key={e.id} value={e.shortName}>
                    {e.shortName} ({e.scheduleStatus})
                  </option>
                ))}
                <option value="custom">Other Competitive Exam</option>
              </select>
              <input
                type="text"
                value={examTarget}
                onChange={(e) => setExamTarget(e.target.value)}
                placeholder="e.g. GATE 2027, UPSC CSE 2027"
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Your Question or Study Goal</label>
              <textarea
                rows={4}
                required
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g. Build a 5-week daily study plan for GATE 2027 studying 3 hours daily with mock tests and weak-topic revision…"
                className="w-full p-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35] resize-none"
              />
            </div>

            <button
              type="submit"
              disabled={coachLoading}
              className="w-full h-11 rounded-xl cta-violet text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {coachLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              {coachLoading ? 'Preparing guidance…' : 'Generate Study Plan'}
            </button>
          </form>

          <div className="lg:col-span-7 elevated-card rounded-3xl p-6 sm:p-8 min-h-[340px]">
            <h3 className="font-display text-lg font-bold text-[#211B35] mb-3">Coach Response</h3>
            {coachError && (
              <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-4 text-xs text-[#B91C1C]">
                {coachError}
              </div>
            )}
            {coachReply ? (
              <div className="space-y-4">
                <div className="whitespace-pre-wrap text-sm text-[#211B35] leading-relaxed">
                  {coachReply}
                </div>
                {coachDisclaimer && (
                  <p className="pt-4 border-t border-[#7050D8]/12 text-[11px] text-[#77718B]">
                    {coachDisclaimer}
                  </p>
                )}
              </div>
            ) : !coachLoading && !coachError ? (
              <p className="text-sm text-[#77718B] leading-relaxed">
                Select any 2027 exam from the Live Calendar (or pick one on the left) to generate daily study targets, revision schedules, syllabus walkthroughs, and interview prep checklists.
              </p>
            ) : null}
          </div>
        </div>
      )}

      {/* TAB 4: PRACTICE QUIZ & WEAK-TOPIC ANALYTICS */}
      {activeTab === 'quiz' && (
        <div className="space-y-6">
          {/* Performance analytics */}
          {subjectAnalytics.length > 0 && (
            <div className="rounded-3xl bg-white border border-[#7050D8]/12 p-6 space-y-4">
              <div className="flex items-center gap-2 text-[#7050D8]">
                <BarChart3 className="w-4 h-4" />
                <h2 className="font-display text-base font-bold text-[#211B35]">
                  Performance Analytics &amp; Weak-Topic Identification
                </h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                {subjectAnalytics.map((s) => (
                  <div key={s.subject} className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/10 p-3.5 space-y-1">
                    <p className="font-bold text-[#211B35]">{s.subject}</p>
                    <p className={`font-mono-num font-bold ${s.accuracy < 60 ? 'text-[#B91C1C]' : s.accuracy < 80 ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                      {s.accuracy}% accuracy ({s.correctQ}/{s.totalQ})
                    </p>
                    <p className="text-[11px] text-[#77718B]">
                      {s.accuracy < 60 ? 'Focus area — schedule revision' : s.accuracy < 80 ? 'Moderate — practice more MCQs' : 'Strong area'} · {s.attempts} session(s)
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="text-xs text-[#77718B]">
            Practice questions generated below are original AI practice MCQs for revision and mock drills — they are never presented as official previous-year question papers. Use official authority portals linked in the Live Exam Calendar for authorised previous-year papers.
          </p>

          <div className="glass-panel rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div className="lg:col-span-2">
              <label className="block text-xs font-semibold text-[#211B35] mb-1">Subject</label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs font-medium text-[#211B35]"
              >
                {SUBJECTS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1">Difficulty</label>
              <select
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as typeof difficulty)}
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs font-medium text-[#211B35]"
              >
                <option value="foundation">Foundation</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1">Questions</label>
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs font-medium text-[#211B35]"
              >
                <option value={3}>3 MCQs</option>
                <option value={5}>5 MCQs</option>
                <option value={8}>8 MCQs</option>
              </select>
            </div>
            <button
              type="button"
              onClick={handleGenerateQuiz}
              disabled={quizLoading}
              className="h-10 rounded-xl cta-violet text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {quizLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {quizLoading ? 'Generating…' : 'Generate Quiz'}
            </button>
          </div>

          {quizError && (
            <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-4 text-xs text-[#B91C1C]">
              {quizError}
            </div>
          )}

          {questions.length > 0 && (
            <div className="space-y-4">
              {quizDisclaimer && (
                <p className="text-xs text-[#7050D8] font-medium">{quizDisclaimer}</p>
              )}
              {questions.map((q, qi) => (
                <div key={qi} className="elevated-card rounded-2xl p-6 space-y-3">
                  <p className="text-sm font-bold text-[#211B35]">
                    {qi + 1}. {q.question}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {q.options.map((opt, oi) => {
                      const picked = answers[qi] === oi;
                      const isCorrect = submitted && oi === q.correctIndex;
                      const isWrongPick = submitted && picked && oi !== q.correctIndex;
                      return (
                        <button
                          key={oi}
                          type="button"
                          disabled={submitted}
                          onClick={() => setAnswers((prev) => ({ ...prev, [qi]: oi }))}
                          className={`text-left px-4 py-3 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                            isCorrect
                              ? 'bg-[#F0FDF4] border-[#86EFAC] text-[#15803D]'
                              : isWrongPick
                              ? 'bg-[#FEF2F2] border-[#FCA5A5] text-[#B91C1C]'
                              : picked
                              ? 'bg-[#F3EEFF] border-[#7050D8] text-[#211B35]'
                              : 'bg-white border-[#7050D8]/12 text-[#211B35] hover:bg-[#FAF9FD]'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  {submitted && (
                    <div className="pt-2 text-xs flex items-start gap-2 text-[#77718B]">
                      {answers[qi] === q.correctIndex ? (
                        <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
                      )}
                      <span>{q.explanation}</span>
                    </div>
                  )}
                </div>
              ))}
              {!submitted ? (
                <button
                  type="button"
                  onClick={handleSubmitQuiz}
                  className="px-6 py-3 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
                >
                  Submit &amp; Check Answers
                </button>
              ) : (
                <div className="rounded-2xl bg-[#F3EEFF] border border-[#D9C8FF] p-5 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm font-bold text-[#211B35] font-mono-num">
                    Score: {correctCount} / {questions.length} ({Math.round((correctCount / questions.length) * 100)}%)
                  </p>
                  <button
                    type="button"
                    onClick={handleGenerateQuiz}
                    className="px-4 py-2 rounded-xl bg-white text-[#7050D8] text-xs font-semibold cursor-pointer"
                  >
                    New Practice Set
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: SYLLABUS MAP */}
      {activeTab === 'syllabus' && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2">
            {liveExams.map((exam) => (
              <button
                key={exam.id}
                type="button"
                onClick={() => setSelectedSyllabusExamId(exam.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer border whitespace-nowrap ${
                  selectedSyllabusExamId === exam.id
                    ? 'bg-[#7050D8] text-white border-[#7050D8]'
                    : 'bg-white text-[#211B35] border-[#7050D8]/15 hover:bg-[#FAF9FD]'
                }`}
              >
                {exam.shortName}
              </button>
            ))}
          </div>

          {(() => {
            const selected = liveExams.find((e) => e.id === selectedSyllabusExamId);
            if (!selected) return null;
            return (
              <div className="rounded-3xl bg-white border border-[#7050D8]/12 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[#7050D8]">{selected.conductingAuthority}</p>
                    <h2 className="font-display text-xl font-bold text-[#211B35]">{selected.name} — Syllabus Topics</h2>
                  </div>
                  <a
                    href={selected.officialNotificationUrl || selected.officialCalendarUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#7050D8] hover:underline"
                  >
                    Official Syllabus &amp; Notice Portal
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {(selected.syllabusTopics || []).map((topic) => (
                    <div key={topic} className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/10 p-4 space-y-2">
                      <BookOpen className="w-4 h-4 text-[#7050D8]" />
                      <p className="text-sm font-bold text-[#211B35]">{topic}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setExamTarget(selected.shortName);
                          setMode('explain');
                          setPrompt(`Provide a concise revision breakdown and key formulas/concepts for "${topic}" in ${selected.name}.`);
                          setActiveTab('coach');
                        }}
                        className="text-xs font-semibold text-[#7050D8] hover:underline cursor-pointer"
                      >
                        Study this topic →
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[
              { title: 'Quantitative Aptitude', topics: 'Number Systems, Percentage, Ratio & Proportion, Time & Work, SI/CI, Geometry, Data Interpretation' },
              { title: 'General Intelligence & Reasoning', topics: 'Analogy, Syllogism, Coding-Decoding, Blood Relations, Puzzles, Seating Arrangement, Non-Verbal Series' },
              { title: 'Indian Polity & Governance', topics: 'Constitution, Fundamental Rights, Parliament, Judiciary, Constitutional Bodies, Panchayati Raj' },
              { title: 'Banking & Economic Awareness', topics: 'RBI Monetary Policy, Fiscal Policy, Banking Terms, Inflation, Financial Markets, Union Budget' },
              { title: 'General Science & Technology', topics: 'Physics Fundamentals, Chemistry in Everyday Life, Human Biology, Space & Defence Tech' },
              { title: 'Computer & Digital Knowledge', topics: 'Operating Systems, Networking Basics, DBMS, Cybersecurity, Office Productivity, Internet Protocols' },
            ].map((sec) => (
              <div key={sec.title} className="elevated-card rounded-2xl p-6">
                <BookOpen className="w-5 h-5 text-[#7050D8] mb-3" />
                <h3 className="text-base font-bold text-[#211B35]">{sec.title}</h3>
                <p className="mt-2 text-xs text-[#77718B] leading-relaxed">{sec.topics}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
