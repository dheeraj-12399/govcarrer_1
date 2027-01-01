import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  Edit3,
  Loader2,
  MapPin,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { INDIAN_STATES_AND_UTS } from '../data/indianCatalog';
import {
  ALERT_QUALIFICATION_OPTIONS,
  ALERT_SECTOR_OPTIONS,
  CAREER_FIELDS,
  DEFAULT_NOTIFICATION_PREFS,
  NOTIFICATION_CATEGORIES,
  buildDeduplicatedMatches,
  matchRecruitmentToProfile,
} from '../lib/jobAlerts';
import {
  deleteAlertProfile,
  fetchAlertProfiles,
  fetchApplications,
  fetchNotificationPrefs,
  fetchNotifications,
  saveAlertProfile,
  saveNotificationPrefs,
  syncMatchedNotifications,
} from '../services/firestoreService';
import type {
  ApplicationItem,
  AppView,
  JobAlertProfile,
  NotificationCategoryKey,
  NotificationPreferences,
  Recruitment,
} from '../types/govcareer';

interface MyJobAlertsPageProps {
  recruitments: Recruitment[];
  onOpenRecruitment: (rec: Recruitment) => void;
  onNavigate: (view: AppView) => void;
  initialSuggestedRole?: string;
}

function emptyDraft(name = 'My Job Alert'): Omit<JobAlertProfile, 'userId' | 'createdAt' | 'updatedAt'> {
  return {
    id: '',
    name,
    enabled: true,
    careerFields: [],
    targetRoles: [],
    includeKeywords: [],
    excludeRoles: [],
    sectors: [],
    qualification: '',
    experienceMax: undefined,
    allIndia: true,
    preferredStates: [],
    preferredCities: [],
    remoteAllowed: false,
    createdVia: 'guided',
  };
}

function splitCsv(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

export const MyJobAlertsPage: React.FC<MyJobAlertsPageProps> = ({
  recruitments,
  onOpenRecruitment,
  onNavigate,
  initialSuggestedRole,
}) => {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<'profiles' | 'matches' | 'prefs'>('profiles');
  const [profiles, setProfiles] = useState<JobAlertProfile[]>([]);
  const [applications, setApplications] = useState<ApplicationItem[]>([]);
  const [prefs, setPrefs] = useState<NotificationPreferences>(() => DEFAULT_NOTIFICATION_PREFS(user?.uid || 'anon'));
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Builder / Editor modal state
  const [editing, setEditing] = useState(false);
  const [editingIsNew, setEditingIsNew] = useState(true);
  const [draft, setDraft] = useState(() => emptyDraft());
  const [rolesInput, setRolesInput] = useState('');
  const [keywordsInput, setKeywordsInput] = useState('');
  const [excludeInput, setExcludeInput] = useState('');
  const [citiesInput, setCitiesInput] = useState('');
  const [expMaxInput, setExpMaxInput] = useState('');
  const [saving, setSaving] = useState(false);

  // AI-assisted natural language setup
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiParsing, setAiParsing] = useState(false);
  const [aiSummary, setAiSummary] = useState<string | null>(null);

  // Notification prefs saving & push permission
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [syncingNotifs, setSyncingNotifs] = useState(false);
  const [browserPermission, setBrowserPermission] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  const loadAll = async () => {
    if (!user) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [profs, apps, savedPrefs] = await Promise.all([
        fetchAlertProfiles(user.uid),
        fetchApplications(user.uid),
        fetchNotificationPrefs(user.uid),
      ]);
      setProfiles(profs);
      setApplications(apps);
      setPrefs(savedPrefs);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Unable to load alert profiles right now.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [user]);

  useEffect(() => {
    if (initialSuggestedRole && user) {
      const d = emptyDraft(`${initialSuggestedRole} Alert`);
      d.targetRoles = [initialSuggestedRole];
      setDraft(d);
      setRolesInput(initialSuggestedRole);
      setKeywordsInput('');
      setExcludeInput('');
      setCitiesInput('');
      setExpMaxInput('');
      setAiSummary(null);
      setEditingIsNew(true);
      setEditing(true);
    }
  }, [initialSuggestedRole, user]);

  const openNewGuided = () => {
    setDraft(emptyDraft(''));
    setRolesInput('');
    setKeywordsInput('');
    setExcludeInput('');
    setCitiesInput('');
    setExpMaxInput('');
    setAiSummary(null);
    setEditingIsNew(true);
    setEditing(true);
  };

  const openEditProfile = (p: JobAlertProfile) => {
    setDraft({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      careerFields: p.careerFields || [],
      targetRoles: p.targetRoles || [],
      includeKeywords: p.includeKeywords || [],
      excludeRoles: p.excludeRoles || [],
      sectors: p.sectors || [],
      qualification: p.qualification || '',
      experienceMax: p.experienceMax,
      allIndia: p.allIndia,
      preferredStates: p.preferredStates || [],
      preferredCities: p.preferredCities || [],
      remoteAllowed: p.remoteAllowed,
      createdVia: p.createdVia || 'guided',
    });
    setRolesInput((p.targetRoles || []).join(', '));
    setKeywordsInput((p.includeKeywords || []).join(', '));
    setExcludeInput((p.excludeRoles || []).join(', '));
    setCitiesInput((p.preferredCities || []).join(', '));
    setExpMaxInput(typeof p.experienceMax === 'number' ? String(p.experienceMax) : '');
    setAiSummary(null);
    setEditingIsNew(false);
    setEditing(true);
  };

  const suggestedRoles = useMemo(() => {
    const out = new Set<string>();
    for (const fid of draft.careerFields) {
      const def = CAREER_FIELDS.find((f) => f.id === fid);
      def?.suggestedRoles.forEach((r) => out.add(r));
    }
    return Array.from(out);
  }, [draft.careerFields]);

  const toggleInList = (list: string[], value: string) =>
    list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

  const handleToggleSuggestedRole = (role: string) => {
    const current = splitCsv(rolesInput);
    const exists = current.some((r) => r.toLowerCase() === role.toLowerCase());
    const next = exists ? current.filter((r) => r.toLowerCase() !== role.toLowerCase()) : [...current, role];
    setRolesInput(next.join(', '));
  };

  const handleAiParse = async () => {
    if (aiPrompt.trim().length < 8) {
      setErrorMsg('Describe your target roles, field, and location in at least 8 characters.');
      return;
    }
    setAiParsing(true);
    setErrorMsg(null);
    setAiSummary(null);
    try {
      const res = await fetch('/api/ai/parse-alert-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: aiPrompt.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'Could not parse your description right now.');
      }
      const parsed = json.draft || {};
      const nextDraft = emptyDraft(parsed.name || 'AI-Drafted Alert');
      nextDraft.careerFields = Array.isArray(parsed.careerFields) ? parsed.careerFields : [];
      nextDraft.targetRoles = Array.isArray(parsed.targetRoles) ? parsed.targetRoles : [];
      nextDraft.includeKeywords = Array.isArray(parsed.includeKeywords) ? parsed.includeKeywords : [];
      nextDraft.excludeRoles = Array.isArray(parsed.excludeRoles) ? parsed.excludeRoles : [];
      nextDraft.sectors = Array.isArray(parsed.sectors) ? parsed.sectors : [];
      nextDraft.qualification = typeof parsed.qualification === 'string' ? parsed.qualification : '';
      nextDraft.experienceMax =
        typeof parsed.experienceMax === 'number' && parsed.experienceMax >= 0 ? parsed.experienceMax : undefined;
      nextDraft.allIndia = Boolean(parsed.allIndia);
      nextDraft.preferredStates = Array.isArray(parsed.preferredStates) ? parsed.preferredStates : [];
      nextDraft.preferredCities = Array.isArray(parsed.preferredCities) ? parsed.preferredCities : [];
      nextDraft.remoteAllowed = Boolean(parsed.remoteAllowed);
      nextDraft.createdVia = 'ai_assisted';

      setDraft(nextDraft);
      setRolesInput(nextDraft.targetRoles.join(', '));
      setKeywordsInput(nextDraft.includeKeywords.join(', '));
      setExcludeInput(nextDraft.excludeRoles.join(', '));
      setCitiesInput(nextDraft.preferredCities.join(', '));
      setExpMaxInput(typeof nextDraft.experienceMax === 'number' ? String(nextDraft.experienceMax) : '');
      setAiSummary(
        `${parsed.summary || 'Draft generated.'} (${json.disclaimer || 'Review and edit before activating.'})`
      );
      setEditingIsNew(true);
      setEditing(true);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'AI draft parser unavailable.');
    } finally {
      setAiParsing(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (draft.name.trim().length < 2) {
      setErrorMsg('Please enter an alert profile name.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload = {
        ...draft,
        name: draft.name.trim(),
        targetRoles: splitCsv(rolesInput),
        includeKeywords: splitCsv(keywordsInput),
        excludeRoles: splitCsv(excludeInput),
        preferredCities: splitCsv(citiesInput),
        experienceMax: expMaxInput.trim() === '' ? undefined : Math.max(0, Math.min(60, Number(expMaxInput))),
      };
      await saveAlertProfile(user.uid, payload, editingIsNew);
      setEditing(false);
      setStatusMsg(editingIsNew ? 'Job alert profile activated and synced.' : 'Job alert profile updated.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save alert profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (p: JobAlertProfile) => {
    if (!user) return;
    try {
      await saveAlertProfile(user.uid, { ...p, enabled: !p.enabled }, false);
      setStatusMsg(p.enabled ? `Paused “${p.name}”.` : `Resumed “${p.name}”.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update profile.');
    }
  };

  const handleDelete = async (p: JobAlertProfile) => {
    if (!user) return;
    try {
      await deleteAlertProfile(user.uid, p.id);
      setStatusMsg(`Deleted “${p.name}”.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete profile.');
    }
  };

  const deduplicatedMatches = useMemo(
    () =>
      buildDeduplicatedMatches({
        recruitments,
        profiles,
        applications,
      }),
    [recruitments, profiles, applications]
  );

  const handleSyncNotifications = async () => {
    if (!user) return;
    setSyncingNotifs(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const existing = await fetchNotifications(user.uid);
      const res = await syncMatchedNotifications({
        userId: user.uid,
        recruitments,
        profiles,
        applications,
        prefs,
        existingNotifications: existing,
      });
      setStatusMsg(
        res.created > 0
          ? `Delivered ${res.created} new deduplicated alert(s) to your Workspace Notifications inbox.`
          : 'Your Notifications inbox is already up to date (zero duplicates created).'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not sync notifications.');
    } finally {
      setSyncingNotifs(false);
    }
  };

  const handleSavePrefs = async () => {
    if (!user) return;
    setSavingPrefs(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await saveNotificationPrefs(user.uid, prefs);
      setStatusMsg('Notification preferences saved across your account.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save notification preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const requestBrowserPush = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setBrowserPermission('unsupported');
      return;
    }
    const perm = await Notification.requestPermission();
    setBrowserPermission(perm);
    if (perm === 'granted') {
      setPrefs((p) => ({ ...p, pushOptIn: true }));
    }
  };

  if (!user) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <div className="elevated-card rounded-3xl p-10">
          <BellRing className="w-10 h-10 text-[#7050D8] mx-auto mb-3" />
          <h1 className="font-display text-2xl font-bold text-[#211B35]">Personalized Job Alerts</h1>
          <p className="mt-2 text-sm text-[#77718B]">
            Sign in to create multiple job alert profiles with role synonym matching, location filtering, deduplicated notifications, and missed-opportunity recovery.
          </p>
          <button
            onClick={() => onNavigate('auth')}
            className="mt-6 px-6 py-3 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
          >
            Sign In to Configure Alerts
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#7050D8]">Personalized Alert Engine</p>
          <h1 className="mt-1 font-display text-3xl sm:text-4xl font-bold text-[#211B35] tracking-tight">
            My Job Alerts
          </h1>
          <p className="mt-2 text-sm text-[#77718B] max-w-2xl">
            Configure multiple role & location profiles with synonym matching (e.g. Lab Technician ↔ MLT), applied-job suppression, and one deduplicated notification per vacancy.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5 shrink-0">
          <button
            onClick={() => void handleSyncNotifications()}
            disabled={syncingNotifs}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-[#D9C8FF] hover:bg-[#F3EEFF] text-[#211B35] text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {syncingNotifs ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-[#7050D8]" />}
            Check & Sync Alerts
          </button>
          <button
            onClick={openNewGuided}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            New Alert Profile
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] px-4 py-2.5 text-xs font-semibold text-[#15803D] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-xs font-semibold text-[#B91C1C]">
          {errorMsg}
        </div>
      )}

      {/* AI-Assisted Natural Language Setup Bar */}
      <div className="lavender-atmosphere rounded-3xl p-5 sm:p-6 border border-[#D9C8FF]">
        <div className="flex items-center gap-2 text-xs font-bold text-[#7050D8] mb-2">
          <Sparkles className="w-4 h-4" />
          AI-Assisted Alert Setup (Review Before Activating)
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder="e.g. Lab Technician or Staff Nurse govt jobs in Andhra Pradesh or Telangana, exclude contractual clerks"
            className="flex-1 h-11 px-4 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <button
            type="button"
            disabled={aiParsing}
            onClick={() => void handleAiParse()}
            className="h-11 px-5 rounded-xl cta-violet text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 shrink-0"
          >
            {aiParsing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {aiParsing ? 'Parsing…' : 'Draft Alert'}
          </button>
        </div>
        <p className="mt-2 text-[11px] text-[#77718B]">
          AI converts your sentence into an editable draft — nothing activates until you review and click Save.
        </p>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#F3EEFF] w-fit">
        {[
          { id: 'profiles' as const, label: `Saved Profiles (${profiles.length})` },
          { id: 'matches' as const, label: `Matching Live Jobs (${deduplicatedMatches.length})` },
          { id: 'prefs' as const, label: 'Notification Settings' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
              activeTab === t.id ? 'bg-white text-[#7050D8] shadow-sm' : 'text-[#77718B] hover:text-[#211B35]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Saved Profiles */}
      {activeTab === 'profiles' && (
        <div>
          {loading ? (
            <div className="h-32 rounded-2xl bg-white animate-pulse" />
          ) : profiles.length === 0 ? (
            <div className="elevated-card rounded-3xl p-12 text-center">
              <Bell className="w-10 h-10 text-[#B69AFF] mx-auto mb-3" />
              <h2 className="font-display text-xl font-bold text-[#211B35]">No alert profiles yet</h2>
              <p className="mt-1.5 text-sm text-[#77718B] max-w-md mx-auto">
                Create your first job alert using the Guided Builder or type what you want in plain English above.
              </p>
              <button
                onClick={openNewGuided}
                className="mt-5 px-5 py-2.5 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
              >
                Create First Alert
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {profiles.map((p) => {
                const liveCount = recruitments.filter((r) => matchRecruitmentToProfile(r, p).matched).length;
                return (
                  <div
                    key={p.id}
                    className={`elevated-card rounded-3xl p-6 space-y-4 border ${
                      p.enabled ? 'border-[#D9C8FF]' : 'border-[#E5E7EB] opacity-75'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-display text-lg font-bold text-[#211B35]">{p.name}</h3>
                          <span
                            className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md ${
                              p.enabled ? 'bg-[#F0FDF4] text-[#15803D]' : 'bg-[#F3F4F6] text-[#6B7280]'
                            }`}
                          >
                            {p.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <p className="text-xs text-[#77718B] mt-1">
                          {p.createdVia === 'ai_assisted' ? 'AI-assisted draft (approved)' : 'Guided setup'} ·{' '}
                          <span className="font-semibold text-[#7050D8] font-mono-num">{liveCount} live matches</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleToggleEnabled(p)}
                          title={p.enabled ? 'Pause alert' : 'Resume alert'}
                          className="p-2 rounded-lg text-[#77718B] hover:bg-[#F3EEFF] hover:text-[#7050D8] cursor-pointer"
                        >
                          {p.enabled ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditProfile(p)}
                          title="Edit alert"
                          className="p-2 rounded-lg text-[#77718B] hover:bg-[#F3EEFF] hover:text-[#7050D8] cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(p)}
                          title="Delete alert"
                          className="p-2 rounded-lg text-[#77718B] hover:bg-[#FEF2F2] hover:text-[#B91C1C] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5 text-xs text-[#211B35]">
                      {p.targetRoles?.length > 0 && (
                        <p><span className="text-[#77718B] font-semibold">Roles:</span> {p.targetRoles.join(', ')}</p>
                      )}
                      {p.includeKeywords?.length > 0 && (
                        <p><span className="text-[#77718B] font-semibold">Keywords:</span> {p.includeKeywords.join(', ')}</p>
                      )}
                      {p.excludeRoles?.length > 0 && (
                        <p><span className="text-[#B91C1C] font-semibold">Excluded:</span> {p.excludeRoles.join(', ')}</p>
                      )}
                      <p className="inline-flex items-center gap-1 text-[#77718B]">
                        <MapPin className="w-3.5 h-3.5 text-[#7050D8]" />
                        {p.allIndia
                          ? 'All India'
                          : [...(p.preferredStates || []), ...(p.preferredCities || [])].join(', ') || 'Any location'}
                        {p.remoteAllowed ? ' · Remote OK' : ''}
                      </p>
                      {p.qualification && (
                        <p><span className="text-[#77718B] font-semibold">Qualification:</span> {p.qualification}</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Deduplicated Live Matches */}
      {activeTab === 'matches' && (
        <div className="elevated-card rounded-3xl overflow-hidden divide-y divide-[#7050D8]/10">
          {deduplicatedMatches.length === 0 ? (
            <div className="p-10 text-center text-sm text-[#77718B]">
              No active vacancies currently match your enabled alert profiles. Try broadening roles or locations.
            </div>
          ) : (
            deduplicatedMatches.slice(0, 50).map((m) => (
              <div key={m.recruitment.id} className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#FAF9FD]">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                    <span className="text-[#7050D8]">{m.recruitment.orgName}</span>
                    <span className="text-[#B69AFF]">·</span>
                    <span className="text-[#15803D]">Matched: {m.matchedProfileNames.join(', ')}</span>
                    {m.isUrgentDeadline && <span className="text-[#B91C1C]">· Closing Soon</span>}
                  </div>
                  <button
                    onClick={() => onOpenRecruitment(m.recruitment)}
                    className="text-left text-base font-bold text-[#211B35] hover:text-[#7050D8] cursor-pointer"
                  >
                    {m.recruitment.title}
                  </button>
                  <p className="text-xs text-[#77718B]">
                    {m.recruitment.locationText || m.recruitment.state || 'All India'}
                    {m.recruitment.deadline ? ` · Closes ${m.recruitment.effectiveDeadline || m.recruitment.deadline} (IST)` : ''}
                    {m.reasons.length ? ` · ${m.reasons.slice(0, 3).join(' · ')}` : ''}
                  </p>
                </div>
                <button
                  onClick={() => onOpenRecruitment(m.recruitment)}
                  className="px-4 py-2 rounded-xl bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] text-xs font-semibold shrink-0 cursor-pointer"
                >
                  Review & Apply
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: Notification Preferences */}
      {activeTab === 'prefs' && (
        <div className="elevated-card rounded-3xl p-6 sm:p-8 space-y-6 max-w-3xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#7050D8]/12">
            <div className="flex items-center gap-3">
              {prefs.masterEnabled ? (
                <BellRing className="w-6 h-6 text-[#7050D8]" />
              ) : (
                <BellOff className="w-6 h-6 text-[#77718B]" />
              )}
              <div>
                <h2 className="font-display text-lg font-bold text-[#211B35]">Master Alert Switch</h2>
                <p className="text-xs text-[#77718B]">Controls all in-app job alert matching & reminder categories.</p>
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-[#211B35] cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.masterEnabled}
                onChange={(e) => setPrefs((p) => ({ ...p, masterEnabled: e.target.checked }))}
                className="w-4 h-4 accent-[#7050D8]"
              />
              {prefs.masterEnabled ? 'Enabled' : 'Paused'}
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-5 border-b border-[#7050D8]/12">
            <div className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/12 p-4 space-y-2">
              <label className="flex items-center gap-2 text-xs font-bold text-[#211B35] cursor-pointer">
                <input
                  type="checkbox"
                  checked={prefs.quietHoursEnabled}
                  onChange={(e) => setPrefs((p) => ({ ...p, quietHoursEnabled: e.target.checked }))}
                  className="accent-[#7050D8]"
                />
                Quiet Hours
              </label>
              <div className="flex items-center gap-2 text-xs">
                <input
                  type="time"
                  value={prefs.quietHoursStart}
                  onChange={(e) => setPrefs((p) => ({ ...p, quietHoursStart: e.target.value }))}
                  className="h-9 px-2 rounded-lg bg-white border border-[#D9C8FF]"
                />
                <span className="text-[#77718B]">to</span>
                <input
                  type="time"
                  value={prefs.quietHoursEnd}
                  onChange={(e) => setPrefs((p) => ({ ...p, quietHoursEnd: e.target.value }))}
                  className="h-9 px-2 rounded-lg bg-white border border-[#D9C8FF]"
                />
              </div>
            </div>

            <div className="rounded-2xl bg-[#FAF9FD] border border-[#7050D8]/12 p-4 space-y-2">
              <p className="text-xs font-bold text-[#211B35]">Browser Push Permission</p>
              <p className="text-[11px] text-[#77718B]">
                Status: <strong className="text-[#211B35]">{browserPermission}</strong>. Server FCM delivery also requires live Firebase Cloud Messaging credentials on the backend.
              </p>
              {browserPermission !== 'granted' && browserPermission !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => void requestBrowserPush()}
                  className="px-3 py-1.5 rounded-lg bg-[#F3EEFF] text-[#7050D8] text-xs font-semibold cursor-pointer"
                >
                  Allow Browser Notifications
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#7050D8]">
              10 Independent Notification Categories
            </h3>
            <div className="divide-y divide-[#7050D8]/10">
              {NOTIFICATION_CATEGORIES.map((cat) => (
                <label
                  key={cat.key}
                  className="py-3 flex items-start justify-between gap-4 cursor-pointer"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#211B35]">{cat.label}</p>
                    <p className="text-xs text-[#77718B]">{cat.description}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs.categories[cat.key as NotificationCategoryKey])}
                    onChange={(e) =>
                      setPrefs((p) => ({
                        ...p,
                        categories: { ...p.categories, [cat.key]: e.target.checked },
                      }))
                    }
                    className="w-4 h-4 mt-1 accent-[#7050D8] shrink-0"
                  />
                </label>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={savingPrefs}
            onClick={() => void handleSavePrefs()}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
          >
            <Save className="w-4 h-4" />
            {savingPrefs ? 'Saving…' : 'Save Preferences'}
          </button>
        </div>
      )}

      {/* Guided / Review Modal for Creating or Editing Alert Profile */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-[#211B35]/50 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveProfile}
            className="bg-white rounded-3xl shadow-2xl border border-[#D9C8FF] max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6 sm:p-8 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-xl font-bold text-[#211B35]">
                  {editingIsNew ? 'Create Job Alert Profile' : 'Edit Job Alert Profile'}
                </h2>
                <p className="text-xs text-[#77718B] mt-0.5">
                  Configure roles, synonyms, exclusions, and true posting location filters.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="p-2 rounded-xl text-[#77718B] hover:bg-[#F3EEFF] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {aiSummary && (
              <div className="rounded-xl bg-[#F3EEFF] border border-[#D9C8FF] p-3 text-xs text-[#211B35]">
                <strong className="text-[#7050D8]">AI Draft Summary:</strong> {aiSummary}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#211B35] mb-1">Alert Name *</label>
                <input
                  type="text"
                  required
                  value={draft.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  placeholder="e.g. Healthcare & Lab Roles"
                  className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#D9C8FF] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#211B35] mb-1">Qualification (optional)</label>
                <select
                  value={draft.qualification}
                  onChange={(e) => setDraft((d) => ({ ...d, qualification: e.target.value }))}
                  className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#D9C8FF] text-sm"
                >
                  {ALERT_QUALIFICATION_OPTIONS.map((q) => (
                    <option key={q || 'any'} value={q}>{q || 'Any Qualification'}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-2">Career Fields (unlocks suggested roles)</label>
              <div className="flex flex-wrap gap-1.5">
                {CAREER_FIELDS.map((f) => {
                  const active = draft.careerFields.includes(f.id);
                  return (
                    <button
                      type="button"
                      key={f.id}
                      onClick={() => setDraft((d) => ({ ...d, careerFields: toggleInList(d.careerFields, f.id) }))}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#7050D8] text-white border-[#7050D8]'
                          : 'bg-[#FAF9FD] text-[#211B35] border-[#D9C8FF] hover:bg-[#F3EEFF]'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {suggestedRoles.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-[#7050D8] mb-1.5">
                  Suggested Roles for Selected Fields (click to toggle)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {suggestedRoles.map((role) => {
                    const selected = splitCsv(rolesInput).some((r) => r.toLowerCase() === role.toLowerCase());
                    return (
                      <button
                        type="button"
                        key={role}
                        onClick={() => handleToggleSuggestedRole(role)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                          selected ? 'bg-[#E7DEFF] text-[#7050D8] border-[#7050D8]/40' : 'bg-white text-[#77718B] border-[#E5E7EB]'
                        }`}
                      >
                        {selected ? '✓ ' : '+ '}{role}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#211B35] mb-1">
                  Target Roles (comma-separated, synonyms auto-matched)
                </label>
                <input
                  type="text"
                  value={rolesInput}
                  onChange={(e) => setRolesInput(e.target.value)}
                  placeholder="Lab Technician, Staff Nurse, Junior Engineer"
                  className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#D9C8FF] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#211B35] mb-1">
                  Extra Include Keywords
                </label>
                <input
                  type="text"
                  value={keywordsInput}
                  onChange={(e) => setKeywordsInput(e.target.value)}
                  placeholder="AIIMS, ESIC, GATE"
                  className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#D9C8FF] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#B91C1C] mb-1">
                  Exclude Roles / Terms (comma-separated)
                </label>
                <input
                  type="text"
                  value={excludeInput}
                  onChange={(e) => setExcludeInput(e.target.value)}
                  placeholder="clerk, driver, contractual"
                  className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#FECACA] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#211B35] mb-1">
                  Max Experience Required (years, optional)
                </label>
                <input
                  type="number"
                  min={0}
                  max={40}
                  value={expMaxInput}
                  onChange={(e) => setExpMaxInput(e.target.value)}
                  placeholder="e.g. 2 (0 for fresher only)"
                  className="w-full h-10 px-3 rounded-xl bg-[#FAF9FD] border border-[#D9C8FF] text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-2">Preferred Sectors (optional)</label>
              <div className="flex flex-wrap gap-1.5">
                {ALERT_SECTOR_OPTIONS.map((sec) => {
                  const active = draft.sectors.includes(sec);
                  return (
                    <button
                      type="button"
                      key={sec}
                      onClick={() => setDraft((d) => ({ ...d, sectors: toggleInList(d.sectors, sec) }))}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                        active ? 'bg-[#7050D8] text-white border-[#7050D8]' : 'bg-white text-[#77718B] border-[#D9C8FF]'
                      }`}
                    >
                      {sec}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-2xl bg-[#FAF9FD] border border-[#D9C8FF] p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-5">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-[#211B35] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.allIndia}
                    onChange={(e) => setDraft((d) => ({ ...d, allIndia: e.target.checked }))}
                    className="accent-[#7050D8]"
                  />
                  All India postings
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-bold text-[#211B35] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.remoteAllowed}
                    onChange={(e) => setDraft((d) => ({ ...d, remoteAllowed: e.target.checked }))}
                    className="accent-[#7050D8]"
                  />
                  Include Remote / WFH
                </label>
              </div>
              {!draft.allIndia && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                      Preferred States / UTs (matches actual posting location, not org HQ)
                    </label>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-1">
                      {INDIAN_STATES_AND_UTS.filter((s) => s !== 'All India').map((st) => {
                        const active = draft.preferredStates.includes(st);
                        return (
                          <button
                            type="button"
                            key={st}
                            onClick={() => setDraft((d) => ({ ...d, preferredStates: toggleInList(d.preferredStates, st) }))}
                            className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                              active ? 'bg-[#7050D8] text-white border-[#7050D8]' : 'bg-white text-[#211B35] border-[#D9C8FF]'
                            }`}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#77718B] mb-1">
                      Specific Cities / Districts (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={citiesInput}
                      onChange={(e) => setCitiesInput(e.target.value)}
                      placeholder="Hyderabad, Visakhapatnam, Bengaluru, Jaipur"
                      className="w-full h-9 px-3 rounded-lg bg-white border border-[#D9C8FF] text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="px-5 py-2.5 rounded-xl bg-white border border-[#D9C8FF] text-xs font-semibold text-[#77718B] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl cta-violet text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Saving…' : 'Save & Activate Alert'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
