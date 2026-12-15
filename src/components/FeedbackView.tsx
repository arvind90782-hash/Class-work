import React, { useEffect, useState } from 'react';
import { CheckCircle2, MessageSquare, Send, Star } from 'lucide-react';
import type {
  FeedbackCategory,
  FeedbackRecord,
  FeedbackStatus,
  StudentProfile,
  SubjectRecord,
} from '../types/classwork';
import { api } from '../services/api';
import { formatIstTimestamp } from '../utils/academicDate';
import { EmptyState } from './ui/CommonUI';

const CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  general: 'General Feedback',
  notebook_pages: 'Notebook / Pages Quality',
  bug_report: 'Report a Problem / Bug',
  feature_request: 'Feature Suggestion',
};

const STATUS_STYLES: Record<FeedbackStatus, string> = {
  open: 'bg-amber-50 text-amber-800 border-amber-200',
  reviewed: 'bg-blue-50 text-blue-800 border-blue-200',
  resolved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
};

export function FeedbackView({
  user,
  subjects,
  onToast,
}: {
  user: StudentProfile;
  subjects: SubjectRecord[];
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const isOwner = user.role === 'owner';

  const [items, setItems] = useState<FeedbackRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [category, setCategory] = useState<FeedbackCategory>('general');
  const [subjectId, setSubjectId] = useState('');
  const [rating, setRating] = useState(5);
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [savingReviewId, setSavingReviewId] = useState<string | null>(null);

  async function loadFeedback() {
    setLoading(true);
    try {
      const res = await api.listFeedback();
      setItems(res.feedback);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load feedback');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadFeedback();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (message.trim().length < 3) {
      onToast('error', 'Please write a short feedback message.');
      return;
    }
    setSubmitting(true);
    try {
      await api.createFeedback({
        category,
        subjectId: subjectId || null,
        rating,
        message: message.trim(),
      });
      setMessage('');
      setRating(5);
      setSubjectId('');
      onToast('success', 'Thank you! Your feedback has been sent.');
      await loadFeedback();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not send feedback');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOwnerReview(item: FeedbackRecord, status: FeedbackStatus) {
    setSavingReviewId(item.id);
    try {
      await api.reviewFeedback(item.id, {
        status,
        owner_reply: replyDrafts[item.id] ?? item.owner_reply ?? null,
      });
      onToast('success', `Feedback marked as ${status}.`);
      await loadFeedback();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not update feedback');
    } finally {
      setSavingReviewId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#E8E0D5] pb-4">
        <h1 className="text-2xl font-bold text-[#603132] tracking-tight">
          Student Feedback &amp; Suggestions
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Share suggestions to improve the Class 5E Digital Notebook, report any issue, or request a feature.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Submit Feedback Form */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-[#603132]" />
            <h2 className="text-sm font-bold text-[#603132]">Send Feedback</h2>
          </div>

          <label className="block text-xs font-medium text-slate-700">
            Category
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as FeedbackCategory)}
              className="mt-1 w-full min-h-[40px] px-3 py-2 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
            >
              {Object.entries(CATEGORY_LABELS).map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Related Subject (optional)
            <select
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
              className="mt-1 w-full min-h-[40px] px-3 py-2 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
            >
              <option value="">All / General Portal</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-1">
            <span className="block text-xs font-medium text-slate-700">Experience Rating</span>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setRating(star)}
                  aria-label={`Rate ${star} out of 5`}
                  className="p-1.5 rounded-lg hover:bg-amber-50 transition-colors"
                >
                  <Star
                    className={`w-5 h-5 ${
                      star <= rating ? 'fill-amber-400 text-amber-500' : 'text-slate-300'
                    }`}
                  />
                </button>
              ))}
              <span className="ml-2 text-xs font-semibold text-[#603132]">{rating}/5</span>
            </div>
          </div>

          <label className="block text-xs font-medium text-slate-700">
            Your Message *
            <textarea
              required
              minLength={3}
              maxLength={1000}
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Write your suggestion, feedback, or issue clearly..."
              className="mt-1 w-full p-3 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
            />
          </label>

          <button
            type="submit"
            disabled={submitting || message.trim().length < 3}
            className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            <span>{submitting ? 'Sending…' : 'Submit Feedback'}</span>
          </button>
        </form>

        {/* Feedback History / Owner Review List */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#603132]">
              {isOwner ? `All Student Feedback (${items.length})` : `My Feedback (${items.length})`}
            </h2>
          </div>

          {loading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-28 rounded-xl bg-white border border-[#E8E0D5] animate-pulse" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              icon={<MessageSquare className="w-5 h-5" />}
              title="No feedback submitted yet"
              description="Use the form to share suggestions or report any problem with the Class 5E Digital Notebook."
            />
          ) : (
            <div className="space-y-3">
              {items.map((item) => {
                const subj = subjects.find((s) => s.id === item.subject_id);
                return (
                  <article
                    key={item.id}
                    className="rounded-xl border border-[#E8E0D5] bg-white p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-[#603132]">
                          {CATEGORY_LABELS[item.category]}
                        </span>
                        {subj ? (
                          <span className="text-slate-500">· {subj.short_name}</span>
                        ) : null}
                        <span className="text-amber-600 font-semibold">· {item.rating}★</span>
                      </div>
                      <span
                        className={`px-2 py-0.5 text-[11px] font-semibold rounded-full border capitalize ${STATUS_STYLES[item.status]}`}
                      >
                        {item.status}
                      </span>
                    </div>

                    <p className="text-sm text-slate-800 whitespace-pre-wrap">{item.message}</p>

                    <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        By {item.student_name} (Roll {item.student_roll})
                      </span>
                      <span className="tabular-nums">{formatIstTimestamp(item.created_at)}</span>
                    </div>

                    {item.owner_reply ? (
                      <div className="rounded-lg bg-[#FBF9F6] border border-[#E8E0D5] p-3 text-xs text-slate-700">
                        <span className="font-semibold text-[#603132]">Owner Reply: </span>
                        {item.owner_reply}
                      </div>
                    ) : null}

                    {isOwner ? (
                      <div className="pt-2 border-t border-[#F2ECE3] flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={replyDrafts[item.id] ?? item.owner_reply ?? ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Write a short reply to the student (optional)..."
                          className="flex-1 min-h-[34px] px-3 py-1 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={savingReviewId === item.id}
                            onClick={() => handleOwnerReview(item, 'reviewed')}
                            className="min-h-[34px] px-3 py-1 text-xs font-medium border border-[#E8E0D5] rounded-lg hover:bg-slate-50 text-slate-700"
                          >
                            Mark Reviewed
                          </button>
                          <button
                            type="button"
                            disabled={savingReviewId === item.id}
                            onClick={() => handleOwnerReview(item, 'resolved')}
                            className="min-h-[34px] inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold bg-[#128807] text-white rounded-lg hover:bg-[#0E6E05]"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Resolve</span>
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
