import { computeLifecycleState, getTodayIST } from './lifecycle';
import type {
  ApplicationItem,
  JobAlertProfile,
  NotificationCategoryKey,
  NotificationItem,
  NotificationPreferences,
  Recruitment,
} from '../types/govcareer';

export interface NotificationCategoryMeta {
  key: NotificationCategoryKey;
  label: string;
  description: string;
  defaultEnabled: boolean;
}

export const NOTIFICATION_CATEGORIES: NotificationCategoryMeta[] = [
  { key: 'new_matching_jobs', label: 'New Matching Jobs', description: 'Instant alerts when a new notice matches any active Job Alert profile.', defaultEnabled: true },
  { key: 'urgent_deadlines', label: 'Urgent Deadlines', description: 'Alerts for matching or saved vacancies closing within 7 days (IST).', defaultEnabled: true },
  { key: 'deadline_extensions', label: 'Deadline Extensions', description: 'Amendments extending the application closing date.', defaultEnabled: true },
  { key: 'missed_opportunities', label: 'Missed Opportunities', description: 'In-app digest of relevant roles published while you were away or unconfigured.', defaultEnabled: true },
  { key: 'admit_cards', label: 'Admit Cards', description: 'Hall ticket and call letter release updates.', defaultEnabled: true },
  { key: 'answer_keys', label: 'Answer Keys', description: 'Provisional and final answer key announcements.', defaultEnabled: true },
  { key: 'results', label: 'Results', description: 'Merit lists, cutoffs, and final result updates.', defaultEnabled: true },
  { key: 'interviews', label: 'Interviews & DV', description: 'Interview, skill test, and document verification schedules.', defaultEnabled: true },
  { key: 'application_updates', label: 'Application Tracker Reminders', description: 'Reminders linked to posts you are tracking.', defaultEnabled: true },
  { key: 'platform_announcements', label: 'Platform Announcements', description: 'Official GovCareer updates and Android release notices.', defaultEnabled: true },
];

export const DEFAULT_NOTIFICATION_PREFS = (userId: string): NotificationPreferences => ({
  userId,
  masterEnabled: true,
  pushOptIn: false,
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
  categories: {
    new_matching_jobs: true,
    urgent_deadlines: true,
    deadline_extensions: true,
    missed_opportunities: true,
    admit_cards: true,
    answer_keys: true,
    results: true,
    interviews: true,
    application_updates: true,
    platform_announcements: true,
  },
});

export interface CareerFieldDef {
  id: string;
  label: string;
  suggestedRoles: string[];
  keywords: string[];
}

export const CAREER_FIELDS: CareerFieldDef[] = [
  {
    id: 'central_govt',
    label: 'Central Government',
    suggestedRoles: ['Assistant Section Officer', 'Inspector', 'Upper Division Clerk', 'Lower Division Clerk', 'Multi Tasking Staff', 'Section Officer', 'Stenographer'],
    keywords: ['upsc', 'ssc', 'central', 'ministry', 'cgl', 'chsl', 'mts'],
  },
  {
    id: 'state_govt',
    label: 'State Government',
    suggestedRoles: ['Sub Inspector', 'Village Revenue Officer', 'Junior Assistant', 'Senior Assistant', 'Deputy Collector', 'Panchayat Secretary', 'Clerk'],
    keywords: ['psc', 'state', 'collectorate', 'secretariat', 'tehsildar'],
  },
  {
    id: 'psu',
    label: 'PSU / Public Sector',
    suggestedRoles: ['Graduate Trainee', 'Management Trainee', 'Executive Trainee', 'Junior Executive', 'Diploma Trainee', 'Technician', 'Safety Officer'],
    keywords: ['psu', 'ongc', 'ntpc', 'iocl', 'bhel', 'sail', 'powergrid', 'hal', 'gail', 'coal india', 'maharatna', 'navratna'],
  },
  {
    id: 'banking',
    label: 'Banking & Finance',
    suggestedRoles: ['Probationary Officer', 'Bank Clerk', 'Specialist Officer', 'Finance Officer', 'Accounts Officer', 'Auditor', 'Insurance Officer', 'Assistant Manager'],
    keywords: ['bank', 'ibps', 'sbi', 'rbi', 'nabard', 'sebi', 'lic', 'insurance', 'finance', 'accounts'],
  },
  {
    id: 'railways',
    label: 'Railways (RRB / RRC)',
    suggestedRoles: ['Junior Engineer', 'Assistant Loco Pilot', 'Station Master', 'Goods Guard', 'Technician', 'Group D', 'NTPC Clerk', 'RPF Constable'],
    keywords: ['railway', 'rrb', 'rrc', 'irctc', 'loco pilot', 'ntpc', 'rpf'],
  },
  {
    id: 'defence',
    label: 'Defence & Armed Forces',
    suggestedRoles: ['Agniveer', 'Officer Cadet', 'Lieutenant', 'Sub Lieutenant', 'Airman', 'Sailor', 'Navik', 'Soldier General Duty', 'Technical Entry'],
    keywords: ['defence', 'army', 'navy', 'air force', 'agniveer', 'coast guard', 'afcat', 'cds', 'nda', 'capf', 'bsf', 'crpf', 'cisf'],
  },
  {
    id: 'police',
    label: 'Police & Uniformed',
    suggestedRoles: ['Constable', 'Sub Inspector', 'Head Constable', 'Inspector', 'Fireman', 'Home Guard', 'Warder'],
    keywords: ['police', 'capf', 'constable', 'si', 'bsf', 'cisf', 'crpf', 'itbp', 'ssb', 'rpf'],
  },
  {
    id: 'healthcare',
    label: 'Healthcare & Medical',
    suggestedRoles: ['Staff Nurse', 'Nursing Officer', 'Medical Officer', 'Lab Technician', 'Pharmacist', 'Radiographer', 'Physiotherapist', 'Junior Resident', 'Senior Resident', 'ANM / GNM', 'Biomedical Engineer'],
    keywords: ['medical', 'hospital', 'health', 'aiims', 'esic', 'nhm', 'nurse', 'doctor', 'lab', 'pharma', 'clinical'],
  },
  {
    id: 'teaching',
    label: 'Teaching & Education',
    suggestedRoles: ['Assistant Professor', 'Associate Professor', 'Lecturer', 'PGT Teacher', 'TGT Teacher', 'PRT Teacher', 'Guest Faculty', 'Part Time Teacher', 'Librarian', 'Academic Coordinator'],
    keywords: ['teacher', 'faculty', 'professor', 'lecturer', 'school', 'university', 'college', 'kvs', 'nvs', 'education', 'academic'],
  },
  {
    id: 'research',
    label: 'Research & Science',
    suggestedRoles: ['Scientist', 'Research Associate', 'Junior Research Fellow', 'Senior Research Fellow', 'Project Scientist', 'Project Associate', 'Technical Assistant', 'Scientific Officer', 'Lab Technician'],
    keywords: ['isro', 'drdo', 'csir', 'icmr', 'barc', 'iit', 'nit', 'iisc', 'research', 'jrf', 'srf', 'scientist', 'project'],
  },
  {
    id: 'it_software',
    label: 'IT & Software',
    suggestedRoles: ['Software Engineer', 'Software Developer', 'Full Stack Developer', 'Data Analyst', 'Data Scientist', 'Cyber Security Analyst', 'System Administrator', 'Network Engineer', 'IT Officer', 'Database Administrator', 'Programmer'],
    keywords: ['software', 'developer', 'programmer', 'it ', 'computer', 'nic', 'cdac', 'data', 'cyber', 'cloud', 'network'],
  },
  {
    id: 'engineering',
    label: 'Core Engineering',
    suggestedRoles: ['Junior Engineer', 'Assistant Engineer', 'Civil Engineer', 'Mechanical Engineer', 'Electrical Engineer', 'Electronics Engineer', 'Chemical Engineer', 'Graduate Engineer Trainee', 'Maintenance Engineer'],
    keywords: ['engineer', 'civil', 'mechanical', 'electrical', 'electronics', 'gate', 'je', 'ae', 'technical'],
  },
  {
    id: 'internships',
    label: 'Internships & Apprenticeships',
    suggestedRoles: ['Apprentice', 'Trade Apprentice', 'Graduate Apprentice', 'Technician Apprentice', 'Intern', 'Summer Intern', 'Project Intern', 'Research Intern'],
    keywords: ['apprentice', 'intern', 'internship', 'trainee', 'naps', 'nats'],
  },
  {
    id: 'corporate',
    label: 'Corporate & Admin',
    suggestedRoles: ['HR Executive', 'Legal Officer', 'Company Secretary', 'Public Relations Officer', 'Project Manager', 'Operations Executive', 'Administrative Officer'],
    keywords: ['admin', 'hr', 'legal', 'operations', 'executive', 'coordinator', 'manager'],
  },
];

export const ALERT_SECTOR_OPTIONS = [
  'Central Government',
  'State Government',
  'PSU',
  'Banking',
  'Railways',
  'Defence',
  'Police & Uniformed',
  'Healthcare',
  'Education',
  'Research & Science',
  'Engineering & Technical',
  'IT & Software',
  'Internships & Apprenticeships',
];

export const ALERT_QUALIFICATION_OPTIONS = [
  '',
  '10th Pass',
  '12th Pass',
  'ITI',
  'Diploma',
  'Graduation (Any)',
  'B.E. / B.Tech',
  'B.Sc',
  'B.Com / BBA',
  'B.Pharm / M.Pharm',
  'GNM / B.Sc Nursing',
  'MBBS / BDS',
  'Post Graduation',
  'M.Tech / M.Sc / MBA',
  'PhD',
];

/**
 * Bidirectional / group role synonym dictionary for intelligent alert matching.
 */
const ROLE_SYNONYM_GROUPS: string[][] = [
  ['lab technician', 'laboratory technician', 'medical lab technician', 'mlt', 'lab tech', 'pathology technician', 'laboratory assistant'],
  ['staff nurse', 'nursing officer', 'gnm nurse', 'bsc nurse', 'nurse', 'clinical nurse'],
  ['junior engineer', 'je', 'j.e.', 'sub engineer', 'assistant engineer grade ii'],
  ['assistant engineer', 'ae', 'a.e.'],
  ['software engineer', 'software developer', 'developer', 'programmer', 'sde', 'application developer', 'web developer', 'full stack developer'],
  ['probationary officer', 'po', 'management trainee banking', 'assistant manager scale i'],
  ['bank clerk', 'junior associate', 'customer service associate', 'clerk'],
  ['assistant professor', 'faculty', 'guest faculty', 'part time teacher', 'lecturer'],
  ['pgt teacher', 'post graduate teacher', 'pgt'],
  ['tgt teacher', 'trained graduate teacher', 'tgt'],
  ['prt teacher', 'primary teacher', 'prt'],
  ['junior research fellow', 'jrf', 'research fellow'],
  ['senior research fellow', 'srf'],
  ['research associate', 'project associate', 'project scientist', 'research assistant'],
  ['sub inspector', 'si', 's.i.'],
  ['assistant loco pilot', 'alp', 'loco pilot'],
  ['apprentice', 'trade apprentice', 'graduate apprentice', 'technician apprentice', 'act apprentice'],
  ['medical officer', 'doctor', 'mo', 'resident doctor', 'physician'],
  ['data analyst', 'business analyst', 'analytics engineer', 'mis analyst'],
  ['finance officer', 'accounts officer', 'accountant', 'audit officer', 'auditor'],
  ['multi tasking staff', 'mts', 'group d', 'peon', 'attendant'],
  ['upper division clerk', 'udc', 'senior assistant', 'senior clerk'],
  ['lower division clerk', 'ldc', 'junior assistant', 'junior clerk'],
  ['agniveer', 'agniveervayu', 'soldier general duty', 'airman', 'sailor'],
  ['scientist', 'scientific officer', 'scientist b', 'scientist c'],
];

function norm(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s./-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function expandRoleSynonyms(role: string): string[] {
  const n = norm(role);
  if (!n) return [];
  const results = new Set<string>([n]);
  for (const group of ROLE_SYNONYM_GROUPS) {
    const normalizedGroup = group.map(norm);
    if (normalizedGroup.some((term) => term === n || (n.length >= 4 && term.includes(n)) || (term.length >= 4 && n.includes(term)))) {
      for (const term of normalizedGroup) results.add(term);
    }
  }
  return Array.from(results);
}

/**
 * Matches a phrase against text using word-boundary awareness for short acronyms (<= 3 chars like 'je', 'po', 'si', 'it').
 */
function textMatchesTerm(haystack: string, rawTerm: string): boolean {
  const term = norm(rawTerm);
  if (!term) return false;
  if (term.length <= 3) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`).test(haystack);
  }
  return haystack.includes(term);
}

export interface LocationMatchResult {
  matched: boolean;
  reason: string;
}

/**
 * Distinguishes actual job posting location (`locationText`, `state`, `workMode`)
 * from organisation HQ inside `orgName`.
 */
export function matchJobLocation(rec: Recruitment, profile: JobAlertProfile): LocationMatchResult {
  const actualLocation = norm(`${rec.locationText || ''} ${rec.state || ''}`);
  const workMode = norm(rec.workMode || '');
  const isRemoteJob = workMode.includes('remote') || workMode.includes('work from home') || actualLocation.includes('remote');
  const isAllIndiaJob =
    !actualLocation ||
    actualLocation.includes('all india') ||
    actualLocation.includes('pan india') ||
    actualLocation.includes('across india') ||
    (rec.jurisdiction === 'central' && !rec.locationText);

  if (profile.remoteAllowed && isRemoteJob) {
    return { matched: true, reason: 'Remote opportunity' };
  }

  if (profile.allIndia) {
    return { matched: true, reason: 'All-India preference' };
  }

  const wantedStates = profile.preferredStates.map(norm).filter(Boolean);
  const wantedCities = profile.preferredCities.map(norm).filter(Boolean);

  if (wantedStates.length === 0 && wantedCities.length === 0) {
    return { matched: true, reason: 'Any location' };
  }

  if (isAllIndiaJob) {
    return { matched: true, reason: 'All-India posting' };
  }

  for (const city of wantedCities) {
    if (textMatchesTerm(actualLocation, city)) {
      return { matched: true, reason: `Job location matches ${city}` };
    }
  }
  for (const st of wantedStates) {
    if (textMatchesTerm(actualLocation, st)) {
      return { matched: true, reason: `State matches ${st}` };
    }
  }

  return { matched: false, reason: 'Posting location outside selected preferences' };
}

export interface ProfileMatchResult {
  matched: boolean;
  reasons: string[];
  score: number;
}

export function matchRecruitmentToProfile(rec: Recruitment, profile: JobAlertProfile): ProfileMatchResult {
  if (!profile.enabled) return { matched: false, reasons: [], score: 0 };

  const titleHay = norm(`${rec.title} ${rec.postName || ''}`);
  const fullHay = norm(
    `${rec.title} ${rec.postName || ''} ${rec.department || ''} ${rec.category || ''} ${rec.subCategory || ''} ${rec.qualificationDetail || ''} ${rec.summary || ''}`
  );
  const sectorHay = norm(`${rec.category || ''} ${rec.sector || ''} ${rec.subCategory || ''}`);
  const reasons: string[] = [];
  let score = 0;

  // 1. Exclusions always win first
  for (const excl of profile.excludeRoles || []) {
    if (excl.trim() && textMatchesTerm(titleHay, excl)) {
      return { matched: false, reasons: [`Excluded role: ${excl}`], score: 0 };
    }
  }

  // 2. Location check (strictly actual posting location, NOT orgName HQ)
  const loc = matchJobLocation(rec, profile);
  if (!loc.matched) {
    return { matched: false, reasons: [loc.reason], score: 0 };
  }
  if (loc.reason && loc.reason !== 'Any location') {
    score += 10;
  }

  // 3. Experience cap if specified
  if (
    typeof profile.experienceMax === 'number' &&
    profile.experienceMax >= 0 &&
    typeof rec.experienceYears === 'number' &&
    rec.experienceYears > profile.experienceMax
  ) {
    return { matched: false, reasons: ['Requires more experience than alert filter'], score: 0 };
  }

  // 4. Role / synonym matching
  const activeRoles = (profile.targetRoles || []).filter((r) => r.trim().length > 0);
  const activeKeywords = (profile.includeKeywords || []).filter((k) => k.trim().length > 0);
  const activeFields = (profile.careerFields || []).filter((f) => f.trim().length > 0);
  const activeSectors = (profile.sectors || []).filter((s) => s.trim().length > 0);

  let matchedRole = false;
  for (const role of activeRoles) {
    const synonyms = expandRoleSynonyms(role);
    const hit = synonyms.find((syn) => textMatchesTerm(titleHay, syn) || textMatchesTerm(fullHay, syn));
    if (hit) {
      matchedRole = true;
      reasons.push(hit === norm(role) ? `Role: ${role}` : `Role synonym: ${role} (~${hit})`);
      score += 45;
      break;
    }
  }

  let matchedKeyword = false;
  for (const kw of activeKeywords) {
    if (textMatchesTerm(fullHay, kw)) {
      matchedKeyword = true;
      reasons.push(`Keyword: ${kw}`);
      score += 30;
      break;
    }
  }

  let matchedSector = false;
  for (const sec of activeSectors) {
    if (textMatchesTerm(sectorHay, sec) || textMatchesTerm(fullHay, sec)) {
      matchedSector = true;
      reasons.push(`Sector: ${sec}`);
      score += 20;
      break;
    }
  }

  let matchedField = false;
  for (const fieldId of activeFields) {
    const def = CAREER_FIELDS.find((f) => f.id === fieldId || norm(f.label) === norm(fieldId));
    if (!def) continue;
    if (def.keywords.some((k) => textMatchesTerm(sectorHay, k) || textMatchesTerm(titleHay, k))) {
      matchedField = true;
      reasons.push(`Field: ${def.label}`);
      score += 20;
      break;
    }
  }

  // Require positive signal against configured criteria
  const hasSpecificCriteria = activeRoles.length > 0 || activeKeywords.length > 0;
  if (hasSpecificCriteria) {
    if (!matchedRole && !matchedKeyword) {
      return { matched: false, reasons: [], score: 0 };
    }
  } else if (activeFields.length > 0 || activeSectors.length > 0) {
    if (!matchedField && !matchedSector) {
      return { matched: false, reasons: [], score: 0 };
    }
  } else if (profile.qualification) {
    const q = norm(profile.qualification);
    const qualHay = norm(`${rec.minQualification || ''} ${rec.qualificationDetail || ''}`);
    if (qualHay && !qualHay.includes(q.split(' ')[0])) {
      return { matched: false, reasons: [], score: 0 };
    }
    reasons.push(`Qualification: ${profile.qualification}`);
    score += 15;
  } else {
    return { matched: false, reasons: [], score: 0 };
  }

  // Bonus if qualification aligns
  if (profile.qualification && (rec.minQualification || rec.qualificationDetail)) {
    const qualHay = norm(`${rec.minQualification || ''} ${rec.qualificationDetail || ''}`);
    const qToken = norm(profile.qualification).split(' ')[0];
    if (qToken && qualHay.includes(qToken)) {
      reasons.push(`Matches ${profile.qualification}`);
      score += 15;
    }
  }

  return { matched: true, reasons, score };
}

export interface DeduplicatedAlertMatch {
  recruitment: Recruitment;
  matchedProfileNames: string[];
  reasons: string[];
  score: number;
  category: NotificationCategoryKey;
  isUrgentDeadline: boolean;
  isMissedOpportunity: boolean;
}

/**
 * Matches all active opportunities against ALL enabled profiles and produces
 * AT MOST ONE deduplicated notification per recruitment ID, suppressing jobs
 * the candidate has already applied for.
 */
export function buildDeduplicatedMatches(input: {
  recruitments: Recruitment[];
  profiles: JobAlertProfile[];
  applications: ApplicationItem[];
  referenceDateIST?: string;
}): DeduplicatedAlertMatch[] {
  const todayIST = input.referenceDateIST || getTodayIST();
  const activeProfiles = input.profiles.filter((p) => p.enabled);
  if (activeProfiles.length === 0) return [];

  const appliedRecIds = new Set(
    input.applications
      .filter((a) =>
        ['applied', 'correction', 'admit_card', 'exam_done', 'result_awaited', 'shortlisted', 'selected'].includes(a.status)
      )
      .map((a) => a.recId)
      .filter((id): id is string => Boolean(id))
  );

  const results: DeduplicatedAlertMatch[] = [];

  for (const rec of input.recruitments) {
    // Suppress already-applied vacancies from new job / deadline alerts
    if (appliedRecIds.has(rec.id)) continue;

    const lifecycle = computeLifecycleState(rec, todayIST);
    if (lifecycle.isArchived || lifecycle.computedStatus === 'cancelled') continue;

    const matchedProfileNames: string[] = [];
    const reasonSet = new Set<string>();
    let bestScore = 0;

    for (const prof of activeProfiles) {
      const m = matchRecruitmentToProfile(rec, prof);
      if (m.matched) {
        matchedProfileNames.push(prof.name);
        m.reasons.forEach((r) => reasonSet.add(r));
        if (m.score > bestScore) bestScore = m.score;
      }
    }

    if (matchedProfileNames.length === 0) continue;

    const isUrgentDeadline = Boolean(lifecycle.isClosingSoon);
    const pubDate = (rec.publicationDate || '').slice(0, 10);
    const isOlderPublished = /^\d{4}-\d{2}-\d{2}$/.test(pubDate) && pubDate < todayIST;
    const category: NotificationCategoryKey = lifecycle.deadlineExtended
      ? 'deadline_extensions'
      : isUrgentDeadline
      ? 'urgent_deadlines'
      : 'new_matching_jobs';

    results.push({
      recruitment: rec,
      matchedProfileNames,
      reasons: Array.from(reasonSet),
      score: bestScore + (isUrgentDeadline ? 15 : 0),
      category,
      isUrgentDeadline,
      isMissedOpportunity: isOlderPublished && !isUrgentDeadline,
    });
  }

  return results.sort((a, b) => b.score - a.score);
}

export function isCategoryAllowed(
  prefs: NotificationPreferences,
  category: NotificationCategoryKey
): boolean {
  if (!prefs.masterEnabled) return false;
  return prefs.categories[category] !== false;
}

export function toNotificationDraft(
  userId: string,
  match: DeduplicatedAlertMatch
): Omit<NotificationItem, 'createdAt'> {
  const rec = match.recruitment;
  const effDeadline = rec.effectiveDeadline || rec.deadline || '';
  const profileText =
    match.matchedProfileNames.length === 1
      ? match.matchedProfileNames[0]
      : `${match.matchedProfileNames.slice(0, 2).join(', ')}${match.matchedProfileNames.length > 2 ? ` +${match.matchedProfileNames.length - 2}` : ''}`;

  const prefix = match.category === 'deadline_extensions'
    ? 'Deadline Extended: '
    : match.isUrgentDeadline
    ? 'Closing Soon: '
    : '';

  return {
    id: `match-${rec.id}`.slice(0, 128),
    userId,
    title: `${prefix}${rec.title}`.slice(0, 160),
    body: `${rec.orgName}${effDeadline ? ` · Closes ${effDeadline} (IST)` : ''} · Matched: ${profileText}. ${match.reasons.slice(0, 2).join(' · ')}`.slice(0, 500),
    type: match.category,
    category: match.category,
    linkRecId: rec.id.slice(0, 128),
    orgName: (rec.orgName || '').slice(0, 160),
    matchedProfileNames: match.matchedProfileNames.slice(0, 8),
    matchReason: match.reasons.slice(0, 4).join(' · ').slice(0, 240),
    deadline: effDeadline.slice(0, 40),
    missed: match.isMissedOpportunity,
    publishedAt: (rec.publicationDate || '').slice(0, 40),
    isRead: false,
  };
}
