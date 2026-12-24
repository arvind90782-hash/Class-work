import React, { useEffect, useState } from 'react';
import { BookOpen, FileText, Flag, Search, Upload } from 'lucide-react';
import type {
  StudentProfile,
  SubjectRecord,
  SubmissionLifecycleStatus,
  SubmissionRecord,
} from '../types/classwork';
import { api } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { ReportSubmissionModal } from './ReportSubmissionModal';
import { EmptyState, ImageLightbox } from './ui/CommonUI';

export function SubmissionsAndContributionsView({
  mode,
  user,
  subjects,
  onToast,
  onOpenInNotebook,
  onGoUpload,
}: {
  mode: 'all' | 'mine';
  user: StudentProfile;
  subjects: SubjectRecord[];
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
  onOpenInNotebook: (taskId: string) => void;
  onGoUpload: () => void;
}) {
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [subjectId, setSubjectId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');

  const [lightbox, setLightbox] = useState<{
    url: string;
    title: string;
    subtitle: string;
    rot: number;
  } | null>(null);
  const [reportTarget, setReportTarget] = useState<{
    taskId: string;
    taskTitle: string;
    submissionId: string;
    contributorName: string;
  } | null>(null);
  const [lifecycleBusyId, setLifecycleBusyId] = useState<string | null>(null);

  async function handleLifecycleChange(
    sub: SubmissionRecord,
    nextStatus: SubmissionLifecycleStatus,
    reviewNote?: string | null
  ) {
    setLifecycleBusyId(sub.id);
    try {
      const res = await api.updateSubmissionLifecycle(sub.id, {
        status: nextStatus,
        review_note: reviewNote,
        expectedVersion: sub.version,
      });
      setSubmissions((prev) => prev.map((s) => (s.id === res.submission.id ? res.submission : s)));
      onToast('success', `Submission marked as ${nextStatus.replace('_', ' ')}.`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update submission status');
    } finally {
      setLifecycleBusyId(null);
    }
  }

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSubmissions({
        mine: mode === 'mine' ? '1' : undefined,
        subjectId: subjectId || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        search: search.trim() || undefined,
      });
      setSubmissions(res.submissions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load submissions');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [mode, subjectId, dateFrom, dateTo]);

  const totalPagesContributed = submissions.reduce((sum, s) => sum + s.pages.length, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500">
            {mode === 'mine'
              ? `${user.display_name} (Roll ${user.roll_number}) · Personal Contribution Record`
              : 'Searchable Class 5E Archive · All Student Uploads'}
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#603132]">
            {mode === 'mine' ? 'My Contributions' : 'All Submissions'}
          </h1>
        </div>

        <button
          type="button"
          onClick={onGoUpload}
          className="min-h-[42px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-4 py-2 text-sm font-medium text-white hover:bg-[#4A2526] whitespace-nowrap self-start sm:self-auto"
        >
          <Upload className="w-4 h-4" />
          <span>Upload Work</span>
        </button>
      </div>

      {mode === 'mine' ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <div className="rounded-xl border border-[#E8E0D5] bg-white p-4">
            <p className="text-xs text-slate-500">My Uploads</p>
            <p className="mt-1 font-display text-2xl font-bold text-[#603132] tabular-nums">
              {submissions.length}
            </p>
          </div>
          <div className="rounded-xl border border-[#E8E0D5] bg-white p-4">
            <p className="text-xs text-slate-500">Notebook Pages Shared</p>
            <p className="mt-1 font-display text-2xl font-bold text-[#603132] tabular-nums">
              {totalPagesContributed}
            </p>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-xl border border-[#E8E0D5] bg-white p-4">
            <p className="text-xs text-slate-500">Account Attribution</p>
            <p className="mt-1 text-sm font-semibold text-[#603132]">
              {user.display_name} · Roll {user.roll_number}
            </p>
          </div>
        </div>
      ) : null}

      {/* Search & Filter Bar */}
      <div className="rounded-xl border border-[#E8E0D5] bg-white p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="relative md:col-span-5">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            aria-label="Search submissions by task title, chapter, subject, date, or contributor"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') loadData();
            }}
            placeholder="Search task, chapter, subject, contributor..."
            className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm rounded-lg border border-[#E8E0D5] focus:border-[#603132] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by subject"
          value={subjectId}
          onChange={(e) => setSubjectId(e.target.value)}
          className="md:col-span-3 min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm"
        >
          <option value="">All 6 Subjects</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.short_name}
            </option>
          ))}
        </select>

        <input
          type="date"
          aria-label="From academic date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          className="md:col-span-2 min-h-[42px] rounded-lg border border-[#E8E0D5] px-2.5 py-2 text-xs tabular-nums"
        />

        <div className="md:col-span-2 flex gap-2">
          <input
            type="date"
            aria-label="To academic date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="flex-1 min-w-0 min-h-[42px] rounded-lg border border-[#E8E0D5] px-2.5 py-2 text-xs tabular-nums"
          />
          <button
            type="button"
            onClick={loadData}
            className="min-h-[42px] px-3 text-xs font-medium text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg shrink-0"
          >
            Go
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-32 rounded-xl border border-[#E8E0D5] bg-white animate-pulse" />
          ))}
        </div>
      ) : submissions.length === 0 ? (
        <EmptyState
          icon={<FileText className="w-5 h-5" />}
          title={
            mode === 'mine'
              ? 'You have not uploaded any notebook pages yet'
              : 'No matching submissions found'
          }
          description={
            mode === 'mine'
              ? 'When you photograph and submit classroom work, your complete personal contribution history will appear here.'
              : 'Try broadening your search keyword, clearing the date range, or selecting all subjects.'
          }
          action={
            search || subjectId || dateFrom || dateTo ? (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSubjectId('');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="min-h-[40px] px-4 py-2 text-sm font-medium text-[#603132] border border-[#E8E0D5] rounded-lg hover:bg-slate-50"
              >
                Clear Filters
              </button>
            ) : (
              <button
                type="button"
                onClick={onGoUpload}
                className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-[#603132] rounded-lg hover:bg-[#4A2526]"
              >
                Upload Notebook Work
              </button>
            )
          }
        />
      ) : (
        <div className="space-y-4">
          {submissions.map((sub) => (
            <article
              key={sub.id}
              className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-3.5"
            >
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                    <span className="font-medium text-[#603132]">{sub.subject_name}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Work Date {formatAcademicDate(sub.academic_date)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {sub.pages.length} {sub.pages.length === 1 ? 'page' : 'pages'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="rounded-full bg-[#FBF6EA] border border-[#D7B56D]/70 px-2 py-0.5 text-[11px] font-semibold text-[#603132] uppercase tracking-wide">
                      {(sub.status || 'submitted').replace('_', ' ')}
                    </span>
                    {sub.version ? (
                      <span className="text-[11px] font-mono text-slate-400">v{sub.version}</span>
                    ) : null}
                    {sub.is_hidden ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-700 font-medium">Hidden by owner</span>
                      </>
                    ) : null}
                  </div>

                  <h2 className="mt-1 text-base font-semibold text-[#603132]">
                    {sub.task_title || 'Untitled Task'}
                  </h2>

                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    Submitted by{' '}
                    <span className="font-medium text-slate-700">
                      {sub.contributor_name} (Roll {sub.contributor_roll})
                    </span>{' '}
                    · {formatIstTimestamp(sub.submitted_at)}
                  </p>
                  {sub.notes ? <p className="mt-1 text-xs text-slate-600">Note: {sub.notes}</p> : null}
                  {sub.review_note ? (
                    <p className="mt-1 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 inline-block">
                      Review Note: {sub.review_note}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {user.role === 'owner' && sub.status !== 'finalized' ? (
                    <>
                      {sub.status === 'submitted' ? (
                        <button
                          type="button"
                          disabled={lifecycleBusyId === sub.id}
                          onClick={() => void handleLifecycleChange(sub, 'under_review')}
                          className="min-h-[34px] px-2.5 py-1 text-xs font-medium border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#FAF8F5] rounded-lg whitespace-nowrap disabled:opacity-50"
                        >
                          Review
                        </button>
                      ) : null}
                      {sub.status === 'submitted' || sub.status === 'under_review' ? (
                        <button
                          type="button"
                          disabled={lifecycleBusyId === sub.id}
                          onClick={() => {
                            const note = window.prompt('Enter review note for changes requested:', sub.review_note || '');
                            if (note !== null) {
                              void handleLifecycleChange(sub, 'changes_requested', note);
                            }
                          }}
                          className="min-h-[34px] px-2.5 py-1 text-xs font-medium border border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100 rounded-lg whitespace-nowrap disabled:opacity-50"
                        >
                          Request Changes
                        </button>
                      ) : null}
                      {sub.status !== 'approved' ? (
                        <button
                          type="button"
                          disabled={lifecycleBusyId === sub.id}
                          onClick={() => void handleLifecycleChange(sub, 'approved')}
                          className="min-h-[34px] px-2.5 py-1 text-xs font-semibold bg-[#128807] text-white hover:bg-[#0E6E05] rounded-lg whitespace-nowrap disabled:opacity-50"
                        >
                          Approve
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={lifecycleBusyId === sub.id}
                          onClick={() => void handleLifecycleChange(sub, 'finalized')}
                          className="min-h-[34px] px-2.5 py-1 text-xs font-semibold bg-[#603132] text-white hover:bg-[#4A2526] rounded-lg whitespace-nowrap disabled:opacity-50"
                        >
                          Finalize
                        </button>
                      )}
                    </>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onOpenInNotebook(sub.task_id)}
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#603132] bg-[#F5EFE6] hover:bg-[#EDE3D4] rounded-lg whitespace-nowrap"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Open Notebook</span>
                  </button>

                  {mode === 'all' ? (
                    <button
                      type="button"
                      onClick={() =>
                        setReportTarget({
                          taskId: sub.task_id,
                          taskTitle: sub.task_title || 'Task',
                          submissionId: sub.id,
                          contributorName: sub.contributor_name,
                        })
                      }
                      className="min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-600 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                    >
                      <Flag className="w-3.5 h-3.5" />
                      <span>Report</span>
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-3 overflow-x-auto pb-1">
                {sub.pages.map((pg) => (
                  <button
                    key={pg.id}
                    type="button"
                    onClick={() =>
                      setLightbox({
                        url: pg.signed_url || '',
                        title: `${sub.task_title || 'Notebook'} — Page ${pg.page_number}`,
                        subtitle: `${sub.contributor_name} (Roll ${sub.contributor_roll}) · ${formatIstTimestamp(sub.submitted_at)}`,
                        rot: pg.rotation,
                      })
                    }
                    className="shrink-0 group text-left"
                  >
                    <div className="h-28 w-22 rounded-lg border border-[#E8E0D5] bg-slate-50 overflow-hidden flex items-center justify-center group-hover:border-[#603132]">
                      {pg.mime_type === 'application/pdf' ? (
                        <div className="flex flex-col items-center justify-center gap-1 p-2 text-center text-[#603132]">
                          <FileText className="w-6 h-6" />
                          <span className="text-[10px] font-bold">PDF</span>
                        </div>
                      ) : pg.signed_url ? (
                        <img
                          src={pg.signed_url}
                          alt={`Page ${pg.page_number} of ${sub.task_title}`}
                          referrerPolicy="no-referrer"
                          style={{ transform: `rotate(${pg.rotation}deg)` }}
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <span className="text-[10px] text-slate-400 px-1 text-center">Page Not Uploaded</span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 text-center tabular-nums">
                      Pg {pg.page_number}
                    </p>
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}

      {reportTarget ? (
        <ReportSubmissionModal
          open={true}
          taskId={reportTarget.taskId}
          taskTitle={reportTarget.taskTitle}
          submissionId={reportTarget.submissionId}
          contributorName={reportTarget.contributorName}
          onClose={() => setReportTarget(null)}
          onSubmitted={() => onToast('success', 'Report sent to the Class 5E archive owner.')}
        />
      ) : null}

      <ImageLightbox
        imageUrl={lightbox?.url ?? null}
        title={lightbox?.title ?? ''}
        subtitle={lightbox?.subtitle}
        initialRotation={lightbox?.rot ?? 0}
        onClose={() => setLightbox(null)}
      />
    </div>
  );
}
