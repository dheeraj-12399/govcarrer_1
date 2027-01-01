import React from 'react';
import { ArrowLeft, ExternalLink, GitCompareArrows, Trash2 } from 'lucide-react';
import { assessApplyFlow } from '../lib/applyPortal';
import type { Recruitment } from '../types/govcareer';

interface ComparePageProps {
  items: Recruitment[];
  onRemove: (recId: string) => void;
  onClearAll: () => void;
  onOpenRecruitment: (rec: Recruitment) => void;
  onExplore: () => void;
}

export const ComparePage: React.FC<ComparePageProps> = ({
  items,
  onRemove,
  onClearAll,
  onOpenRecruitment,
  onExplore,
}) => {
  const rows: { label: string; render: (r: Recruitment) => string }[] = [
    { label: 'Organisation', render: (r) => r.orgName || 'Not specified' },
    { label: 'Category / Sector', render: (r) => [r.category, r.subCategory].filter(Boolean).join(' · ') || 'Not specified' },
    { label: 'Vacancies', render: (r) => (r.vacancies ? r.vacancies.toLocaleString('en-IN') : r.vacanciesText || 'Not specified') },
    { label: 'Pay Level / Salary', render: (r) => [r.payLevel, r.salaryLabel].filter(Boolean).join(' · ') || 'Not specified' },
    { label: 'Qualification', render: (r) => r.minQualification || r.qualificationDetail || 'Not specified' },
    { label: 'Age Limit', render: (r) => (r.minAge || r.maxAge ? `${r.minAge ?? '—'}–${r.maxAge ?? '—'} yrs` : 'Not specified') },
    { label: 'Experience', render: (r) => (r.experienceYears ? `${r.experienceYears} year(s)` : 'Freshers / Not specified') },
    { label: 'Posting Location', render: (r) => r.locationText || r.state || (r.jurisdiction === 'central' ? 'All India' : 'Not specified') },
    { label: 'Selection Process', render: (r) => r.selectionProcess || 'Not specified' },
    { label: 'Application Fee', render: (r) => r.applicationFee || 'Not specified' },
    { label: 'Deadline (IST)', render: (r) => r.effectiveDeadline || r.deadline || 'Not specified' },
    { label: 'Apply Link Status', render: (r) => assessApplyFlow(r).primaryLabel },
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <button
            onClick={onExplore}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#77718B] hover:text-[#7050D8] mb-3 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Explore more opportunities
          </button>
          <p className="text-xs font-semibold text-[#7050D8]">Side-by-Side Comparison</p>
          <h1 className="mt-1 font-display text-3xl sm:text-4xl font-bold text-[#211B35] tracking-tight">
            Compare Opportunities ({items.length}/4)
          </h1>
          <p className="mt-2 text-sm text-[#77718B]">
            Only recorded official fields are compared; missing details are clearly marked “Not specified”.
          </p>
        </div>
        {items.length > 0 && (
          <button
            onClick={onClearAll}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-[#D9C8FF] text-xs font-semibold text-[#77718B] hover:text-[#B91C1C] hover:border-[#FECACA] cursor-pointer self-start"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear All
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="elevated-card rounded-3xl p-12 text-center">
          <GitCompareArrows className="w-10 h-10 text-[#B69AFF] mx-auto mb-3" />
          <h2 className="font-display text-xl font-bold text-[#211B35]">No vacancies selected to compare</h2>
          <p className="mt-2 text-sm text-[#77718B] max-w-md mx-auto">
            Open any recruitment notification and click “Compare” to compare up to 4 real opportunities side by side.
          </p>
          <button
            onClick={onExplore}
            className="mt-6 px-6 py-2.5 rounded-xl cta-violet text-white text-sm font-semibold cursor-pointer"
          >
            Browse Opportunities
          </button>
        </div>
      ) : (
        <div className="elevated-card rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm min-w-[680px]">
              <thead>
                <tr className="bg-[#FAF9FD] border-b border-[#7050D8]/12 align-top">
                  <th className="py-5 px-5 text-xs font-bold text-[#77718B] w-44">Attribute</th>
                  {items.map((item) => (
                    <th key={item.id} className="py-5 px-5 min-w-[220px]">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          onClick={() => onOpenRecruitment(item)}
                          className="text-left font-display text-sm font-bold text-[#211B35] hover:text-[#7050D8] leading-snug cursor-pointer"
                        >
                          {item.title}
                        </button>
                        <button
                          onClick={() => onRemove(item.id)}
                          aria-label={`Remove ${item.title} from comparison`}
                          className="p-1.5 rounded-lg text-[#77718B] hover:text-[#B91C1C] hover:bg-[#FEF2F2] shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <button
                        onClick={() => onOpenRecruitment(item)}
                        className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[#7050D8] hover:underline cursor-pointer"
                      >
                        Open details
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#7050D8]/10">
                {rows.map((row) => (
                  <tr key={row.label} className="hover:bg-[#FAF9FD]/70 align-top">
                    <td className="py-3.5 px-5 text-xs font-semibold text-[#77718B]">{row.label}</td>
                    {items.map((item) => {
                      const val = row.render(item);
                      return (
                        <td
                          key={item.id}
                          className={`py-3.5 px-5 text-xs leading-relaxed ${
                            val === 'Not specified' ? 'text-[#77718B] italic' : 'text-[#211B35] font-medium'
                          }`}
                        >
                          {val}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
