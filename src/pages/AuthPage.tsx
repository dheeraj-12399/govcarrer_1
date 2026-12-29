import React, { useState } from 'react';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface AuthPageProps {
  onSuccess: () => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({ onSuccess }) => {
  const { signInWithGoogle, authError } = useAuth();
  const [loading, setLoading] = useState(false);

  const handleGoogle = async () => {
    setLoading(true);
    try {
      await signInWithGoogle();
      onSuccess();
    } catch {
      // authError surfaced below
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] lavender-atmosphere flex items-center justify-center p-4 sm:p-6 lg:p-10">
      <div className="w-full max-w-5xl rounded-3xl overflow-hidden bg-white shadow-2xl shadow-[#7050D8]/12 border border-[#D9C8FF] grid grid-cols-1 lg:grid-cols-12">
        {/* Left Visual Split */}
        <div className="lg:col-span-6 relative min-h-[260px] lg:min-h-[540px] bg-[#211B35] overflow-hidden flex flex-col justify-between p-8 text-white">
          <img
            src="/src/assets/images/auth_institutional_glass_1798553502566.jpg"
            alt="Modern institutional frosted glass architecture bathed in lavender light"
            className="absolute inset-0 w-full h-full object-cover opacity-85"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#211B35]/90 via-[#211B35]/40 to-[#7050D8]/25" />

          <div className="relative flex items-center gap-2.5">
            <img src="/icon.svg" alt="GovCareer" className="w-8 h-8 rounded-xl shadow-md" />
            <span className="font-display text-lg font-bold tracking-tight">GovCareer</span>
          </div>

          <div className="relative space-y-4">
            <h2 className="font-display text-2xl sm:text-3xl font-bold leading-tight">
              Your personal workspace for India’s public-sector careers.
            </h2>
            <ul className="space-y-2.5 text-sm text-white/90">
              {[
                'Sync saved opportunities and deadlines across devices',
                'Store voluntary eligibility profile for instant matching',
                'Track confirmed application stages and exam reminders',
                'Save AI preparation mock test scores securely',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#D9C8FF] shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Right Sign-In Panel */}
        <div className="lg:col-span-6 p-8 sm:p-12 flex flex-col justify-center">
          <div className="max-w-sm w-full mx-auto space-y-6">
            <div>
              <p className="text-xs font-semibold text-[#7050D8]">Candidate & Admin Access</p>
              <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#211B35]">
                Sign in to GovCareer
              </h1>
              <p className="mt-2 text-sm text-[#77718B] leading-relaxed">
                Continue with your verified Google account to access your private candidate workspace and cloud-synced records.
              </p>
            </div>

            {authError && (
              <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-3.5 text-xs text-[#B91C1C] leading-relaxed">
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogle}
              disabled={loading}
              className="w-full h-12 rounded-xl cta-violet text-white font-semibold text-sm flex items-center justify-center gap-3 cursor-pointer disabled:opacity-60"
            >
              <span className="w-5 h-5 rounded-full bg-white text-[#211B35] font-bold text-xs flex items-center justify-center">
                G
              </span>
              {loading ? 'Connecting…' : 'Continue with Google'}
            </button>

            <div className="pt-4 border-t border-[#7050D8]/12 flex items-start gap-2.5 text-xs text-[#77718B] leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-[#7050D8] shrink-0 mt-0.5" />
              <span>
                Your profile details are protected by strict user-scoped access rules. GovCareer only requests your basic Google identity to authenticate your account.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
