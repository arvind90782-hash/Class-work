import React, { useState } from 'react';
import { Flag, X } from 'lucide-react';
import type { ReportCategory } from '../types/classwork';
import { api } from '../services/api';

const CATEGORIES: Array<{ value: ReportCategory; label: string }> = [
  { value: 'unclear_photo', label: 'Blurry or unreadable photograph' },
  { value: 'incomplete_work', label: 'Incomplete notebook work / missing questions' },
  { value: 'wrong_subject_or_date', label: 'Wrong subject, chapter, or academic date' },
  { value: 'potential_error', label: 'Potential academic error in written work' },
  { value: 'inappropriate', label: 'Off-topic or inappropriate image' },
  { value: 'other', label: 'Other issue' },
];

export function ReportSubmissionModal({
  open,
  taskId,
  taskTitle,
  submissionId,
  submissionPageId,
  contributorName,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  taskId: string;
  taskTitle: string;
  submissionId: string;
  submissionPageId?: string | null;
  contributorName: string;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const [category, setCategory] = useState<ReportCategory>('unclear_photo');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.createReport({
        taskId,
        submissionId,
        submissionPageId: submissionPageId ?? null,
        reasonCategory: category,
        details,
      });
      setDetails('');
      onSubmitted();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit report');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2C1B1B]/45 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E8E0D5] bg-white p-6 shadow-lg">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="report-modal-title" className="text-lg font-bold text-[#603132]">
              Report Submission Issue
            </h3>
            <p className="mt-0.5 text-xs text-[#6B5E58]">
              {taskTitle} · Submitted by {contributorName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report dialog"
            className="p-1.5 text-[#8C7B73] hover:text-[#2C1B1B] rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {error ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </div>
          ) : null}

          <div>
            <label htmlFor="report-category" className="block text-xs font-medium text-[#4A3E3A]">
              Issue Type
            </label>
            <select
              id="report-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as ReportCategory)}
              className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm text-[#2C1B1B]"
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="report-details" className="block text-xs font-medium text-[#4A3E3A]">
              Details for Archive Owner
            </label>
            <textarea
              id="report-details"
              required
              minLength={3}
              rows={3}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Explain which page or question looks unclear, missing, or needs review..."
              className="mt-1.5 w-full rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 text-sm font-medium text-[#4A3E3A] border border-[#E8E0D5] rounded-lg hover:bg-[#FAF8F5]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[42px] inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg disabled:opacity-50"
            >
              <Flag className="w-3.5 h-3.5" />
              <span>{busy ? 'Sending...' : 'Send Report'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
