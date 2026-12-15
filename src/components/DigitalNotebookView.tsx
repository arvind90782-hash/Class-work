import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Eye,
  EyeOff,
  FileDown,
  Flag,
  History,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Upload,
} from 'lucide-react';
import type {
  NotebookPageSelectionRecord,
  StudentProfile,
  SubjectRecord,
  SubmissionPageRecord,
  TaskRecord,
} from '../types/classwork';
import { api } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { checkTaskFinalisationEligibility } from '../utils/notebookRules';
import { PdfStudioModal } from './PdfStudioModal';
import { ReportSubmissionModal } from './ReportSubmissionModal';
import {
  EmptyState,
  ImageLightbox,
  SlotStatusIndicator,
  TaskStatusText,
} from './ui/CommonUI';

export function DigitalNotebookView({
  user,
  subjects,
  initialSubjectId,
  initialTaskId,
  onToast,
  onUploadForTask,
}: {
  user: StudentProfile;
  subjects: SubjectRecord[];
  initialSubjectId?: string;
  initialTaskId?: string;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
  onUploadForTask: (subjectId: string, taskId: string, academicDate: string) => void;
}) {
  const isOwner = user.role === 'owner';

  const [selectedSubjectId, setSelectedSubjectId] = useState(
    initialSubjectId || subjects[0]?.id || ''
  );
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [search, setSearch] = useState('');

  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [selectedTaskId, setSelectedTaskId] = useState<string>(initialTaskId || '');
  const [taskDetail, setTaskDetail] = useState<TaskRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [expandedHistorySlots, setExpandedHistorySlots] = useState<Record<string, boolean>>({});
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [finalising, setFinalising] = useState(false);

  const [pdfStudioOpen, setPdfStudioOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{
    url: string;
    title: string;
    subtitle?: string;
    rot: number;
  } | null>(null);
  const [reportTarget, setReportTarget] = useState<{
    taskId: string;
    taskTitle: string;
    submissionId: string;
    submissionPageId?: string;
    contributorName: string;
  } | null>(null);

  useEffect(() => {
    if (initialSubjectId) setSelectedSubjectId(initialSubjectId);
  }, [initialSubjectId]);

  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      api
        .getTaskDetail(initialTaskId)
        .then((res) => {
          setSelectedSubjectId(res.task.subject_id);
          setTaskDetail(res.task);
        })
        .catch(() => {});
    }
  }, [initialTaskId]);

  async function loadTasksList() {
    if (!selectedSubjectId) return;
    setLoadingTasks(true);
    try {
      const res = await api.listTasks({
        subjectId: selectedSubjectId,
        status: statusFilter || undefined,
        search: search.trim() || undefined,
      });
      setTasks(res.tasks);
      if (res.tasks.length > 0) {
        const stillExists = res.tasks.some((t) => t.id === selectedTaskId);
        if (!stillExists) {
          setSelectedTaskId(res.tasks[0].id);
        }
      } else {
        setSelectedTaskId('');
        setTaskDetail(null);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load notebook tasks');
    } finally {
      setLoadingTasks(false);
    }
  }

  useEffect(() => {
    if (!selectedSubjectId && subjects[0]?.id) {
      setSelectedSubjectId(subjects[0].id);
      return;
    }
    loadTasksList();
  }, [selectedSubjectId, statusFilter, subjects]);

  async function loadTaskDetail(taskId: string) {
    if (!taskId) {
      setTaskDetail(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const res = await api.getTaskDetail(taskId);
      setTaskDetail(res.task);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load notebook pages');
    } finally {
      setLoadingDetail(false);
    }
  }

  useEffect(() => {
    if (selectedTaskId) {
      loadTaskDetail(selectedTaskId);
    }
  }, [selectedTaskId]);

  async function handleSelectOrReplacePage(
    slot: NotebookPageSelectionRecord,
    page: SubmissionPageRecord
  ) {
    if (!taskDetail) return;
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
        submissionPageId: page.id,
        rotationOverride: page.rotation,
        slotStatus: 'selected',
        includeInCompilation: true,
        actionType: isOwner
          ? slot.selected_submission_page_id
            ? 'replace'
            : 'select'
          : 'student_suggestion',
        reason: isOwner
          ? slot.selected_submission_page_id
            ? `Replaced with clearer page from ${page.contributor_name}`
            : `Selected page from ${page.contributor_name}`
          : `Suggested clearer page from ${page.contributor_name} (Roll ${page.contributor_roll})`,
      });
      onToast(
        'success',
        isOwner
          ? `Page ${slot.slot_number} updated to ${page.contributor_name}'s upload (previous version saved).`
          : `Replacement suggestion for Page ${slot.slot_number} recorded for the owner.`
      );
      await loadTaskDetail(taskDetail.id);
      await loadTasksList();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update page slot');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleSlotAction(
    slot: NotebookPageSelectionRecord,
    action: 'rotate' | 'needs_replacement' | 'missing' | 'toggle_include'
  ) {
    if (!taskDetail || !isOwner) return;
    setBusySlot(slot.id);
    try {
      if (action === 'rotate') {
        const nextRot = ((slot.rotation_override || slot.selected_page?.rotation || 0) + 90) % 360;
        await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
          submissionPageId: slot.selected_submission_page_id,
          rotationOverride: nextRot,
          slotStatus: slot.slot_status,
          includeInCompilation: slot.include_in_compilation,
          actionType: 'rotate',
          reason: `Rotated to ${nextRot}°`,
        });
      } else if (action === 'needs_replacement') {
        await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
          submissionPageId: slot.selected_submission_page_id,
          slotStatus: 'needs_replacement',
          includeInCompilation: true,
          actionType: 'mark_needs_replacement',
          reason: 'Marked as needing a clearer replacement photo',
        });
      } else if (action === 'missing') {
        await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
          submissionPageId: null,
          slotStatus: 'missing',
          includeInCompilation: true,
          actionType: 'mark_missing',
          reason: 'Marked missing from compiled notebook',
        });
      } else if (action === 'toggle_include') {
        await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
          submissionPageId: slot.selected_submission_page_id,
          includeInCompilation: !slot.include_in_compilation,
          actionType: 'remove_from_compilation',
          reason: slot.include_in_compilation
            ? 'Removed from final PDF compilation'
            : 'Included back in final PDF compilation',
        });
      }
      await loadTaskDetail(taskDetail.id);
      await loadTasksList();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Slot update failed');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleReorderSlot(index: number, delta: -1 | 1) {
    if (!taskDetail?.selections || !isOwner) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= taskDetail.selections.length) return;
    const ids = taskDetail.selections.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(nextIdx, 0, moved);
    try {
      await api.reorderNotebookSlots(taskDetail.id, ids);
      onToast('success', 'Notebook page order updated.');
      await loadTaskDetail(taskDetail.id);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to reorder pages');
    }
  }

  async function handleAddMissingSlot() {
    if (!taskDetail || !isOwner) return;
    try {
      await api.addNotebookSlot(taskDetail.id, 'Added missing page slot for upcoming upload');
      onToast('success', 'Added a new numbered page slot.');
      await loadTaskDetail(taskDetail.id);
      await loadTasksList();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to add page slot');
    }
  }

  async function handleRestoreVersion(historyId: string) {
    if (!taskDetail || !isOwner) return;
    try {
      await api.restorePageVersion(historyId, 'Restored previous selected page from history');
      onToast('success', 'Previous page selection restored.');
      await loadTaskDetail(taskDetail.id);
      await loadTasksList();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to restore page version');
    }
  }

  async function handleToggleFinalise() {
    if (!taskDetail || !isOwner) return;
    setFinalising(true);
    try {
      const nextFinal = taskDetail.status !== 'finalised';
      await api.finaliseTask(taskDetail.id, nextFinal);
      onToast(
        'success',
        nextFinal
          ? `Task "${taskDetail.title}" marked Finalised for Class 5E Digital Notebook.`
          : `Task "${taskDetail.title}" reopened for curation.`
      );
      await loadTaskDetail(taskDetail.id);
      await loadTasksList();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update task status');
    } finally {
      setFinalising(false);
    }
  }

  const activeSubject = subjects.find((s) => s.id === selectedSubjectId);
  const finalisationCheck = taskDetail?.selections
    ? checkTaskFinalisationEligibility(taskDetail.selections)
    : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Class 5E · {activeSubject?.short_name || 'Subject'} · Academic Date · Curated Notebook Pages
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#603132]">
            Digital Notebook
          </h1>
        </div>

        <button
          type="button"
          onClick={() => setPdfStudioOpen(true)}
          className="min-h-[42px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-4 py-2 text-sm font-medium text-white hover:bg-[#4A2526] transition-colors whitespace-nowrap self-start md:self-auto"
        >
          <FileDown className="w-4 h-4" />
          <span>{isOwner ? 'Compile & Publish PDF' : 'Download Study PDFs'}</span>
        </button>
      </div>

      {/* Six Subject Selector Tabs */}
      <div
        role="tablist"
        aria-label="Class 5 subjects"
        className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[#E8E0D5]"
      >
        {subjects.map((subj) => {
          const active = subj.id === selectedSubjectId;
          return (
            <button
              key={subj.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedSubjectId(subj.id)}
              className={`min-h-[42px] px-3.5 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'border-[#603132] text-[#603132]'
                  : 'border-transparent text-slate-600 hover:text-[#603132]'
              }`}
            >
              {subj.short_name}
            </button>
          );
        })}
      </div>

      {/* Main Split: Left Task Index + Right Page-by-Page Curation Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Task Hierarchy Sidebar */}
        <aside className="lg:col-span-4 rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
          <div className="p-4 border-b border-[#F2ECE3] space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search tasks in this subject"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') loadTasksList();
                }}
                placeholder="Search title, chapter, date..."
                className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm rounded-lg border border-[#E8E0D5] focus:border-[#603132] focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                aria-label="Filter tasks by curation status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="flex-1 min-h-[38px] rounded-lg border border-[#E8E0D5] bg-white px-2.5 text-xs text-[#603132]"
              >
                <option value="">All Statuses</option>
                <option value="awaiting_review">Awaiting review</option>
                <option value="in_progress">In curation</option>
                <option value="needs_attention">Needs pages</option>
                <option value="finalised">Finalised</option>
              </select>
              <button
                type="button"
                onClick={loadTasksList}
                className="min-h-[38px] px-3 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Go
              </button>
            </div>
          </div>

          {loadingTasks ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-16 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : tasks.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-sm font-medium text-[#603132]">
                No tasks in {activeSubject?.short_name}
              </p>
              <p className="text-xs text-slate-500">
                Upload notebook pages for this subject to begin curating the Digital Notebook.
              </p>
              <button
                type="button"
                onClick={() => onUploadForTask(selectedSubjectId, '', '')}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#603132] rounded-lg hover:bg-[#4A2526]"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Work</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#F2ECE3] max-h-[68vh] overflow-y-auto">
              {tasks.map((t) => {
                const active = t.id === selectedTaskId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTaskId(t.id)}
                    className={`w-full text-left p-4 transition-colors ${
                      active ? 'bg-[#F5EFE6]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                      <span>{formatAcademicDate(t.academic_date)}</span>
                      <TaskStatusText status={t.status} />
                    </div>
                    <p className="mt-1 text-sm font-semibold text-[#603132] leading-snug">
                      {t.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 tabular-nums">
                      {t.selected_pages_count} selected · {t.submission_count}{' '}
                      {t.submission_count === 1 ? 'upload' : 'uploads'}
                      {t.missing_pages_count > 0 ? ` · ${t.missing_pages_count} missing` : ''}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right: Curated Page-by-Page Notebook Workspace */}
        <div className="lg:col-span-8 space-y-5">
          {loadingDetail ? (
            <div className="rounded-xl border border-[#E8E0D5] bg-white p-8 animate-pulse space-y-4">
              <div className="h-6 w-2/3 bg-slate-200 rounded" />
              <div className="h-64 w-full bg-slate-100 rounded-xl" />
            </div>
          ) : !taskDetail ? (
            <EmptyState
              icon={<BookOpen className="w-5 h-5" />}
              title="Select a task to open its notebook pages"
              description="Choose a Class 5 subject and task from the list to inspect selected pages, compare student alternatives, and manage page version history."
            />
          ) : (
            <>
              {/* Task Header Card */}
              <div className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span className="font-medium text-[#603132]">{taskDetail.subject_name}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {formatAcademicDate(taskDetail.academic_date, { includeWeekday: true })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <TaskStatusText status={taskDetail.status} />
                    </div>
                    <h2 className="text-xl font-bold text-[#603132]">{taskDetail.title}</h2>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                      {taskDetail.chapter ? <span>Chapter: {taskDetail.chapter}</span> : null}
                      {taskDetail.exercise ? <span>· Exercise: {taskDetail.exercise}</span> : null}
                      {taskDetail.page_numbers ? (
                        <span>· Book Pg: {taskDetail.page_numbers}</span>
                      ) : null}
                      {taskDetail.question_numbers ? (
                        <span>· Qs: {taskDetail.question_numbers}</span>
                      ) : null}
                    </div>
                    {taskDetail.instructions ? (
                      <p className="pt-1 text-xs text-slate-600">{taskDetail.instructions}</p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        onUploadForTask(
                          taskDetail.subject_id,
                          taskDetail.id,
                          taskDetail.academic_date
                        )
                      }
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Add Submission</span>
                    </button>

                    {isOwner ? (
                      <>
                        <button
                          type="button"
                          onClick={handleAddMissingSlot}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Page Slot</span>
                        </button>

                        <button
                          type="button"
                          disabled={
                            finalising ||
                            (taskDetail.status !== 'finalised' && !finalisationCheck?.canFinalise)
                          }
                          onClick={handleToggleFinalise}
                          title={
                            taskDetail.status !== 'finalised' && finalisationCheck?.reason
                              ? finalisationCheck.reason
                              : undefined
                          }
                          className={`min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap disabled:opacity-45 ${
                            taskDetail.status === 'finalised'
                              ? 'text-slate-700 bg-slate-100 hover:bg-slate-200'
                              : 'text-white bg-[#128807] hover:bg-[#0E6E05]'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {taskDetail.status === 'finalised' ? 'Reopen Task' : 'Finalise Task'}
                          </span>
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {isOwner && taskDetail.status !== 'finalised' && finalisationCheck && !finalisationCheck.canFinalise ? (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    {finalisationCheck.reason}
                  </p>
                ) : null}
              </div>

              {/* Numbered Page Slots (Page 1, Page 2, Page 3...) */}
              <div className="space-y-5">
                {(taskDetail.selections ?? []).map((slot, slotIdx) => {
                  const selPage = slot.selected_page;
                  const effectiveRot = slot.rotation_override || selPage?.rotation || 0;
                  const historyOpen = Boolean(expandedHistorySlots[slot.id]);
                  const isBusy = busySlot === slot.id;

                  return (
                    <section
                      key={slot.id}
                      aria-label={`Notebook Page ${slot.slot_number}`}
                      className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden"
                    >
                      {/* Slot Header */}
                      <div className="px-5 py-3.5 bg-slate-50/70 border-b border-[#F2ECE3] flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <h3 className="text-sm font-bold text-[#603132] tabular-nums">
                            Page {slot.slot_number}
                          </h3>
                          <SlotStatusIndicator status={slot.slot_status} />
                          {!slot.include_in_compilation ? (
                            <span className="text-xs text-slate-500">· Excluded from final PDF</span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {isOwner ? (
                            <>
                              <button
                                type="button"
                                disabled={slotIdx === 0 || isBusy}
                                onClick={() => handleReorderSlot(slotIdx, -1)}
                                aria-label={`Move Page ${slot.slot_number} up`}
                                className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-35"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={
                                  slotIdx === (taskDetail.selections?.length ?? 1) - 1 || isBusy
                                }
                                onClick={() => handleReorderSlot(slotIdx, 1)}
                                aria-label={`Move Page ${slot.slot_number} down`}
                                className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-35"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              {selPage ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSlotAction(slot, 'rotate')}
                                  aria-label={`Rotate Page ${slot.slot_number}`}
                                  className="min-h-[34px] inline-flex items-center gap-1 px-2.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] bg-white hover:bg-slate-50 rounded-lg"
                                >
                                  <RotateCw className="w-3.5 h-3.5" />
                                  <span>Rotate</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSlotAction(slot, 'needs_replacement')}
                                className="min-h-[34px] px-2.5 text-xs font-medium text-amber-800 border border-amber-200 bg-amber-50 hover:bg-amber-100 rounded-lg whitespace-nowrap"
                              >
                                Needs Replacement
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSlotAction(slot, 'missing')}
                                className="min-h-[34px] px-2.5 text-xs font-medium text-red-700 border border-red-200 bg-white hover:bg-red-50 rounded-lg whitespace-nowrap"
                              >
                                Mark Missing
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSlotAction(slot, 'toggle_include')}
                                className="min-h-[34px] inline-flex items-center gap-1 px-2.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] bg-white hover:bg-slate-50 rounded-lg whitespace-nowrap"
                              >
                                {slot.include_in_compilation ? (
                                  <>
                                    <EyeOff className="w-3.5 h-3.5" />
                                    <span>Exclude PDF</span>
                                  </>
                                ) : (
                                  <>
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>Include PDF</span>
                                  </>
                                )}
                              </button>
                            </>
                          ) : null}

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedHistorySlots((prev) => ({
                                ...prev,
                                [slot.id]: !prev[slot.id],
                              }))
                            }
                            className="min-h-[34px] inline-flex items-center gap-1 px-2.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] bg-white hover:bg-slate-50 rounded-lg whitespace-nowrap"
                          >
                            <History className="w-3.5 h-3.5" />
                            <span>History ({slot.version_history.length})</span>
                          </button>
                        </div>
                      </div>

                      {/* Selected Page Main Display */}
                      <div className="p-5 space-y-5">
                        {selPage ? (
                          <div className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                              <span>
                                Selected photo by{' '}
                                <strong className="text-[#603132]">
                                  {selPage.contributor_name} (Roll {selPage.contributor_roll})
                                </strong>
                                {selPage.submitted_at
                                  ? ` · Uploaded ${formatIstTimestamp(selPage.submitted_at)}`
                                  : ''}
                              </span>
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightbox({
                                      url: selPage.signed_url || '',
                                      title: `${taskDetail.title} — Selected Page ${slot.slot_number}`,
                                      subtitle: `Photo by ${selPage.contributor_name} (Roll ${selPage.contributor_roll})`,
                                      rot: effectiveRot,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 font-medium text-[#603132] hover:underline"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Full Screen</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReportTarget({
                                      taskId: taskDetail.id,
                                      taskTitle: taskDetail.title,
                                      submissionId: selPage.submission_id,
                                      submissionPageId: selPage.id,
                                      contributorName: selPage.contributor_name || 'Student',
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-slate-500 hover:text-amber-700"
                                >
                                  <Flag className="w-3.5 h-3.5" />
                                  <span>Report</span>
                                </button>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                setLightbox({
                                  url: selPage.signed_url || '',
                                  title: `${taskDetail.title} — Selected Page ${slot.slot_number}`,
                                  subtitle: `Photo by ${selPage.contributor_name} (Roll ${selPage.contributor_roll})`,
                                  rot: effectiveRot,
                                })
                              }
                              className="w-full rounded-xl border border-[#E8E0D5] bg-slate-50 p-3 flex items-center justify-center hover:border-[#603132] transition-colors"
                            >
                              {selPage.signed_url ? (
                                <img
                                  src={selPage.signed_url}
                                  alt={`${taskDetail.title} selected page ${slot.slot_number}`}
                                  referrerPolicy="no-referrer"
                                  style={{ transform: `rotate(${effectiveRot}deg)` }}
                                  className="max-h-[460px] max-w-full object-contain rounded"
                                />
                              ) : (
                                <div className="py-12 px-4 text-center text-xs text-slate-500">
                                  Stored image file is missing from archive storage.
                                </div>
                              )}
                            </button>
                          </div>
                        ) : (
                          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/80 p-6 text-center space-y-2">
                            <AlertTriangle className="w-5 h-5 text-amber-600 mx-auto" />
                            <p className="text-sm font-semibold text-[#603132]">
                              No page selected yet for Page {slot.slot_number}
                            </p>
                            <p className="text-xs text-slate-500 max-w-md mx-auto">
                              {slot.alternatives.length > 0
                                ? isOwner
                                  ? 'Choose the clearest student-uploaded image from the alternatives below.'
                                  : 'Student uploads are available below while awaiting owner selection.'
                                : 'No student has uploaded a photo for this page slot yet.'}
                            </p>
                          </div>
                        )}

                        {/* Separate Alternative Uploads Tray */}
                        <div className="pt-4 border-t border-[#F2ECE3] space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-[#603132]">
                              Available Student Uploads ({slot.alternatives.length})
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Original uploaded pages are never overwritten or deleted when switching selections.
                            </p>
                          </div>

                          {slot.alternatives.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No student photos uploaded for this task yet.
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                              {slot.alternatives.map((alt) => {
                                const isCurrent = alt.id === slot.selected_submission_page_id;
                                return (
                                  <div
                                    key={alt.id}
                                    className={`rounded-xl border p-3 flex flex-col gap-2.5 ${
                                      isCurrent
                                        ? 'border-[#603132] bg-[#F5EFE6]/40'
                                        : 'border-[#E8E0D5] bg-white'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLightbox({
                                          url: alt.signed_url || '',
                                          title: `${taskDetail.title} — Alternative Pg ${alt.page_number}`,
                                          subtitle: `${alt.contributor_name} (Roll ${alt.contributor_roll})`,
                                          rot: alt.rotation,
                                        })
                                      }
                                      className="aspect-[4/3] rounded-lg bg-slate-50 border border-[#E8E0D5] overflow-hidden flex items-center justify-center"
                                    >
                                      {alt.signed_url ? (
                                        <img
                                          src={alt.signed_url}
                                          alt={`Alternative page ${alt.page_number} by ${alt.contributor_name}`}
                                          referrerPolicy="no-referrer"
                                          style={{ transform: `rotate(${alt.rotation}deg)` }}
                                          className="max-h-full max-w-full object-contain"
                                        />
                                      ) : (
                                        <span className="text-[11px] text-slate-400 px-2 text-center">
                                          Image unavailable
                                        </span>
                                      )}
                                    </button>

                                    <div className="text-xs">
                                      <p className="font-semibold text-[#603132] truncate">
                                        {alt.contributor_name} (Roll {alt.contributor_roll})
                                      </p>
                                      <p className="text-[11px] text-slate-500 tabular-nums">
                                        Uploaded Pg {alt.page_number} ·{' '}
                                        {alt.submitted_at ? formatIstTimestamp(alt.submitted_at) : ''}
                                      </p>
                                    </div>

                                    {isCurrent ? (
                                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#603132]">
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        <span>Currently Selected</span>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleSelectOrReplacePage(slot, alt)}
                                        className="min-h-[36px] w-full px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap bg-[#603132] text-white hover:bg-[#4A2526] disabled:opacity-50"
                                      >
                                        {isOwner
                                          ? slot.selected_submission_page_id
                                            ? `Replace Page ${slot.slot_number}`
                                            : `Select for Page ${slot.slot_number}`
                                          : 'Suggest as Clearer Page'}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* Expandable Version History & Owner Restore */}
                        {historyOpen ? (
                          <div className="pt-4 border-t border-[#F2ECE3] space-y-2.5">
                            <p className="text-xs font-semibold text-[#603132]">
                              Page {slot.slot_number} Version History
                            </p>
                            {slot.version_history.length === 0 ? (
                              <p className="text-xs text-slate-500">
                                No selection changes or suggestions recorded for this page yet.
                              </p>
                            ) : (
                              <div className="divide-y divide-[#F2ECE3] rounded-lg border border-[#E8E0D5] bg-slate-50/60">
                                {slot.version_history.map((h) => (
                                  <div
                                    key={h.id}
                                    className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                                  >
                                    <div>
                                      <p className="font-medium text-[#603132]">
                                        {h.action_type.replace(/_/g, ' ')} · by {h.changed_by_name}
                                      </p>
                                      {h.reason ? (
                                        <p className="text-slate-600 mt-0.5">{h.reason}</p>
                                      ) : null}
                                      <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                                        {formatIstTimestamp(h.created_at)}
                                      </p>
                                    </div>
                                    {isOwner && h.previous_submission_page_id ? (
                                      <button
                                        type="button"
                                        onClick={() => handleRestoreVersion(h.id)}
                                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#603132] bg-white border border-[#E8E0D5] hover:bg-[#F5EFE6] rounded-lg whitespace-nowrap"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        <span>Restore Previous</span>
                                      </button>
                                    ) : null}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      <PdfStudioModal
        open={pdfStudioOpen}
        user={user}
        subjects={subjects}
        defaultSubjectId={selectedSubjectId}
        defaultDate={taskDetail?.academic_date}
        onClose={() => setPdfStudioOpen(false)}
        onToast={onToast}
      />

      {reportTarget ? (
        <ReportSubmissionModal
          open={true}
          taskId={reportTarget.taskId}
          taskTitle={reportTarget.taskTitle}
          submissionId={reportTarget.submissionId}
          submissionPageId={reportTarget.submissionPageId}
          contributorName={reportTarget.contributorName}
          onClose={() => setReportTarget(null)}
          onSubmitted={() =>
            onToast('success', 'Report submitted to the Class 5E archive owner.')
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
