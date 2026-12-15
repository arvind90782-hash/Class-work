import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileDown,
  Flag,
  FolderSearch,
  GripVertical,
  History,
  ListOrdered,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  NotebookPageSelectionRecord,
  PdfCompilationPayload,
  PdfCompilationTaskEntry,
  StudentProfile,
  SubjectRecord,
  SubmissionPageRecord,
  SubmissionRecord,
  TaskRecord,
} from '../types/classwork';
import { api } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { checkTaskFinalisationEligibility, normalizeRotation } from '../utils/notebookRules';
import { generateClassworkPdf } from '../utils/pdfGenerator';
import { PdfStudioModal } from './PdfStudioModal';
import { ReportSubmissionModal } from './ReportSubmissionModal';
import {
  ConfirmDialog,
  EmptyState,
  ImageLightbox,
  SlotStatusIndicator,
  TaskStatusText,
} from './ui/CommonUI';

interface ReaderPageItem {
  globalPage: number;
  task: TaskRecord;
  entry: PdfCompilationTaskEntry;
  page: PdfCompilationTaskEntry['pages'][number];
}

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

  // Clean Reader Mode vs Owner Curation Mode
  const [viewMode, setViewMode] = useState<'reader' | 'curation'>('reader');
  const [readerLayout, setReaderLayout] = useState<'flip' | 'scroll'>('flip');
  const [fullScreen, setFullScreen] = useState(false);

  // Automatic Subject Notebook Reader state
  const [readerPayload, setReaderPayload] = useState<PdfCompilationPayload | null>(null);
  const [loadingReader, setLoadingReader] = useState(true);
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [downloadingPdf, setDownloadingPdf] = useState<'subject' | 'task' | null>(null);

  // Owner Curation state
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string>(initialTaskId || '');
  const [taskDetail, setTaskDetail] = useState<TaskRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [expandedHistorySlots, setExpandedHistorySlots] = useState<Record<string, boolean>>({});
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [draggedSlotId, setDraggedSlotId] = useState<string | null>(null);
  const [dragOverSlotId, setDragOverSlotId] = useState<string | null>(null);
  const [reorderingLive, setReorderingLive] = useState(false);
  const [reorderingTasks, setReorderingTasks] = useState(false);
  const [finalising, setFinalising] = useState(false);

  // Inline Task Details editing & Delete in Owner Review
  const [editingTaskDetails, setEditingTaskDetails] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editSubjectId, setEditSubjectId] = useState('');
  const [editChapter, setEditChapter] = useState('');
  const [editExercise, setEditExercise] = useState('');
  const [editPages, setEditPages] = useState('');
  const [editQuestions, setEditQuestions] = useState('');
  const [editInstructions, setEditInstructions] = useState('');
  const [savingTaskDetails, setSavingTaskDetails] = useState(false);
  const [confirmDeleteTask, setConfirmDeleteTask] = useState(false);
  const [deletingTask, setDeletingTask] = useState(false);

  // Pick from other uploads/tasks modal for filling missing or any slots
  const [importPickerSlot, setImportPickerSlot] = useState<NotebookPageSelectionRecord | null>(null);
  const [importSubmissions, setImportSubmissions] = useState<SubmissionRecord[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importSearch, setImportSearch] = useState('');
  const [importAllSubjects, setImportAllSubjects] = useState(false);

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

  const selectedSubject = useMemo(
    () => subjects.find((s) => s.id === selectedSubjectId) || subjects[0],
    [subjects, selectedSubjectId]
  );

  useEffect(() => {
    if (initialSubjectId) setSelectedSubjectId(initialSubjectId);
  }, [initialSubjectId]);

  useEffect(() => {
    if (!selectedSubjectId && subjects[0]?.id) {
      setSelectedSubjectId(subjects[0].id);
    }
  }, [selectedSubjectId, subjects]);

  // Flatten compiled subject notebook into sequential pages (1..N)
  const readerPages = useMemo<ReaderPageItem[]>(() => {
    if (!readerPayload) return [];
    const items: ReaderPageItem[] = [];
    let globalPage = 1;
    for (const entry of readerPayload.entries) {
      for (const page of entry.pages) {
        items.push({
          globalPage,
          task: entry.task,
          entry,
          page,
        });
        globalPage += 1;
      }
    }
    return items;
  }, [readerPayload]);

  // Build chapter/task index with page ranges
  const chapterIndex = useMemo(() => {
    const list: Array<{
      task: TaskRecord;
      startIndex: number;
      startPage: number;
      endPage: number;
      pageCount: number;
    }> = [];
    let cursor = 0;
    for (const entry of readerPayload?.entries ?? []) {
      const count = entry.pages.length;
      if (count === 0) continue;
      list.push({
        task: entry.task,
        startIndex: cursor,
        startPage: cursor + 1,
        endPage: cursor + count,
        pageCount: count,
      });
      cursor += count;
    }
    return list;
  }, [readerPayload]);

  async function loadReaderNotebook(subjectId: string, jumpToTaskId?: string) {
    if (!subjectId) return;
    setLoadingReader(true);
    try {
      const payload = await api.getPdfCompilationPayload({
        pdfType: 'subject_notebook',
        subjectId,
      });
      setReaderPayload(payload);

      if (jumpToTaskId) {
        let idx = 0;
        let found = false;
        for (const entry of payload.entries) {
          if (entry.task.id === jumpToTaskId && entry.pages.length > 0) {
            setCurrentPageIndex(idx);
            found = true;
            break;
          }
          idx += entry.pages.length;
        }
        if (!found) setCurrentPageIndex(0);
      } else {
        setCurrentPageIndex(0);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load digital notebook');
    } finally {
      setLoadingReader(false);
    }
  }

  useEffect(() => {
    if (selectedSubjectId) {
      loadReaderNotebook(selectedSubjectId, initialTaskId);
    }
  }, [selectedSubjectId]);

  useEffect(() => {
    if (!initialTaskId) return;
    setSelectedTaskId(initialTaskId);
    api
      .getTaskDetail(initialTaskId)
      .then((res) => {
        setSelectedSubjectId(res.task.subject_id);
        setTaskDetail(res.task);
        if (isOwner && res.task.status !== 'finalised') {
          setViewMode('curation');
        }
      })
      .catch(() => {});
  }, [initialTaskId, isOwner]);

  // Keyboard navigation in reader & full-screen mode
  useEffect(() => {
    if (viewMode !== 'reader') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape' && fullScreen) {
        setFullScreen(false);
      } else if (e.key === 'ArrowRight') {
        setCurrentPageIndex((i) => Math.min(Math.max(0, readerPages.length - 1), i + 1));
      } else if (e.key === 'ArrowLeft') {
        setCurrentPageIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, fullScreen, readerPages.length]);

  // Owner Curation loaders
  async function loadTasksList() {
    if (!selectedSubjectId || !isOwner) return;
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
    if (isOwner && viewMode === 'curation' && selectedSubjectId) {
      loadTasksList();
    }
  }, [isOwner, viewMode, selectedSubjectId, statusFilter]);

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
    if (isOwner && viewMode === 'curation' && selectedTaskId) {
      loadTaskDetail(selectedTaskId);
    }
  }, [isOwner, viewMode, selectedTaskId]);

  async function handleDownloadFullNotebookPdf() {
    if (!readerPayload || readerPages.length === 0) {
      onToast('info', 'No ready notebook pages available to export yet.');
      return;
    }
    setDownloadingPdf('subject');
    try {
      const result = await generateClassworkPdf(readerPayload);
      const a = document.createElement('a');
      a.href = result.previewUrl;
      a.download = result.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(result.previewUrl), 4000);
      onToast('success', `Downloaded ${result.filename} (${result.pageCount} pages).`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not generate notebook PDF');
    } finally {
      setDownloadingPdf(null);
    }
  }

  async function handleDownloadTaskPdf(entry: PdfCompilationTaskEntry) {
    if (!readerPayload || entry.pages.length === 0) return;
    setDownloadingPdf('task');
    try {
      const taskPayload: PdfCompilationPayload = {
        ...readerPayload,
        title: `${entry.task.subject_short_name || selectedSubject?.short_name || 'Class 5E'} — ${entry.task.title}`,
        academicDate: entry.task.academic_date,
        entries: [entry],
        totalSelectedPages: entry.pages.length,
        totalMissingPages: entry.missingSlots.length,
        warnings: [],
      };
      const result = await generateClassworkPdf(taskPayload);
      const a = document.createElement('a');
      a.href = result.previewUrl;
      a.download = result.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(result.previewUrl), 4000);
      onToast('success', `Downloaded ${result.filename} (${result.pageCount} pages).`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not generate chapter PDF');
    } finally {
      setDownloadingPdf(null);
    }
  }

  // Owner curation handlers
  async function handleSelectSlot(
    slot: NotebookPageSelectionRecord,
    submissionPage: SubmissionPageRecord,
    actionType: 'select' | 'replace' | 'student_suggestion'
  ) {
    if (!taskDetail) return;
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
        submissionPageId: submissionPage.id,
        rotationOverride: submissionPage.rotation,
        slotStatus: 'selected',
        includeInCompilation: true,
        actionType,
        reason:
          actionType === 'student_suggestion'
            ? 'Suggested clearer alternative photo for this page slot'
            : undefined,
      });
      onToast(
        'success',
        `Page ${slot.slot_number} updated to ${submissionPage.contributor_name}'s upload.`
      );
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadTasksList(),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update page selection');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleRotateSlot(slot: NotebookPageSelectionRecord, delta: number) {
    if (!taskDetail || !slot.selected_submission_page_id) return;
    setBusySlot(slot.id);
    try {
      const nextRot = normalizeRotation((slot.rotation_override || 0) + delta);
      await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
        submissionPageId: slot.selected_submission_page_id,
        rotationOverride: nextRot,
        slotStatus: slot.slot_status,
        includeInCompilation: slot.include_in_compilation,
        actionType: 'rotate',
        reason: `Rotated to ${nextRot}°`,
      });
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to rotate page');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleToggleExcludeSlot(slot: NotebookPageSelectionRecord) {
    if (!taskDetail) return;
    setBusySlot(slot.id);
    try {
      const nextInclude = !slot.include_in_compilation;
      await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
        submissionPageId: slot.selected_submission_page_id,
        rotationOverride: slot.rotation_override,
        slotStatus: nextInclude
          ? slot.selected_submission_page_id
            ? 'selected'
            : 'missing'
          : 'awaiting_review',
        includeInCompilation: nextInclude,
        actionType: 'remove_from_compilation',
        reason: nextInclude ? 'Restored to notebook PDF compilation' : 'Excluded from notebook PDF',
      });
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update slot');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleMarkMissing(slot: NotebookPageSelectionRecord) {
    if (!taskDetail) return;
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(taskDetail.id, slot.slot_number, {
        submissionPageId: null,
        slotStatus: 'missing',
        includeInCompilation: true,
        actionType: 'mark_missing',
        reason: 'Marked missing pending clearer upload',
      });
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to mark slot missing');
    } finally {
      setBusySlot(null);
    }
  }

  async function commitSlotOrder(nextList: NotebookPageSelectionRecord[]) {
    if (!taskDetail) return;
    const prevSelections = taskDetail.selections ?? [];
    // Optimistic live update so the admin sees the new Page 1, 2, 3... order immediately
    const optimistic = nextList.map((item, idx) => ({ ...item, slot_number: idx + 1 }));
    setTaskDetail({ ...taskDetail, selections: optimistic });
    setReorderingLive(true);
    try {
      await api.reorderNotebookSlots(
        taskDetail.id,
        nextList.map((s) => s.id)
      );
      onToast('success', 'Page order updated live.');
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      setTaskDetail({ ...taskDetail, selections: prevSelections });
      onToast('error', err instanceof Error ? err.message : 'Failed to reorder pages');
    } finally {
      setReorderingLive(false);
    }
  }

  async function handleReorderSlot(slotIdx: number, direction: -1 | 1) {
    if (!taskDetail?.selections) return;
    const list = [...taskDetail.selections];
    const targetIdx = slotIdx + direction;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    [list[slotIdx], list[targetIdx]] = [list[targetIdx], list[slotIdx]];
    await commitSlotOrder(list);
  }

  async function handleMoveSlotToNumber(fromIdx: number, targetPageNumber: number) {
    if (!taskDetail?.selections) return;
    const list = [...taskDetail.selections];
    const toIdx = Math.max(0, Math.min(list.length - 1, targetPageNumber - 1));
    if (fromIdx === toIdx) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    await commitSlotOrder(list);
  }

  async function handleDropOnSlot(targetSlotId: string) {
    const sourceId = draggedSlotId;
    setDraggedSlotId(null);
    setDragOverSlotId(null);
    if (!sourceId || sourceId === targetSlotId || !taskDetail?.selections) return;
    const list = [...taskDetail.selections];
    const fromIdx = list.findIndex((s) => s.id === sourceId);
    const toIdx = list.findIndex((s) => s.id === targetSlotId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    await commitSlotOrder(list);
  }

  async function handleAddMissingSlot() {
    if (!taskDetail) return;
    try {
      await api.addNotebookSlot(taskDetail.id, 'Missing page slot added by owner');
      onToast('success', 'Added a new page slot.');
      await loadTaskDetail(taskDetail.id);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to add page slot');
    }
  }

  async function handleRestoreHistory(historyId: string) {
    if (!taskDetail) return;
    try {
      await api.restorePageVersion(historyId, 'Restored previous page version');
      onToast('success', 'Restored previous page version.');
      await loadTaskDetail(taskDetail.id);
      await loadReaderNotebook(selectedSubjectId, taskDetail.id);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to restore version');
    }
  }

  async function openImportPicker(slot: NotebookPageSelectionRecord, allSubjects: boolean = false) {
    setImportPickerSlot(slot);
    setImportAllSubjects(allSubjects);
    setImportLoading(true);
    try {
      const res = await api.listSubmissions(
        allSubjects ? {} : { subjectId: taskDetail?.subject_id || selectedSubjectId }
      );
      setImportSubmissions(res.submissions);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load uploads');
    } finally {
      setImportLoading(false);
    }
  }

  async function handleMoveTaskOrder(idx: number, direction: -1 | 1) {
    if (!selectedSubjectId || reorderingTasks) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= tasks.length) return;
    const prevTasks = [...tasks];
    const nextTasks = [...tasks];
    [nextTasks[idx], nextTasks[targetIdx]] = [nextTasks[targetIdx], nextTasks[idx]];
    setTasks(nextTasks);
    setReorderingTasks(true);
    try {
      await api.reorderSubjectTasks(
        selectedSubjectId,
        nextTasks.map((t) => t.id)
      );
      onToast('success', 'Subject chapter order updated.');
      await loadReaderNotebook(selectedSubjectId, selectedTaskId);
    } catch (err) {
      setTasks(prevTasks);
      onToast('error', err instanceof Error ? err.message : 'Failed to reorder tasks');
    } finally {
      setReorderingTasks(false);
    }
  }

  function openTaskEditor() {
    if (!taskDetail) return;
    setEditTitle(taskDetail.title);
    setEditDate(taskDetail.academic_date);
    setEditSubjectId(taskDetail.subject_id);
    setEditChapter(taskDetail.chapter || '');
    setEditExercise(taskDetail.exercise || '');
    setEditPages(taskDetail.page_numbers || '');
    setEditQuestions(taskDetail.question_numbers || '');
    setEditInstructions(taskDetail.instructions || '');
    setEditingTaskDetails(true);
  }

  async function handleSaveTaskDetails(e: React.FormEvent) {
    e.preventDefault();
    if (!taskDetail) return;
    setSavingTaskDetails(true);
    try {
      await api.updateTask(taskDetail.id, {
        title: editTitle.trim(),
        academic_date: editDate,
        subject_id: editSubjectId,
        chapter: editChapter.trim() || null,
        exercise: editExercise.trim() || null,
        page_numbers: editPages.trim() || null,
        question_numbers: editQuestions.trim() || null,
        instructions: editInstructions.trim() || null,
      });
      setEditingTaskDetails(false);
      onToast('success', 'Task details updated.');
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadTasksList(),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update task details');
    } finally {
      setSavingTaskDetails(false);
    }
  }

  async function handleDeleteCurrentTask() {
    if (!taskDetail) return;
    setDeletingTask(true);
    try {
      await api.deleteTask(taskDetail.id, 'Deleted by owner from Digital Notebook');
      setConfirmDeleteTask(false);
      setEditingTaskDetails(false);
      onToast('success', `Deleted "${taskDetail.title}".`);
      setSelectedTaskId('');
      setTaskDetail(null);
      await Promise.all([loadTasksList(), loadReaderNotebook(selectedSubjectId)]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to delete task');
    } finally {
      setDeletingTask(false);
    }
  }

  async function handleToggleFinalise() {
    if (!taskDetail) return;
    setFinalising(true);
    try {
      const nextFinalised = taskDetail.status !== 'finalised';
      await api.finaliseTask(taskDetail.id, nextFinalised);
      onToast(
        'success',
        nextFinalised
          ? `Task "${taskDetail.title}" finalised in the Digital Notebook.`
          : `Task "${taskDetail.title}" reopened for curation.`
      );
      await loadTaskDetail(taskDetail.id);
      await loadTasksList();
      await loadReaderNotebook(selectedSubjectId, taskDetail.id);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not update task status');
    } finally {
      setFinalising(false);
    }
  }

  const finalisationCheck = taskDetail?.selections
    ? checkTaskFinalisationEligibility(taskDetail.selections)
    : null;

  const activeReaderItem = readerPages[currentPageIndex] ?? null;

  return (
    <div className="space-y-6">
      {/* Header & Subject Selector */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#E8E0D5] pb-4">
        <div>
          <h1 className="text-2xl font-bold text-[#603132] tracking-tight">
            {selectedSubject ? `${selectedSubject.name} Digital Notebook` : 'Digital Notebook'}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Page-by-page Class 5E notebook — read online in full screen or download the complete PDF line-wise.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewMode === 'reader' && readerPages.length > 0 ? (
            <>
              <button
                type="button"
                onClick={() => setFullScreen(true)}
                className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-[#603132] bg-white border border-[#E8E0D5] hover:bg-[#FBF9F6] rounded-lg"
              >
                <Maximize2 className="w-4 h-4" />
                <span>Full Screen</span>
              </button>

              <button
                type="button"
                disabled={downloadingPdf !== null}
                onClick={handleDownloadFullNotebookPdf}
                className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#128807] hover:bg-[#0E6E05] rounded-lg shadow-sm disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                <span>
                  {downloadingPdf === 'subject'
                    ? 'Preparing PDF…'
                    : `Download Full Notebook PDF (${readerPages.length} pg)`}
                </span>
              </button>
            </>
          ) : null}

          {isOwner ? (
            <>
              <div className="inline-flex rounded-lg border border-[#E8E0D5] bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('reader')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                    viewMode === 'reader'
                      ? 'bg-[#603132] text-white'
                      : 'text-slate-600 hover:text-[#603132]'
                  }`}
                >
                  Notebook Reader
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('curation')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 ${
                    viewMode === 'curation'
                      ? 'bg-[#603132] text-white'
                      : 'text-slate-600 hover:text-[#603132]'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Owner Review</span>
                </button>
              </div>

              {viewMode === 'curation' ? (
                <button
                  type="button"
                  onClick={() => setPdfStudioOpen(true)}
                  className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg"
                >
                  <FileDown className="w-4 h-4" />
                  <span>PDF Studio</span>
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* Subject Switcher */}
      <div className="flex flex-wrap gap-2">
        {subjects.map((subj) => {
          const active = subj.id === selectedSubjectId;
          return (
            <button
              key={subj.id}
              type="button"
              onClick={() => setSelectedSubjectId(subj.id)}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                active
                  ? 'bg-[#603132] text-white border-[#603132]'
                  : 'bg-white text-slate-700 border-[#E8E0D5] hover:bg-slate-50'
              }`}
            >
              {subj.name}
            </button>
          );
        })}
      </div>

      {/* ===================================================================== */}
      {/* MODE 1: CLEAN PAGE-BY-PAGE NOTEBOOK READER (Students + Owner default) */}
      {/* ===================================================================== */}
      {viewMode === 'reader' ? (
        loadingReader ? (
          <div className="rounded-xl border border-[#E8E0D5] bg-white p-8 animate-pulse space-y-4">
            <div className="h-6 w-1/3 bg-slate-200 rounded" />
            <div className="h-[440px] w-full bg-slate-100 rounded-xl" />
          </div>
        ) : readerPages.length === 0 ? (
          <EmptyState
            icon={<BookOpen className="w-5 h-5" />}
            title={`No ready notebook pages in ${selectedSubject?.name || 'this subject'} yet`}
            description="Once classwork photos are uploaded and selected for the notebook, pages will appear here automatically in chronological order with instant PDF download."
            action={
              <button
                type="button"
                onClick={() => onUploadForTask(selectedSubjectId, '', '')}
                className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#603132] rounded-lg hover:bg-[#4A2526]"
              >
                <Upload className="w-4 h-4" />
                <span>Upload Work</span>
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Line-Wise Chapter & Task Index */}
            <aside className="lg:col-span-4 rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
              <div className="px-4 py-3 bg-[#FBF9F6] border-b border-[#E8E0D5] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListOrdered className="w-4 h-4 text-[#603132]" />
                  <h2 className="text-xs font-bold uppercase tracking-wide text-[#603132]">
                    Notebook Index ({chapterIndex.length})
                  </h2>
                </div>
                <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                  {readerPages.length} {readerPages.length === 1 ? 'page' : 'pages'}
                </span>
              </div>

              <div className="divide-y divide-[#F2ECE3] max-h-[68vh] overflow-y-auto">
                {chapterIndex.map((item, idx) => {
                  const isCurrentTask = activeReaderItem?.task.id === item.task.id;
                  return (
                    <button
                      key={item.task.id}
                      type="button"
                      onClick={() => {
                        setCurrentPageIndex(item.startIndex);
                        setReaderLayout('flip');
                      }}
                      className={`w-full text-left p-3.5 transition-colors ${
                        isCurrentTask ? 'bg-[#F5EFE6]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                        <span>
                          {idx + 1}. {formatAcademicDate(item.task.academic_date)}
                        </span>
                        <span className="font-semibold text-[#603132]">
                          {item.startPage === item.endPage
                            ? `Pg ${item.startPage}`
                            : `Pg ${item.startPage}–${item.endPage}`}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-semibold text-[#603132] leading-snug">
                        {item.task.title}
                      </p>
                      {(item.task.chapter || item.task.exercise) ? (
                        <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                          {[item.task.chapter, item.task.exercise].filter(Boolean).join(' · ')}
                        </p>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right: Clean Page-by-Page or Line-Wise Scroll Reader */}
            <div className="lg:col-span-8 space-y-4">
              {/* Reader Toolbar */}
              <div className="rounded-xl border border-[#E8E0D5] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-lg border border-[#E8E0D5] bg-[#FBF9F6] p-0.5">
                  <button
                    type="button"
                    onClick={() => setReaderLayout('flip')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      readerLayout === 'flip'
                        ? 'bg-[#603132] text-white'
                        : 'text-slate-600 hover:text-[#603132]'
                    }`}
                  >
                    Page-by-Page
                  </button>
                  <button
                    type="button"
                    onClick={() => setReaderLayout('scroll')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      readerLayout === 'scroll'
                        ? 'bg-[#603132] text-white'
                        : 'text-slate-600 hover:text-[#603132]'
                    }`}
                  >
                    Line-Wise Scroll ({readerPages.length})
                  </button>
                </div>

                {readerLayout === 'flip' && activeReaderItem ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={currentPageIndex === 0}
                      onClick={() => setCurrentPageIndex((i) => Math.max(0, i - 1))}
                      className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-[#E8E0D5] rounded-lg bg-white text-[#603132] hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span>Prev</span>
                    </button>

                    <span className="text-xs font-bold text-[#603132] tabular-nums px-2">
                      Page {activeReaderItem.globalPage} of {readerPages.length}
                    </span>

                    <button
                      type="button"
                      disabled={currentPageIndex >= readerPages.length - 1}
                      onClick={() =>
                        setCurrentPageIndex((i) => Math.min(readerPages.length - 1, i + 1))
                      }
                      className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-[#E8E0D5] rounded-lg bg-white text-[#603132] hover:bg-slate-50 disabled:opacity-40"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                ) : null}
              </div>

              {readerLayout === 'flip' && activeReaderItem ? (
                <div className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden shadow-sm">
                  {/* Chapter/Task Header Bar */}
                  <div className="px-5 py-3.5 bg-[#FBF9F6] border-b border-[#E8E0D5] flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-[#603132]">
                          {formatAcademicDate(activeReaderItem.task.academic_date, {
                            includeWeekday: true,
                          })}
                        </span>
                        {activeReaderItem.task.chapter ? (
                          <span>· {activeReaderItem.task.chapter}</span>
                        ) : null}
                        {activeReaderItem.task.exercise ? (
                          <span>· {activeReaderItem.task.exercise}</span>
                        ) : null}
                      </div>
                      <h3 className="text-base font-bold text-[#603132] mt-0.5">
                        {activeReaderItem.task.title}
                      </h3>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={downloadingPdf !== null}
                        onClick={() => handleDownloadTaskPdf(activeReaderItem.entry)}
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#603132] bg-white border border-[#E8E0D5] hover:bg-slate-50 rounded-lg disabled:opacity-50"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        <span>Chapter PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFullScreen(true)}
                        aria-label="Open Full Screen"
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                        <span>Full Screen</span>
                      </button>
                    </div>
                  </div>

                  {/* Notebook Page Image */}
                  <div className="p-4 sm:p-6 bg-[#F7F4EE] flex items-center justify-center min-h-[460px]">
                    {activeReaderItem.page.signed_url ? (
                      <button
                        type="button"
                        onClick={() => setFullScreen(true)}
                        className="w-full flex items-center justify-center cursor-zoom-in"
                      >
                        <img
                          src={activeReaderItem.page.signed_url}
                          alt={`${activeReaderItem.task.title} — Page ${activeReaderItem.globalPage}`}
                          referrerPolicy="no-referrer"
                          style={{ transform: `rotate(${activeReaderItem.page.rotation}deg)` }}
                          className="max-h-[68vh] max-w-full object-contain rounded-lg shadow-md bg-white"
                        />
                      </button>
                    ) : (
                      <div className="py-16 text-center text-xs text-slate-500">
                        Stored image file is unavailable for this page.
                      </div>
                    )}
                  </div>

                  {/* Page Footer Attribution */}
                  <div className="px-5 py-3 bg-white border-t border-[#E8E0D5] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span>
                      Notebook Page {activeReaderItem.globalPage} (Task Pg{' '}
                      {activeReaderItem.page.slot_number}) · Shared by{' '}
                      <strong className="text-[#603132]">
                        {activeReaderItem.page.contributor_name}
                      </strong>
                      {activeReaderItem.page.contributor_roll
                        ? ` (Roll ${activeReaderItem.page.contributor_roll})`
                        : ''}
                    </span>
                    <span className="tabular-nums">
                      {formatIstTimestamp(activeReaderItem.page.submitted_at)}
                    </span>
                  </div>
                </div>
              ) : (
                /* Line-Wise Continuous Scroll View */
                <div className="space-y-6">
                  {chapterIndex.map((item, idx) => {
                    const entry = readerPayload!.entries.find((e) => e.task.id === item.task.id)!;
                    return (
                      <section
                        key={item.task.id}
                        className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden"
                      >
                        <div className="px-5 py-3.5 bg-[#FBF9F6] border-b border-[#E8E0D5] flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-xs text-slate-500 tabular-nums">
                              {idx + 1}. {formatAcademicDate(item.task.academic_date)} ·{' '}
                              {item.startPage === item.endPage
                                ? `Page ${item.startPage}`
                                : `Pages ${item.startPage}–${item.endPage}`}
                            </p>
                            <h3 className="text-base font-bold text-[#603132]">
                              {item.task.title}
                            </h3>
                          </div>
                          <button
                            type="button"
                            disabled={downloadingPdf !== null}
                            onClick={() => handleDownloadTaskPdf(entry)}
                            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#603132] bg-white border border-[#E8E0D5] hover:bg-slate-50 rounded-lg disabled:opacity-50"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            <span>Download Chapter PDF</span>
                          </button>
                        </div>

                        <div className="p-4 sm:p-5 space-y-5 bg-[#F7F4EE]">
                          {entry.pages.map((pg, pIdx) => {
                            const gPage = item.startPage + pIdx;
                            return (
                              <div
                                key={`${item.task.id}-${pg.slot_number}`}
                                className="rounded-xl border border-[#E8E0D5] bg-white p-3 sm:p-4 space-y-2"
                              >
                                <div className="flex items-center justify-between text-xs text-slate-500">
                                  <span className="font-bold text-[#603132]">
                                    Page {gPage} of {readerPages.length}
                                  </span>
                                  <span>
                                    {pg.contributor_name}
                                    {pg.contributor_roll ? ` (Roll ${pg.contributor_roll})` : ''}
                                  </span>
                                </div>
                                {pg.signed_url ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCurrentPageIndex(gPage - 1);
                                      setFullScreen(true);
                                    }}
                                    className="w-full flex items-center justify-center bg-slate-50 rounded-lg p-2 cursor-zoom-in"
                                  >
                                    <img
                                      src={pg.signed_url}
                                      alt={`${item.task.title} — Page ${gPage}`}
                                      referrerPolicy="no-referrer"
                                      style={{ transform: `rotate(${pg.rotation}deg)` }}
                                      className="max-h-[75vh] max-w-full object-contain rounded"
                                    />
                                  </button>
                                ) : (
                                  <div className="py-10 text-center text-xs text-slate-400">
                                    Image unavailable
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        /* =================================================================== */
        /* MODE 2: OWNER REVIEW & CURATION (Hidden from regular students)      */
        /* =================================================================== */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Subject Task List */}
          <aside className="lg:col-span-4 rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
            <div className="p-4 border-b border-[#F2ECE3] space-y-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadTasksList()}
                    placeholder="Search tasks to review..."
                    className="w-full min-h-[38px] pl-8 pr-3 py-1.5 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6] focus:outline-none focus:border-[#603132]"
                  />
                </div>
                <select
                  aria-label="Filter tasks by curation status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="min-h-[38px] px-2.5 py-1.5 text-xs border border-[#E8E0D5] rounded-lg bg-white focus:outline-none focus:border-[#603132]"
                >
                  <option value="">All states</option>
                  <option value="awaiting_review">Awaiting review</option>
                  <option value="in_progress">In curation</option>
                  <option value="finalised">Finalised</option>
                </select>
              </div>
            </div>

            {loadingTasks ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-16 rounded-lg bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : tasks.length === 0 ? (
              <div className="p-6 text-center space-y-3">
                <p className="text-sm font-medium text-[#603132]">
                  No tasks in {selectedSubject?.name || 'this subject'}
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
                {tasks.map((t, tIdx) => {
                  const active = t.id === selectedTaskId;
                  return (
                    <div
                      key={t.id}
                      className={`p-3.5 transition-colors flex items-start gap-2 ${
                        active ? 'bg-[#F5EFE6]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTaskDetails(false);
                          setSelectedTaskId(t.id);
                        }}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                          <span>
                            {tIdx + 1}. {formatAcademicDate(t.academic_date)}
                          </span>
                          <TaskStatusText status={t.status} />
                        </div>
                        <p className="mt-1 text-sm font-semibold text-[#603132] leading-snug truncate">
                          {t.title}
                        </p>
                        <p className="mt-1 text-xs text-slate-500 tabular-nums">
                          {t.selected_pages_count} selected · {t.submission_count}{' '}
                          {t.submission_count === 1 ? 'upload' : 'uploads'}
                          {t.missing_pages_count > 0 ? ` · ${t.missing_pages_count} missing` : ''}
                        </p>
                      </button>

                      {tasks.length > 1 ? (
                        <div className="flex flex-col gap-1 shrink-0 pt-0.5">
                          <button
                            type="button"
                            disabled={tIdx === 0 || reorderingTasks}
                            onClick={() => handleMoveTaskOrder(tIdx, -1)}
                            aria-label={`Move ${t.title} up`}
                            className="h-6 w-6 inline-flex items-center justify-center rounded border border-[#E8E0D5] bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={tIdx === tasks.length - 1 || reorderingTasks}
                            onClick={() => handleMoveTaskOrder(tIdx, 1)}
                            aria-label={`Move ${t.title} down`}
                            className="h-6 w-6 inline-flex items-center justify-center rounded border border-[#E8E0D5] bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Right: Owner Slot-by-Slot Curation */}
          <div className="lg:col-span-8 space-y-5">
            {loadingDetail ? (
              <div className="rounded-xl border border-[#E8E0D5] bg-white p-8 animate-pulse space-y-4">
                <div className="h-6 w-2/3 bg-slate-200 rounded" />
                <div className="h-64 w-full bg-slate-100 rounded-xl" />
              </div>
            ) : !taskDetail ? (
              <EmptyState
                icon={<BookOpen className="w-5 h-5" />}
                title="Select a task to review its pages"
                description="Choose a Class 5 subject and task from the list to select student photos, rotate pages, and finalise the task for the Digital Notebook."
              />
            ) : (
              <>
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
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={openTaskEditor}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#603132] border border-[#E8E0D5] hover:bg-[#FBF9F6] rounded-lg whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit Details</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          loadReaderNotebook(selectedSubjectId, taskDetail.id);
                          setViewMode('reader');
                        }}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Live Preview</span>
                      </button>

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
                        onClick={() => setConfirmDeleteTask(true)}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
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
                    </div>
                  </div>

                  {taskDetail.status !== 'finalised' &&
                  finalisationCheck &&
                  !finalisationCheck.canFinalise ? (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                      {finalisationCheck.reason}
                    </p>
                  ) : null}

                  {editingTaskDetails ? (
                    <form
                      onSubmit={handleSaveTaskDetails}
                      className="rounded-xl border border-[#E8E0D5] bg-[#FBF9F6] p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold text-[#603132]">Edit Task Details</p>
                        <button
                          type="button"
                          onClick={() => setEditingTaskDetails(false)}
                          className="text-xs text-slate-500 hover:text-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                        <label className="font-medium text-slate-700 sm:col-span-2">
                          Task Title *
                          <input
                            type="text"
                            required
                            minLength={2}
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                        <label className="font-medium text-slate-700">
                          Academic Date *
                          <input
                            type="date"
                            required
                            value={editDate}
                            onChange={(e) => setEditDate(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                        <label className="font-medium text-slate-700">
                          Subject *
                          <select
                            value={editSubjectId}
                            onChange={(e) => setEditSubjectId(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          >
                            {subjects.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="font-medium text-slate-700">
                          Chapter
                          <input
                            type="text"
                            value={editChapter}
                            onChange={(e) => setEditChapter(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                        <label className="font-medium text-slate-700">
                          Exercise
                          <input
                            type="text"
                            value={editExercise}
                            onChange={(e) => setEditExercise(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                        <label className="font-medium text-slate-700">
                          Book Pages
                          <input
                            type="text"
                            value={editPages}
                            onChange={(e) => setEditPages(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                        <label className="font-medium text-slate-700">
                          Questions
                          <input
                            type="text"
                            value={editQuestions}
                            onChange={(e) => setEditQuestions(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                        <label className="font-medium text-slate-700 sm:col-span-2 lg:col-span-3">
                          Instructions
                          <input
                            type="text"
                            value={editInstructions}
                            onChange={(e) => setEditInstructions(e.target.value)}
                            className="mt-1 w-full min-h-[36px] px-3 py-1.5 border border-[#E8E0D5] rounded-lg bg-white"
                          />
                        </label>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="submit"
                          disabled={savingTaskDetails}
                          className="min-h-[36px] px-4 py-1.5 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-50"
                        >
                          {savingTaskDetails ? 'Saving…' : 'Save Details'}
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>

                {/* Live Drag & Drop Page Order Strip */}
                {(taskDetail.selections?.length ?? 0) > 1 ? (
                  <div className="rounded-xl border border-[#E8E0D5] bg-[#FBF9F6] p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <GripVertical className="w-4 h-4 text-[#603132]" />
                        <p className="text-xs font-bold text-[#603132]">
                          Live Drag &amp; Drop Page Order
                        </p>
                      </div>
                      <span className="text-[11px] text-slate-500">
                        {reorderingLive
                          ? 'Saving new page order…'
                          : 'Drag any page tile to reorder Page 1, 2, 3… live'}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-2.5">
                      {(taskDetail.selections ?? []).map((slot, tileIdx) => {
                        const selPage = slot.selected_page;
                        const isDragging = draggedSlotId === slot.id;
                        const isOver = dragOverSlotId === slot.id && draggedSlotId !== slot.id;
                        const totalSlots = taskDetail.selections?.length ?? 1;
                        return (
                          <div
                            key={`drag-tile-${slot.id}`}
                            draggable={!reorderingLive}
                            onDragStart={(e) => {
                              setDraggedSlotId(slot.id);
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', slot.id);
                            }}
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              if (dragOverSlotId !== slot.id) setDragOverSlotId(slot.id);
                            }}
                            onDragLeave={() => {
                              if (dragOverSlotId === slot.id) setDragOverSlotId(null);
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              handleDropOnSlot(slot.id);
                            }}
                            onDragEnd={() => {
                              setDraggedSlotId(null);
                              setDragOverSlotId(null);
                            }}
                            className={`w-28 rounded-lg border bg-white p-1.5 cursor-grab active:cursor-grabbing select-none transition-all space-y-1.5 ${
                              isDragging
                                ? 'opacity-45 border-dashed border-[#603132]'
                                : isOver
                                ? 'border-2 border-[#128807] ring-2 ring-[#128807]/20 scale-[1.03]'
                                : 'border-[#E8E0D5] hover:border-[#603132]'
                            }`}
                          >
                            <div className="flex items-center justify-between text-[11px] font-bold text-[#603132]">
                              <span>Pg {slot.slot_number}</span>
                              <GripVertical className="w-3 h-3 text-slate-400" />
                            </div>
                            <div className="h-14 rounded bg-slate-50 border border-[#F2ECE3] flex items-center justify-center overflow-hidden">
                              {selPage?.signed_url ? (
                                <img
                                  src={selPage.signed_url}
                                  alt={`Page ${slot.slot_number}`}
                                  referrerPolicy="no-referrer"
                                  style={{
                                    transform: `rotate(${slot.rotation_override || selPage.rotation || 0}deg)`,
                                  }}
                                  className="max-h-full max-w-full object-contain pointer-events-none"
                                />
                              ) : (
                                <span className="text-[10px] text-slate-400">
                                  {slot.slot_status === 'missing' ? 'Missing' : 'Empty'}
                                </span>
                              )}
                            </div>
                            <select
                              aria-label={`Change page number for Pg ${slot.slot_number}`}
                              disabled={reorderingLive}
                              value={slot.slot_number}
                              onChange={(e) => handleMoveSlotToNumber(tileIdx, Number(e.target.value))}
                              className="w-full px-1.5 py-1 text-[11px] font-semibold text-[#603132] bg-[#FBF9F6] border border-[#E8E0D5] rounded cursor-pointer"
                            >
                              {Array.from({ length: totalSlots }, (_, n) => n + 1).map((num) => (
                                <option key={num} value={num}>
                                  Move → Pg {num}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {/* Numbered Page Slots */}
                <div className="space-y-5">
                  {(taskDetail.selections ?? []).map((slot, slotIdx) => {
                    const selPage = slot.selected_page;
                    const effectiveRot = slot.rotation_override || selPage?.rotation || 0;
                    const historyOpen = Boolean(expandedHistorySlots[slot.id]);
                    const isBusy = busySlot === slot.id || reorderingLive;
                    const isOverCard = dragOverSlotId === slot.id && draggedSlotId !== slot.id;

                    return (
                      <section
                        key={slot.id}
                        aria-label={`Notebook Page ${slot.slot_number}`}
                        draggable={!reorderingLive}
                        onDragStart={(e) => {
                          setDraggedSlotId(slot.id);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', slot.id);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (dragOverSlotId !== slot.id) setDragOverSlotId(slot.id);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropOnSlot(slot.id);
                        }}
                        onDragEnd={() => {
                          setDraggedSlotId(null);
                          setDragOverSlotId(null);
                        }}
                        className={`rounded-xl border bg-white overflow-hidden transition-all ${
                          isOverCard
                            ? 'border-2 border-[#128807] ring-2 ring-[#128807]/20'
                            : 'border-[#E8E0D5]'
                        }`}
                      >
                        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-[#F2ECE3] flex flex-wrap items-center justify-between gap-3 cursor-grab active:cursor-grabbing">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <GripVertical className="w-4 h-4 text-slate-400" />
                            <h3 className="text-sm font-bold text-[#603132] tabular-nums">
                              Page {slot.slot_number}
                            </h3>
                            <SlotStatusIndicator status={slot.slot_status} />
                            {!slot.include_in_compilation ? (
                              <span className="text-xs text-slate-500">· Excluded from PDF</span>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {(taskDetail.selections?.length ?? 0) > 1 ? (
                              <select
                                aria-label={`Move Page ${slot.slot_number} to page number`}
                                disabled={isBusy}
                                value={slot.slot_number}
                                onChange={(e) => handleMoveSlotToNumber(slotIdx, Number(e.target.value))}
                                className="min-h-[34px] px-2 py-1 text-xs font-semibold text-[#603132] bg-white border border-[#E8E0D5] rounded-lg cursor-pointer"
                              >
                                {Array.from({ length: taskDetail.selections?.length ?? 1 }, (_, n) => n + 1).map((num) => (
                                  <option key={num} value={num}>
                                    Page {num}
                                  </option>
                                ))}
                              </select>
                            ) : null}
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
                                onClick={() => handleRotateSlot(slot, 90)}
                                className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E8E0D5] bg-white rounded-lg text-slate-700 hover:bg-slate-50"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                                <span>Rotate</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleExcludeSlot(slot)}
                              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E8E0D5] bg-white rounded-lg text-slate-700 hover:bg-slate-50"
                            >
                              {slot.include_in_compilation ? (
                                <>
                                  <EyeOff className="w-3.5 h-3.5" />
                                  <span>Exclude</span>
                                </>
                              ) : (
                                <>
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Include</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleMarkMissing(slot)}
                              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-amber-200 bg-amber-50 rounded-lg text-amber-800 hover:bg-amber-100"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Mark Missing</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openImportPicker(slot, false)}
                              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E8E0D5] bg-white rounded-lg text-[#603132] hover:bg-[#FBF9F6]"
                            >
                              <FolderSearch className="w-3.5 h-3.5" />
                              <span>Pick Other Upload</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedHistorySlots((prev) => ({
                                  ...prev,
                                  [slot.id]: !prev[slot.id],
                                }))
                              }
                              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E8E0D5] bg-white rounded-lg text-slate-700 hover:bg-slate-50"
                            >
                              <History className="w-3.5 h-3.5" />
                              <span>History ({slot.version_history?.length ?? 0})</span>
                            </button>
                          </div>
                        </div>

                        <div className="p-5 space-y-5">
                          {selPage ? (
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                                <span>
                                  Selected page by{' '}
                                  <strong className="text-[#603132]">
                                    {selPage.contributor_name} (Roll {selPage.contributor_roll})
                                  </strong>{' '}
                                  · {selPage.submitted_at ? formatIstTimestamp(selPage.submitted_at) : ''}
                                </span>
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
                                  className="inline-flex items-center gap-1 text-slate-500 hover:text-red-700"
                                >
                                  <Flag className="w-3 h-3" />
                                  <span>Report</span>
                                </button>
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
                                  ? 'Choose the clearest student-uploaded image from the alternatives below, or pick a photo from another task.'
                                  : 'No student has uploaded a photo directly to this slot yet. You can import a photo from any other upload in this subject.'}
                              </p>
                              <div className="pt-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openImportPicker(slot, false)}
                                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg"
                                >
                                  <FolderSearch className="w-3.5 h-3.5" />
                                  <span>Pick Photo from Other Uploads</span>
                                </button>
                              </div>
                            </div>
                          )}

                          {slot.alternatives.length > 0 ? (
                            <div className="space-y-2.5">
                              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                                Available Student Uploads ({slot.alternatives.length})
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                {slot.alternatives.map((alt) => {
                                  const isSelected = selPage?.id === alt.id;
                                  return (
                                    <div
                                      key={alt.id}
                                      className={`rounded-xl border p-3 flex flex-col gap-2.5 ${
                                        isSelected
                                          ? 'border-[#128807] bg-emerald-50/40'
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

                                      <button
                                        type="button"
                                        disabled={isBusy || isSelected}
                                        onClick={() =>
                                          handleSelectSlot(slot, alt, selPage ? 'replace' : 'select')
                                        }
                                        className={`mt-auto min-h-[34px] w-full px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                                          isSelected
                                            ? 'bg-[#128807] text-white cursor-default'
                                            : 'bg-[#603132] text-white hover:bg-[#4A2526]'
                                        }`}
                                      >
                                        {isSelected
                                          ? 'Selected in Notebook'
                                          : selPage
                                          ? `Use for Page ${slot.slot_number}`
                                          : `Select for Page ${slot.slot_number}`}
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ) : null}

                          {historyOpen ? (
                            <div className="rounded-xl border border-[#E8E0D5] bg-[#FBF9F6] p-4 space-y-2.5">
                              <p className="text-xs font-semibold text-[#603132]">
                                Page Version History
                              </p>
                              {!slot.version_history || slot.version_history.length === 0 ? (
                                <p className="text-xs text-slate-500">
                                  No previous versions recorded for this page slot yet.
                                </p>
                              ) : (
                                <div className="space-y-2">
                                  {slot.version_history.map((h) => (
                                    <div
                                      key={h.id}
                                      className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white border border-[#E8E0D5] rounded-lg px-3 py-2"
                                    >
                                      <div>
                                        <span className="font-semibold text-[#603132] capitalize">
                                          {h.action_type.replace(/_/g, ' ')}
                                        </span>{' '}
                                        <span className="text-slate-500">
                                          by {h.changed_by_name} · {formatIstTimestamp(h.created_at)}
                                        </span>
                                        {h.reason ? (
                                          <p className="text-[11px] text-slate-600 mt-0.5">{h.reason}</p>
                                        ) : null}
                                      </div>
                                      {h.previous_submission_page_id ? (
                                        <button
                                          type="button"
                                          onClick={() => handleRestoreHistory(h.id)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-[#E8E0D5] rounded-lg hover:bg-slate-50 text-[#603132]"
                                        >
                                          <RotateCcw className="w-3 h-3" />
                                          <span>Restore previous</span>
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
      )}

      {/* ===================================================================== */}
      {/* FULL-SCREEN PAGE-BY-PAGE READER MODAL (Portal to document.body)       */}
      {/* ===================================================================== */}
      {fullScreen && activeReaderItem && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Full Screen Digital Notebook Reader"
              className="fixed inset-0 z-[100] bg-slate-950 text-white flex flex-col"
            >
              {/* Top Full-Screen Bar */}
              <div className="px-4 sm:px-6 py-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 bg-slate-900">
                <div className="min-w-0">
                  <p className="text-[11px] text-amber-300 font-semibold uppercase tracking-wide">
                    {selectedSubject?.name} Digital Notebook ·{' '}
                    {formatAcademicDate(activeReaderItem.task.academic_date)}
                  </p>
                  <h2 className="text-sm sm:text-base font-bold truncate">
                    {activeReaderItem.task.title}
                  </h2>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={downloadingPdf !== null}
                    onClick={handleDownloadFullNotebookPdf}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#128807] hover:bg-[#0E6E05] text-white rounded-lg disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{downloadingPdf === 'subject' ? 'Preparing…' : 'Download Full PDF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFullScreen(false)}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white/10 hover:bg-white/20 text-white rounded-lg"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span>Exit Full Screen</span>
                  </button>
                </div>
              </div>

              {/* Center Full-Screen Page Canvas */}
              <div className="flex-1 min-h-0 flex items-center justify-between gap-2 sm:gap-4 p-3 sm:p-6">
                <button
                  type="button"
                  disabled={currentPageIndex === 0}
                  onClick={() => setCurrentPageIndex((i) => Math.max(0, i - 1))}
                  aria-label="Previous Page"
                  className="shrink-0 h-12 w-10 sm:w-12 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center disabled:opacity-25"
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>

                <div className="flex-1 h-full flex items-center justify-center overflow-hidden">
                  {activeReaderItem.page.signed_url ? (
                    <img
                      src={activeReaderItem.page.signed_url}
                      alt={`${activeReaderItem.task.title} — Page ${activeReaderItem.globalPage}`}
                      referrerPolicy="no-referrer"
                      style={{ transform: `rotate(${activeReaderItem.page.rotation}deg)` }}
                      className="max-h-full max-w-full object-contain rounded-lg shadow-2xl bg-white"
                    />
                  ) : (
                    <p className="text-sm text-slate-400">Image unavailable</p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={currentPageIndex >= readerPages.length - 1}
                  onClick={() => setCurrentPageIndex((i) => Math.min(readerPages.length - 1, i + 1))}
                  aria-label="Next Page"
                  className="shrink-0 h-12 w-10 sm:w-12 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center disabled:opacity-25"
                >
                  <ChevronRight className="w-6 h-6" />
                </button>
              </div>

              {/* Bottom Full-Screen Page Bar */}
              <div className="px-4 sm:px-6 py-2.5 border-t border-white/10 bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                <span>
                  Page <strong className="text-white">{activeReaderItem.globalPage}</strong> of{' '}
                  <strong className="text-white">{readerPages.length}</strong> · Shared by{' '}
                  {activeReaderItem.page.contributor_name}
                </span>
                <span className="text-[11px] text-slate-400">
                  Use ← / → arrow keys to flip pages · Press Esc to exit
                </span>
              </div>
            </div>,
            document.body
          )
        : null}

      {pdfStudioOpen && isOwner ? (
        <PdfStudioModal
          open={pdfStudioOpen}
          user={user}
          onClose={() => setPdfStudioOpen(false)}
          subjects={subjects}
          defaultSubjectId={selectedSubjectId}
          onToast={onToast}
        />
      ) : null}

      <ImageLightbox
        onClose={() => setLightbox(null)}
        imageUrl={lightbox?.url || null}
        title={lightbox?.title || ''}
        subtitle={lightbox?.subtitle}
        initialRotation={lightbox?.rot || 0}
      />

      {reportTarget ? (
        <ReportSubmissionModal
          open={Boolean(reportTarget)}
          onClose={() => setReportTarget(null)}
          taskId={reportTarget.taskId}
          taskTitle={reportTarget.taskTitle}
          submissionId={reportTarget.submissionId}
          submissionPageId={reportTarget.submissionPageId}
          contributorName={reportTarget.contributorName}
          onSubmitted={() => {
            setReportTarget(null);
            onToast('success', 'Report sent to the Class 5E archive owner.');
          }}
        />
      ) : null}

      {/* Pick Photo from Other Uploads / Tasks Modal */}
      {importPickerSlot && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Pick photo for Page ${importPickerSlot.slot_number}`}
              className="fixed inset-0 z-[100] bg-slate-950/70 flex items-center justify-center p-4"
            >
              <div className="bg-white rounded-2xl border border-[#E8E0D5] shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
                <div className="px-5 py-4 border-b border-[#E8E0D5] bg-[#FBF9F6] flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-[#603132]">
                      Pick Photo for Page {importPickerSlot.slot_number}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Select any uploaded photo from other tasks or submissions to fill this page slot.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setImportPickerSlot(null)}
                    aria-label="Close upload picker"
                    className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-slate-600 hover:bg-slate-50"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="px-5 py-3 border-b border-[#F2ECE3] flex flex-wrap items-center gap-3">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={importSearch}
                      onChange={(e) => setImportSearch(e.target.value)}
                      placeholder="Search by task title, student name, or date..."
                      className="w-full min-h-[38px] pl-8 pr-3 py-1.5 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importAllSubjects}
                      onChange={(e) => openImportPicker(importPickerSlot, e.target.checked)}
                      className="h-4 w-4 accent-[#603132]"
                    />
                    <span>Show all subjects</span>
                  </label>
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                  {importLoading ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="h-52 rounded-xl bg-slate-100 animate-pulse" />
                      ))}
                    </div>
                  ) : (
                    (() => {
                      const q = importSearch.trim().toLowerCase();
                      const candidates: Array<{ sub: SubmissionRecord; page: SubmissionPageRecord }> = [];
                      for (const sub of importSubmissions) {
                        const hay = `${sub.task_title ?? ''} ${sub.subject_name ?? ''} ${sub.contributor_name} ${sub.academic_date}`.toLowerCase();
                        if (q && !hay.includes(q)) continue;
                        for (const page of sub.pages) {
                          if (!page.signed_url) continue;
                          candidates.push({ sub, page });
                        }
                      }
                      if (candidates.length === 0) {
                        return (
                          <p className="text-center text-sm text-slate-500 py-10">
                            No matching uploaded photos found. Try checking &ldquo;Show all subjects&rdquo;.
                          </p>
                        );
                      }
                      return (
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                          {candidates.map(({ sub, page }) => (
                            <div
                              key={page.id}
                              className="rounded-xl border border-[#E8E0D5] bg-white p-3 flex flex-col gap-2.5"
                            >
                              <div className="aspect-[4/3] rounded-lg bg-slate-50 border border-[#F2ECE3] overflow-hidden flex items-center justify-center">
                                <img
                                  src={page.signed_url}
                                  alt={`${sub.task_title || 'Upload'} Pg ${page.page_number}`}
                                  referrerPolicy="no-referrer"
                                  style={{ transform: `rotate(${page.rotation}deg)` }}
                                  className="max-h-full max-w-full object-contain"
                                />
                              </div>
                              <div className="text-xs space-y-0.5">
                                <p className="font-bold text-[#603132] truncate">
                                  {sub.task_title || 'Classwork Upload'}
                                </p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {sub.subject_short_name ? `${sub.subject_short_name} · ` : ''}
                                  {formatAcademicDate(sub.academic_date)} · Pg {page.page_number}
                                </p>
                                <p className="text-[11px] text-slate-600 truncate">
                                  {sub.contributor_name} (Roll {sub.contributor_roll})
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  const slot = importPickerSlot;
                                  setImportPickerSlot(null);
                                  await handleSelectSlot(
                                    slot,
                                    page,
                                    slot.selected_page ? 'replace' : 'select'
                                  );
                                }}
                                className="mt-auto min-h-[34px] w-full px-3 py-1.5 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg"
                              >
                                Use for Page {importPickerSlot.slot_number}
                              </button>
                            </div>
                          ))}
                        </div>
                      );
                    })()
                  )}
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      <ConfirmDialog
        open={confirmDeleteTask}
        title={`Permanently delete "${taskDetail?.title || 'this task'}"?`}
        message="This permanently removes this task, its submissions, notebook selections, and stale PDFs. Audit history is preserved."
        confirmLabel="Delete task permanently"
        destructive={true}
        busy={deletingTask}
        onConfirm={handleDeleteCurrentTask}
        onCancel={() => setConfirmDeleteTask(false)}
      />
    </div>
  );
}
