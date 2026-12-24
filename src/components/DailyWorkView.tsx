import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Columns2,
  Flag,
  Pencil,
  Plus,
  Search,
  Upload,
} from 'lucide-react';
import type { StudentProfile, SubjectRecord, SubmissionRecord, TaskRecord } from '../types/classwork';
import { api } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { ReportSubmissionModal } from './ReportSubmissionModal';
import { DateNavigator, EmptyState, ImageLightbox, TaskStatusText } from './ui/CommonUI';

export function DailyWorkView({
  user,
  subjects,
  selectedDate,
  initialSubjectFilter,
  onChangeDate,
  onToast,
  onUploadForTask,
  onOpenInNotebook,
}: {
  user: StudentProfile;
  subjects: SubjectRecord[];
  selectedDate: string;
  initialSubjectFilter?: string;
  onChangeDate: (date: string) => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
  onUploadForTask: (subjectId: string, taskId: string, academicDate: string) => void;
  onOpenInNotebook: (taskId: string) => void;
}) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [submissionsByTask, setSubmissionsByTask] = useState<Record<string, SubmissionRecord[]>>({});
  const [subjectFilter, setSubjectFilter] = useState<string>(initialSubjectFilter || '');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [lightbox, setLightbox] = useState<{ url: string; title: string; subtitle: string; rot: number } | null>(
    null
  );
  const [compareTaskId, setCompareTaskId] = useState<string | null>(null);
  const [reportTarget, setReportTarget] = useState<{
    taskId: string;
    taskTitle: string;
    submissionId: string;
    contributorName: string;
  } | null>(null);

  // Owner date-edit modal
  const [editingDateTask, setEditingDateTask] = useState<TaskRecord | null>(null);
  const [newAcademicDate, setNewAcademicDate] = useState('');
  const [dateChangeReason, setDateChangeReason] = useState('');
  const [savingDate, setSavingDate] = useState(false);

  useEffect(() => {
    setSubjectFilter(initialSubjectFilter || '');
  }, [initialSubjectFilter]);

  async function loadDailyWork() {
    setLoading(true);
    setError(null);
    try {
      const [taskRes, subRes] = await Promise.all([
        api.listTasks({
          academicDate: selectedDate,
          subjectId: subjectFilter || undefined,
          search: search.trim() || undefined,
        }),
        api.listSubmissions({
          academicDate: selectedDate,
          subjectId: subjectFilter || undefined,
          search: search.trim() || undefined,
        }),
      ]);
      setTasks(taskRes.tasks);
      const grouped: Record<string, SubmissionRecord[]> = {};
      for (const s of subRes.submissions) {
        if (!grouped[s.task_id]) grouped[s.task_id] = [];
        grouped[s.task_id].push(s);
      }
      setSubmissionsByTask(grouped);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load daily work');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDailyWork();
  }, [selectedDate, subjectFilter]);

  async function handleSaveAcademicDate(e: React.FormEvent) {
    e.preventDefault();
    if (!editingDateTask || !newAcademicDate) return;
    setSavingDate(true);
    try {
      await api.updateTask(editingDateTask.id, {
        academic_date: newAcademicDate,
        date_change_reason: dateChangeReason.trim() || 'Academic date corrected by owner',
      });
      onToast(
        'success',
        `Moved "${editingDateTask.title}" to ${formatAcademicDate(newAcademicDate)} with audit record.`
      );
      setEditingDateTask(null);
      setDateChangeReason('');
      await loadDailyWork();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update academic date');
    } finally {
      setSavingDate(false);
    }
  }

  const tasksBySubject = subjects
    .filter((s) => !subjectFilter || s.id === subjectFilter)
    .map((subj) => ({
      subject: subj,
      tasks: tasks.filter((t) => t.subject_id === subj.id),
    }))
    .filter((group) => group.tasks.length > 0);

  const compareSubs = compareTaskId ? submissionsByTask[compareTaskId] ?? [] : [];
  const compareTask = compareTaskId ? tasks.find((t) => t.id === compareTaskId) ?? null : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500">
            All Student Uploads by Subject · Separate from Curated Digital Notebook
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#603132]">
            Daily Work — {formatAcademicDate(selectedDate)}
          </h1>
        </div>
        <DateNavigator date={selectedDate} onChange={onChangeDate} label="Daily work academic date" />
      </div>

      {/* Filter & search bar */}
      <div className="rounded-xl border border-[#E8E0D5] bg-white p-4 flex flex-col md:flex-row items-stretch md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            aria-label="Search daily work by title, chapter, exercise, or contributor"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') loadDailyWork();
            }}
            placeholder="Search task title, chapter, exercise, or contributor..."
            className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm rounded-lg border border-[#E8E0D5] text-[#603132] focus:border-[#603132] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter daily work by subject"
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          className="min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm text-[#603132]"
        >
          <option value="">All 6 Subjects</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={loadDailyWork}
          className="min-h-[42px] px-4 py-2 text-sm font-medium text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg whitespace-nowrap"
        >
          Apply
        </button>
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="rounded-xl border border-[#E8E0D5] bg-white p-6 animate-pulse">
              <div className="h-4 w-44 bg-slate-200 rounded" />
              <div className="mt-3 h-24 w-full bg-slate-100 rounded-lg" />
            </div>
          ))}
        </div>
      ) : tasksBySubject.length === 0 ? (
        <EmptyState
          icon={<Calendar className="w-5 h-5" />}
          title={`No recorded Class 5E work for ${formatAcademicDate(selectedDate)}`}
          description="Use the date navigation arrows above to browse previous academic days, or upload notebook photos for this date."
          action={
            <button
              type="button"
              onClick={() => onUploadForTask(subjectFilter || subjects[0]?.id || '', '', selectedDate)}
              className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#603132] rounded-lg hover:bg-[#4A2526]"
            >
              <Upload className="w-4 h-4" />
              <span>Upload Work for This Date</span>
            </button>
          }
        />
      ) : (
        <div className="space-y-8">
          {tasksBySubject.map(({ subject, tasks: subjTasks }) => (
            <section key={subject.id} className="space-y-3">
              <div className="flex items-baseline justify-between border-b border-[#E8E0D5] pb-2">
                <h2 className="text-base font-semibold text-[#603132]">{subject.name}</h2>
                <span className="text-xs text-slate-500 tabular-nums">
                  {subjTasks.length} {subjTasks.length === 1 ? 'task' : 'tasks'}
                </span>
              </div>

              <div className="space-y-4">
                {subjTasks.map((task) => {
                  const subs = submissionsByTask[task.id] ?? [];
                  return (
                    <article
                      key={task.id}
                      className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4"
                    >
                      <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                            <TaskStatusText status={task.status} />
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {subs.length} {subs.length === 1 ? 'student submission' : 'student submissions'}
                            </span>
                            {task.chapter ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{task.chapter}</span>
                              </>
                            ) : null}
                            {task.exercise ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{task.exercise}</span>
                              </>
                            ) : null}
                            {task.question_numbers ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{task.question_numbers}</span>
                              </>
                            ) : null}
                          </div>
                          <h3 className="text-lg font-semibold text-[#603132]">{task.title}</h3>
                          {task.instructions ? (
                            <p className="text-xs text-slate-600 leading-relaxed">{task.instructions}</p>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {subs.length > 1 ? (
                            <button
                              type="button"
                              onClick={() => setCompareTaskId(task.id)}
                              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#603132] bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
                            >
                              <Columns2 className="w-3.5 h-3.5" />
                              <span>Compare ({subs.length})</span>
                            </button>
                          ) : null}

                          <button
                            type="button"
                            onClick={() => onUploadForTask(task.subject_id, task.id, task.academic_date)}
                            className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add Version</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onOpenInNotebook(task.id)}
                            className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#603132] bg-[#F5EFE6] hover:bg-[#EDE3D4] rounded-lg whitespace-nowrap"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>Open in Notebook</span>
                          </button>

                          {user.role === 'owner' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDateTask(task);
                                setNewAcademicDate(task.academic_date);
                              }}
                              aria-label={`Edit academic date for ${task.title}`}
                              className="min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Edit Date</span>
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {/* Submissions list */}
                      {subs.length === 0 ? (
                        <p className="text-xs text-slate-500 pt-2 border-t border-[#F2ECE3]">
                          No visible student photo submissions for this task yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#F2ECE3] border-t border-[#F2ECE3]">
                          {subs.map((sub) => (
                            <div key={sub.id} className="pt-4 first:pt-4 pb-3 last:pb-0 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                                  <span className="font-semibold text-[#603132]">
                                    {sub.contributor_name} (Roll {sub.contributor_roll})
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="tabular-nums">
                                    {sub.pages.length} {sub.pages.length === 1 ? 'page' : 'pages'}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="tabular-nums">
                                    Uploaded {formatIstTimestamp(sub.submitted_at)}
                                  </span>
                                  {sub.is_hidden ? (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-red-700 font-medium">Hidden by Owner</span>
                                    </>
                                  ) : null}
                                </div>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setReportTarget({
                                      taskId: task.id,
                                      taskTitle: task.title,
                                      submissionId: sub.id,
                                      contributorName: sub.contributor_name,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-amber-700"
                                >
                                  <Flag className="w-3.5 h-3.5" />
                                  <span>Report issue</span>
                                </button>
                              </div>

                              {sub.notes ? (
                                <p className="text-xs text-slate-600">Note: {sub.notes}</p>
                              ) : null}

                              <div className="flex items-center gap-3 overflow-x-auto pb-1">
                                {sub.pages.map((pg) => (
                                  <button
                                    key={pg.id}
                                    type="button"
                                    onClick={() =>
                                      setLightbox({
                                        url: pg.signed_url || '',
                                        title: `${task.title} — Page ${pg.page_number}`,
                                        subtitle: `${sub.contributor_name} (Roll ${sub.contributor_roll}) · Uploaded ${formatIstTimestamp(sub.submitted_at)}`,
                                        rot: pg.rotation,
                                      })
                                    }
                                    className="group shrink-0 text-left"
                                  >
                                    <div className="h-32 w-24 rounded-lg border border-[#E8E0D5] bg-slate-50 overflow-hidden flex items-center justify-center group-hover:border-[#603132] transition-colors">
                                      {pg.signed_url ? (
                                        <img
                                          src={pg.signed_url}
                                          alt={`${task.title} page ${pg.page_number} by ${sub.contributor_name}`}
                                          referrerPolicy="no-referrer"
                                          style={{ transform: `rotate(${pg.rotation}deg)` }}
                                          className="max-h-full max-w-full object-contain"
                                        />
                                      ) : (
                                        <span className="text-[10px] text-slate-400 px-1 text-center">Page Not Uploaded</span>
                                      )}
                                    </div>
                                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums text-center">
                                      Pg {pg.page_number}
                                    </p>
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Side-by-side Alternative Submissions Comparison Modal */}
      {compareTask && compareSubs.length > 1 ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Compare submissions for ${compareTask.title}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4"
        >
          <div className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl border border-[#E8E0D5] bg-white overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E8E0D5] flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-[#603132]">
                  Compare Submissions — {compareTask.title}
                </h3>
                <p className="text-xs text-slate-500">
                  Compare clarity, completeness, and diagrams across classmates. Neatness alone does not guarantee accuracy.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareTaskId(null)}
                className="min-h-[38px] px-3 text-xs font-medium text-slate-700 border border-[#E8E0D5] rounded-lg hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-6">
              {compareSubs.map((sub) => (
                <div key={sub.id} className="space-y-3 border border-[#E8E0D5] rounded-xl p-4">
                  <div>
                    <p className="text-sm font-semibold text-[#603132]">
                      {sub.contributor_name} (Roll {sub.contributor_roll})
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {sub.pages.length} pages · {formatIstTimestamp(sub.submitted_at)}
                    </p>
                    {sub.notes ? <p className="mt-1 text-xs text-slate-600">{sub.notes}</p> : null}
                  </div>
                  <div className="space-y-3">
                    {sub.pages.map((pg) => (
                      <div key={pg.id} className="space-y-1">
                        <p className="text-xs font-medium text-slate-600 tabular-nums">
                          Page {pg.page_number}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              url: pg.signed_url || '',
                              title: `${compareTask.title} — Page ${pg.page_number}`,
                              subtitle: `${sub.contributor_name} (Roll ${sub.contributor_roll})`,
                              rot: pg.rotation,
                            })
                          }
                          className="w-full rounded-lg border border-[#E8E0D5] bg-slate-50 overflow-hidden flex items-center justify-center p-2 hover:border-[#603132]"
                        >
                          {pg.signed_url ? (
                            <img
                              src={pg.signed_url}
                              alt={`Page ${pg.page_number} by ${sub.contributor_name}`}
                              referrerPolicy="no-referrer"
                              style={{ transform: `rotate(${pg.rotation}deg)` }}
                              className="max-h-80 object-contain"
                            />
                          ) : (
                            <span className="text-xs text-slate-400 py-8">Image unavailable</span>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* Owner Academic Date Edit Modal */}
      {editingDateTask ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-date-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4"
        >
          <form
            onSubmit={handleSaveAcademicDate}
            className="w-full max-w-md rounded-2xl border border-[#E8E0D5] bg-white p-6 space-y-4 shadow-lg"
          >
            <h3 id="edit-date-title" className="text-lg font-semibold text-[#603132]">
              Edit Academic Work Date
            </h3>
            <p className="text-xs text-slate-500">
              Previous date ({formatAcademicDate(editingDateTask.academic_date)}) and who changed it will be preserved in the Owner Audit Log.
            </p>
            <div>
              <label htmlFor="new-academic-date" className="block text-xs font-medium text-slate-700">
                New Academic Date
              </label>
              <input
                id="new-academic-date"
                type="date"
                required
                value={newAcademicDate}
                onChange={(e) => setNewAcademicDate(e.target.value)}
                className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="date-reason" className="block text-xs font-medium text-slate-700">
                Reason for Date Change
              </label>
              <input
                id="date-reason"
                type="text"
                required
                value={dateChangeReason}
                onChange={(e) => setDateChangeReason(e.target.value)}
                placeholder="e.g. Work was assigned on Thursday, uploaded Friday"
                className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingDateTask(null)}
                className="min-h-[40px] px-4 text-sm text-slate-700 border border-[#E8E0D5] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingDate}
                className="min-h-[40px] px-4 text-sm font-medium text-white bg-[#603132] rounded-lg disabled:opacity-50"
              >
                {savingDate ? 'Saving...' : 'Save Date'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {reportTarget ? (
        <ReportSubmissionModal
          open={true}
          taskId={reportTarget.taskId}
          taskTitle={reportTarget.taskTitle}
          submissionId={reportTarget.submissionId}
          contributorName={reportTarget.contributorName}
          onClose={() => setReportTarget(null)}
          onSubmitted={() =>
            onToast('success', 'Report sent to the Class 5E archive owner for review.')
          }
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
