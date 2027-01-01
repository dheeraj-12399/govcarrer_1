import React, { useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  Compass,
  ExternalLink,
  FileCheck2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { SEVENTH_CPC_LEVELS } from '../data/indianCatalog';
import { checkRecruitmentAuthenticity, type AuthenticityReport } from '../lib/authenticity';
import { safeFetchJson } from '../lib/safeApi';

interface CareerToolsPageProps {
  onCreateAlertForRole?: (role: string) => void;
}

interface CareerDiscoveryPath {
  title: string;
  sector: string;
  relevantRoles?: string[];
  whyItFits: string;
  typicalQualifications: string;
  relevantExamsOrRoutes: string;
  coreSkills: string[];
  learningRoadmap?: string[];
  learningAreas?: string[];
  careerProgression: string;
  officialSources?: Array<{ name: string; url: string }>;
  suggestedAlertRoles: string[];
}

interface CareerDiscoveryResponse {
  ok?: boolean;
  overview: string;
  paths: CareerDiscoveryPath[];
  disclaimer: string;
  generatedAt?: string;
}

const DOCUMENT_CHECKLIST = [
  'Class 10th Certificate & Marksheet (DOB verification)',
  'Class 12th / Diploma / Graduation Degree & Marksheets',
  'Valid Government Photo ID (Aadhaar / PAN / Passport / Voter ID)',
  'Recent passport-size photograph & scanned signature per size spec',
  'Category Certificate (OBC-NCL / SC / ST / EWS) in prescribed GoI format',
  'Experience Certificate / NOC (if currently employed)',
  'PwBD Disability Certificate (where applicable)',
  'Domicile Certificate (for State PSC / local quota posts)',
];

const SECTOR_CHIPS = [
  'Central Government',
  'State Government',
  'Public Sector Undertakings',
  'Banking',
  'Railways',
  'Defence',
  'Healthcare',
  'Teaching & Research',
  'IT & Software',
  'Private Industry',
];

export const CareerToolsPage: React.FC<CareerToolsPageProps> = ({ onCreateAlertForRole }) => {
  const [url, setUrl] = useState('');
  const [advtNo, setAdvtNo] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [asksForUpi, setAsksForUpi] = useState(false);
  const [report, setReport] = useState<AuthenticityReport | null>(null);
  const [checkedDocs, setCheckedDocs] = useState<Record<string, boolean>>({});

  // AI Career Discovery state
  const [cdEducation, setCdEducation] = useState('');
  const [cdSpecialisation, setCdSpecialisation] = useState('');
  const [cdSkills, setCdSkills] = useState('');
  const [cdExperience, setCdExperience] = useState('');
  const [cdInterests, setCdInterests] = useState('');
  const [cdGoals, setCdGoals] = useState('');
  const [cdLocations, setCdLocations] = useState('');
  const [cdSectors, setCdSectors] = useState<string[]>([]);
  const [cdLoading, setCdLoading] = useState(false);
  const [cdError, setCdError] = useState<string | null>(null);
  const [cdSubmitted, setCdSubmitted] = useState(false);
  const [cdResult, setCdResult] = useState<CareerDiscoveryResponse | null>(null);

  const runCheck = (e: React.FormEvent) => {
    e.preventDefault();
    setReport(
      checkRecruitmentAuthenticity({
        url,
        advtNo,
        contactEmail,
        asksForDirectUpiFee: asksForUpi,
      })
    );
  };

  const executeCareerDiscovery = async () => {
    if (!cdEducation.trim() || cdEducation.trim().length < 2) {
      setCdError('Please enter your educational qualification (at least 2 characters).');
      return;
    }
    setCdLoading(true);
    setCdError(null);
    setCdSubmitted(true);
    const res = await safeFetchJson<CareerDiscoveryResponse>('/api/ai/career-discovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: 32_000,
      fallbackError: 'Career discovery is temporarily unavailable. Please try again.',
      body: JSON.stringify({
        education: cdEducation.trim(),
        degreeSpecialisation: cdSpecialisation.trim(),
        skills: cdSkills.trim(),
        experience: cdExperience.trim(),
        interests: cdInterests.trim(),
        preferredSectors: cdSectors,
        careerGoals: cdGoals.trim(),
        preferredLocations: cdLocations.trim(),
      }),
    });
    setCdLoading(false);

    if (!res.ok || !res.data || !Array.isArray(res.data.paths) || res.data.paths.length === 0) {
      setCdError(res.error || 'Career discovery is temporarily unavailable. Please try again.');
      return;
    }
    setCdResult(res.data);
  };

  const runCareerDiscovery = (e: React.FormEvent) => {
    e.preventDefault();
    void executeCareerDiscovery();
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 space-y-14">
      <div className="max-w-3xl">
        <p className="text-xs font-semibold text-[#7050D8]">Career Utilities & Discovery</p>
        <h1 className="mt-1 font-display text-3xl sm:text-4xl font-bold text-[#211B35] tracking-tight">
          AI Career Discovery, Pay Matrix & Verification Tools
        </h1>
        <p className="mt-2 text-sm text-[#77718B]">
          Explore grounded career paths, inspect official 7th CPC basic pay matrix levels, check notice authenticity signals, and track application documents.
        </p>
      </div>

      {/* AI Career Discovery Section */}
      <section className="lavender-atmosphere rounded-3xl p-6 sm:p-8 border border-[#D9C8FF] space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-white text-[#7050D8] flex items-center justify-center shrink-0 shadow-sm">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-[#211B35]">
              AI Career Discovery
            </h2>
            <p className="text-xs text-[#77718B]">
              Get structured pathway suggestions across public, PSU, defence, research, teaching, healthcare, and corporate sectors.
            </p>
          </div>
        </div>

        <form onSubmit={runCareerDiscovery} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <input
            type="text"
            required
            value={cdEducation}
            onChange={(e) => setCdEducation(e.target.value)}
            placeholder="Qualification * (e.g. Graduate, Postgraduate, Diploma)"
            aria-label="Educational qualification"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <input
            type="text"
            value={cdSpecialisation}
            onChange={(e) => setCdSpecialisation(e.target.value)}
            placeholder="Degree & Specialisation (e.g. B.Tech ECE, B.Sc Nursing)"
            aria-label="Degree and specialisation"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <input
            type="text"
            value={cdSkills}
            onChange={(e) => setCdSkills(e.target.value)}
            placeholder="Skills (e.g. Python, Lab testing, Tally)"
            aria-label="Skills"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <input
            type="text"
            value={cdExperience}
            onChange={(e) => setCdExperience(e.target.value)}
            placeholder="Experience (e.g. Fresher, 2 years clinical)"
            aria-label="Experience"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <input
            type="text"
            value={cdInterests}
            onChange={(e) => setCdInterests(e.target.value)}
            placeholder="Interests (e.g. research, public service, software)"
            aria-label="Interests"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <input
            type="text"
            value={cdGoals}
            onChange={(e) => setCdGoals(e.target.value)}
            placeholder="Career Goals (e.g. stability, technical growth)"
            aria-label="Career goals"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35]"
          />
          <input
            type="text"
            value={cdLocations}
            onChange={(e) => setCdLocations(e.target.value)}
            placeholder="Preferred Locations (e.g. All India, Hyderabad)"
            aria-label="Preferred locations"
            className="h-11 px-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm text-[#211B35] sm:col-span-2 lg:col-span-2"
          />
          <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap gap-1.5">
            {SECTOR_CHIPS.map((s) => {
              const active = cdSectors.includes(s);
              return (
                <button
                  type="button"
                  key={s}
                  onClick={() => setCdSectors((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]))}
                  className={`px-3 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                    active ? 'bg-[#7050D8] text-white border-[#7050D8]' : 'bg-white text-[#77718B] border-[#D9C8FF]'
                  }`}
                >
                  {s}
                </button>
              );
            })}
          </div>
          <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={cdLoading}
              className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              {cdLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {cdLoading ? 'Exploring pathways…' : 'Discover Career Paths'}
            </button>
            <span className="text-[11px] text-[#77718B]">
              Guidance only — never claims live vacancies, salary guarantees, or guaranteed selection.
            </span>
          </div>
        </form>

        {cdError && (
          <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs font-semibold text-[#B91C1C]">{cdError}</p>
            <button
              type="button"
              onClick={() => void executeCareerDiscovery()}
              disabled={cdLoading}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white border border-[#FECACA] text-[#B91C1C] text-xs font-semibold hover:bg-[#FEE2E2] cursor-pointer self-start sm:self-auto"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        )}

        {cdLoading && !cdResult && (
          <div className="rounded-2xl bg-white/80 border border-[#D9C8FF] p-8 text-center space-y-2">
            <Loader2 className="w-6 h-6 animate-spin text-[#7050D8] mx-auto" />
            <p className="text-sm font-semibold text-[#211B35]">Building personalised career pathways…</p>
            <p className="text-xs text-[#77718B]">Reviewing qualification routes, examinations, skills, and official portals.</p>
          </div>
        )}

        {!cdLoading && !cdError && !cdResult && !cdSubmitted && (
          <div className="rounded-2xl bg-white/60 border border-dashed border-[#D9C8FF] p-6 text-center text-xs text-[#77718B]">
            Enter your educational qualification and select preferred sectors above to generate structured Indian career pathways.
          </div>
        )}

        {cdResult && (
          <div className="space-y-4">
            {cdResult.overview && (
              <p className="text-sm text-[#211B35] font-medium leading-relaxed">{cdResult.overview}</p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {cdResult.paths.map((p) => {
                const roadmap = p.learningRoadmap?.length ? p.learningRoadmap : p.learningAreas || [];
                return (
                  <div key={`${p.sector}-${p.title}`} className="elevated-card rounded-2xl p-5 bg-white space-y-2.5">
                    <div>
                      <p className="text-[11px] font-bold text-[#7050D8]">{p.sector}</p>
                      <h3 className="font-display text-base font-bold text-[#211B35]">{p.title}</h3>
                    </div>
                    <p className="text-xs text-[#211B35]/90 leading-relaxed">{p.whyItFits}</p>
                    {p.relevantRoles && p.relevantRoles.length > 0 && (
                      <p className="text-xs text-[#77718B]">
                        <strong className="text-[#211B35]">Relevant Roles:</strong> {p.relevantRoles.join(' · ')}
                      </p>
                    )}
                    <p className="text-xs text-[#77718B]">
                      <strong className="text-[#211B35]">Eligibility Expectations:</strong> {p.typicalQualifications}
                    </p>
                    <p className="text-xs text-[#77718B]">
                      <strong className="text-[#211B35]">Exams / Qualifications:</strong> {p.relevantExamsOrRoutes}
                    </p>
                    {p.coreSkills && p.coreSkills.length > 0 && (
                      <p className="text-xs text-[#77718B]">
                        <strong className="text-[#211B35]">Skills to Develop:</strong> {p.coreSkills.join(', ')}
                      </p>
                    )}
                    {roadmap.length > 0 && (
                      <div className="text-xs text-[#77718B]">
                        <strong className="text-[#211B35]">Suggested Learning Roadmap:</strong>
                        <ol className="mt-1 list-decimal list-inside space-y-0.5 text-[#211B35]/85">
                          {roadmap.map((step, idx) => (
                            <li key={`${p.title}-step-${idx}`}>{step}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                    <p className="text-xs text-[#77718B]">
                      <strong className="text-[#211B35]">Progression:</strong> {p.careerProgression}
                    </p>
                    {p.officialSources && p.officialSources.length > 0 && (
                      <div className="pt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                        <span className="font-semibold text-[#211B35]">Official Sources:</span>
                        {p.officialSources.map((src) => (
                          <a
                            key={src.url}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[#7050D8] font-semibold hover:underline"
                          >
                            {src.name}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ))}
                      </div>
                    )}
                    {onCreateAlertForRole && p.suggestedAlertRoles?.length > 0 && (
                      <div className="pt-2 flex flex-wrap gap-1.5">
                        {p.suggestedAlertRoles.slice(0, 3).map((role) => (
                          <button
                            key={role}
                            type="button"
                            onClick={() => onCreateAlertForRole(role)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F3EEFF] hover:bg-[#E7DEFF] text-[#7050D8] text-[11px] font-semibold cursor-pointer"
                          >
                            <BellRing className="w-3 h-3" />
                            Alert: {role}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="text-[11px] text-[#77718B] leading-relaxed">{cdResult.disclaimer}</p>
          </div>
        )}
      </section>

      {/* 7th CPC Pay Level Explorer */}
      <section className="elevated-card rounded-3xl overflow-hidden">
        <div className="p-6 sm:p-8 border-b border-[#7050D8]/10 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#F3EEFF] text-[#7050D8] flex items-center justify-center shrink-0">
            <Wallet className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-[#211B35]">
              7th CPC Official Pay Matrix Explorer
            </h2>
            <p className="text-xs text-[#77718B]">
              Displays official basic pay scale boundaries only (DA, HRA, and TA vary by city class and service rules).
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead className="bg-[#FAF9FD] text-xs font-semibold text-[#77718B]">
              <tr>
                <th className="py-3.5 px-6">Pay Level</th>
                <th className="py-3.5 px-4">Pre-Revised GP</th>
                <th className="py-3.5 px-4 text-right">Entry Basic (₹)</th>
                <th className="py-3.5 px-4 text-right">Max Cell (₹)</th>
                <th className="py-3.5 px-6">Typical Roles</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#7050D8]/10">
              {SEVENTH_CPC_LEVELS.map((row) => (
                <tr key={row.level} className="hover:bg-[#FAF9FD]">
                  <td className="py-3 px-6 font-semibold text-[#7050D8] whitespace-nowrap">{row.level}</td>
                  <td className="py-3 px-4 text-xs text-[#77718B] font-mono-num">{row.gradePay}</td>
                  <td className="py-3 px-4 text-right font-semibold text-[#211B35] font-mono-num">
                    ₹{row.entryBasic.toLocaleString('en-IN')}
                  </td>
                  <td className="py-3 px-4 text-right text-[#77718B] font-mono-num">
                    ₹{row.maxBasic.toLocaleString('en-IN')}
                  </td>
                  <td className="py-3 px-6 text-xs text-[#77718B]">{row.typicalRoles}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Authenticity Checker & Document Checklist */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <form onSubmit={runCheck} className="lg:col-span-6 glass-panel rounded-3xl p-6 sm:p-8 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F3EEFF] text-[#7050D8] flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-[#211B35]">Recruitment Authenticity Checker</h2>
              <p className="text-xs text-[#77718B]">Inspect URL and notice signals for common fraud indicators.</p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#211B35] mb-1">Portal or Notice URL</label>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://upsc.gov.in/..."
              className="w-full h-11 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1">Advertisement Number</label>
              <input
                type="text"
                value={advtNo}
                onChange={(e) => setAdvtNo(e.target.value)}
                placeholder="e.g. CEN 01/2026"
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#211B35] mb-1">Contact Email (optional)</label>
              <input
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="example@domain"
                className="w-full h-10 px-3 rounded-xl bg-white border border-[#7050D8]/15 text-sm text-[#211B35]"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-[#211B35] cursor-pointer">
            <input
              type="checkbox"
              checked={asksForUpi}
              onChange={(e) => setAsksForUpi(e.target.checked)}
              className="rounded border-[#D9C8FF] text-[#7050D8]"
            />
            Asks for fee transfer to a personal UPI ID or private bank account
          </label>

          <button
            type="submit"
            className="w-full h-11 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
          >
            Analyze Signals
          </button>

          {report && (
            <div className="mt-4 pt-4 border-t border-[#7050D8]/12 space-y-3">
              <p
                className={`text-sm font-bold inline-flex items-center gap-1.5 ${
                  report.verdict === 'official_pattern'
                    ? 'text-[#15803D]'
                    : report.verdict === 'caution'
                    ? 'text-[#B45309]'
                    : 'text-[#B91C1C]'
                }`}
              >
                <ShieldCheck className="w-4 h-4" />
                {report.verdict === 'official_pattern'
                  ? 'Matches institutional domain patterns'
                  : report.verdict === 'caution'
                  ? 'Proceed with caution — verify independently'
                  : 'Suspicious indicators detected'}
              </p>
              <ul className="space-y-2 text-xs">
                {report.signals.map((sig) => (
                  <li key={sig.label} className="text-[#211B35]">
                    <span className="font-semibold">{sig.label}:</span>{' '}
                    <span className="text-[#77718B]">{sig.detail}</span>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-[#77718B] leading-relaxed">{report.caveat}</p>
            </div>
          )}
        </form>

        {/* Document Checklist */}
        <div className="lg:col-span-6 elevated-card rounded-3xl p-6 sm:p-8">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-10 h-10 rounded-xl bg-[#F3EEFF] text-[#7050D8] flex items-center justify-center shrink-0">
              <FileCheck2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-[#211B35]">Application Document Checklist</h2>
              <p className="text-xs text-[#77718B]">
                {Object.values(checkedDocs).filter(Boolean).length} / {DOCUMENT_CHECKLIST.length} ready
              </p>
            </div>
          </div>

          <ul className="divide-y divide-[#7050D8]/10">
            {DOCUMENT_CHECKLIST.map((docItem) => {
              const checked = Boolean(checkedDocs[docItem]);
              return (
                <li key={docItem}>
                  <button
                    type="button"
                    onClick={() => setCheckedDocs((p) => ({ ...p, [docItem]: !p[docItem] }))}
                    className="w-full py-3.5 text-left flex items-start gap-3 cursor-pointer"
                  >
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 mt-0.5 transition-colors ${
                        checked ? 'text-[#15803D]' : 'text-[#D9C8FF]'
                      }`}
                    />
                    <span className={`text-sm ${checked ? 'text-[#77718B] line-through' : 'text-[#211B35]'}`}>
                      {docItem}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
};
