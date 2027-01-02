import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { PWAInstallButton } from '../components/PWAUI';
import type { AppView } from '../types/govcareer';

interface PublicReleaseData {
  versionName: string;
  versionCode: number;
  isMandatory?: boolean;
  supportedAndroid?: string;
  releaseNotes?: string;
  fileSizeBytes: number;
  sha256?: string;
  publishedAt: string | null;
  downloadUrl: string;
}

interface AppVersionResponse {
  available: boolean;
  message?: string;
  release?: PublicReleaseData;
}

interface AppDownloadPageProps {
  onNavigate?: (view: AppView) => void;
}

function formatAppSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatDisplayVersion(versionName?: string, versionCode?: number): string {
  const raw = (versionName || '').trim();
  if (raw) {
    // Clean trailing .0 segments for friendly display (e.g. "1.0" -> "1", "1.0.0" -> "1")
    const cleaned = raw.replace(/(\.0)+$/, '');
    return cleaned || raw;
  }
  return versionCode ? String(versionCode) : '—';
}

function formatAndroidRequirement(raw?: string): string {
  if (!raw) return 'Android 8.0+';
  // Remove technical API-level parentheticals such as "(API 26+)"
  const cleaned = raw.replace(/\s*\([^)]*API[^)]*\)/gi, '').trim();
  return cleaned || 'Android 8.0+';
}

function formatReleaseDate(raw?: string | null): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(parsed);
}

export const AppDownloadPage: React.FC<AppDownloadPageProps> = () => {
  const [data, setData] = useState<AppVersionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedSha, setCopiedSha] = useState(false);

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(true);
      window.setTimeout(() => setCopiedSha(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const loadVersion = async (forceRefresh = false) => {
    setLoading(true);
    setError('');
    try {
      const url = forceRefresh ? '/api/app/version?refresh=1' : '/api/app/version';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error('Unable to check app availability right now. Please try again shortly.');
      }
      const json = (await res.json()) as AppVersionResponse;
      setData(json);
    } catch {
      setError('Unable to check app availability right now. Please try again shortly.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadVersion();
  }, []);

  const release = data?.release;
  const isDownloadable = Boolean(data?.available && release?.downloadUrl);
  const displayVersion = release ? formatDisplayVersion(release.versionName, release.versionCode) : null;
  const safeDownloadName = release
    ? `GovCareer-v${(displayVersion || String(release.versionCode)).replace(/[^0-9A-Za-z._-]/g, '')}.apk`
    : 'GovCareer.apk';

  return (
    <div className="w-full bg-[#FAF9FD] min-h-[75vh]">
      {/* Hero & Download Section */}
      <section className="lavender-atmosphere border-b border-[#7050D8]/10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Left Column: Branding, Headline & Action */}
            <div className="lg:col-span-7 space-y-6">
              <div className="flex items-center gap-3.5">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#7050D8] to-[#8565F5] text-white flex items-center justify-center shadow-lg shadow-[#7050D8]/25 shrink-0">
                  <Smartphone className="w-7 h-7" />
                </div>
                <div>
                  <p className="text-xs font-semibold tracking-wide text-[#7050D8]">
                    Official Release Channel
                  </p>
                  <p className="text-sm font-medium text-[#77718B]">
                    {displayVersion ? `GovCareer v${displayVersion}` : 'GovCareer for Android'}
                  </p>
                </div>
              </div>

              <h1
                className="font-display font-extrabold text-[#211B35] tracking-tight leading-[1.08]"
                style={{ fontSize: 'clamp(2rem, 4.2vw, 3.25rem)', textWrap: 'balance' }}
              >
                GovCareer Official Android App
              </h1>

              <p className="text-base text-[#5E5873] max-w-xl leading-relaxed">
                Stay updated with verified government job notifications, closing-date reminders, exam schedules, and your saved applications directly on your Android phone.
              </p>

              {/* Primary Download Control */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                {loading ? (
                  <div className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm font-semibold text-[#5E5873] min-h-[48px]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#7050D8]" />
                    Checking availability…
                  </div>
                ) : isDownloadable && release ? (
                  <a
                    href={release.downloadUrl}
                    download={safeDownloadName}
                    rel="noopener"
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl cta-violet text-white text-sm font-semibold shadow-lg shadow-[#7050D8]/25 transition-transform duration-150 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7050D8] min-h-[48px]"
                  >
                    <Download className="w-4 h-4" />
                    Download Official Android App
                  </a>
                ) : (
                  <div className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-white border border-[#D9C8FF] text-sm font-semibold text-[#211B35] min-h-[48px]">
                    <ShieldCheck className="w-4 h-4 text-[#7050D8] shrink-0" />
                    Download temporarily unavailable
                  </div>
                )}

                <PWAInstallButton compact />
              </div>

              {/* Quiet Trust & Assurance Line */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-[#5E5873] pt-1">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#7050D8]" />
                  Official GovCareer release
                </span>
                <span aria-hidden="true" className="text-[#D9C8FF]">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#7050D8]" />
                  Secure and verified download
                </span>
              </div>
            </div>

            {/* Right Column: Clean Release Summary Card */}
            <div className="lg:col-span-5">
              <div className="glass-panel rounded-3xl p-6 sm:p-7 space-y-6">
                <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#7050D8]/12">
                  <div>
                    <p className="text-xs font-semibold text-[#7050D8]">Official Release Channel</p>
                    <h2 className="font-display text-xl font-bold text-[#211B35] mt-1">
                      {displayVersion ? `GovCareer v${displayVersion}` : 'GovCareer Android App'}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadVersion(true)}
                    disabled={loading}
                    aria-label="Check release availability"
                    className="p-2 rounded-xl text-[#7050D8] hover:bg-[#F3EEFF] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7050D8]"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                {error && (
                  <p className="text-sm text-[#B91C1C] leading-relaxed">{error}</p>
                )}

                {loading ? (
                  <div className="space-y-4 py-2">
                    <div className="h-4 w-2/3 rounded bg-[#7050D8]/10 animate-pulse" />
                    <div className="h-4 w-1/2 rounded bg-[#7050D8]/10 animate-pulse" />
                    <div className="h-4 w-3/4 rounded bg-[#7050D8]/10 animate-pulse" />
                    <div className="h-4 w-2/3 rounded bg-[#7050D8]/10 animate-pulse" />
                  </div>
                ) : release ? (
                  <dl className="divide-y divide-[#7050D8]/10 text-sm">
                    <div className="flex items-center justify-between py-3 first:pt-0">
                      <dt className="text-[#77718B]">Version</dt>
                      <dd className="font-semibold text-[#211B35] tabular-nums">{displayVersion}</dd>
                    </div>
                    <div className="flex items-center justify-between py-3">
                      <dt className="text-[#77718B]">App size</dt>
                      <dd className="font-semibold text-[#211B35] tabular-nums">
                        {formatAppSize(release.fileSizeBytes)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-3">
                      <dt className="text-[#77718B]">Android requirement</dt>
                      <dd className="font-semibold text-[#211B35]">
                        {formatAndroidRequirement(release.supportedAndroid)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-3">
                      <dt className="text-[#77718B]">Release date</dt>
                      <dd className="font-semibold text-[#211B35]">
                        {formatReleaseDate(release.publishedAt)}
                      </dd>
                    </div>
                    {isDownloadable && release.sha256 && (
                      <div className="flex items-center justify-between gap-3 py-3 last:pb-0">
                        <dt className="text-[#77718B] shrink-0">SHA-256</dt>
                        <dd className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="font-mono-num text-xs font-semibold text-[#211B35] truncate"
                            title={release.sha256}
                          >
                            {release.sha256.slice(0, 12)}…{release.sha256.slice(-6)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopySha(release.sha256!)}
                            aria-label="Copy SHA-256 checksum"
                            className="p-1 rounded-lg text-[#7050D8] hover:bg-[#F3EEFF] cursor-pointer shrink-0"
                          >
                            {copiedSha ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </dd>
                      </div>
                    )}
                  </dl>
                ) : (
                  <p className="text-sm text-[#5E5873] leading-relaxed">
                    The official GovCareer Android app download is temporarily unavailable. Please check back soon.
                  </p>
                )}

                {!loading && release && !isDownloadable && (
                  <p className="text-xs text-[#5E5873] pt-3 border-t border-[#7050D8]/12 leading-relaxed">
                    The download file is temporarily unavailable right now. Please check back soon or use the Install App option to keep GovCareer on your home screen.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Simple Installation Instructions */}
      <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-16">
        <div className="bg-white rounded-3xl border border-[#7050D8]/12 p-6 sm:p-10 space-y-6">
          <div className="space-y-2 max-w-2xl">
            <h2 className="font-display text-2xl font-bold text-[#211B35]">
              How to install the app
            </h2>
            <p className="text-sm text-[#5E5873] leading-relaxed">
              Follow these quick steps on your Android phone after downloading the official app file.
            </p>
          </div>

          <ol className="divide-y divide-[#7050D8]/10 text-sm text-[#211B35]">
            {[
              {
                title: 'Download the app',
                detail: 'Tap Download Official Android App above to save the installer to your phone.',
              },
              {
                title: 'Open the downloaded file',
                detail: 'Find the GovCareer file in your browser Downloads or Files app and tap it to begin.',
              },
              {
                title: 'Allow installation if prompted',
                detail: 'If your phone asks for permission to install from your browser or Files app, turn it on for this installation and tap Install.',
              },
              {
                title: 'Sign in and continue',
                detail: 'Open GovCareer and sign in with your existing account to access your saved jobs and applications.',
              },
            ].map((step, idx) => (
              <li key={step.title} className="flex items-start gap-4 py-4 first:pt-2 last:pb-0">
                <span className="w-7 h-7 rounded-full bg-[#F3EEFF] text-[#7050D8] text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                  {idx + 1}
                </span>
                <div className="space-y-0.5">
                  <p className="font-semibold text-[#211B35]">{step.title}</p>
                  <p className="text-sm text-[#5E5873] leading-relaxed">{step.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </div>
  );
};
