import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { getTodayIST } from '../src/lib/lifecycle.ts';
import type {
  ExamCalendarMonitorSnapshot,
  ExamDateCertainty,
  ExamDateHistoryEntry,
  ExamEvent,
  ExamNoticeDetection,
  ExamNotificationQueueItem,
  ExamScheduleStatus,
  ExamSourceRegistryItem,
  LiveExaminationRecord,
} from '../src/types/govcareer.ts';
import type { VerifiedAdminContext } from './adminApi.ts';
import { dispatchFcmTopicMessage, getFcmStatus } from './fcmService.ts';
import { fetchSafePublic, isSafePublicUrl } from './upstreamSync.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_DIR = process.env.EXAM_STATE_DIR
  ? path.resolve(process.env.EXAM_STATE_DIR)
  : path.resolve(__dirname, '..', 'data');
const STATE_FILE = path.join(STATE_DIR, 'exam_calendar_state.json');

const BASELINE_VERIFIED_ISO = '2027-01-01T08:00:00.000Z';
const NOT_ANNOUNCED = 'Not yet announced by the conducting authority.';

interface PersistedExamState {
  version: number;
  lastRunAt: string | null;
  lastFullRefreshAt: string | null;
  newlyDetectedNotices: number;
  confirmedScheduleChanges: number;
  extractionFailures: number;
  duplicatesSkipped: number;
  exams: LiveExaminationRecord[];
  sources: ExamSourceRegistryItem[];
  detections: ExamNoticeDetection[];
  notificationQueue: ExamNotificationQueueItem[];
  seenDocHashes: string[];
  seenDedupeKeys: string[];
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function buildBaselineSources(): ExamSourceRegistryItem[] {
  return [
    {
      id: 'src-gate-2027',
      name: 'GATE 2027 Official Portal (IIT Madras)',
      authority: 'IIT Madras (GATE 2027 Organising Institute)',
      authorityKey: 'GATE',
      category: 'GATE & Entrance Exams',
      url: 'https://gate2027.iitm.ac.in/',
      tier: '30m',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official IIT Madras organising portal & PDF brochure only',
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      lastSuccessAt: BASELINE_VERIFIED_ISO,
      lastHttpStatus: 200,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-nta-cuet-pg',
      name: 'NTA CUET-PG 2027 Portal',
      authority: 'National Testing Agency (NTA)',
      authorityKey: 'NTA',
      category: 'GATE & Entrance Exams',
      url: 'https://nta.gov.in/exams/cuet-pg/',
      tier: '30m',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official nta.gov.in / nta.ac.in public notices & information bulletin',
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      lastSuccessAt: BASELINE_VERIFIED_ISO,
      lastHttpStatus: 200,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-nta-cuet-ug',
      name: 'NTA CUET-UG 2027 Portal',
      authority: 'National Testing Agency (NTA)',
      authorityKey: 'NTA',
      category: 'GATE & Entrance Exams',
      url: 'https://examination.nta.gov.in/exams/cuet/',
      tier: '2h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official examination.nta.gov.in notices only',
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      lastSuccessAt: BASELINE_VERIFIED_ISO,
      lastHttpStatus: 200,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-upsc-calendar',
      name: 'UPSC Annual Examination Calendar',
      authority: 'Union Public Service Commission (UPSC)',
      authorityKey: 'UPSC',
      category: 'Central Government',
      url: 'https://upsc.gov.in/examination-calendar/',
      tier: '2h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official upsc.gov.in annual calendar PDF & corrigendum notices',
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      lastSuccessAt: BASELINE_VERIFIED_ISO,
      lastHttpStatus: 200,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-ssc-portal',
      name: 'SSC Official Portal & Exam Calendar',
      authority: 'Staff Selection Commission (SSC)',
      authorityKey: 'SSC',
      category: 'UPSC, SSC & State PSC',
      url: 'https://ssc.gov.in/',
      tier: '30m',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official ssc.gov.in Tentative Calendar & Latest News PDF notices',
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      lastSuccessAt: BASELINE_VERIFIED_ISO,
      lastHttpStatus: 200,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-ibps-portal',
      name: 'IBPS Official Calendar & CRP Notices',
      authority: 'Institute of Banking Personnel Selection (IBPS)',
      authorityKey: 'IBPS',
      category: 'Banking & Insurance',
      url: 'https://www.ibps.in/',
      tier: '2h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official ibps.in Tentative Calendar PDF & CRP notifications',
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      lastSuccessAt: BASELINE_VERIFIED_ISO,
      lastHttpStatus: 200,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-sbi-careers',
      name: 'SBI Careers Official Portal',
      authority: 'State Bank of India (SBI)',
      authorityKey: 'SBI',
      category: 'Banking & Insurance',
      url: 'https://sbi.co.in/web/careers',
      tier: '2h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official sbi.co.in/web/careers recruitment notices only',
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastHttpStatus: 0,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-rrb-portal',
      name: 'Railway Recruitment Board (RRB) Official Notices',
      authority: 'Ministry of Railways (RRB / RRC)',
      authorityKey: 'RRB',
      category: 'Railways',
      url: 'https://indianrailways.gov.in/railwayboard/view_section.jsp?lang=0&id=0,7,1281',
      tier: '2h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official indianrailways.gov.in / rrbcdg.gov.in CEN notices',
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastHttpStatus: 0,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-defence-upsc',
      name: 'Defence Exams (NDA / CDS / CAPF via UPSC)',
      authority: 'UPSC / Ministry of Defence',
      authorityKey: 'Defence',
      category: 'Defence',
      url: 'https://upsc.gov.in/examinations/active-exams',
      tier: '24h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official upsc.gov.in & joinindianarmy.nic.in / afcat.cdac.in notices',
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastHttpStatus: 0,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-iisc-iits',
      name: 'IITs & IISc Postgraduate Entrance Notices',
      authority: 'IISc Bengaluru & IITs',
      authorityKey: 'IITs',
      category: 'GATE & Entrance Exams',
      url: 'https://iisc.ac.in/admissions/',
      tier: '24h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official iisc.ac.in & IIT admission portals',
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastHttpStatus: 0,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-state-psc',
      name: 'State Public Service Commissions Index (UPPSC / MPSC / APPSC)',
      authority: 'State Public Service Commissions',
      authorityKey: 'State PSC',
      category: 'State Government',
      url: 'https://uppsc.up.nic.in/',
      tier: '24h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Individual official state PSC portals (.gov.in / .nic.in)',
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastHttpStatus: 0,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
    {
      id: 'src-state-entrance',
      name: 'NTA Official Public Notices Archive',
      authority: 'National Testing Agency (NTA)',
      authorityKey: 'NTA',
      category: 'GATE & Entrance Exams',
      url: 'https://www.nta.ac.in/NoticeBoardArchive',
      tier: '2h',
      respectsRobotsTxt: true,
      verificationPolicy: 'Official nta.ac.in PDF notice board archive',
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastHttpStatus: 0,
      lastContentHash: '',
      consecutiveFailures: 0,
      lastError: '',
      robotsAllowed: null,
      noticesDetectedCount: 0,
    },
  ];
}

function buildBaselineExams(): LiveExaminationRecord[] {
  return [
    {
      id: 'exam-gate-2027',
      name: 'GATE 2027 (Graduate Aptitude Test in Engineering)',
      shortName: 'GATE 2027',
      yearSession: '2027',
      conductingAuthority: 'IIT Madras (Organising Institute) & IISc/IITs',
      authorityKey: 'GATE',
      category: 'GATE & Entrance Exams',
      qualifications: ['Graduate', 'B.E./B.Tech', 'M.Sc', 'Final Year UG'],
      officialNotificationDate: '',
      applicationStartDate: '',
      applicationEndDate: '',
      applicationWindowText: NOT_ANNOUNCED,
      lateApplicationWindowText: '',
      correctionWindowText: '',
      correctionStartDate: '',
      correctionEndDate: '',
      admitCardDate: '',
      admitCardStatus: 'unannounced',
      examStartDate: '2027-02-06',
      examEndDate: '2027-02-21',
      examDatesText: '6, 7, 13, 14, 20 and 21 February 2027',
      examCertainty: 'confirmed',
      answerKeyDate: '',
      answerKeyStatus: 'unannounced',
      resultDate: '19 March 2027',
      resultStatus: 'confirmed',
      officialNotificationUrl: 'https://gate2027.iitm.ac.in/',
      officialApplicationUrl: '',
      officialCalendarUrl: 'https://gate2027.iitm.ac.in/',
      verificationStatus: 'confirmed',
      scheduleStatus: 'EXAMINATION SCHEDULED',
      lastVerifiedAt: BASELINE_VERIFIED_ISO,
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      sourcePublicationDate: '2026',
      lastSourceUpdate: BASELINE_VERIFIED_ISO,
      sourceDocumentHash: '',
      scheduleRevised: false,
      revisionNote: '',
      instructions:
        'Forenoon (9:30 AM – 12:30 PM IST) and Afternoon (2:30 PM – 5:30 PM IST) weekend sessions per gate2027.iitm.ac.in. Admit card download date has not yet been announced in the cited official schedule. Used for M.Tech/PhD admissions and participating PSU recruitments.',
      notAnnouncedReason: 'Admit card release date and answer-key date are not yet announced by IIT Madras.',
      pendingAdminReview: false,
      isAiExtracted: false,
      dateHistory: [],
      syllabusTopics: [
        'Engineering Mathematics',
        'General Aptitude',
        'Core Engineering Discipline Paper',
        'Numerical & Analytical Reasoning',
      ],
    },
    {
      id: 'exam-cuet-pg-2027',
      name: 'CUET-PG 2027 (Common University Entrance Test — Postgraduate)',
      shortName: 'CUET-PG 2027',
      yearSession: '2027',
      conductingAuthority: 'National Testing Agency (NTA)',
      authorityKey: 'NTA',
      category: 'GATE & Entrance Exams',
      qualifications: ['Graduate', 'Final Year UG'],
      officialNotificationDate: '2026-12-21',
      applicationStartDate: '2026-12-21',
      applicationEndDate: '2027-01-11',
      applicationWindowText: '21 December 2026 to 11 January 2027 (up to 11:50 PM IST)',
      lateApplicationWindowText: '12 January 2027 to 15 January 2027 (with late fee)',
      correctionWindowText: '16 January 2027 to 18 January 2027',
      correctionStartDate: '2027-01-16',
      correctionEndDate: '2027-01-18',
      admitCardDate: '',
      admitCardStatus: 'unannounced',
      examStartDate: '2027-03-02',
      examEndDate: '2027-03-31',
      examDatesText: '2 March 2027 onwards (2–5, 8–9, 12, 15–19, 24–25, 29–31 March 2027)',
      examCertainty: 'confirmed',
      answerKeyDate: '',
      answerKeyStatus: 'unannounced',
      resultDate: '',
      resultStatus: 'unannounced',
      officialNotificationUrl: 'https://nta.gov.in/exams/cuet-pg/',
      officialApplicationUrl: 'https://nta.gov.in/exams/cuet-pg/',
      officialCalendarUrl: 'https://nta.ac.in/',
      verificationStatus: 'confirmed',
      scheduleStatus: 'APPLICATION OPEN',
      lastVerifiedAt: BASELINE_VERIFIED_ISO,
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      sourcePublicationDate: '2026-12-21',
      lastSourceUpdate: BASELINE_VERIFIED_ISO,
      sourceDocumentHash: '',
      scheduleRevised: false,
      revisionNote: '',
      instructions:
        'Standard registration closes 11 January 2027 (11:50 PM IST). Late fee submission runs 12–15 January 2027; correction window runs 16–18 January 2027. Official admit-card and result dates are not yet announced on nta.gov.in.',
      notAnnouncedReason: 'Admit-card release date, provisional answer key, and result date are not yet announced by NTA.',
      pendingAdminReview: false,
      isAiExtracted: false,
      dateHistory: [],
      syllabusTopics: [
        'Domain-Specific Postgraduate Subject',
        'Language Comprehension',
        'Analytical & General Aptitude (where applicable)',
      ],
    },
    {
      id: 'exam-cuet-ug-2027',
      name: 'CUET-UG 2027 (Common University Entrance Test — Undergraduate)',
      shortName: 'CUET-UG 2027',
      yearSession: '2027',
      conductingAuthority: 'National Testing Agency (NTA)',
      authorityKey: 'NTA',
      category: 'GATE & Entrance Exams',
      qualifications: ['12th Pass', 'Appearing Class 12'],
      officialNotificationDate: '',
      applicationStartDate: '',
      applicationEndDate: '',
      applicationWindowText: 'Published window: February–March 2027 (exact dates not yet announced)',
      lateApplicationWindowText: '',
      correctionWindowText: '',
      correctionStartDate: '',
      correctionEndDate: '',
      admitCardDate: '',
      admitCardStatus: 'unannounced',
      examStartDate: '',
      examEndDate: '',
      examDatesText: 'Published window: May–June 2027 (exact dates not yet announced)',
      examCertainty: 'tentative',
      answerKeyDate: '',
      answerKeyStatus: 'unannounced',
      resultDate: '',
      resultStatus: 'unannounced',
      officialNotificationUrl: 'https://examination.nta.gov.in/exams/cuet/',
      officialApplicationUrl: '',
      officialCalendarUrl: 'https://examination.nta.gov.in/exams/cuet/',
      verificationStatus: 'tentative',
      scheduleStatus: 'TENTATIVE',
      lastVerifiedAt: BASELINE_VERIFIED_ISO,
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      sourcePublicationDate: '2026',
      lastSourceUpdate: BASELINE_VERIFIED_ISO,
      sourceDocumentHash: '',
      scheduleRevised: false,
      revisionNote: '',
      instructions:
        'Application (February–March 2027) and Examination (May–June 2027) are published planning windows only, not confirmed individual exam dates. Detailed subject-wise dates will appear after NTA publishes the CUET-UG 2027 Information Bulletin.',
      notAnnouncedReason: 'Exact notification, registration dates, individual subject exam dates, admit card, and result dates are not yet announced by NTA.',
      pendingAdminReview: false,
      isAiExtracted: false,
      dateHistory: [],
      syllabusTopics: [
        'Section IA/IB Languages',
        'Domain Subjects (Class 12 NCERT scope)',
        'General Test (GK, Quantitative Reasoning, Logical Ability)',
      ],
    },
    {
      id: 'exam-upsc-cse-2027',
      name: 'UPSC Civil Services Preliminary Examination 2027',
      shortName: 'UPSC CSE 2027',
      yearSession: '2027',
      conductingAuthority: 'Union Public Service Commission (UPSC)',
      authorityKey: 'UPSC',
      category: 'Central Government',
      qualifications: ['Graduate', 'Final Year UG'],
      officialNotificationDate: '2027-01-13',
      applicationStartDate: '2027-01-13',
      applicationEndDate: '2027-02-02',
      applicationWindowText: '13 January 2027 to 2 February 2027 (scheduled per UPSC 2027 calendar)',
      lateApplicationWindowText: '',
      correctionWindowText: '',
      correctionStartDate: '',
      correctionEndDate: '',
      admitCardDate: '',
      admitCardStatus: 'unannounced',
      examStartDate: '2027-05-23',
      examEndDate: '2027-05-23',
      examDatesText: '23 May 2027 (Prelims) · Mains begins 20 August 2027 (5 days)',
      examCertainty: 'confirmed',
      answerKeyDate: '',
      answerKeyStatus: 'unannounced',
      resultDate: '',
      resultStatus: 'unannounced',
      officialNotificationUrl: 'https://upsc.gov.in/examination-calendar/',
      officialApplicationUrl: '',
      officialCalendarUrl: 'https://upsc.gov.in/examination-calendar/',
      verificationStatus: 'confirmed',
      scheduleStatus: 'EXAMINATION SCHEDULED',
      lastVerifiedAt: BASELINE_VERIFIED_ISO,
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      sourcePublicationDate: '2026',
      lastSourceUpdate: BASELINE_VERIFIED_ISO,
      sourceDocumentHash: '',
      scheduleRevised: false,
      revisionNote: '',
      instructions:
        'Published in the UPSC Annual Examination Calendar 2027 (note: UPSC specifies calendar dates are liable to alteration if circumstances warrant). Indian Forest Service (Prelims) 2027 is conducted jointly on 23 May 2027. Apply link will activate only after the official notification releases on 13 January 2027.',
      notAnnouncedReason: 'Admit-card download date, official answer key, and Prelims result date are not yet announced by UPSC.',
      pendingAdminReview: false,
      isAiExtracted: false,
      dateHistory: [],
      syllabusTopics: [
        'Indian Polity & Constitution',
        'Modern Indian History & Culture',
        'Indian & World Geography',
        'Indian Economy & Social Development',
        'Environment, Ecology & Climate Change',
        'CSAT (Comprehension, Reasoning & Numeracy)',
      ],
    },
    {
      id: 'exam-ssc-cgl-2027',
      name: 'SSC Combined Graduate Level (CGL) Examination 2027',
      shortName: 'SSC CGL 2027',
      yearSession: '2027',
      conductingAuthority: 'Staff Selection Commission (SSC)',
      authorityKey: 'SSC',
      category: 'UPSC, SSC & State PSC',
      qualifications: ['Graduate'],
      officialNotificationDate: '',
      applicationStartDate: '',
      applicationEndDate: '',
      applicationWindowText: 'Not yet announced by SSC',
      lateApplicationWindowText: '',
      correctionWindowText: '',
      correctionStartDate: '',
      correctionEndDate: '',
      admitCardDate: '',
      admitCardStatus: 'unannounced',
      examStartDate: '',
      examEndDate: '',
      examDatesText: 'Not yet announced by SSC',
      examCertainty: 'unannounced',
      answerKeyDate: '',
      answerKeyStatus: 'unannounced',
      resultDate: '',
      resultStatus: 'unannounced',
      officialNotificationUrl: 'https://ssc.gov.in/',
      officialApplicationUrl: '',
      officialCalendarUrl: 'https://ssc.gov.in/',
      verificationStatus: 'unannounced',
      scheduleStatus: 'NOT YET ANNOUNCED',
      lastVerifiedAt: BASELINE_VERIFIED_ISO,
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      sourcePublicationDate: '',
      lastSourceUpdate: BASELINE_VERIFIED_ISO,
      sourceDocumentHash: '',
      scheduleRevised: false,
      revisionNote: '',
      instructions:
        'SSC CGL 2027 notification and exam dates have not yet been published on ssc.gov.in. For reference, the previous cycle (SSC CGL 2026 Tier-I) was conducted 30 September – 30 October 2026. GovCareer monitors ssc.gov.in continuously for the official 2027 Tentative Calendar.',
      notAnnouncedReason: 'Not yet announced by SSC.',
      pendingAdminReview: false,
      isAiExtracted: false,
      dateHistory: [],
      syllabusTopics: [
        'Quantitative Aptitude',
        'General Intelligence & Reasoning',
        'English Comprehension',
        'General Awareness & Computer Proficiency',
      ],
    },
    {
      id: 'exam-ibps-rrb-xv-2027',
      name: 'IBPS CRP RRBs-XV Office Assistant (Clerk) Main Examination 2027',
      shortName: 'IBPS RRB-XV Mains 2027',
      yearSession: '2026–2027 Cycle',
      conductingAuthority: 'Institute of Banking Personnel Selection (IBPS)',
      authorityKey: 'IBPS',
      category: 'Banking & Insurance',
      qualifications: ['Graduate'],
      officialNotificationDate: '',
      applicationStartDate: '',
      applicationEndDate: '',
      applicationWindowText: 'Registration concluded for 2026–2027 cycle (CRP-XVII 2027–28 not yet announced)',
      lateApplicationWindowText: '',
      correctionWindowText: '',
      correctionStartDate: '',
      correctionEndDate: '',
      admitCardDate: '',
      admitCardStatus: 'unannounced',
      examStartDate: '2027-01-30',
      examEndDate: '2027-01-30',
      examDatesText: '30 January 2027 (Main Exam — IBPS 2026–2027 Tentative Calendar)',
      examCertainty: 'tentative',
      answerKeyDate: '',
      answerKeyStatus: 'unannounced',
      resultDate: '',
      resultStatus: 'unannounced',
      officialNotificationUrl: 'https://www.ibps.in/',
      officialApplicationUrl: '',
      officialCalendarUrl: 'https://www.ibps.in/',
      verificationStatus: 'tentative',
      scheduleStatus: 'TENTATIVE',
      lastVerifiedAt: BASELINE_VERIFIED_ISO,
      lastCheckedAt: BASELINE_VERIFIED_ISO,
      sourcePublicationDate: '2026',
      lastSourceUpdate: BASELINE_VERIFIED_ISO,
      sourceDocumentHash: '',
      scheduleRevised: false,
      revisionNote: '',
      instructions:
        'Listed in the official IBPS 2026–2027 Tentative Calendar. The upcoming CRP PO / Clerk 2027–2028 (CRP-XVII) annual calendar has not yet been announced by IBPS.',
      notAnnouncedReason: 'Admit-card release date, result date, and CRP-XVII (2027–28) cycle dates are not yet announced by IBPS.',
      pendingAdminReview: false,
      isAiExtracted: false,
      dateHistory: [],
      syllabusTopics: [
        'Reasoning Ability',
        'Numerical Ability',
        'General & Financial Awareness',
        'English / Hindi Language',
        'Computer Knowledge',
      ],
    },
  ];
}

function defaultState(): PersistedExamState {
  return {
    version: 1,
    lastRunAt: BASELINE_VERIFIED_ISO,
    lastFullRefreshAt: BASELINE_VERIFIED_ISO,
    newlyDetectedNotices: 0,
    confirmedScheduleChanges: 0,
    extractionFailures: 0,
    duplicatesSkipped: 0,
    exams: buildBaselineExams(),
    sources: buildBaselineSources(),
    detections: [],
    notificationQueue: [],
    seenDocHashes: [],
    seenDedupeKeys: [],
  };
}

let state: PersistedExamState = defaultState();
let schedulerStarted = false;
let activeCheckInFlight: Promise<unknown> | null = null;

function ensureStateLoaded(): void {
  if (!fs.existsSync(STATE_DIR)) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
  }
  if (!fs.existsSync(STATE_FILE)) {
    state = defaultState();
    persistState();
    return;
  }
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedExamState>;
    if (Array.isArray(parsed.exams) && parsed.exams.length > 0 && Array.isArray(parsed.sources)) {
      state = {
        version: 1,
        lastRunAt: parsed.lastRunAt || BASELINE_VERIFIED_ISO,
        lastFullRefreshAt: parsed.lastFullRefreshAt || null,
        newlyDetectedNotices: Number(parsed.newlyDetectedNotices || 0),
        confirmedScheduleChanges: Number(parsed.confirmedScheduleChanges || 0),
        extractionFailures: Number(parsed.extractionFailures || 0),
        duplicatesSkipped: Number(parsed.duplicatesSkipped || 0),
        exams: parsed.exams,
        sources: parsed.sources,
        detections: Array.isArray(parsed.detections) ? parsed.detections : [],
        notificationQueue: Array.isArray(parsed.notificationQueue) ? parsed.notificationQueue : [],
        seenDocHashes: Array.isArray(parsed.seenDocHashes) ? parsed.seenDocHashes : [],
        seenDedupeKeys: Array.isArray(parsed.seenDedupeKeys) ? parsed.seenDedupeKeys : [],
      };
    } else {
      state = defaultState();
      persistState();
    }
  } catch {
    state = defaultState();
  }
}

function persistState(): void {
  try {
    if (!fs.existsSync(STATE_DIR)) {
      fs.mkdirSync(STATE_DIR, { recursive: true });
    }
    const tmp = `${STATE_FILE}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error('Failed to persist exam calendar state:', err);
  }
}

function daysBetweenIST(fromDateStr: string, toDateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDateStr) || !/^\d{4}-\d{2}-\d{2}$/.test(toDateStr)) {
    return null;
  }
  const fromMs = Date.parse(`${fromDateStr}T00:00:00+05:30`);
  const toMs = Date.parse(`${toDateStr}T00:00:00+05:30`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.round((toMs - fromMs) / (24 * 60 * 60 * 1000));
}

export function computeLiveExamFields(exam: LiveExaminationRecord, istToday = getTodayIST()): LiveExaminationRecord {
  let scheduleStatus: ExamScheduleStatus = exam.scheduleStatus;

  if (exam.isCancelled) {
    scheduleStatus = 'CANCELLED';
  } else if (exam.isPostponed) {
    scheduleStatus = 'POSTPONED';
  } else if (exam.resultStatus === 'confirmed' && /^\d{4}-\d{2}-\d{2}$/.test(exam.resultDate) && exam.resultDate <= istToday) {
    scheduleStatus = 'RESULT DECLARED';
  } else if (
    exam.admitCardStatus === 'confirmed' &&
    /^\d{4}-\d{2}-\d{2}$/.test(exam.admitCardDate) &&
    exam.admitCardDate <= istToday &&
    (!exam.examEndDate || exam.examEndDate >= istToday)
  ) {
    scheduleStatus = 'ADMIT CARD AVAILABLE';
  } else if (
    exam.applicationStartDate &&
    exam.applicationEndDate &&
    exam.applicationStartDate <= istToday &&
    exam.applicationEndDate >= istToday
  ) {
    const daysLeft = daysBetweenIST(istToday, exam.applicationEndDate);
    scheduleStatus = daysLeft !== null && daysLeft <= 7 ? 'APPLICATION CLOSING SOON' : 'APPLICATION OPEN';
  } else if (exam.examCertainty === 'confirmed' && exam.examStartDate && exam.examStartDate >= istToday) {
    scheduleStatus = 'EXAMINATION SCHEDULED';
  } else if (exam.examCertainty === 'tentative') {
    scheduleStatus = 'TENTATIVE';
  } else if (exam.verificationStatus === 'confirmed') {
    scheduleStatus = 'CONFIRMED';
  } else {
    scheduleStatus = 'NOT YET ANNOUNCED';
  }

  // Pick next important upcoming confirmed milestone for countdown display
  const candidates: Array<{ label: string; dateIso: string; dateDisplay: string }> = [];
  if (exam.officialNotificationDate && exam.officialNotificationDate > istToday) {
    candidates.push({
      label: 'Official Notification',
      dateIso: exam.officialNotificationDate,
      dateDisplay: formatIsoDateHuman(exam.officialNotificationDate),
    });
  }
  if (exam.applicationEndDate && exam.applicationEndDate >= istToday && exam.applicationStartDate <= istToday) {
    candidates.push({
      label: 'Application Closes',
      dateIso: exam.applicationEndDate,
      dateDisplay: formatIsoDateHuman(exam.applicationEndDate),
    });
  }
  if (exam.examStartDate && exam.examStartDate >= istToday && (exam.examCertainty === 'confirmed' || exam.examCertainty === 'tentative')) {
    candidates.push({
      label: exam.examCertainty === 'tentative' ? 'Tentative Exam Date' : 'Examination Starts',
      dateIso: exam.examStartDate,
      dateDisplay: formatIsoDateHuman(exam.examStartDate),
    });
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(exam.resultDate) && exam.resultDate >= istToday) {
    candidates.push({
      label: 'Result Date',
      dateIso: exam.resultDate,
      dateDisplay: formatIsoDateHuman(exam.resultDate),
    });
  }

  candidates.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  const next = candidates[0] || null;
  const daysUntilNext = next ? daysBetweenIST(istToday, next.dateIso) : null;

  return {
    ...exam,
    scheduleStatus,
    nextImportantLabel: next ? next.label : exam.examCertainty === 'tentative' ? 'Published Window' : 'Official Update',
    nextImportantDate: next
      ? next.dateDisplay
      : exam.examDatesText && exam.examDatesText !== NOT_ANNOUNCED
      ? exam.examDatesText
      : exam.notAnnouncedReason || NOT_ANNOUNCED,
    daysUntilNext,
  };
}

function formatIsoDateHuman(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(`${iso}T12:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function getLiveExaminations(filters?: {
  authority?: string;
  category?: string;
  status?: string;
  q?: string;
}): LiveExaminationRecord[] {
  ensureStateLoaded();
  const istToday = getTodayIST();
  let list = state.exams.map((e) => computeLiveExamFields(e, istToday));
  if (filters?.authority && filters.authority !== 'all') {
    const a = filters.authority.toLowerCase();
    list = list.filter((e) => e.authorityKey.toLowerCase() === a || e.conductingAuthority.toLowerCase().includes(a));
  }
  if (filters?.category && filters.category !== 'all') {
    const c = filters.category.toLowerCase();
    list = list.filter((e) => e.category.toLowerCase() === c);
  }
  if (filters?.status && filters.status !== 'all') {
    const s = filters.status.toUpperCase();
    list = list.filter((e) => e.scheduleStatus === s);
  }
  if (filters?.q && filters.q.trim()) {
    const kw = filters.q.trim().toLowerCase();
    list = list.filter(
      (e) =>
        e.name.toLowerCase().includes(kw) ||
        e.shortName.toLowerCase().includes(kw) ||
        e.conductingAuthority.toLowerCase().includes(kw) ||
        e.category.toLowerCase().includes(kw) ||
        e.instructions.toLowerCase().includes(kw)
    );
  }
  return list;
}

export function getLiveExamsAsExamEvents(): ExamEvent[] {
  const exams = getLiveExaminations();
  return exams.map((e) => ({
    id: e.id,
    orgName: e.conductingAuthority,
    title: e.name,
    type: e.scheduleStatus === 'RESULT DECLARED' ? 'result' : e.scheduleStatus === 'ADMIT CARD AVAILABLE' ? 'admit_card' : 'exam',
    category: e.category,
    state: 'All India',
    eventDate: e.examDatesText || NOT_ANNOUNCED,
    officialUrl: e.officialNotificationUrl || e.officialCalendarUrl,
    instructions: e.instructions,
    verificationStatus:
      e.verificationStatus === 'confirmed'
        ? 'verified'
        : e.verificationStatus === 'pending_review'
        ? 'pending_review'
        : 'published',
    createdBy: 'exam-calendar-engine',
    scheduleStatus: e.scheduleStatus,
    applicationWindow: e.applicationWindowText,
    examDateLabel: e.examDatesText,
    resultDateLabel: e.resultDate || NOT_ANNOUNCED,
    lastVerifiedAt: e.lastVerifiedAt,
    scheduleRevised: e.scheduleRevised,
  }));
}

async function checkRobotsAllowed(targetUrl: string): Promise<boolean> {
  try {
    const parsed = new URL(targetUrl);
    const robotsUrl = `${parsed.origin}/robots.txt`;
    if (!isSafePublicUrl(robotsUrl)) return false;
    const res = await fetchSafePublic(robotsUrl, { method: 'GET', timeoutMs: 5000 });
    if (!res.ok) return true;
    const text = (await res.text()).slice(0, 20_000);
    const lines = text.split(/\r?\n/);
    let appliesToAll = false;
    for (const rawLine of lines) {
      const line = rawLine.split('#')[0].trim();
      if (!line) continue;
      if (/^user-agent:\s*\*/i.test(line)) {
        appliesToAll = true;
      } else if (/^user-agent:/i.test(line)) {
        appliesToAll = false;
      } else if (appliesToAll && /^disallow:\s*(.+)$/i.test(line)) {
        const rulePath = /^disallow:\s*(.+)$/i.exec(line)?.[1]?.trim() || '';
        if (rulePath === '/' || (rulePath.length > 1 && parsed.pathname.startsWith(rulePath))) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return true;
  }
}

async function queueNotificationEvent(params: {
  exam: LiveExaminationRecord;
  eventType: ExamNotificationQueueItem['eventType'];
  title: string;
  body: string;
  dedupeKey: string;
}): Promise<ExamNotificationQueueItem | null> {
  if (state.seenDedupeKeys.includes(params.dedupeKey)) {
    state.duplicatesSkipped += 1;
    return null;
  }
  state.seenDedupeKeys = [params.dedupeKey, ...state.seenDedupeKeys].slice(0, 500);

  const item: ExamNotificationQueueItem = {
    id: `enotif-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    dedupeKey: params.dedupeKey,
    examId: params.exam.id,
    examName: params.exam.shortName,
    eventType: params.eventType,
    title: params.title.slice(0, 140),
    body: params.body.slice(0, 400),
    deepLink: `govcareer://prep/${params.exam.id}`,
    status: 'queued',
    attempts: 0,
    createdAt: new Date().toISOString(),
  };

  const fcmStatus = getFcmStatus();
  if (fcmStatus.enabled && fcmStatus.configured) {
    item.attempts = 1;
    try {
      const dispatch = await dispatchFcmTopicMessage({
        title: item.title,
        body: item.body,
        category: 'exam_update',
        deepLink: item.deepLink,
        targetTopic: 'exam_updates',
        dedupeKey: item.dedupeKey,
      });
      item.status = dispatch.sent ? 'sent' : 'failed';
      if (dispatch.error) item.lastError = dispatch.error;
    } catch (err) {
      item.status = 'failed';
      item.lastError = err instanceof Error ? err.message : 'FCM dispatch error.';
    }
  } else {
    item.status = 'skipped_fcm_disabled';
  }

  state.notificationQueue = [item, ...state.notificationQueue].slice(0, 150);
  persistState();
  return item;
}

export async function recheckOfficialSource(sourceId: string): Promise<{
  ok: boolean;
  source: ExamSourceRegistryItem;
  changed: boolean;
  error?: string;
}> {
  ensureStateLoaded();
  const src = state.sources.find((s) => s.id === sourceId);
  if (!src) {
    throw new Error('Official source not found.');
  }
  const nowIso = new Date().toISOString();
  src.lastCheckedAt = nowIso;
  state.lastRunAt = nowIso;

  if (!isSafePublicUrl(src.url)) {
    src.consecutiveFailures += 1;
    src.lastError = 'Blocked unsafe source URL.';
    persistState();
    return { ok: false, source: src, changed: false, error: src.lastError };
  }

  if (src.respectsRobotsTxt) {
    const allowed = await checkRobotsAllowed(src.url);
    src.robotsAllowed = allowed;
    if (!allowed) {
      src.lastError = 'Automated fetch skipped per site robots.txt policy (manual verification required).';
      persistState();
      return { ok: false, source: src, changed: false, error: src.lastError };
    }
  }

  try {
    const res = await fetchSafePublic(src.url, { method: 'GET', timeoutMs: 12_000 });
    src.lastHttpStatus = res.status;
    if (!res.ok) {
      src.consecutiveFailures += 1;
      src.lastError = `Official portal returned HTTP ${res.status}. Existing verified records preserved.`;
      persistState();
      return { ok: false, source: src, changed: false, error: src.lastError };
    }
    const rawBody = (await res.text()).slice(0, 200_000);
    const cleaned = rawBody
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const docHash = crypto.createHash('sha256').update(cleaned.slice(0, 60_000)).digest('hex');
    const changed = Boolean(src.lastContentHash && src.lastContentHash !== docHash);
    src.lastContentHash = docHash;
    src.lastSuccessAt = nowIso;
    src.consecutiveFailures = 0;
    src.lastError = '';

    // Update lastCheckedAt on matching exams without overwriting verified dates
    for (const ex of state.exams) {
      if (ex.authorityKey.toLowerCase() === src.authorityKey.toLowerCase()) {
        ex.lastCheckedAt = nowIso;
        if (changed) {
          ex.lastSourceUpdate = nowIso;
          ex.sourceDocumentHash = docHash;
        }
      }
    }

    if (changed) {
      src.noticesDetectedCount += 1;
      // Only create a pending review alert if content actually changed
      if (!state.seenDocHashes.includes(docHash)) {
        state.seenDocHashes = [docHash, ...state.seenDocHashes].slice(0, 500);
        state.newlyDetectedNotices += 1;
        state.detections = [
          {
            id: `det-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
            examId: null,
            examName: src.name,
            yearSession: '2027',
            authority: src.authority,
            sourceUrl: src.url,
            detectedAt: nowIso,
            documentHash: docHash,
            noticeKind: 'revised' as const,
            extractionMethod: 'deterministic_parser' as const,
            status: 'pending_review' as const,
            summary: `Content hash changed on ${src.name}. Review latest official page/PDF before updating confirmed dates.`,
            extractedDates: {},
            proposedChanges: [],
          },
          ...state.detections,
        ].slice(0, 120);
      } else {
        state.duplicatesSkipped += 1;
      }
    }

    persistState();
    return { ok: true, source: src, changed };
  } catch (err) {
    src.consecutiveFailures += 1;
    src.lastError = `${err instanceof Error ? err.message : 'Network error'}. Existing verified records preserved.`;
    persistState();
    return { ok: false, source: src, changed: false, error: src.lastError };
  }
}

export async function runTieredMonitoringCheck(tier: '30m' | '2h' | '24h' | 'all'): Promise<{
  checked: number;
  succeeded: number;
  failed: number;
  changed: number;
}> {
  ensureStateLoaded();
  if (activeCheckInFlight) {
    return (await activeCheckInFlight) as { checked: number; succeeded: number; failed: number; changed: number };
  }
  const targets =
    tier === 'all' || tier === '24h'
      ? state.sources
      : state.sources.filter((s) => s.tier === tier);

  const task = (async () => {
    let succeeded = 0;
    let failed = 0;
    let changed = 0;
    for (const src of targets) {
      const r = await recheckOfficialSource(src.id);
      if (r.ok) succeeded += 1;
      else failed += 1;
      if (r.changed) changed += 1;
      // Polite rate-limit spacing between official portals
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    const nowIso = new Date().toISOString();
    state.lastRunAt = nowIso;
    if (tier === 'all' || tier === '24h') {
      state.lastFullRefreshAt = nowIso;
    }
    persistState();
    return { checked: targets.length, succeeded, failed, changed };
  })();

  activeCheckInFlight = task;
  try {
    return await task;
  } finally {
    activeCheckInFlight = null;
  }
}

const DateMatchSchema = z.object({
  examName: z.string(),
  yearSession: z.string(),
  authority: z.string(),
  noticeKind: z.enum(['new', 'revised', 'postponed', 'cancelled', 'reminder', 'unknown']),
  summary: z.string(),
  officialNotificationDate: z.string().optional().default(''),
  applicationStartDate: z.string().optional().default(''),
  applicationEndDate: z.string().optional().default(''),
  correctionWindowText: z.string().optional().default(''),
  admitCardDate: z.string().optional().default(''),
  examDatesText: z.string().optional().default(''),
  examStartDate: z.string().optional().default(''),
  examEndDate: z.string().optional().default(''),
  answerKeyDate: z.string().optional().default(''),
  resultDate: z.string().optional().default(''),
});

function deterministicExtractNoticeDates(noticeText: string): z.infer<typeof DateMatchSchema> {
  const lower = noticeText.toLowerCase();
  const noticeKind: z.infer<typeof DateMatchSchema>['noticeKind'] = lower.includes('cancel')
    ? 'cancelled'
    : lower.includes('postpon')
    ? 'postponed'
    : lower.includes('revis') || lower.includes('corrigend') || lower.includes('reschedul') || lower.includes('extend')
    ? 'revised'
    : 'new';

  const datePattern = /\b(\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+20\d{2}|\d{4}-\d{2}-\d{2})\b/gi;
  const matches = Array.from(new Set(Array.from(noticeText.matchAll(datePattern), (m) => m[1])));
  const examName =
    /gate\s*20\d{2}/i.exec(noticeText)?.[0] ||
    /cuet[- ]?pg\s*20\d{2}/i.exec(noticeText)?.[0] ||
    /cuet[- ]?ug\s*20\d{2}/i.exec(noticeText)?.[0] ||
    /upsc[\s\w]*20\d{2}/i.exec(noticeText)?.[0] ||
    /ssc\s*cgl\s*20\d{2}/i.exec(noticeText)?.[0] ||
    /ibps[\s\w-]*20\d{2}/i.exec(noticeText)?.[0] ||
    'Detected Official Notice';
  const yearMatch = /20\d{2}/.exec(examName) || /20\d{2}/.exec(noticeText);

  const isoMatch = matches.find((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) || '';
  return {
    examName: examName.trim(),
    yearSession: yearMatch?.[0] || '2027',
    authority:
      lower.includes('upsc') ? 'UPSC' : lower.includes('ssc') ? 'SSC' : lower.includes('nta') ? 'NTA' : lower.includes('gate') || lower.includes('iitm') ? 'GATE / IIT Madras' : lower.includes('ibps') ? 'IBPS' : 'Official Authority',
    noticeKind,
    summary:
      matches.length > 0
        ? `Extracted ${matches.length} date reference(s) (${matches.slice(0, 4).join(', ')}). Admin verification required before publishing.`
        : 'No explicit calendar date pattern matched. Manual admin inspection required.',
    officialNotificationDate: '',
    applicationStartDate: '',
    applicationEndDate: '',
    correctionWindowText: '',
    admitCardDate: '',
    examDatesText: matches.length > 0 ? matches.slice(0, 3).join(', ') : '',
    examStartDate: isoMatch,
    examEndDate: '',
    answerKeyDate: '',
    resultDate: '',
  };
}

export async function analyzeOfficialNotice(params: {
  noticeText: string;
  sourceUrl: string;
  targetExamId?: string;
}): Promise<{ detection: ExamNoticeDetection; duplicate: boolean }> {
  ensureStateLoaded();
  const normalizedText = params.noticeText.trim().slice(0, 15_000);
  const docHash = crypto.createHash('sha256').update(`${params.sourceUrl}|${normalizedText}`).digest('hex');

  if (state.seenDocHashes.includes(docHash)) {
    state.duplicatesSkipped += 1;
    persistState();
    const existing = state.detections.find((d) => d.documentHash === docHash);
    if (existing) return { detection: existing, duplicate: true };
  }

  let extracted: z.infer<typeof DateMatchSchema>;
  let method: ExamNoticeDetection['extractionMethod'] = 'deterministic_parser';

  const ai = getGeminiClient();
  if (ai) {
    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: `Extract explicitly stated Indian competitive examination schedule details from this official notice. Source URL: ${params.sourceUrl}.
CRITICAL: Extract ONLY explicitly stated facts. Leave missing fields as empty string "". NEVER invent or guess dates. Use YYYY-MM-DD for exact ISO date fields when unambiguous.

Notice:
${normalizedText}`,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              examName: { type: 'string' },
              yearSession: { type: 'string' },
              authority: { type: 'string' },
              noticeKind: { type: 'string', enum: ['new', 'revised', 'postponed', 'cancelled', 'reminder', 'unknown'] },
              summary: { type: 'string' },
              officialNotificationDate: { type: 'string' },
              applicationStartDate: { type: 'string' },
              applicationEndDate: { type: 'string' },
              correctionWindowText: { type: 'string' },
              admitCardDate: { type: 'string' },
              examDatesText: { type: 'string' },
              examStartDate: { type: 'string' },
              examEndDate: { type: 'string' },
              answerKeyDate: { type: 'string' },
              resultDate: { type: 'string' },
            },
            required: ['examName', 'yearSession', 'authority', 'noticeKind', 'summary'],
          },
        },
      });
      const parsed = DateMatchSchema.safeParse(JSON.parse(interaction.output_text?.trim() || '{}'));
      if (parsed.success) {
        extracted = parsed.data;
        method = 'gemini_ai';
      } else {
        state.extractionFailures += 1;
        extracted = deterministicExtractNoticeDates(normalizedText);
      }
    } catch {
      state.extractionFailures += 1;
      extracted = deterministicExtractNoticeDates(normalizedText);
    }
  } else {
    extracted = deterministicExtractNoticeDates(normalizedText);
  }

  // Match target exam record
  const matchedExam =
    (params.targetExamId ? state.exams.find((e) => e.id === params.targetExamId) : undefined) ||
    state.exams.find(
      (e) =>
        normalizedText.toLowerCase().includes(e.shortName.toLowerCase()) ||
        extracted.examName.toLowerCase().includes(e.shortName.toLowerCase())
    ) ||
    null;

  const proposedChanges: ExamNoticeDetection['proposedChanges'] = [];
  if (matchedExam) {
    const compare = (field: keyof LiveExaminationRecord, label: string, newVal: string) => {
      const oldVal = String(matchedExam[field] || '');
      if (newVal && newVal !== oldVal) {
        proposedChanges.push({ field: String(field), label, oldValue: oldVal || 'Not announced', newValue: newVal });
      }
    };
    compare('examDatesText', 'Examination Dates', extracted.examDatesText);
    compare('examStartDate', 'Exam Start Date', extracted.examStartDate);
    compare('applicationEndDate', 'Application Closing Date', extracted.applicationEndDate);
    compare('admitCardDate', 'Admit Card Date', extracted.admitCardDate);
    compare('answerKeyDate', 'Answer Key Date', extracted.answerKeyDate);
    compare('resultDate', 'Result Date', extracted.resultDate);
    compare('correctionWindowText', 'Correction Window', extracted.correctionWindowText);
  }

  const nowIso = new Date().toISOString();
  const detection: ExamNoticeDetection = {
    id: `det-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    examId: matchedExam?.id || null,
    examName: matchedExam?.shortName || extracted.examName,
    yearSession: extracted.yearSession,
    authority: matchedExam?.conductingAuthority || extracted.authority,
    sourceUrl: params.sourceUrl,
    detectedAt: nowIso,
    documentHash: docHash,
    noticeKind: extracted.noticeKind,
    extractionMethod: method,
    status: 'pending_review',
    summary: extracted.summary,
    extractedDates: {
      officialNotificationDate: extracted.officialNotificationDate,
      applicationStartDate: extracted.applicationStartDate,
      applicationEndDate: extracted.applicationEndDate,
      correctionWindowText: extracted.correctionWindowText,
      admitCardDate: extracted.admitCardDate,
      examDatesText: extracted.examDatesText,
      examStartDate: extracted.examStartDate,
      examEndDate: extracted.examEndDate,
      answerKeyDate: extracted.answerKeyDate,
      resultDate: extracted.resultDate,
    },
    proposedChanges,
  };

  // Never auto-confirm AI extracted dates — always stage in pending_review
  state.seenDocHashes = [docHash, ...state.seenDocHashes].slice(0, 500);
  state.detections = [detection, ...state.detections].slice(0, 120);
  state.newlyDetectedNotices += 1;
  if (matchedExam) {
    matchedExam.pendingAdminReview = true;
    matchedExam.isAiExtracted = method === 'gemini_ai';
  }
  persistState();
  return { detection, duplicate: false };
}

export async function applyExamAdminUpdate(params: {
  examId: string;
  actorEmail: string;
  sourceUrl?: string;
  reason?: string;
  patch: {
    officialNotificationDate?: string;
    applicationStartDate?: string;
    applicationEndDate?: string;
    applicationWindowText?: string;
    correctionWindowText?: string;
    admitCardDate?: string;
    admitCardStatus?: ExamDateCertainty;
    examStartDate?: string;
    examEndDate?: string;
    examDatesText?: string;
    examCertainty?: ExamDateCertainty;
    answerKeyDate?: string;
    answerKeyStatus?: ExamDateCertainty;
    resultDate?: string;
    resultStatus?: ExamDateCertainty;
    officialNotificationUrl?: string;
    officialApplicationUrl?: string;
    officialCalendarUrl?: string;
    verificationStatus?: LiveExaminationRecord['verificationStatus'];
    instructions?: string;
    isPostponed?: boolean;
    isCancelled?: boolean;
    revisionNote?: string;
  };
}): Promise<{ exam: LiveExaminationRecord; revisionsCount: number; notification: ExamNotificationQueueItem | null }> {
  ensureStateLoaded();
  const exam = state.exams.find((e) => e.id === params.examId);
  if (!exam) throw new Error('Examination record not found.');

  const nowIso = new Date().toISOString();
  const trackable: Array<{ key: keyof typeof params.patch & keyof LiveExaminationRecord; label: string }> = [
    { key: 'officialNotificationDate', label: 'Notification Date' },
    { key: 'applicationStartDate', label: 'Application Opens' },
    { key: 'applicationEndDate', label: 'Application Closes' },
    { key: 'applicationWindowText', label: 'Application Window' },
    { key: 'correctionWindowText', label: 'Correction Window' },
    { key: 'admitCardDate', label: 'Admit Card Date' },
    { key: 'examStartDate', label: 'Exam Start Date' },
    { key: 'examEndDate', label: 'Exam End Date' },
    { key: 'examDatesText', label: 'Examination Dates' },
    { key: 'answerKeyDate', label: 'Answer Key Date' },
    { key: 'resultDate', label: 'Result Date' },
  ];

  const addedHistory: ExamDateHistoryEntry[] = [];
  for (const field of trackable) {
    if (params.patch[field.key] === undefined) continue;
    const newVal = String(params.patch[field.key] ?? '').trim();
    const oldVal = String(exam[field.key] ?? '').trim();
    if (newVal !== oldVal) {
      addedHistory.push({
        id: `hist-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        field: String(field.key),
        label: field.label,
        oldValue: oldVal || 'Not yet announced',
        newValue: newVal || 'Not yet announced',
        changedAt: nowIso,
        changedBy: params.actorEmail,
        sourceUrl: params.sourceUrl || params.patch.officialNotificationUrl || exam.officialNotificationUrl,
        reason: params.reason || params.patch.revisionNote || 'Verified official update',
        wasApproved: true,
      });
      (exam as unknown as Record<string, unknown>)[field.key] = newVal;
    }
  }

  // Apply non-date metadata fields
  const directKeys: Array<keyof typeof params.patch> = [
    'admitCardStatus',
    'examCertainty',
    'answerKeyStatus',
    'resultStatus',
    'officialNotificationUrl',
    'officialApplicationUrl',
    'officialCalendarUrl',
    'verificationStatus',
    'instructions',
    'isPostponed',
    'isCancelled',
    'revisionNote',
  ];
  for (const k of directKeys) {
    if (params.patch[k] !== undefined) {
      (exam as unknown as Record<string, unknown>)[k] = params.patch[k];
    }
  }

  if (addedHistory.length > 0) {
    exam.dateHistory = [...addedHistory, ...(exam.dateHistory || [])].slice(0, 80);
    exam.scheduleRevised = true;
    exam.revisionNote =
      params.patch.revisionNote ||
      `${addedHistory.map((h) => `${h.label}: ${h.oldValue} → ${h.newValue}`).join('; ')}`;
    state.confirmedScheduleChanges += addedHistory.length;
  }

  exam.lastVerifiedAt = nowIso;
  exam.lastCheckedAt = nowIso;
  exam.lastSourceUpdate = nowIso;
  exam.pendingAdminReview = false;
  exam.isAiExtracted = false;

  const computed = computeLiveExamFields(exam, getTodayIST());
  exam.scheduleStatus = computed.scheduleStatus;

  let notif: ExamNotificationQueueItem | null = null;
  if (params.patch.isCancelled) {
    notif = await queueNotificationEvent({
      exam,
      eventType: 'cancelled',
      title: `${exam.shortName}: Official Cancellation Notice`,
      body: exam.revisionNote || `${exam.name} has been marked cancelled per official notice.`,
      dedupeKey: `${exam.id}:cancelled:${exam.lastVerifiedAt.slice(0, 10)}`,
    });
  } else if (params.patch.isPostponed) {
    notif = await queueNotificationEvent({
      exam,
      eventType: 'postponed',
      title: `${exam.shortName}: Examination Postponed`,
      body: exam.revisionNote || `Revised dates for ${exam.shortName} await official announcement.`,
      dedupeKey: `${exam.id}:postponed:${exam.lastVerifiedAt.slice(0, 10)}`,
    });
  } else if (addedHistory.length > 0) {
    const first = addedHistory[0];
    notif = await queueNotificationEvent({
      exam,
      eventType: 'schedule_revised',
      title: `${exam.shortName}: Schedule Revised`,
      body: `${first.label} updated from "${first.oldValue}" to "${first.newValue}".`,
      dedupeKey: `${exam.id}:revised:${first.field}:${crypto.createHash('sha256').update(first.newValue).digest('hex').slice(0, 8)}`,
    });
  }

  persistState();
  return { exam: computeLiveExamFields(exam, getTodayIST()), revisionsCount: addedHistory.length, notification: notif };
}

export function getMonitorSnapshot(): ExamCalendarMonitorSnapshot {
  ensureStateLoaded();
  const istToday = getTodayIST();
  const healthySources = state.sources.filter((s) => s.lastSuccessAt && s.consecutiveFailures === 0).length;
  const failedSources = state.sources.filter((s) => s.consecutiveFailures > 0).length;
  const pendingVerification = state.detections.filter((d) => d.status === 'pending_review').length;
  const notificationsSent = state.notificationQueue.filter((n) => n.status === 'sent').length;
  return {
    totalSources: state.sources.length,
    healthySources,
    failedSources,
    lastRunAt: state.lastRunAt,
    lastFullRefreshAt: state.lastFullRefreshAt,
    newlyDetectedNotices: state.newlyDetectedNotices,
    pendingVerification,
    confirmedScheduleChanges: state.confirmedScheduleChanges,
    extractionFailures: state.extractionFailures,
    duplicatesSkipped: state.duplicatesSkipped,
    notificationsQueued: state.notificationQueue.length,
    notificationsSent,
    schedulerActive: schedulerStarted,
    scheduleTargets: {
      highPriorityMinutes: 30,
      noticeCheckHours: 2,
      fullRefreshHours: 24,
    },
    sources: state.sources,
    detections: state.detections,
    notificationQueue: state.notificationQueue,
    exams: state.exams.map((e) => computeLiveExamFields(e, istToday)),
  };
}

export function startExamMonitorScheduler(): void {
  ensureStateLoaded();
  if (schedulerStarted) return;
  schedulerStarted = true;
  // 30-minute target for active application & exam portals
  setInterval(() => {
    void runTieredMonitoringCheck('30m').catch(() => undefined);
  }, 30 * 60 * 1000).unref();
  // 2-hour target for official notice & date-change monitoring
  setInterval(() => {
    void runTieredMonitoringCheck('2h').catch(() => undefined);
  }, 2 * 60 * 60 * 1000).unref();
  // 24-hour comprehensive calendar refresh
  setInterval(() => {
    void runTieredMonitoringCheck('24h').catch(() => undefined);
  }, 24 * 60 * 60 * 1000).unref();
}

const AnalyzeNoticeInputSchema = z.object({
  noticeText: z.string().trim().min(20).max(15000),
  sourceUrl: z.string().trim().url().max(500),
  targetExamId: z.string().trim().max(128).optional(),
});

const AdminExamPatchSchema = z.object({
  officialNotificationDate: z.string().max(40).optional(),
  applicationStartDate: z.string().max(40).optional(),
  applicationEndDate: z.string().max(40).optional(),
  applicationWindowText: z.string().max(300).optional(),
  correctionWindowText: z.string().max(300).optional(),
  admitCardDate: z.string().max(80).optional(),
  admitCardStatus: z.enum(['confirmed', 'tentative', 'unannounced', 'postponed', 'cancelled']).optional(),
  examStartDate: z.string().max(40).optional(),
  examEndDate: z.string().max(40).optional(),
  examDatesText: z.string().max(300).optional(),
  examCertainty: z.enum(['confirmed', 'tentative', 'unannounced', 'postponed', 'cancelled']).optional(),
  answerKeyDate: z.string().max(80).optional(),
  answerKeyStatus: z.enum(['confirmed', 'tentative', 'unannounced', 'postponed', 'cancelled']).optional(),
  resultDate: z.string().max(80).optional(),
  resultStatus: z.enum(['confirmed', 'tentative', 'unannounced', 'postponed', 'cancelled']).optional(),
  officialNotificationUrl: z.string().max(500).optional(),
  officialApplicationUrl: z.string().max(500).optional(),
  officialCalendarUrl: z.string().max(500).optional(),
  verificationStatus: z.enum(['confirmed', 'tentative', 'pending_review', 'unannounced']).optional(),
  instructions: z.string().max(1000).optional(),
  isPostponed: z.boolean().optional(),
  isCancelled: z.boolean().optional(),
  revisionNote: z.string().max(400).optional(),
  sourceUrl: z.string().max(500).optional(),
  reason: z.string().max(300).optional(),
});

export function registerExamCalendarRoutes(
  app: express.Express,
  opts: { requireAdmin: express.RequestHandler }
): void {
  ensureStateLoaded();
  const { requireAdmin } = opts;

  // Public live examination calendar API (single source of truth for web + Android)
  app.get('/api/exams/live', (req, res) => {
    const items = getLiveExaminations({
      authority: typeof req.query.authority === 'string' ? req.query.authority : undefined,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      items,
      total: items.length,
      istToday: getTodayIST(),
      lastCheckedAt: state.lastRunAt,
      lastFullRefreshAt: state.lastFullRefreshAt,
      monitoredSourcesCount: state.sources.length,
    });
  });

  app.get('/api/exams/live/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const match = getLiveExaminations().find((e) => e.id === id);
    if (!match) {
      res.status(404).json({ error: 'Examination not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ exam: match });
  });

  // Protected Admin Monitoring & Verification APIs
  app.get('/api/admin/exam-calendar/monitor', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getMonitorSnapshot());
  });

  app.post('/api/admin/exam-calendar/sources/:id/recheck', requireAdmin, async (req, res) => {
    const id = String(req.params.id || '').trim();
    try {
      const result = await recheckOfficialSource(id);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Source not found.' });
    }
  });

  app.post('/api/admin/exam-calendar/run-check', requireAdmin, async (req, res) => {
    const tierRaw = String(req.body?.tier || '30m');
    const tier: '30m' | '2h' | '24h' | 'all' =
      tierRaw === '2h' || tierRaw === '24h' || tierRaw === 'all' ? tierRaw : '30m';
    const summary = await runTieredMonitoringCheck(tier);
    res.json({ ok: true, tier, summary, snapshot: getMonitorSnapshot() });
  });

  app.post('/api/admin/exam-calendar/notices/analyze', requireAdmin, async (req, res) => {
    const parsed = AnalyzeNoticeInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide valid official notice text and URL.' });
      return;
    }
    if (!isSafePublicUrl(parsed.data.sourceUrl)) {
      res.status(400).json({ error: 'Source URL must be a valid public HTTP/HTTPS address.' });
      return;
    }
    const result = await analyzeOfficialNotice(parsed.data);
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  });

  app.patch('/api/admin/exam-calendar/exams/:id', requireAdmin, async (req, res) => {
    const auth = (req as express.Request & { adminAuth: VerifiedAdminContext }).adminAuth;
    const parsed = AdminExamPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid examination update payload.' });
      return;
    }
    const { sourceUrl, reason, ...patch } = parsed.data;
    try {
      const updated = await applyExamAdminUpdate({
        examId: String(req.params.id || '').trim(),
        actorEmail: auth.email,
        sourceUrl,
        reason,
        patch,
      });
      res.json({ ok: true, ...updated });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to update examination.' });
    }
  });

  app.post('/api/admin/exam-calendar/detections/:id/:decision', requireAdmin, async (req, res) => {
    const auth = (req as express.Request & { adminAuth: VerifiedAdminContext }).adminAuth;
    const id = String(req.params.id || '').trim();
    const decision = String(req.params.decision || '').trim();
    if (decision !== 'approve' && decision !== 'reject') {
      res.status(400).json({ error: 'Decision must be approve or reject.' });
      return;
    }
    ensureStateLoaded();
    const det = state.detections.find((d) => d.id === id);
    if (!det) {
      res.status(404).json({ error: 'Detected notice not found.' });
      return;
    }
    det.status = decision === 'approve' ? 'approved' : 'rejected';
    det.reviewedBy = auth.email;
    det.reviewedAt = new Date().toISOString();

    let updatedExam: LiveExaminationRecord | null = null;
    if (decision === 'approve' && det.examId) {
      const resUp = await applyExamAdminUpdate({
        examId: det.examId,
        actorEmail: auth.email,
        sourceUrl: det.sourceUrl,
        reason: `Approved notice detection ${det.id} (${det.noticeKind})`,
        patch: {
          ...(det.extractedDates.officialNotificationDate ? { officialNotificationDate: det.extractedDates.officialNotificationDate } : {}),
          ...(det.extractedDates.applicationStartDate ? { applicationStartDate: det.extractedDates.applicationStartDate } : {}),
          ...(det.extractedDates.applicationEndDate ? { applicationEndDate: det.extractedDates.applicationEndDate } : {}),
          ...(det.extractedDates.correctionWindowText ? { correctionWindowText: det.extractedDates.correctionWindowText } : {}),
          ...(det.extractedDates.admitCardDate ? { admitCardDate: det.extractedDates.admitCardDate, admitCardStatus: 'confirmed' as const } : {}),
          ...(det.extractedDates.examDatesText ? { examDatesText: det.extractedDates.examDatesText, examCertainty: 'confirmed' as const } : {}),
          ...(det.extractedDates.examStartDate ? { examStartDate: det.extractedDates.examStartDate } : {}),
          ...(det.extractedDates.examEndDate ? { examEndDate: det.extractedDates.examEndDate } : {}),
          ...(det.extractedDates.answerKeyDate ? { answerKeyDate: det.extractedDates.answerKeyDate, answerKeyStatus: 'confirmed' as const } : {}),
          ...(det.extractedDates.resultDate ? { resultDate: det.extractedDates.resultDate, resultStatus: 'confirmed' as const } : {}),
          ...(det.noticeKind === 'postponed' ? { isPostponed: true } : {}),
          ...(det.noticeKind === 'cancelled' ? { isCancelled: true } : {}),
          verificationStatus: 'confirmed',
          revisionNote: det.summary,
        },
      });
      updatedExam = resUp.exam;
    } else if (det.examId) {
      const exam = state.exams.find((e) => e.id === det.examId);
      if (exam) exam.pendingAdminReview = false;
    }
    persistState();
    res.json({ ok: true, detection: det, updatedExam });
  });
}
