import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Bell,
  BellRing,
  Bookmark,
  CheckCheck,
  CheckCircle2,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  EDUCATION_STREAMS,
  INDIAN_STATES_AND_UTS,
  QUALIFICATIONS,
} from '../data/indianCatalog';
import { evaluateEligibility } from '../lib/eligibility';
import {
  createApplication,
  deleteApplication,
  fetchAlertProfiles,
  fetchApplications,
  fetchNotificationPrefs,
  fetchNotifications,
  fetchPrepAttempts,
  markAllNotificationsRead,
  markNotificationRead,
  removeSavedJob,
  syncMatchedNotifications,
  updateApplication,
} from '../services/firestoreService';
import type {
  ApplicationItem,
  ApplicationStatus,
  AppView,
  JobAlertProfile,
  NotificationItem,
  PrepAttempt,
  Recruitment,
  ReservationCategory,
  SavedJob,
} from '../types/govcareer';

interface CandidateWorkspacePageProps {
  initialTab: 'dashboard' | 'saved' | 'tracker' | 'profile';
  recruitments: Recruitment[];
  savedJobs: SavedJob[];
  onRefreshSaved: () => Promise<void>;
  onOpenRecruitment: (rec: Recruitment) => void;
  onNavigate: (view: AppView) => void;
}

const APP_STATUS_OPTIONS: { value: ApplicationStatus; label: string }[] = [
  { value: 'interested', label: 'Interested' },
  { value: 'planning', label: 'Planning to apply' },
  { value: 'applied', label: 'Applied (self-confirmed)' },
  { value: 'correction', label: 'Correction required' },
  { value: 'admit_card', label: 'Admit card available' },
  { value: 'exam_done', label: 'Examination completed' },
  { value: 'result_awaited', label: 'Result awaited' },
  { value: 'shortlisted', label: 'Shortlisted' },
  { value: 'selected', label: 'Selected' },
  { value: 'not_selected', label: 'Not selected' },
];

export const CandidateWorkspacePage: React.FC<CandidateWorkspacePageProps> = ({
  initialTab,
  recruitments,
  savedJobs,
  onRefreshSaved,
  onOpenRecruitment,
  onNavigate,
}) => {
  const {
    user,
    profile,
    updateProfile,
    signOut,
    signingOut,
    signOutError,
    resendVerificationEmail,
    refreshProfile,
  } = useAuth();
  const [tab, setTab] = useState<'dashboard' | 'saved' | 'tracker' | 'notifications' | 'analytics' | 'profile'>(initialTab);
  const [apps, setApps] = useState<ApplicationItem[]>([]);
  const [attempts, setAttempts] = useState<PrepAttempt[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [alertProfiles, setAlertProfiles] = useState<JobAlertProfile[]>([]);
  const [notifFilter, setNotifFilter] = useState<'all' | 'unread' | 'missed'>('all');
  const [syncingInbox, setSyncingInbox] = useState(false);
  const [loading, setLoading] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState('');

  // Add manual tracker form
  const [newTitle, setNewTitle] = useState('');
  const [newOrg, setNewOrg] = useState('');
  const [newDeadline, setNewDeadline] = useState('');
  const [newNotes, setNewNotes] = useState('');

  // Profile form state
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [dob, setDob] = useState(profile?.dob || '');
  const [state, setState] = useState(profile?.state || 'All India');
  const [category, setCategory] = useState<ReservationCategory>(profile?.category || '');
  const [highestQualification, setHighestQualification] = useState(profile?.highestQualification || '');
  const [stream, setStream] = useState(profile?.stream || 'Any Stream');
  const [marksPercent, setMarksPercent] = useState(
    typeof profile?.marksPercent === 'number' ? String(profile.marksPercent) : ''
  );
  const [experienceYears, setExperienceYears] = useState(
    typeof profile?.experienceYears === 'number' ? String(profile.experienceYears) : '0'
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!user) return;
    setLoading(true);
    Promise.all([
      fetchApplications(user.uid),
      fetchPrepAttempts(user.uid),
      fetchNotifications(user.uid).catch(() => [] as NotificationItem[]),
      fetchAlertProfiles(user.uid).catch(() => [] as JobAlertProfile[]),
      fetchNotificationPrefs(user.uid),
    ])
      .then(async ([a, p, n, profs, prefs]) => {
        setApps(a);
        setAttempts(p);
        setNotifications(n);
        setAlertProfiles(profs);
        if (recruitments.length > 0 && profs.some((pr) => pr.enabled) && prefs.masterEnabled) {
          try {
            const res = await syncMatchedNotifications({
              userId: user.uid,
              recruitments,
              profiles: profs,
              applications: a,
              prefs,
              existingNotifications: n,
            });
            if (res.created > 0) {
              setNotifications(await fetchNotifications(user.uid));
            }
          } catch {
            // Non-blocking sync failure (e.g. unverified email)
          }
        }
      })
      .finally(() => setLoading(false));
  }, [user, recruitments]);

  useEffect(() => {
    if (!profile) return;
    setDisplayName(profile.displayName || '');
    setDob(profile.dob || '');
    setState(profile.state || 'All India');
    setCategory(profile.category || '');
    setHighestQualification(profile.highestQualification || '');
    setStream(profile.stream || 'Any Stream');
    setMarksPercent(typeof profile.marksPercent === 'number' ? String(profile.marksPercent) : '');
    setExperienceYears(typeof profile.experienceYears === 'number' ? String(profile.experienceYears) : '0');
  }, [profile]);

  if (!user) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <div className="elevated-card rounded-3xl p-10">
          <h1 className="font-display text-2xl font-bold text-[#211B35]">Sign in to open your workspace</h1>
          <p className="mt-2 text-sm text-[#77718B]">
            Save opportunities, track application stages, store your eligibility profile, and view your practice history across devices.
          </p>
          <button
            onClick={() => onNavigate('auth')}
            className="mt-6 px-6 py-3 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
          >
            Continue with Google
          </button>
        </div>
      </div>
    );
  }

  const eligibleMatches = profile?.highestQualification
    ? recruitments.filter((r) => evaluateEligibility(profile, r).status === 'eligible')
    : [];

  const handleAddTracker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newOrg.trim()) return;
    await createApplication(user.uid, {
      title: newTitle,
      orgName: newOrg,
      status: 'interested',
      deadline: newDeadline,
      notes: newNotes,
    });
    setNewTitle('');
    setNewOrg('');
    setNewDeadline('');
    setNewNotes('');
    setApps(await fetchApplications(user.uid));
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMsg('');
    try {
      await updateProfile({
        displayName: displayName.trim() || profile?.displayName || 'Candidate',
        dob,
        state,
        category,
        highestQualification,
        stream,
        marksPercent: marksPercent === '' ? undefined : Number(marksPercent),
        experienceYears: Number(experienceYears) || 0,
      });
      setProfileMsg('Profile updated securely.');
    } catch {
      setProfileMsg('Could not save profile changes.');
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <p className="text-xs font-semibold text-[#7050D8]">Candidate Workspace</p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#211B35]">
            Welcome, {profile?.displayName?.split(' ')[0] || 'Candidate'}
          </h1>
          <p className="text-xs text-[#77718B] mt-1">{profile?.email}</p>
        </div>
        <button
          type="button"
          disabled={signingOut}
          onClick={async () => {
            const ok = await signOut();
            if (ok) {
              setApps([]);
              setAttempts([]);
              onNavigate('auth');
            }
          }}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-[#D9C8FF] text-xs font-semibold text-[#77718B] hover:text-[#B91C1C] hover:border-[#FECACA] hover:bg-[#FEF2F2] self-start cursor-pointer disabled:opacity-60"
        >
          <LogOut className="w-4 h-4" />
          {signingOut ? 'Signing Out…' : 'Sign Out'}
        </button>
      </div>

      {signOutError && (
        <div className="mb-6 rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-3 text-xs font-semibold text-[#B91C1C]">
          {signOutError}
        </div>
      )}

      {!user.emailVerified && (
        <div className="mb-6 rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#92400E]">
          <span>
            Your email address is not yet verified. Verify your email to enable full cloud-sync and protected workspace features.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={async () => {
                try {
                  await resendVerificationEmail();
                  setVerifyNotice('Verification email sent. Check your inbox.');
                } catch {
                  setVerifyNotice('Could not send verification email right now.');
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-white border border-[#FCD34D] font-semibold cursor-pointer"
            >
              Resend Email
            </button>
            <button
              type="button"
              onClick={async () => {
                await refreshProfile();
                setVerifyNotice('Checked latest verification status.');
              }}
              className="px-3 py-1.5 rounded-lg bg-[#92400E] text-white font-semibold cursor-pointer"
            >
              I Verified
            </button>
          </div>
        </div>
      )}
      {verifyNotice && (
        <div className="mb-6 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] px-4 py-2.5 text-xs font-semibold text-[#15803D]">
          {verifyNotice}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#F3EEFF] w-fit mb-8">
        {[
          { id: 'dashboard' as const, label: 'Overview', icon: LayoutDashboard },
          { id: 'saved' as const, label: `Saved (${savedJobs.length})`, icon: Bookmark },
          { id: 'tracker' as const, label: `Tracker (${apps.length})`, icon: ClipboardList },
          {
            id: 'notifications' as const,
            label: `Inbox (${notifications.filter((n) => !n.isRead).length})`,
            icon: Bell,
          },
          { id: 'analytics' as const, label: 'Analytics', icon: BarChart3 },
          { id: 'profile' as const, label: 'Profile', icon: User },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                tab === t.id ? 'bg-white text-[#7050D8] shadow-sm' : 'text-[#77718B] hover:text-[#211B35]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => onNavigate('alerts')}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-[#7050D8] hover:bg-white/70 cursor-pointer"
        >
          <BellRing className="w-3.5 h-3.5" />
          My Job Alerts ({alertProfiles.filter((p) => p.enabled).length})
        </button>
      </div>

      {tab === 'dashboard' && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="elevated-card rounded-2xl p-5">
              <p className="text-xs text-[#77718B]">Saved Opportunities</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">{savedJobs.length}</p>
            </div>
            <div className="elevated-card rounded-2xl p-5">
              <p className="text-xs text-[#77718B]">Tracked Applications</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#7050D8] font-mono-num">{apps.length}</p>
            </div>
            <div className="elevated-card rounded-2xl p-5">
              <p className="text-xs text-[#77718B]">Eligible Matches</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#15803D] font-mono-num">{eligibleMatches.length}</p>
            </div>
            <div className="elevated-card rounded-2xl p-5">
              <p className="text-xs text-[#77718B]">Practice Quizzes</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">{attempts.length}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="elevated-card rounded-3xl p-6">
              <h2 className="font-display text-lg font-bold text-[#211B35] mb-3">Profile Readiness</h2>
              <p className="text-sm text-[#77718B]">
                {profile?.highestQualification
                  ? `Configured as ${profile.highestQualification}${profile.state ? ` · ${profile.state}` : ''}${profile.category ? ` · ${profile.category}` : ''}.`
                  : 'Complete your qualification, date of birth, and state to unlock automatic eligibility matching across every verified notice.'}
              </p>
              <button
                onClick={() => setTab('profile')}
                className="mt-4 px-4 py-2 rounded-xl bg-[#F3EEFF] text-[#7050D8] text-xs font-semibold hover:bg-[#E7DEFF] cursor-pointer"
              >
                Update Profile
              </button>
            </div>

            <div className="elevated-card rounded-3xl p-6">
              <h2 className="font-display text-lg font-bold text-[#211B35] mb-3">Recent Practice Scores</h2>
              {attempts.length > 0 ? (
                <ul className="divide-y divide-[#7050D8]/10">
                  {attempts.slice(0, 4).map((at) => (
                    <li key={at.id} className="py-2 flex items-center justify-between text-xs">
                      <span className="font-medium text-[#211B35]">{at.subject}</span>
                      <span className="font-mono-num font-semibold text-[#7050D8]">
                        {at.correctAnswers}/{at.totalQuestions} ({at.scorePercent}%)
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-[#77718B]">
                  No quiz attempts recorded yet. Try the Exam Preparation Studio to practice.
                </p>
              )}
              <button
                onClick={() => onNavigate('prep')}
                className="mt-4 px-4 py-2 rounded-xl bg-[#F3EEFF] text-[#7050D8] text-xs font-semibold hover:bg-[#E7DEFF] cursor-pointer"
              >
                Open Prep Studio
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'saved' && (
        <div>
          {savedJobs.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {savedJobs.map((sj) => {
                const match = recruitments.find((r) => r.id === sj.recId);
                return (
                  <div key={sj.recId} className="elevated-card rounded-2xl p-5 flex flex-col justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-[#7050D8]">{sj.orgName}</p>
                      <h3 className="mt-1 text-base font-bold text-[#211B35]">{sj.title}</h3>
                      <p className="mt-1 text-xs text-[#77718B]">
                        {sj.category || 'Recruitment'} · Deadline: {sj.deadline || 'See notice'}
                      </p>
                    </div>
                    <div className="pt-3 border-t border-[#7050D8]/10 flex items-center justify-between gap-2">
                      {match ? (
                        <button
                          onClick={() => onOpenRecruitment(match)}
                          className="text-xs font-semibold text-[#7050D8] hover:underline cursor-pointer"
                        >
                          Open Details
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#77718B]">Archived / unavailable</span>
                      )}
                      <button
                        onClick={async () => {
                          await removeSavedJob(user.uid, sj.recId);
                          await onRefreshSaved();
                        }}
                        aria-label="Remove saved job"
                        className="p-2 rounded-lg text-[#77718B] hover:text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="elevated-card rounded-3xl p-10 text-center">
              <Bookmark className="w-8 h-8 text-[#B69AFF] mx-auto mb-3" />
              <h3 className="text-base font-bold text-[#211B35]">No saved opportunities yet</h3>
              <p className="mt-1 text-sm text-[#77718B]">Bookmark any verified recruitment to track deadlines here.</p>
              <button
                onClick={() => onNavigate('explore')}
                className="mt-5 px-5 py-2.5 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
              >
                Explore Opportunities
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'tracker' && (
        <div className="space-y-6">
          <form onSubmit={handleAddTracker} className="glass-panel rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Exam / Post name"
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            />
            <input
              type="text"
              required
              value={newOrg}
              onChange={(e) => setNewOrg(e.target.value)}
              placeholder="Organisation (e.g. SSC)"
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            />
            <input
              type="date"
              value={newDeadline}
              onChange={(e) => setNewDeadline(e.target.value)}
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            />
            <input
              type="text"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Optional reminder note"
              className="h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-xs text-[#211B35]"
            />
            <button
              type="submit"
              className="h-10 inline-flex items-center justify-center gap-1.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add Entry
            </button>
          </form>

          {loading ? (
            <div className="h-28 rounded-2xl bg-white animate-pulse" />
          ) : apps.length > 0 ? (
            <div className="elevated-card rounded-3xl overflow-hidden divide-y divide-[#7050D8]/10">
              {apps.map((app) => (
                <div key={app.id} className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold text-[#7050D8]">{app.orgName}</p>
                    <h3 className="text-base font-bold text-[#211B35]">{app.title}</h3>
                    <p className="text-xs text-[#77718B] mt-0.5">
                      {app.deadline ? `Deadline: ${app.deadline}` : 'No deadline recorded'}
                      {app.notes ? ` · ${app.notes}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <select
                      aria-label={`Status for ${app.title}`}
                      value={app.status}
                      onChange={async (e) => {
                        const status = e.target.value as ApplicationStatus;
                        await updateApplication(user.uid, app.id, { status });
                        setApps(await fetchApplications(user.uid));
                      }}
                      className="h-9 px-3 rounded-xl bg-[#F3EEFF] border border-[#D9C8FF] text-xs font-semibold text-[#211B35]"
                    >
                      {APP_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                    <button
                      onClick={async () => {
                        await deleteApplication(user.uid, app.id);
                        setApps(await fetchApplications(user.uid));
                      }}
                      aria-label="Delete application entry"
                      className="p-2 rounded-lg text-[#77718B] hover:text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="elevated-card rounded-3xl p-10 text-center">
              <ClipboardList className="w-8 h-8 text-[#B69AFF] mx-auto mb-3" />
              <h3 className="text-base font-bold text-[#211B35]">Your application tracker is empty</h3>
              <p className="mt-1 text-sm text-[#77718B]">
                Add entries manually above or click “Track Application” inside any verified recruitment. Statuses are always user-confirmed.
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'notifications' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#F3EEFF]">
              {[
                { id: 'all' as const, label: `All (${notifications.length})` },
                { id: 'unread' as const, label: `Unread (${notifications.filter((n) => !n.isRead).length})` },
                { id: 'missed' as const, label: `Missed Opportunities (${notifications.filter((n) => n.missed).length})` },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setNotifFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                    notifFilter === f.id ? 'bg-white text-[#7050D8] shadow-sm' : 'text-[#77718B]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                disabled={syncingInbox}
                onClick={async () => {
                  setSyncingInbox(true);
                  try {
                    const prefs = await fetchNotificationPrefs(user.uid);
                    await syncMatchedNotifications({
                      userId: user.uid,
                      recruitments,
                      profiles: alertProfiles,
                      applications: apps,
                      prefs,
                      existingNotifications: notifications,
                    });
                    setNotifications(await fetchNotifications(user.uid));
                  } finally {
                    setSyncingInbox(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#D9C8FF] text-xs font-semibold text-[#211B35] cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#7050D8] ${syncingInbox ? 'animate-spin' : ''}`} />
                Refresh Matches
              </button>
              {notifications.some((n) => !n.isRead) && (
                <button
                  onClick={async () => {
                    const unreadIds = notifications.filter((n) => !n.isRead).map((n) => n.id);
                    await markAllNotificationsRead(user.uid, unreadIds);
                    setNotifications(await fetchNotifications(user.uid));
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F3EEFF] text-xs font-semibold text-[#7050D8] cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  Mark All Read
                </button>
              )}
            </div>
          </div>

          {(() => {
            const visible = notifications.filter((n) => {
              if (notifFilter === 'unread') return !n.isRead;
              if (notifFilter === 'missed') return Boolean(n.missed);
              return true;
            });
            if (visible.length === 0) {
              return (
                <div className="elevated-card rounded-3xl p-10 text-center">
                  <Bell className="w-8 h-8 text-[#B69AFF] mx-auto mb-3" />
                  <h3 className="text-base font-bold text-[#211B35]">No notifications in this view</h3>
                  <p className="mt-1 text-sm text-[#77718B]">
                    Configure My Job Alerts to receive instant deduplicated alerts and missed-opportunity recovery digests here.
                  </p>
                  <button
                    onClick={() => onNavigate('alerts')}
                    className="mt-4 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer"
                  >
                    Open My Job Alerts
                  </button>
                </div>
              );
            }
            return (
              <div className="elevated-card rounded-3xl overflow-hidden divide-y divide-[#7050D8]/10">
                {visible.map((n) => {
                  const recMatch = n.linkRecId ? recruitments.find((r) => r.id === n.linkRecId) : undefined;
                  return (
                    <div
                      key={n.id}
                      className={`p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                        n.isRead ? 'bg-white' : 'bg-[#F8F5FF]'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                          {!n.isRead && <span className="w-2 h-2 rounded-full bg-[#7050D8]" />}
                          {n.missed && <span className="text-[#B45309]">Missed Opportunity</span>}
                          {n.orgName && <span className="text-[#7050D8]">{n.orgName}</span>}
                          {n.deadline && <span className="text-[#77718B]">· Deadline: {n.deadline}</span>}
                        </div>
                        <p className="text-sm font-bold text-[#211B35]">{n.title}</p>
                        <p className="text-xs text-[#77718B] leading-relaxed">{n.body}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {recMatch && (
                          <button
                            onClick={async () => {
                              if (!n.isRead) {
                                await markNotificationRead(user.uid, n.id);
                                setNotifications(await fetchNotifications(user.uid));
                              }
                              onOpenRecruitment(recMatch);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#F3EEFF] text-[#7050D8] text-xs font-semibold cursor-pointer"
                          >
                            View Job
                          </button>
                        )}
                        {!n.isRead && (
                          <button
                            onClick={async () => {
                              await markNotificationRead(user.uid, n.id);
                              setNotifications(await fetchNotifications(user.uid));
                            }}
                            className="px-3 py-1.5 rounded-lg bg-white border border-[#D9C8FF] text-[#77718B] text-xs font-semibold cursor-pointer"
                          >
                            Mark Read
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      )}

      {tab === 'analytics' && (() => {
        const appliedCount = apps.filter((a) =>
          ['applied', 'correction', 'admit_card', 'exam_done', 'result_awaited', 'shortlisted', 'selected'].includes(a.status)
        ).length;
        const avgScore =
          attempts.length > 0
            ? Math.round(attempts.reduce((sum, x) => sum + (x.scorePercent || 0), 0) / attempts.length)
            : null;
        const byStatus = APP_STATUS_OPTIONS.map((opt) => ({
          label: opt.label,
          count: apps.filter((a) => a.status === opt.value).length,
        })).filter((s) => s.count > 0);
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="elevated-card rounded-2xl p-5">
                <p className="text-xs text-[#77718B]">Confirmed Applications</p>
                <p className="mt-1 font-display text-2xl font-bold text-[#15803D] font-mono-num">{appliedCount}</p>
              </div>
              <div className="elevated-card rounded-2xl p-5">
                <p className="text-xs text-[#77718B]">Active Alert Profiles</p>
                <p className="mt-1 font-display text-2xl font-bold text-[#7050D8] font-mono-num">
                  {alertProfiles.filter((p) => p.enabled).length}
                </p>
              </div>
              <div className="elevated-card rounded-2xl p-5">
                <p className="text-xs text-[#77718B]">Unread Alerts</p>
                <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
                  {notifications.filter((n) => !n.isRead).length}
                </p>
              </div>
              <div className="elevated-card rounded-2xl p-5">
                <p className="text-xs text-[#77718B]">Avg Practice Score</p>
                <p className="mt-1 font-display text-2xl font-bold text-[#211B35] font-mono-num">
                  {avgScore !== null ? `${avgScore}%` : '—'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="elevated-card rounded-3xl p-6 space-y-3">
                <h2 className="font-display text-lg font-bold text-[#211B35]">Application Stage Breakdown</h2>
                {byStatus.length === 0 ? (
                  <p className="text-xs text-[#77718B]">No tracked applications recorded yet.</p>
                ) : (
                  <ul className="space-y-2.5">
                    {byStatus.map((row) => (
                      <li key={row.label} className="space-y-1">
                        <div className="flex justify-between text-xs font-semibold">
                          <span className="text-[#211B35]">{row.label}</span>
                          <span className="font-mono-num text-[#7050D8]">{row.count}</span>
                        </div>
                        <div className="h-2 rounded-full bg-[#F3EEFF] overflow-hidden">
                          <div
                            className="h-full bg-[#7050D8] rounded-full"
                            style={{ width: `${Math.max(8, Math.round((row.count / Math.max(1, apps.length)) * 100))}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="elevated-card rounded-3xl p-6 space-y-3">
                <h2 className="font-display text-lg font-bold text-[#211B35]">Your Real Activity Summary</h2>
                <p className="text-xs text-[#77718B] leading-relaxed">
                  All figures above are computed directly from your Firestore workspace records ({savedJobs.length} saved, {apps.length} tracked, {attempts.length} practice quizzes, {notifications.length} alert notifications).
                </p>
                <div className="pt-2 flex flex-wrap gap-2">
                  <button
                    onClick={() => onNavigate('alerts')}
                    className="px-4 py-2 rounded-xl bg-[#F3EEFF] text-[#7050D8] text-xs font-semibold cursor-pointer"
                  >
                    Manage Alerts
                  </button>
                  <button
                    onClick={() => onNavigate('prep')}
                    className="px-4 py-2 rounded-xl bg-white border border-[#D9C8FF] text-[#211B35] text-xs font-semibold cursor-pointer"
                  >
                    Practice More
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {tab === 'profile' && (
        <form onSubmit={handleSaveProfile} className="max-w-2xl elevated-card rounded-3xl p-6 sm:p-8 space-y-5">
          <h2 className="font-display text-xl font-bold text-[#211B35]">Personal & Eligibility Profile</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Full Name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Date of Birth</label>
              <input
                type="date"
                value={dob}
                onChange={(e) => setDob(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">State / UT</label>
              <select
                value={state}
                onChange={(e) => setState(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              >
                {INDIAN_STATES_AND_UTS.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Category (Voluntary)</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ReservationCategory)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              >
                <option value="">Prefer not to say</option>
                <option value="UR">UR / General</option>
                <option value="EWS">EWS</option>
                <option value="OBC">OBC</option>
                <option value="SC">SC</option>
                <option value="ST">ST</option>
                <option value="PwBD">PwBD</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Highest Qualification</label>
              <select
                value={highestQualification}
                onChange={(e) => setHighestQualification(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              >
                <option value="">Select qualification</option>
                {QUALIFICATIONS.map((q) => (
                  <option key={q.value} value={q.value}>{q.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Stream</label>
              <select
                value={stream}
                onChange={(e) => setStream(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              >
                {EDUCATION_STREAMS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Marks / Percentage</label>
              <input
                type="number"
                min={0}
                max={100}
                step="0.1"
                value={marksPercent}
                onChange={(e) => setMarksPercent(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1.5">Experience (Years)</label>
              <input
                type="number"
                min={0}
                max={40}
                value={experienceYears}
                onChange={(e) => setExperienceYears(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-[#FAF9FD] border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
            </div>
          </div>

          <div className="flex items-center gap-4">
            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              <Save className="w-4 h-4" />
              {savingProfile ? 'Saving…' : 'Save Profile'}
            </button>
            {profileMsg && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D]">
                <CheckCircle2 className="w-4 h-4" />
                {profileMsg}
              </span>
            )}
          </div>
        </form>
      )}
    </div>
  );
};
