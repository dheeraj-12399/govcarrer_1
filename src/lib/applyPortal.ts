import { checkRecruitmentAuthenticity } from './authenticity';
import { computeLifecycleState, getTodayIST } from './lifecycle';
import type { Recruitment } from '../types/govcareer';

export type ApplyPortalKind =
  | 'direct_apply_portal'
  | 'official_pdf'
  | 'official_homepage'
  | 'official_listing'
  | 'third_party_aggregator'
  | 'invalid_or_missing';

export type ApplyButtonState =
  | 'open'
  | 'opening_soon'
  | 'closed'
  | 'unverified_homepage'
  | 'unavailable'
  | 'cancelled';

export interface ClassifiedUrl {
  url: string;
  kind: ApplyPortalKind;
  hostname: string;
  isHttps: boolean;
  isOfficialDomain: boolean;
  isAggregator: boolean;
  isPdf: boolean;
  isBareHomepage: boolean;
  label: string;
  warning?: string;
}

export interface ApplyFlowAssessment {
  state: ApplyButtonState;
  primaryLabel: string;
  canDirectApply: boolean;
  primaryUrl: string | null;
  statusMessage: string;
  officialApplication: ClassifiedUrl | null;
  officialNotification: ClassifiedUrl | null;
  officialPage: ClassifiedUrl | null;
  sourceReference: ClassifiedUrl | null;
  authenticity: ReturnType<typeof checkRecruitmentAuthenticity> | null;
}

export interface ReadinessChecklistItem {
  id: string;
  label: string;
  detail: string;
  sourceField: string;
}

const AGGREGATOR_DOMAINS = [
  'freejobalert.com',
  'sarkariresult.com',
  'sarkariresults.info',
  'indgovtjobs.in',
  'jagranjosh.com',
  'testbook.com',
  'adda247.com',
  'fresherslive.com',
  'jobriya.in',
  'employmentnews-alert.com',
  'sarkarinaukri.com',
  'naukri.com',
  'indeed.com',
  'linkedin.com',
  'shine.com',
  'foundit.in',
  'prepp.in',
  'careerpower.in',
  'oliveboard.in',
  'govcareer.onrender.com',
  'govcarrer-1.onrender.com',
];

const OFFICIAL_SUFFIXES = ['.gov.in', '.nic.in', '.res.in', '.ac.in', '.edu.in', '.org.in', '.mil.in'];

const KNOWN_OFFICIAL_HOSTS = [
  'sbi.co.in',
  'ibps.in',
  'ongcindia.com',
  'ntpc.co.in',
  'iocl.com',
  'bhel.com',
  'powergrid.in',
  'hal-india.co.in',
  'rbi.org.in',
  'nabard.org',
  'sebi.gov.in',
  'afcat.cdac.in',
  'joinindiancoastguard.cdac.in',
  'railnet.gov.in',
  'indianrailways.gov.in',
  'rrbapply.gov.in',
  'ssc.gov.in',
  'upsc.gov.in',
  'upsconline.nic.in',
  'joinindianarmy.nic.in',
  'joinindiannavy.gov.in',
  'agnipathvayu.cdac.in',
  'licindia.in',
  'newindia.co.in',
  'coalindia.in',
  'sail.co.in',
  'gailonline.com',
  'hpcl.co.in',
  'bharatpetroleum.in',
  'isro.gov.in',
  'drdo.gov.in',
  'barc.gov.in',
];

const DIRECT_APPLY_PATH_RE =
  /(apply|registration|register|online[-_]?form|application[-_]?form|candidate[-_]?login|login|recruitment[-_]?portal|onlineapply|submit|form\/|portal\/|eservice|e-?recruit|careers?\/jobs\/|opportunities\/)/i;

const LISTING_PATH_RE = /(recruit|career|vacanc|notif|advt|jobs?|circular|notice|tender|news|announcement|opening)/i;

export function classifyUrl(rawUrl: string | undefined | null): ClassifiedUrl | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      url: trimmed,
      kind: 'invalid_or_missing',
      hostname: '',
      isHttps: false,
      isOfficialDomain: false,
      isAggregator: false,
      isPdf: false,
      isBareHomepage: false,
      label: 'Invalid URL',
      warning: 'The recorded link is not a valid web address.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      url: trimmed,
      kind: 'invalid_or_missing',
      hostname: parsed.hostname.toLowerCase(),
      isHttps: false,
      isOfficialDomain: false,
      isAggregator: false,
      isPdf: false,
      isBareHomepage: false,
      label: 'Unsupported protocol',
      warning: 'Only HTTPS/HTTP web links are permitted.',
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = (parsed.pathname || '/').trim();
  const fullPath = `${pathname}${parsed.search}${parsed.hash}`.toLowerCase();
  const isHttps = parsed.protocol === 'https:';
  const isAggregator = AGGREGATOR_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  const isOfficialDomain =
    !isAggregator &&
    (OFFICIAL_SUFFIXES.some((s) => hostname.endsWith(s)) ||
      KNOWN_OFFICIAL_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`)));
  const isPdf = /\.pdf($|\?)/i.test(pathname) || /\.pdf($|&)/i.test(parsed.search);
  const normalizedPath = pathname.replace(/\/+$/, '');
  const hasMeaningfulHash = parsed.hash && parsed.hash.replace(/^#\/?/, '').trim().length > 1;
  const isDedicatedApplyHost =
    hostname === 'rrbapply.gov.in' ||
    hostname === 'upsconline.nic.in' ||
    hostname === 'ibpsonline.ibps.in' ||
    hostname === 'ssc.gov.in' ||
    hostname === 'agnipathvayu.cdac.in' ||
    hostname === 'afcat.cdac.in' ||
    hostname === 'joinindiancoastguard.cdac.in' ||
    hostname === 'recruitment.nta.nic.in';
  const isBareHomepage =
    (normalizedPath === '' || /^\/(en|hi|home|index(\.html?|\.php|\.aspx?)?)$/i.test(normalizedPath)) &&
    !parsed.search &&
    !hasMeaningfulHash;

  if (isAggregator) {
    return {
      url: parsed.toString(),
      kind: 'third_party_aggregator',
      hostname,
      isHttps,
      isOfficialDomain: false,
      isAggregator: true,
      isPdf,
      isBareHomepage,
      label: 'Third-Party Reference Article',
      warning: `Points to aggregator/external reference (${hostname}), not the authority's official application portal.`,
    };
  }

  if (isPdf) {
    return {
      url: parsed.toString(),
      kind: 'official_pdf',
      hostname,
      isHttps,
      isOfficialDomain,
      isAggregator: false,
      isPdf: true,
      isBareHomepage: false,
      label: isOfficialDomain ? 'Official Notification PDF' : 'External Notification PDF',
      warning: isOfficialDomain
        ? 'This link opens a PDF notice, not an online application submission form.'
        : 'PDF hosted on a non-government domain — verify authenticity carefully.',
    };
  }

  if (isDedicatedApplyHost && (DIRECT_APPLY_PATH_RE.test(fullPath) || hasMeaningfulHash || !isBareHomepage)) {
    return {
      url: parsed.toString(),
      kind: 'direct_apply_portal',
      hostname,
      isHttps,
      isOfficialDomain: true,
      isAggregator: false,
      isPdf: false,
      isBareHomepage: false,
      label: 'Verified Official Apply Portal',
    };
  }

  if (isBareHomepage) {
    return {
      url: parsed.toString(),
      kind: 'official_homepage',
      hostname,
      isHttps,
      isOfficialDomain,
      isAggregator: false,
      isPdf: false,
      isBareHomepage: true,
      label: isOfficialDomain ? 'Official Authority Homepage' : 'Organisation Homepage (Unverified)',
      warning:
        'This points to a general website homepage rather than a verified direct application form. Open the homepage and navigate to Recruitment / Careers.',
    };
  }

  // Dedicated application subdomain (e.g. rrbapply.gov.in, upsconline.nic.in, ibpsonline.ibps.in, examsonline...)
  const isApplySubdomain = /(apply|online|registration|recruit|exams|portal|careers)\./i.test(hostname);
  if ((isOfficialDomain && (DIRECT_APPLY_PATH_RE.test(fullPath) || isApplySubdomain)) || (isApplySubdomain && DIRECT_APPLY_PATH_RE.test(fullPath))) {
    return {
      url: parsed.toString(),
      kind: 'direct_apply_portal',
      hostname,
      isHttps,
      isOfficialDomain,
      isAggregator: false,
      isPdf: false,
      isBareHomepage: false,
      label: isOfficialDomain ? 'Verified Official Apply Portal' : 'Direct Application Link',
    };
  }

  if (isOfficialDomain && LISTING_PATH_RE.test(fullPath)) {
    return {
      url: parsed.toString(),
      kind: 'official_listing',
      hostname,
      isHttps,
      isOfficialDomain: true,
      isAggregator: false,
      isPdf: false,
      isBareHomepage: false,
      label: 'Official Recruitment Page',
      warning: 'Opens the official recruitment notice/listing page — locate the Apply Online link for this advertisement number inside.',
    };
  }

  return {
    url: parsed.toString(),
    kind: isOfficialDomain ? 'official_listing' : 'official_homepage',
    hostname,
    isHttps,
    isOfficialDomain,
    isAggregator: false,
    isPdf: false,
    isBareHomepage: false,
    label: isOfficialDomain ? 'Official Portal Link' : 'Unverified External Link',
    warning: isOfficialDomain
      ? 'Confirm this matches the exact advertisement number before submitting details.'
      : 'This domain does not match known .gov.in/.nic.in/PSU patterns. Cross-check directly from the organisation website.',
  };
}

export function assessApplyFlow(rec: Recruitment, referenceDateIST?: string): ApplyFlowAssessment {
  const todayIST = referenceDateIST || getTodayIST();
  const lifecycle = computeLifecycleState(rec, todayIST);

  const rawApply = classifyUrl(rec.officialApplyUrl);
  const rawPdf = classifyUrl(rec.officialPdfUrl);
  const rawPage = classifyUrl(rec.officialPageUrl);
  const rawSource = classifyUrl(rec.sourceUrl);

  // Separate notification PDF from application portal strictly
  const officialNotification: ClassifiedUrl | null =
    rawPdf && rawPdf.kind === 'official_pdf'
      ? rawPdf
      : rawApply && rawApply.kind === 'official_pdf'
      ? rawApply
      : rawPage && rawPage.kind === 'official_pdf'
      ? rawPage
      : null;

  // True official application link (never aggregators or PDFs)
  const officialApplication: ClassifiedUrl | null =
    rawApply && !rawApply.isAggregator && !rawApply.isPdf && rawApply.kind !== 'invalid_or_missing'
      ? rawApply
      : rawPage && rawPage.kind === 'direct_apply_portal'
      ? rawPage
      : null;

  // Official non-aggregator page (homepage or listing)
  const officialPage: ClassifiedUrl | null =
    rawPage && !rawPage.isAggregator && rawPage.kind !== 'invalid_or_missing' && rawPage.kind !== 'official_pdf'
      ? rawPage
      : rawApply && !rawApply.isAggregator && rawApply.kind !== 'invalid_or_missing' && rawApply.kind !== 'official_pdf'
      ? rawApply
      : null;

  // Keep aggregator / source reference strictly separated
  const sourceReference: ClassifiedUrl | null =
    rawSource && rawSource.kind !== 'invalid_or_missing'
      ? rawSource
      : rawPage && rawPage.isAggregator
      ? rawPage
      : null;

  const authenticityTarget = officialApplication?.url || officialPage?.url || officialNotification?.url || sourceReference?.url || '';
  const authenticity = authenticityTarget
    ? checkRecruitmentAuthenticity({
        url: authenticityTarget,
        advtNo: rec.advtNo,
      })
    : null;

  if (lifecycle.computedStatus === 'cancelled') {
    return {
      state: 'cancelled',
      primaryLabel: 'Recruitment Cancelled',
      canDirectApply: false,
      primaryUrl: null,
      statusMessage: 'This recruitment has been marked cancelled. Refer to the official notification for corrigendum details.',
      officialApplication,
      officialNotification,
      officialPage,
      sourceReference,
      authenticity,
    };
  }

  if (lifecycle.isArchived || lifecycle.computedStatus === 'closed' || lifecycle.computedStatus === 'expired') {
    return {
      state: 'closed',
      primaryLabel: 'Applications Closed',
      canDirectApply: false,
      primaryUrl: null,
      statusMessage: `Deadline passed (${lifecycle.effectiveDeadline || 'closed'} IST). Online submission is no longer active.`,
      officialApplication,
      officialNotification,
      officialPage,
      sourceReference,
      authenticity,
    };
  }

  const startDate = (rec.startDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate > todayIST) {
    return {
      state: 'opening_soon',
      primaryLabel: `Opening Soon (${startDate})`,
      canDirectApply: false,
      primaryUrl: officialApplication?.url || officialPage?.url || null,
      statusMessage: `Applications are scheduled to open on ${startDate}. You can save this vacancy or review the official notice now.`,
      officialApplication,
      officialNotification,
      officialPage,
      sourceReference,
      authenticity,
    };
  }

  // Verified direct application portal
  if (officialApplication && officialApplication.kind === 'direct_apply_portal') {
    return {
      state: 'open',
      primaryLabel: 'Apply on Official Portal',
      canDirectApply: true,
      primaryUrl: officialApplication.url,
      statusMessage: `Verified direct link on ${officialApplication.hostname}. Submitting always happens on the authority's portal — return here to confirm you applied.`,
      officialApplication,
      officialNotification,
      officialPage,
      sourceReference,
      authenticity,
    };
  }

  // Homepage or general official recruitment page (NOT a direct form!)
  if (
    (officialApplication && (officialApplication.kind === 'official_homepage' || officialApplication.kind === 'official_listing')) ||
    (officialPage && (officialPage.kind === 'official_homepage' || officialPage.kind === 'official_listing'))
  ) {
    const target = officialApplication || officialPage!;
    return {
      state: 'unverified_homepage',
      primaryLabel: 'Open Authority Website (Manual Navigation)',
      canDirectApply: false,
      primaryUrl: target.url,
      statusMessage:
        target.kind === 'official_homepage'
          ? `Only the organisation homepage (${target.hostname}) is recorded — no verified direct application form URL is available yet. Open the website and locate Recruitment / Careers${rec.advtNo ? ` for Advt ${rec.advtNo}` : ''}.`
          : `Only the official recruitment listing (${target.hostname}) is available. Open the page and verify the exact Apply Online link for this post.`,
      officialApplication,
      officialNotification,
      officialPage,
      sourceReference,
      authenticity,
    };
  }

  return {
    state: 'unavailable',
    primaryLabel: 'Direct Official Link Not Verified',
    canDirectApply: false,
    primaryUrl: null,
    statusMessage: sourceReference?.isAggregator
      ? `Only a third-party reference (${sourceReference.hostname}) is currently recorded for this notice. We never pass aggregator links as official Apply buttons — check the authority's official website directly.`
      : 'No verified official application URL is attached to this notice yet. Check the official notification PDF or organisation portal directly.',
    officialApplication,
    officialNotification,
    officialPage,
    sourceReference,
    authenticity,
  };
}

/**
 * Builds an honest, vacancy-grounded Application Readiness Checklist.
 * Only lists items actually supported by the recruitment record fields (never invents photo KB or PDF pixel specs).
 */
export function buildReadinessChecklist(rec: Recruitment): ReadinessChecklistItem[] {
  const items: ReadinessChecklistItem[] = [];

  if (rec.minQualification || rec.qualificationDetail) {
    items.push({
      id: 'qualification',
      label: `Qualification Proof (${rec.minQualification || 'As notified'})`,
      detail: rec.qualificationDetail || `Confirm you hold ${rec.minQualification} or equivalent recognized qualification before applying.`,
      sourceField: 'qualification',
    });
  }

  if (rec.minAge || rec.maxAge || rec.ageCutoffDate) {
    items.push({
      id: 'age',
      label: 'Age / Date of Birth Proof',
      detail: `Notified age range: ${rec.minAge ?? '—'} to ${rec.maxAge ?? '—'} years${rec.ageCutoffDate ? ` (as on ${rec.ageCutoffDate})` : ''}. Keep Class 10th / DOB certificate ready.`,
      sourceField: 'age',
    });
  }

  if (rec.ageRelaxationNote) {
    items.push({
      id: 'category',
      label: 'Category / Reservation Certificate (if claiming)',
      detail: rec.ageRelaxationNote,
      sourceField: 'ageRelaxationNote',
    });
  }

  if (rec.experienceYears && rec.experienceYears > 0) {
    items.push({
      id: 'experience',
      label: `Experience Proof (${rec.experienceYears}+ year(s))`,
      detail: 'Keep employment/experience certificates or NOC ready per the official advertisement.',
      sourceField: 'experienceYears',
    });
  }

  if (rec.applicationFee) {
    items.push({
      id: 'fee',
      label: 'Application Fee Readiness',
      detail: `Notified fee: ${rec.applicationFee}. Pay only inside the official portal payment gateway (never personal UPI).`,
      sourceField: 'applicationFee',
    });
  }

  if (rec.advtNo) {
    items.push({
      id: 'advt',
      label: `Verify Advertisement Number (${rec.advtNo})`,
      detail: 'Confirm the advertisement number on the official form matches this notice before submission.',
      sourceField: 'advtNo',
    });
  }

  if (rec.selectionProcess) {
    items.push({
      id: 'selection',
      label: 'Review Selection Process',
      detail: rec.selectionProcess,
      sourceField: 'selectionProcess',
    });
  }

  const effDeadline = rec.effectiveDeadline || rec.deadline;
  if (effDeadline) {
    items.push({
      id: 'deadline',
      label: `Submit Before Deadline (${effDeadline} IST)`,
      detail: 'Keep final application confirmation page / registration ID saved after submission.',
      sourceField: 'deadline',
    });
  }

  return items;
}
