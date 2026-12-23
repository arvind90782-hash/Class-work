import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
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
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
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
import { formatAcademicDate, formatIstTimestamp, getTodayIstDate } from '../utils/academicDate';
import { prepareNotebookImage, type PreparedNotebookImage } from '../utils/imageCompressor';
import { checkTaskFinalisationEligibility, normalizeRotation } from '../utils/notebookRules';
import {
  computeSequentialRenumbering,
  detectPageNumberAnomalies,
} from '../utils/pageNumberingEngine';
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
    initialSubjectId || new URLSearchParams(window.location.search).get('subject') || subjects[0]?.id || ''
  );
  const [viewMode, setViewMode] = useState<'reader' | 'studio'>(() => {
    const m = new URLSearchParams(window.location.search).get('mode');
    return isOwner && m === 'studio' ? 'studio' : 'reader';
  });
  const [readerLayout, setReaderLayout] = useState<'flip' | 'scroll'>('flip');
  const [zoomScale, setZoomScale] = useState<1 | 1.25>(1);
  const [fullScreen, setFullScreen] = useState(false);

  // Reader state
  const [readerPayload, setReaderPayload] = useState<PdfCompilationPayload | null>(null);
  const [loadingReader, setLoadingReader] = useState(true);
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [downloadingPdf, setDownloadingPdf] = useState<'subject' | 'task' | null>(null);

  // Studio state (Owner)
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [draftTasks, setDraftTasks] = useState<TaskRecord[]>([]);
  const [tasksDirty, setTasksDirty] = useState(false);
  const [savingTaskOrder, setSavingTaskOrder] = useState(false);
  const [loadingTasks, setLoadingTasks] = useState(false);

  const [selectedTaskId, setSelectedTaskId] = useState<string>(initialTaskId || '');
  const [taskDetail, setTaskDetail] = useState<TaskRecord | null>(null);
  const [draftSelections, setDraftSelections] = useState<NotebookPageSelectionRecord[]>([]);
  const [slotsDirty, setSlotsDirty] = useState(false);
  const [savingSlotOrder, setSavingSlotOrder] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [draggedSlotId, setDraggedSlotId] = useState<string | null>(null);
  const [dragOverSlotId, setDragOverSlotId] = useState<string | null>(null);

  const [expandedHistorySlots, setExpandedHistorySlots] = useState<Record<string, boolean>>({});
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [finalising, setFinalising] = useState(false);

  // Inline Task Details Editor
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

  // Inline Quick Uploader (adds pages directly to current task OR creates new chapter)
  const [quickUploadMode, setQuickUploadMode] = useState<'closed' | 'existing' | 'new'>('closed');
  const [quickTitle, setQuickTitle] = useState('');
  const [quickDate, setQuickDate] = useState(() => getTodayIstDate());
  const [quickImages, setQuickImages] = useState<PreparedNotebookImage[]>([]);
  const [quickUploading, setQuickUploading] = useState(false);
  const [quickProgress, setQuickProgress] = useState(0);
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);

  // Cross-Task Photo Picker
  const [importPickerSlot, setImportPickerSlot] = useState<NotebookPageSelectionRecord | null>(null);
  const [importSubmissions, setImportSubmissions] = useState<SubmissionRecord[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importSearch, setImportSearch] = useState('');
  const [importAllSubjects, setImportAllSubjects] = useState(false);

  // Modals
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

  // Keep /notebook deep-link URL synchronized so refresh preserves subject, chapter, and mode
  useEffect(() => {
    if (window.location.pathname !== '/notebook') return;
    const url = new URL(window.location.href);
    if (selectedSubjectId) url.searchParams.set('subject', selectedSubjectId);
    else url.searchParams.delete('subject');
    if (selectedTaskId) url.searchParams.set('task', selectedTaskId);
    else url.searchParams.delete('task');
    if (isOwner && viewMode === 'studio') url.searchParams.set('mode', 'studio');
    else url.searchParams.delete('mode');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }, [selectedSubjectId, selectedTaskId, viewMode, isOwner]);

  const readerPages = useMemo<ReaderPageItem[]>(() => {
    if (!readerPayload) return [];
    const items: ReaderPageItem[] = [];
    let globalPage = 1;
    for (const entry of readerPayload.entries) {
      for (const page of entry.pages) {
        items.push({ globalPage, task: entry.task, entry, page });
        globalPage += 1;
      }
    }
    return items;
  }, [readerPayload]);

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
      onToast('error', err instanceof Error ? err.message : 'Failed to load notebook');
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
        setDraftSelections(res.task.selections ?? []);
        setSlotsDirty(false);
        if (isOwner && res.task.status !== 'finalised') {
          setViewMode('studio');
        }
      })
      .catch(() => {});
  }, [initialTaskId, isOwner]);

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
      setDraftTasks(res.tasks);
      setTasksDirty(false);
      if (res.tasks.length > 0) {
        if (!res.tasks.some((t) => t.id === selectedTaskId)) {
          setSelectedTaskId(res.tasks[0].id);
        }
      } else {
        setSelectedTaskId('');
        setTaskDetail(null);
        setDraftSelections([]);
        setSlotsDirty(false);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load chapters');
    } finally {
      setLoadingTasks(false);
    }
  }

  useEffect(() => {
    if (isOwner && viewMode === 'studio' && selectedSubjectId) {
      loadTasksList();
    }
  }, [isOwner, viewMode, selectedSubjectId, statusFilter]);

  async function loadTaskDetail(taskId: string) {
    if (!taskId) {
      setTaskDetail(null);
      setDraftSelections([]);
      setSlotsDirty(false);
      return;
    }
    setLoadingDetail(true);
    try {
      const res = await api.getTaskDetail(taskId);
      setTaskDetail(res.task);
      setDraftSelections(res.task.selections ?? []);
      setSlotsDirty(false);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load chapter pages');
    } finally {
      setLoadingDetail(false);
    }
  }

  useEffect(() => {
    if (isOwner && viewMode === 'studio' && selectedTaskId) {
      loadTaskDetail(selectedTaskId);
    }
  }, [isOwner, viewMode, selectedTaskId]);

  // PDF Exports
  async function handleDownloadFullNotebookPdf() {
    if (!readerPayload || readerPages.length === 0) {
      onToast('info', 'No pages ready to export yet.');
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
      onToast('success', `Exported ${result.filename}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'PDF export failed');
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
      onToast('success', `Exported ${result.filename}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Chapter PDF export failed');
    } finally {
      setDownloadingPdf(null);
    }
  }

  // Staged Chapter Reorder (zero per-click network calls!)
  function moveDraftTask(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= draftTasks.length) return;
    const next = [...draftTasks];
    [next[idx], next[target]] = [next[target], next[idx]];
    setDraftTasks(next);
    setTasksDirty(true);
  }

  async function saveChapterOrder() {
    if (!selectedSubjectId || !tasksDirty) return;
    setSavingTaskOrder(true);
    try {
      await api.reorderSubjectTasks(
        selectedSubjectId,
        draftTasks.map((t) => t.id)
      );
      setTasks(draftTasks);
      setTasksDirty(false);
      onToast('success', 'Chapter order saved.');
      await loadReaderNotebook(selectedSubjectId, selectedTaskId);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not save chapter order');
    } finally {
      setSavingTaskOrder(false);
    }
  }

  // Staged Page Reorder (zero per-drag network calls!)
  function moveDraftSlotToIndex(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || toIdx < 0 || toIdx >= draftSelections.length) return;
    const next = [...draftSelections];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setDraftSelections(next.map((s, idx) => ({ ...s, slot_number: idx + 1 })));
    setSlotsDirty(true);
  }

  function handleDraftDrop(targetId: string) {
    const sourceId = draggedSlotId;
    setDraggedSlotId(null);
    setDragOverSlotId(null);
    if (!sourceId || sourceId === targetId) return;
    const fromIdx = draftSelections.findIndex((s) => s.id === sourceId);
    const toIdx = draftSelections.findIndex((s) => s.id === targetId);
    if (fromIdx !== -1 && toIdx !== -1) {
      moveDraftSlotToIndex(fromIdx, toIdx);
    }
  }

  async function savePageOrder() {
    if (!taskDetail || !slotsDirty) return;
    setSavingSlotOrder(true);
    try {
      await api.reorderNotebookSlots(
        taskDetail.id,
        draftSelections.map((s) => s.id)
      );
      setSlotsDirty(false);
      onToast('success', 'Page order saved (notebook page numbers preserved).');
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not save page order');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  async function handleUpdateNotebookPageNumber(
    slot: NotebookPageSelectionRecord,
    rawValue: string
  ) {
    if (!taskDetail) return;
    const trimmed = rawValue.trim();
    const nextNum = trimmed === '' ? null : Math.max(1, Math.min(9999, Math.trunc(Number(trimmed))));
    if (trimmed !== '' && !Number.isFinite(nextNum)) return;

    setDraftSelections((prev) =>
      prev.map((s) => (s.id === slot.id ? { ...s, notebook_page_number: nextNum } : s))
    );
    try {
      await api.updateNotebookSlotNumber(taskDetail.id, slot.id, nextNum);
      onToast('success', nextNum ? `Notebook page number set to ${nextNum}.` : 'Notebook page number cleared.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update notebook page number');
      await loadTaskDetail(taskDetail.id);
    }
  }

  async function handleAutoRenumberSlots() {
    if (!taskDetail || draftSelections.length === 0) return;
    setSavingSlotOrder(true);
    try {
      const updates = computeSequentialRenumbering(
        draftSelections.map((s) => ({
          id: s.id,
          display_position: s.slot_number,
          notebook_page_number: s.notebook_page_number ?? null,
          is_excluded: !s.include_in_compilation,
        })),
        1
      );
      await Promise.all(
        updates.map((u) => api.updateNotebookSlotNumber(taskDetail.id, u.id, u.notebook_page_number))
      );
      onToast('success', 'Applied sequential notebook page numbers (1..N).');
      await loadTaskDetail(taskDetail.id);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to auto-renumber pages');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  const slotAnomalies = useMemo(() => {
    return detectPageNumberAnomalies(
      draftSelections.map((s) => ({
        id: s.id,
        display_position: s.slot_number,
        notebook_page_number: s.notebook_page_number ?? s.selected_page?.notebook_page_number ?? null,
        is_excluded: !s.include_in_compilation,
      }))
    );
  }, [draftSelections]);

  // Inline Quick Uploader
  async function handleQuickFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const prepared: PreparedNotebookImage[] = [];
    for (const f of Array.from(fileList)) {
      try {
        prepared.push(await prepareNotebookImage(f));
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : `Skipped ${f.name}`);
      }
    }
    if (prepared.length > 0) {
      setQuickImages((prev) => [...prev, ...prepared]);
    }
  }

  async function handleQuickUploadSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (quickImages.length === 0) {
      onToast('error', 'Select at least one image.');
      return;
    }
    if (quickUploadMode === 'new' && quickTitle.trim().length < 2) {
      onToast('error', 'Enter a chapter title.');
      return;
    }
    setQuickUploading(true);
    setQuickProgress(10);
    try {
      const fd = new FormData();
      fd.append('confirmationChecked', 'true');
      fd.append(
        'academicDate',
        quickUploadMode === 'existing' && taskDetail ? taskDetail.academic_date : quickDate
      );
      if (quickUploadMode === 'existing' && taskDetail) {
        fd.append('taskId', taskDetail.id);
      } else {
        fd.append('subjectId', selectedSubjectId);
        fd.append('title', quickTitle.trim());
      }
      fd.append(
        'pageMeta',
        JSON.stringify(
          quickImages.map((img) => ({
            width: img.width,
            height: img.height,
            rotation: img.rotation,
          }))
        )
      );
      for (const img of quickImages) {
        fd.append('files', img.file);
      }

      const res = await api.uploadSubmissionWithProgress(fd, setQuickProgress);
      quickImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      setQuickImages([]);
      setQuickTitle('');
      setQuickUploadMode('closed');
      setSelectedTaskId(res.taskId);
      onToast('success', 'Pages uploaded.');
      await Promise.all([
        loadTasksList(),
        loadTaskDetail(res.taskId),
        loadReaderNotebook(selectedSubjectId, res.taskId),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setQuickUploading(false);
      setQuickProgress(0);
    }
  }

  // Slot Actions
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
      });
      onToast('success', `Page ${slot.slot_number} updated.`);
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadTasksList(),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update page');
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
        reason: `Rotated ${nextRot}°`,
      });
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Rotate failed');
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
      });
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Update failed');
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
      });
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to mark missing');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleAddMissingSlot() {
    if (!taskDetail) return;
    try {
      await api.addNotebookSlot(taskDetail.id, 'Added slot');
      onToast('success', 'Slot added.');
      await loadTaskDetail(taskDetail.id);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to add slot');
    }
  }

  async function handleRestoreHistory(historyId: string) {
    if (!taskDetail) return;
    try {
      await api.restorePageVersion(historyId, 'Restored previous version');
      onToast('success', 'Restored.');
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Restore failed');
    }
  }

  async function handleToggleFinalise() {
    if (!taskDetail) return;
    setFinalising(true);
    try {
      const nextFinalised = taskDetail.status !== 'finalised';
      await api.finaliseTask(taskDetail.id, nextFinalised);
      onToast('success', nextFinalised ? 'Chapter finalised.' : 'Chapter reopened.');
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadTasksList(),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Action failed');
    } finally {
      setFinalising(false);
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
      onToast('success', 'Saved.');
      await Promise.all([
        loadTaskDetail(taskDetail.id),
        loadTasksList(),
        loadReaderNotebook(selectedSubjectId, taskDetail.id),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingTaskDetails(false);
    }
  }

  async function handleDeleteCurrentTask() {
    if (!taskDetail) return;
    setDeletingTask(true);
    try {
      await api.deleteTask(taskDetail.id, 'Deleted from Notebook Studio');
      setConfirmDeleteTask(false);
      setEditingTaskDetails(false);
      onToast('success', 'Chapter deleted.');
      setSelectedTaskId('');
      setTaskDetail(null);
      setDraftSelections([]);
      await Promise.all([loadTasksList(), loadReaderNotebook(selectedSubjectId)]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingTask(false);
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

  const finalisationCheck = taskDetail?.selections
    ? checkTaskFinalisationEligibility(taskDetail.selections)
    : null;
  const activeReaderItem = readerPages[currentPageIndex] ?? null;

  return (
    <div className="space-y-5">
      {/* Sleek Minimal Top Workspace Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-xl bg-zinc-900 text-white flex items-center justify-center shrink-0 shadow-sm">
            <BookOpen className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-zinc-900 tracking-tight truncate">
              {selectedSubject ? selectedSubject.name : 'Digital Notebook'}
            </h1>
            <p className="text-xs text-zinc-500 tabular-nums">
              {readerPages.length} {readerPages.length === 1 ? 'page' : 'pages'} · {chapterIndex.length}{' '}
              {chapterIndex.length === 1 ? 'chapter' : 'chapters'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewMode === 'reader' && readerPages.length > 0 ? (
            <>
              <button
                type="button"
                onClick={() => setFullScreen(true)}
                className="h-9 inline-flex items-center gap-1.5 px-3 text-xs font-medium text-zinc-700 bg-white border border-zinc-200 hover:bg-zinc-50 rounded-lg transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Full Screen</span>
              </button>
              <button
                type="button"
                disabled={downloadingPdf !== null}
                onClick={handleDownloadFullNotebookPdf}
                className="h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg shadow-sm disabled:opacity-50 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{downloadingPdf === 'subject' ? 'Exporting…' : 'Export PDF'}</span>
              </button>
            </>
          ) : null}

          {isOwner ? (
            <>
              <div className="inline-flex rounded-lg bg-zinc-100 p-0.5 border border-zinc-200/80">
                <button
                  type="button"
                  onClick={() => setViewMode('reader')}
                  className={`h-8 px-3 text-xs font-semibold rounded-md transition-all ${
                    viewMode === 'reader'
                      ? 'bg-white text-zinc-900 shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-900'
                  }`}
                >
                  Reader
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('studio')}
                  className={`h-8 px-3 text-xs font-semibold rounded-md transition-all inline-flex items-center gap-1.5 ${
                    viewMode === 'studio'
                      ? 'bg-white text-zinc-900 shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-900'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Studio</span>
                </button>
              </div>

              {viewMode === 'studio' ? (
                <button
                  type="button"
                  onClick={() => setPdfStudioOpen(true)}
                  className="h-9 inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>PDF Studio</span>
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* Minimal Subject Pill Strip */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {subjects.map((subj) => {
          const active = subj.id === selectedSubjectId;
          return (
            <button
              key={subj.id}
              type="button"
              onClick={() => {
                setSelectedSubjectId(subj.id);
                setQuickUploadMode('closed');
              }}
              className={`shrink-0 h-8 px-3.5 rounded-full text-xs font-medium transition-all ${
                active
                  ? 'bg-zinc-900 text-white shadow-sm'
                  : 'bg-white text-zinc-600 border border-zinc-200 hover:border-zinc-300 hover:text-zinc-900'
              }`}
            >
              {subj.name}
            </button>
          );
        })}
      </div>

      {/* ===================================================================== */}
      {/* READER MODE                                                           */}
      {/* ===================================================================== */}
      {viewMode === 'reader' ? (
        loadingReader ? (
          <div className="rounded-2xl border border-zinc-200 bg-white p-8 animate-pulse space-y-4">
            <div className="h-5 w-40 bg-zinc-200 rounded" />
            <div className="h-[460px] w-full bg-zinc-100 rounded-xl" />
          </div>
        ) : readerPages.length === 0 ? (
          <EmptyState
            icon={<BookOpen className="w-5 h-5" />}
            title={`No pages in ${selectedSubject?.name || 'this subject'} yet`}
            description="Pages will appear here automatically once uploaded and selected."
            action={
              isOwner ? (
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('studio');
                    setQuickUploadMode('new');
                  }}
                  className="h-9 inline-flex items-center gap-1.5 px-4 text-xs font-semibold text-white bg-zinc-900 rounded-lg hover:bg-zinc-800"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload Pages</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onUploadForTask(selectedSubjectId, '', '')}
                  className="h-9 inline-flex items-center gap-1.5 px-4 text-xs font-semibold text-white bg-zinc-900 rounded-lg hover:bg-zinc-800"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload Work</span>
                </button>
              )
            }
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Clean Chapter Rail */}
            <aside className="lg:col-span-3 rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Chapters
                </span>
                <span className="text-[11px] font-medium text-zinc-500 tabular-nums">
                  {chapterIndex.length}
                </span>
              </div>
              <div className="divide-y divide-zinc-100 max-h-[70vh] overflow-y-auto">
                {chapterIndex.map((item, idx) => {
                  const isCurrent = activeReaderItem?.task.id === item.task.id;
                  return (
                    <button
                      key={item.task.id}
                      type="button"
                      onClick={() => {
                        setCurrentPageIndex(item.startIndex);
                        setReaderLayout('flip');
                      }}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        isCurrent ? 'bg-zinc-900 text-white' : 'hover:bg-zinc-50 text-zinc-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] opacity-70 tabular-nums">
                        <span>{String(idx + 1).padStart(2, '0')} · {formatAcademicDate(item.task.academic_date)}</span>
                        <span>
                          {item.startPage === item.endPage
                            ? `p.${item.startPage}`
                            : `p.${item.startPage}–${item.endPage}`}
                        </span>
                      </div>
                      <p className="mt-1 text-xs font-semibold leading-snug truncate">
                        {item.task.title}
                      </p>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Paper Stage */}
            <div className="lg:col-span-9 space-y-3">
              <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg bg-zinc-100 p-0.5">
                    <button
                      type="button"
                      onClick={() => setReaderLayout('flip')}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                        readerLayout === 'flip' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500'
                      }`}
                    >
                      Single Page
                    </button>
                    <button
                      type="button"
                      onClick={() => setReaderLayout('scroll')}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                        readerLayout === 'scroll' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500'
                      }`}
                    >
                      Continuous
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setZoomScale((z) => (z === 1 ? 1.25 : 1))}
                    aria-label="Toggle zoom"
                    className="h-7 inline-flex items-center gap-1 px-2 text-xs font-medium text-zinc-600 hover:text-zinc-900 rounded-md hover:bg-zinc-100"
                  >
                    {zoomScale === 1 ? <ZoomIn className="w-3.5 h-3.5" /> : <ZoomOut className="w-3.5 h-3.5" />}
                    <span>{zoomScale === 1 ? 'Fit' : '125%'}</span>
                  </button>
                </div>

                {readerLayout === 'flip' && activeReaderItem ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={currentPageIndex === 0}
                      onClick={() => setCurrentPageIndex((i) => Math.max(0, i - 1))}
                      className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-zinc-200 text-zinc-700 hover:bg-zinc-50 disabled:opacity-35"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-xs font-semibold text-zinc-700 tabular-nums px-1.5">
                      {activeReaderItem.globalPage} / {readerPages.length}
                    </span>
                    <button
                      type="button"
                      disabled={currentPageIndex >= readerPages.length - 1}
                      onClick={() =>
                        setCurrentPageIndex((i) => Math.min(readerPages.length - 1, i + 1))
                      }
                      className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-zinc-200 text-zinc-700 hover:bg-zinc-50 disabled:opacity-35"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                ) : null}
              </div>

              {readerLayout === 'flip' && activeReaderItem ? (
                <div className="rounded-2xl border border-zinc-200/80 bg-white overflow-hidden shadow-sm">
                  <div className="px-5 py-3 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-zinc-900 truncate">
                        {activeReaderItem.task.title}
                      </h3>
                      <p className="text-[11px] text-zinc-500">
                        {formatAcademicDate(activeReaderItem.task.academic_date, { includeWeekday: true })}
                        {activeReaderItem.task.chapter ? ` · ${activeReaderItem.task.chapter}` : ''}
                        {activeReaderItem.task.exercise ? ` · ${activeReaderItem.task.exercise}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={downloadingPdf !== null}
                      onClick={() => handleDownloadTaskPdf(activeReaderItem.entry)}
                      className="h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-zinc-700 border border-zinc-200 hover:bg-zinc-50 rounded-lg disabled:opacity-50"
                    >
                      <FileDown className="w-3.5 h-3.5" />
                      <span>Chapter PDF</span>
                    </button>
                  </div>

                  <div className="p-4 sm:p-8 bg-zinc-100/80 flex items-center justify-center min-h-[480px] overflow-auto">
                    {activeReaderItem.page.signed_url ? (
                      <button
                        type="button"
                        onClick={() => setFullScreen(true)}
                        className="flex items-center justify-center cursor-zoom-in transition-transform"
                        style={{ transform: `scale(${zoomScale})` }}
                      >
                        <img
                          src={activeReaderItem.page.signed_url}
                          alt={`${activeReaderItem.task.title} — Page ${activeReaderItem.globalPage}`}
                          referrerPolicy="no-referrer"
                          style={{ transform: `rotate(${activeReaderItem.page.rotation}deg)` }}
                          className="max-h-[70vh] max-w-full object-contain rounded-md shadow-lg bg-white"
                        />
                      </button>
                    ) : (
                      <p className="text-xs text-zinc-400">Image unavailable</p>
                    )}
                  </div>

                  <div className="px-5 py-2.5 border-t border-zinc-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                    <span>
                      {activeReaderItem.page.contributor_name}
                      {activeReaderItem.page.contributor_roll ? ` · Roll ${activeReaderItem.page.contributor_roll}` : ''}
                    </span>
                    <span className="tabular-nums">{formatIstTimestamp(activeReaderItem.page.submitted_at)}</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {chapterIndex.map((item, idx) => {
                    const entry = readerPayload!.entries.find((e) => e.task.id === item.task.id)!;
                    return (
                      <section key={item.task.id} className="rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
                        <div className="px-5 py-3 border-b border-zinc-100 flex items-center justify-between gap-2">
                          <div>
                            <p className="text-[11px] text-zinc-400 tabular-nums">
                              {String(idx + 1).padStart(2, '0')} · {formatAcademicDate(item.task.academic_date)}
                            </p>
                            <h3 className="text-sm font-bold text-zinc-900">{item.task.title}</h3>
                          </div>
                          <button
                            type="button"
                            disabled={downloadingPdf !== null}
                            onClick={() => handleDownloadTaskPdf(entry)}
                            className="h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-zinc-700 border border-zinc-200 hover:bg-zinc-50 rounded-lg"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            <span>PDF</span>
                          </button>
                        </div>
                        <div className="p-4 sm:p-6 bg-zinc-100/70 space-y-4">
                          {entry.pages.map((pg, pIdx) => {
                            const gPage = item.startPage + pIdx;
                            return (
                              <div key={`${item.task.id}-${pg.slot_number}`} className="rounded-xl bg-white p-3 shadow-sm">
                                <div className="flex items-center justify-between text-[11px] text-zinc-400 mb-2">
                                  <span className="font-semibold text-zinc-700">Page {gPage}</span>
                                  <span>{pg.contributor_name}</span>
                                </div>
                                {pg.signed_url ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCurrentPageIndex(gPage - 1);
                                      setFullScreen(true);
                                    }}
                                    className="w-full flex items-center justify-center cursor-zoom-in"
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
                                  <div className="py-10 text-center text-xs text-zinc-400">Image unavailable</div>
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
        /* STUDIO MODE (Owner — Staged Reorder, Inline Upload & Edit)          */
        /* =================================================================== */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Chapters & Staged Chapter Order */}
          <aside className="lg:col-span-4 rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
            <div className="p-3 border-b border-zinc-100 space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadTasksList()}
                    placeholder="Filter chapters..."
                    className="w-full h-8 pl-8 pr-2.5 text-xs border border-zinc-200 rounded-lg bg-zinc-50 focus:outline-none focus:border-zinc-400"
                  />
                </div>
                <select
                  aria-label="Filter status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="h-8 px-2 text-xs border border-zinc-200 rounded-lg bg-white"
                >
                  <option value="">All</option>
                  <option value="awaiting_review">Review</option>
                  <option value="in_progress">Draft</option>
                  <option value="finalised">Finalised</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setQuickUploadMode(quickUploadMode === 'new' ? 'closed' : 'new');
                    setQuickImages([]);
                  }}
                  className="h-8 px-2.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New</span>
                </button>
              </div>

              {tasksDirty ? (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5">
                  <span className="text-[11px] font-medium text-amber-800">Unsaved chapter order</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setDraftTasks(tasks);
                        setTasksDirty(false);
                      }}
                      className="px-2 py-0.5 text-[11px] text-zinc-600 hover:text-zinc-900"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      disabled={savingTaskOrder}
                      onClick={saveChapterOrder}
                      className="px-2.5 py-0.5 text-[11px] font-semibold bg-zinc-900 text-white rounded hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {savingTaskOrder ? 'Saving…' : 'Save Order'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {loadingTasks ? (
              <div className="p-3 space-y-2">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-14 rounded-xl bg-zinc-100 animate-pulse" />
                ))}
              </div>
            ) : draftTasks.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <p className="text-xs font-medium text-zinc-600">No chapters yet</p>
                <button
                  type="button"
                  onClick={() => setQuickUploadMode('new')}
                  className="h-8 inline-flex items-center gap-1 px-3 text-xs font-semibold text-white bg-zinc-900 rounded-lg"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Create Chapter</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-zinc-100 max-h-[68vh] overflow-y-auto">
                {draftTasks.map((t, tIdx) => {
                  const active = t.id === selectedTaskId;
                  return (
                    <div
                      key={t.id}
                      className={`px-3.5 py-3 flex items-center gap-2 transition-colors ${
                        active ? 'bg-zinc-900 text-white' : 'hover:bg-zinc-50 text-zinc-800'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTaskDetails(false);
                          setQuickUploadMode('closed');
                          setSelectedTaskId(t.id);
                        }}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] opacity-70 tabular-nums">
                          <span>{String(tIdx + 1).padStart(2, '0')} · {formatAcademicDate(t.academic_date)}</span>
                          <span className="capitalize">{t.status.replace('_', ' ')}</span>
                        </div>
                        <p className="mt-0.5 text-xs font-semibold truncate">{t.title}</p>
                        <p className="mt-0.5 text-[11px] opacity-70 tabular-nums">
                          {t.selected_pages_count} ready · {t.submission_count} uploads
                        </p>
                      </button>
                      {draftTasks.length > 1 ? (
                        <div className="flex flex-col gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={tIdx === 0 || savingTaskOrder}
                            onClick={() => moveDraftTask(tIdx, -1)}
                            aria-label={`Move ${t.title} up`}
                            className={`h-5 w-5 inline-flex items-center justify-center rounded ${
                              active ? 'hover:bg-white/15 text-white' : 'hover:bg-zinc-200 text-zinc-500'
                            } disabled:opacity-25`}
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={tIdx === draftTasks.length - 1 || savingTaskOrder}
                            onClick={() => moveDraftTask(tIdx, 1)}
                            aria-label={`Move ${t.title} down`}
                            className={`h-5 w-5 inline-flex items-center justify-center rounded ${
                              active ? 'hover:bg-white/15 text-white' : 'hover:bg-zinc-200 text-zinc-500'
                            } disabled:opacity-25`}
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

          {/* Right: Studio Workspace */}
          <div className="lg:col-span-8 space-y-4">
            {/* Inline Quick Uploader (New Chapter OR Existing Chapter) */}
            {quickUploadMode !== 'closed' ? (
              <form
                onSubmit={handleQuickUploadSubmit}
                className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3 shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-700">
                    {quickUploadMode === 'new'
                      ? `New Chapter · ${selectedSubject?.name || ''}`
                      : `Upload Pages → ${taskDetail?.title || ''}`}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setQuickUploadMode('closed')}
                    className="text-zinc-400 hover:text-zinc-700"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {quickUploadMode === 'new' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={quickTitle}
                      onChange={(e) => setQuickTitle(e.target.value)}
                      placeholder="Chapter / Task title *"
                      className="sm:col-span-2 h-9 px-3 text-xs border border-zinc-200 rounded-lg bg-zinc-50"
                    />
                    <input
                      type="date"
                      required
                      value={quickDate}
                      onChange={(e) => setQuickDate(e.target.value)}
                      className="h-9 px-3 text-xs border border-zinc-200 rounded-lg bg-zinc-50"
                    />
                  </div>
                ) : null}

                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleQuickFilesSelected(e.dataTransfer.files);
                  }}
                  onClick={() => quickFileInputRef.current?.click()}
                  className="rounded-xl border-2 border-dashed border-zinc-200 hover:border-zinc-400 bg-zinc-50/60 p-4 text-center cursor-pointer transition-colors"
                >
                  <input
                    ref={quickFileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="hidden"
                    onChange={(e) => handleQuickFilesSelected(e.target.files)}
                  />
                  <Upload className="w-5 h-5 text-zinc-400 mx-auto mb-1" />
                  <p className="text-xs font-medium text-zinc-600">
                    Drop photos here or click to select (auto-compressed)
                  </p>
                </div>

                {quickImages.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {quickImages.map((img, idx) => (
                      <div key={img.id} className="relative w-20 rounded-lg border border-zinc-200 p-1 bg-white">
                        <img
                          src={img.previewUrl}
                          alt={`Upload ${idx + 1}`}
                          style={{ transform: `rotate(${img.rotation}deg)` }}
                          className="h-16 w-full object-contain rounded"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setQuickImages((prev) => prev.filter((item) => item.id !== img.id))
                          }
                          className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-zinc-900 text-white flex items-center justify-center text-[10px]"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="flex items-center justify-between gap-2">
                  {quickUploading ? (
                    <span className="text-xs text-zinc-500 tabular-nums">
                      Uploading {quickProgress}%…
                    </span>
                  ) : (
                    <span className="text-[11px] text-zinc-400">
                      {quickImages.length} {quickImages.length === 1 ? 'photo' : 'photos'} ready
                    </span>
                  )}
                  <button
                    type="submit"
                    disabled={quickUploading || quickImages.length === 0}
                    className="h-8 px-4 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg disabled:opacity-45"
                  >
                    {quickUploading ? 'Uploading…' : 'Upload Now'}
                  </button>
                </div>
              </form>
            ) : null}

            {loadingDetail ? (
              <div className="rounded-2xl border border-zinc-200 bg-white p-8 animate-pulse space-y-4">
                <div className="h-5 w-1/2 bg-zinc-200 rounded" />
                <div className="h-60 w-full bg-zinc-100 rounded-xl" />
              </div>
            ) : !taskDetail ? (
              <EmptyState
                icon={<BookOpen className="w-5 h-5" />}
                title="Select a chapter"
                description="Choose a chapter on the left or create a new one."
              />
            ) : (
              <>
                {/* Compact Task Header Bar */}
                <div className="rounded-2xl border border-zinc-200/80 bg-white p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[11px] text-zinc-500 tabular-nums">
                        <span>{formatAcademicDate(taskDetail.academic_date, { includeWeekday: true })}</span>
                        <span>·</span>
                        <TaskStatusText status={taskDetail.status} />
                      </div>
                      <h2 className="text-lg font-bold text-zinc-900 truncate mt-0.5">
                        {taskDetail.title}
                      </h2>
                      {(taskDetail.chapter || taskDetail.exercise || taskDetail.page_numbers || taskDetail.question_numbers) ? (
                        <p className="text-xs text-zinc-500 truncate mt-0.5">
                          {[
                            taskDetail.chapter,
                            taskDetail.exercise,
                            taskDetail.page_numbers ? `Pg ${taskDetail.page_numbers}` : null,
                            taskDetail.question_numbers ? `Q ${taskDetail.question_numbers}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={openTaskEditor}
                        className="h-8 inline-flex items-center gap-1 px-2.5 text-xs font-medium text-zinc-700 border border-zinc-200 hover:bg-zinc-50 rounded-lg"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          loadReaderNotebook(selectedSubjectId, taskDetail.id);
                          setViewMode('reader');
                        }}
                        className="h-8 inline-flex items-center gap-1 px-2.5 text-xs font-medium text-zinc-700 border border-zinc-200 hover:bg-zinc-50 rounded-lg"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Preview</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickUploadMode(quickUploadMode === 'existing' ? 'closed' : 'existing');
                          setQuickImages([]);
                        }}
                        className="h-8 inline-flex items-center gap-1 px-2.5 text-xs font-medium text-zinc-700 border border-zinc-200 hover:bg-zinc-50 rounded-lg"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>+ Upload</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleAddMissingSlot}
                        className="h-8 inline-flex items-center gap-1 px-2.5 text-xs font-medium text-zinc-700 border border-zinc-200 hover:bg-zinc-50 rounded-lg"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Slot</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTask(true)}
                        aria-label="Delete chapter"
                        className="h-8 w-8 inline-flex items-center justify-center text-red-600 border border-red-200 hover:bg-red-50 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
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
                        className={`h-8 inline-flex items-center gap-1 px-3 text-xs font-semibold rounded-lg disabled:opacity-45 ${
                          taskDetail.status === 'finalised'
                            ? 'text-zinc-700 bg-zinc-100 hover:bg-zinc-200'
                            : 'text-white bg-[#128807] hover:bg-[#0E6E05]'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{taskDetail.status === 'finalised' ? 'Reopen' : 'Finalise'}</span>
                      </button>
                    </div>
                  </div>

                  {editingTaskDetails ? (
                    <form
                      onSubmit={handleSaveTaskDetails}
                      className="rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                        <input
                          type="text"
                          required
                          minLength={2}
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder="Title *"
                          className="sm:col-span-2 h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                        <input
                          type="date"
                          required
                          value={editDate}
                          onChange={(e) => setEditDate(e.target.value)}
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                        <select
                          value={editSubjectId}
                          onChange={(e) => setEditSubjectId(e.target.value)}
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        >
                          {subjects.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={editChapter}
                          onChange={(e) => setEditChapter(e.target.value)}
                          placeholder="Chapter"
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                        <input
                          type="text"
                          value={editExercise}
                          onChange={(e) => setEditExercise(e.target.value)}
                          placeholder="Exercise"
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                        <input
                          type="text"
                          value={editPages}
                          onChange={(e) => setEditPages(e.target.value)}
                          placeholder="Book Pages"
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                        <input
                          type="text"
                          value={editQuestions}
                          onChange={(e) => setEditQuestions(e.target.value)}
                          placeholder="Questions"
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                        <input
                          type="text"
                          value={editInstructions}
                          onChange={(e) => setEditInstructions(e.target.value)}
                          placeholder="Instructions"
                          className="h-8 px-2.5 border border-zinc-200 rounded-lg bg-white"
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingTaskDetails(false)}
                          className="h-7 px-3 text-xs text-zinc-600 hover:text-zinc-900"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingTaskDetails}
                          className="h-7 px-3.5 text-xs font-semibold text-white bg-zinc-900 rounded-lg disabled:opacity-50"
                        >
                          {savingTaskDetails ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>

                {/* Staged Page Order Strip (Zero-Error Bulk Save!) */}
                {draftSelections.length > 1 ? (
                  <div className="rounded-2xl border border-zinc-200/80 bg-white p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <GripVertical className="w-4 h-4 text-zinc-400" />
                        <span className="text-xs font-bold text-zinc-800">Page Order &amp; Numbering</span>
                        <button
                          type="button"
                          disabled={savingSlotOrder}
                          onClick={handleAutoRenumberSlots}
                          className="h-6 px-2 text-[11px] font-medium border border-zinc-200 rounded bg-zinc-50 text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                        >
                          Auto-Number 1..N
                        </button>
                      </div>

                      {slotsDirty ? (
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-medium text-amber-700">Unsaved order</span>
                          <button
                            type="button"
                            onClick={() => {
                              setDraftSelections(taskDetail.selections ?? []);
                              setSlotsDirty(false);
                            }}
                            className="h-7 px-2.5 text-xs font-medium text-zinc-600 border border-zinc-200 rounded-lg hover:bg-zinc-50"
                          >
                            Reset
                          </button>
                          <button
                            type="button"
                            disabled={savingSlotOrder}
                            onClick={savePageOrder}
                            className="h-7 inline-flex items-center gap-1 px-3 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg disabled:opacity-50"
                          >
                            <Save className="w-3 h-3" />
                            <span>{savingSlotOrder ? 'Saving…' : 'Save Order'}</span>
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-zinc-400 inline-flex items-center gap-1">
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>Synced</span>
                        </span>
                      )}
                    </div>

                    {slotAnomalies.duplicates.length > 0 || slotAnomalies.missing.length > 0 ? (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 flex flex-wrap items-center gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-700" />
                        {slotAnomalies.duplicates.length > 0 ? (
                          <span>
                            Duplicate notebook page {slotAnomalies.duplicates.length === 1 ? 'number' : 'numbers'}:{' '}
                            <strong>{slotAnomalies.duplicates.map((d) => d.pageNumber).join(', ')}</strong>
                          </span>
                        ) : null}
                        {slotAnomalies.missing.length > 0 ? (
                          <span>
                            Missing notebook page {slotAnomalies.missing.length === 1 ? 'number' : 'numbers'}:{' '}
                            <strong>{slotAnomalies.missing.join(', ')}</strong>
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="flex flex-wrap gap-2">
                      {draftSelections.map((slot, tileIdx) => {
                        const selPage = slot.selected_page;
                        const isDragging = draggedSlotId === slot.id;
                        const isOver = dragOverSlotId === slot.id && draggedSlotId !== slot.id;
                        return (
                          <div
                            key={`tile-${slot.id}`}
                            draggable={!savingSlotOrder}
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
                              handleDraftDrop(slot.id);
                            }}
                            onDragEnd={() => {
                              setDraggedSlotId(null);
                              setDragOverSlotId(null);
                            }}
                            className={`w-28 rounded-xl border bg-zinc-50/70 p-2 cursor-grab active:cursor-grabbing select-none transition-all space-y-1.5 ${
                              isDragging
                                ? 'opacity-40 border-dashed border-zinc-400'
                                : isOver
                                ? 'border-2 border-zinc-900 scale-[1.03]'
                                : 'border-zinc-200 hover:border-zinc-400'
                            }`}
                          >
                            <div className="flex items-center justify-between text-[11px] font-bold text-zinc-800">
                              <span>Pg {tileIdx + 1}</span>
                              <div className="flex items-center gap-0.5">
                                <button
                                  type="button"
                                  disabled={tileIdx === 0}
                                  onClick={() => moveDraftSlotToIndex(tileIdx, tileIdx - 1)}
                                  className="h-4 w-4 inline-flex items-center justify-center rounded hover:bg-zinc-200 disabled:opacity-25"
                                >
                                  <ArrowLeft className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={tileIdx === draftSelections.length - 1}
                                  onClick={() => moveDraftSlotToIndex(tileIdx, tileIdx + 1)}
                                  className="h-4 w-4 inline-flex items-center justify-center rounded hover:bg-zinc-200 disabled:opacity-25"
                                >
                                  <ArrowRight className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                            <div className="h-14 rounded-lg bg-white border border-zinc-100 flex items-center justify-center overflow-hidden">
                              {selPage?.signed_url ? (
                                <img
                                  src={selPage.signed_url}
                                  alt={`Page ${tileIdx + 1}`}
                                  referrerPolicy="no-referrer"
                                  style={{
                                    transform: `rotate(${slot.rotation_override || selPage.rotation || 0}deg)`,
                                  }}
                                  className="max-h-full max-w-full object-contain pointer-events-none"
                                />
                              ) : (
                                <span className="text-[10px] text-zinc-400">
                                  {slot.slot_status === 'missing' ? 'Missing' : 'Empty'}
                                </span>
                              )}
                            </div>
                            <select
                              aria-label={`Set page number for Pg ${tileIdx + 1}`}
                              value={tileIdx + 1}
                              onChange={(e) => moveDraftSlotToIndex(tileIdx, Number(e.target.value) - 1)}
                              className="w-full px-1.5 py-1 text-[11px] font-medium text-zinc-700 bg-white border border-zinc-200 rounded-md cursor-pointer"
                            >
                              {draftSelections.map((_, n) => (
                                <option key={n + 1} value={n + 1}>
                                  → Pg {n + 1}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {/* Page Slot Cards */}
                <div className="space-y-4">
                  {draftSelections.map((slot, slotIdx) => {
                    const selPage = slot.selected_page;
                    const effectiveRot = slot.rotation_override || selPage?.rotation || 0;
                    const historyOpen = Boolean(expandedHistorySlots[slot.id]);
                    const isBusy = busySlot === slot.id || savingSlotOrder;

                    return (
                      <section
                        key={slot.id}
                        aria-label={`Notebook Page ${slotIdx + 1}`}
                        className="rounded-2xl border border-zinc-200/80 bg-white overflow-hidden"
                      >
                        <div className="px-4 py-3 bg-zinc-50/70 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="text-xs font-bold text-zinc-900 tabular-nums">
                              Display #{slotIdx + 1}
                            </span>
                            <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600">
                              <span>Notebook Pg #</span>
                              <input
                                type="number"
                                min={1}
                                max={9999}
                                aria-label={`Notebook page number for Display ${slotIdx + 1}`}
                                value={slot.notebook_page_number ?? ''}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setDraftSelections((prev) =>
                                    prev.map((s) =>
                                      s.id === slot.id
                                        ? {
                                            ...s,
                                            notebook_page_number: v === '' ? null : Math.trunc(Number(v)),
                                          }
                                        : s
                                    )
                                  );
                                }}
                                onBlur={(e) => void handleUpdateNotebookPageNumber(slot, e.target.value)}
                                className="w-14 h-6 px-1.5 text-xs font-mono border border-zinc-200 rounded bg-white text-zinc-900 tabular-nums"
                              />
                            </label>
                            <SlotStatusIndicator status={slot.slot_status} />
                            {!slot.include_in_compilation ? (
                              <span className="text-[11px] text-zinc-400">· Excluded</span>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            {selPage ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleRotateSlot(slot, 90)}
                                className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-700 hover:bg-zinc-50"
                              >
                                <RotateCw className="w-3 h-3" />
                                <span>Rotate</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleExcludeSlot(slot)}
                              className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-700 hover:bg-zinc-50"
                            >
                              {slot.include_in_compilation ? (
                                <>
                                  <EyeOff className="w-3 h-3" />
                                  <span>Exclude</span>
                                </>
                              ) : (
                                <>
                                  <Eye className="w-3 h-3" />
                                  <span>Include</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleMarkMissing(slot)}
                              className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-amber-200 bg-amber-50 rounded-md text-amber-800 hover:bg-amber-100"
                            >
                              <AlertTriangle className="w-3 h-3" />
                              <span>Missing</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openImportPicker(slot, false)}
                              className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-800 hover:bg-zinc-50"
                            >
                              <FolderSearch className="w-3 h-3" />
                              <span>Pick Upload</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedHistorySlots((prev) => ({
                                  ...prev,
                                  [slot.id]: !prev[slot.id],
                                }))
                              }
                              className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-600 hover:bg-zinc-50"
                            >
                              <History className="w-3 h-3" />
                              <span>{slot.version_history?.length ?? 0}</span>
                            </button>
                          </div>
                        </div>

                        <div className="p-4 space-y-4">
                          {selPage ? (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                                <span>
                                  <strong className="text-zinc-800">{selPage.contributor_name}</strong>{' '}
                                  (Roll {selPage.contributor_roll})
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
                                  className="inline-flex items-center gap-1 hover:text-red-600"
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
                                    title: `${taskDetail.title} — Page ${slotIdx + 1}`,
                                    subtitle: `${selPage.contributor_name} (Roll ${selPage.contributor_roll})`,
                                    rot: effectiveRot,
                                  })
                                }
                                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3 flex items-center justify-center hover:border-zinc-400 transition-colors"
                              >
                                {selPage.signed_url ? (
                                  <img
                                    src={selPage.signed_url}
                                    alt={`${taskDetail.title} page ${slotIdx + 1}`}
                                    referrerPolicy="no-referrer"
                                    style={{ transform: `rotate(${effectiveRot}deg)` }}
                                    className="max-h-[420px] max-w-full object-contain rounded"
                                  />
                                ) : (
                                  <span className="py-10 text-xs text-zinc-400">Image unavailable</span>
                                )}
                              </button>
                            </div>
                          ) : (
                            <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50 p-5 text-center space-y-2">
                              <p className="text-xs font-semibold text-zinc-700">
                                Empty Page {slotIdx + 1}
                              </p>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openImportPicker(slot, false)}
                                className="h-8 inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg"
                              >
                                <FolderSearch className="w-3.5 h-3.5" />
                                <span>Pick from Uploads</span>
                              </button>
                            </div>
                          )}

                          {slot.alternatives.length > 0 ? (
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                              {slot.alternatives.map((alt) => {
                                const isSelected = selPage?.id === alt.id;
                                return (
                                  <div
                                    key={alt.id}
                                    className={`rounded-xl border p-2 flex flex-col gap-2 ${
                                      isSelected
                                        ? 'border-emerald-600 bg-emerald-50/40'
                                        : 'border-zinc-200 bg-white'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLightbox({
                                          url: alt.signed_url || '',
                                          title: `${taskDetail.title} — Pg ${alt.page_number}`,
                                          subtitle: `${alt.contributor_name} (Roll ${alt.contributor_roll})`,
                                          rot: alt.rotation,
                                        })
                                      }
                                      className="aspect-[4/3] rounded-lg bg-zinc-50 overflow-hidden flex items-center justify-center"
                                    >
                                      {alt.signed_url ? (
                                        <img
                                          src={alt.signed_url}
                                          alt={`Pg ${alt.page_number}`}
                                          referrerPolicy="no-referrer"
                                          style={{ transform: `rotate(${alt.rotation}deg)` }}
                                          className="max-h-full max-w-full object-contain"
                                        />
                                      ) : (
                                        <span className="text-[10px] text-zinc-400">Unavailable</span>
                                      )}
                                    </button>
                                    <div className="text-[11px] truncate text-zinc-600">
                                      {alt.contributor_name} · Pg {alt.page_number}
                                    </div>
                                    <button
                                      type="button"
                                      disabled={isBusy || isSelected}
                                      onClick={() =>
                                        handleSelectSlot(slot, alt, selPage ? 'replace' : 'select')
                                      }
                                      className={`mt-auto h-7 w-full text-[11px] font-semibold rounded-md ${
                                        isSelected
                                          ? 'bg-emerald-600 text-white'
                                          : 'bg-zinc-900 text-white hover:bg-zinc-800'
                                      }`}
                                    >
                                      {isSelected ? 'Selected' : 'Use'}
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}

                          {historyOpen ? (
                            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 space-y-1.5">
                              {(slot.version_history ?? []).length === 0 ? (
                                <p className="text-[11px] text-zinc-400">No history yet.</p>
                              ) : (
                                (slot.version_history ?? []).map((h) => (
                                  <div
                                    key={h.id}
                                    className="flex items-center justify-between gap-2 text-[11px] bg-white border border-zinc-200 rounded-lg px-2.5 py-1.5"
                                  >
                                    <span className="text-zinc-600">
                                      <strong className="text-zinc-900 capitalize">
                                        {h.action_type.replace(/_/g, ' ')}
                                      </strong>{' '}
                                      · {h.changed_by_name} · {formatIstTimestamp(h.created_at)}
                                    </span>
                                    {h.previous_submission_page_id ? (
                                      <button
                                        type="button"
                                        onClick={() => handleRestoreHistory(h.id)}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium border border-zinc-200 rounded hover:bg-zinc-50"
                                      >
                                        <RotateCcw className="w-2.5 h-2.5" />
                                        <span>Restore</span>
                                      </button>
                                    ) : null}
                                  </div>
                                ))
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

      {/* Full-Screen Reader Portal */}
      {fullScreen && activeReaderItem && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Full Screen Digital Notebook Reader"
              className="fixed inset-0 z-[100] bg-zinc-950 text-white flex flex-col"
            >
              <div className="px-4 sm:px-6 py-3 border-b border-white/10 flex items-center justify-between gap-3 bg-zinc-900/90">
                <div className="min-w-0">
                  <p className="text-[11px] text-zinc-400">
                    {selectedSubject?.name} · {formatAcademicDate(activeReaderItem.task.academic_date)}
                  </p>
                  <h2 className="text-sm font-bold truncate">{activeReaderItem.task.title}</h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={downloadingPdf !== null}
                    onClick={handleDownloadFullNotebookPdf}
                    className="h-8 inline-flex items-center gap-1.5 px-3 text-xs font-semibold bg-white text-zinc-900 hover:bg-zinc-100 rounded-lg disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{downloadingPdf === 'subject' ? 'Exporting…' : 'Export PDF'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFullScreen(false)}
                    className="h-8 inline-flex items-center gap-1 px-2.5 text-xs font-medium bg-white/10 hover:bg-white/20 text-white rounded-lg"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span>Exit</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 flex items-center justify-between gap-3 p-4 sm:p-6">
                <button
                  type="button"
                  disabled={currentPageIndex === 0}
                  onClick={() => setCurrentPageIndex((i) => Math.max(0, i - 1))}
                  aria-label="Previous Page"
                  className="shrink-0 h-11 w-11 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center disabled:opacity-20"
                >
                  <ChevronLeft className="w-5 h-5" />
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
                    <p className="text-xs text-zinc-400">Image unavailable</p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={currentPageIndex >= readerPages.length - 1}
                  onClick={() =>
                    setCurrentPageIndex((i) => Math.min(readerPages.length - 1, i + 1))
                  }
                  aria-label="Next Page"
                  className="shrink-0 h-11 w-11 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center disabled:opacity-20"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>

              <div className="px-4 sm:px-6 py-2.5 border-t border-white/10 bg-zinc-900/90 flex items-center justify-between text-xs text-zinc-400 tabular-nums">
                <span>
                  Page <strong className="text-white">{activeReaderItem.globalPage}</strong> of{' '}
                  {readerPages.length}
                </span>
                <span>{activeReaderItem.page.contributor_name}</span>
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
            onToast('success', 'Report sent.');
          }}
        />
      ) : null}

      {/* Cross-Task Upload Picker Portal */}
      {importPickerSlot && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Pick photo for Page ${importPickerSlot.slot_number}`}
              className="fixed inset-0 z-[100] bg-zinc-950/70 flex items-center justify-center p-4"
            >
              <div className="bg-white rounded-2xl border border-zinc-200 shadow-2xl w-full max-w-4xl max-h-[86vh] flex flex-col overflow-hidden">
                <div className="px-5 py-3.5 border-b border-zinc-100 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-zinc-900">
                    Pick Upload for Page {importPickerSlot.slot_number}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setImportPickerSlot(null)}
                    aria-label="Close upload picker"
                    className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 hover:bg-zinc-50"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="px-5 py-2.5 border-b border-zinc-100 flex flex-wrap items-center gap-3">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={importSearch}
                      onChange={(e) => setImportSearch(e.target.value)}
                      placeholder="Search uploads..."
                      className="w-full h-8 pl-8 pr-3 text-xs border border-zinc-200 rounded-lg bg-zinc-50"
                    />
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importAllSubjects}
                      onChange={(e) => openImportPicker(importPickerSlot, e.target.checked)}
                      className="h-3.5 w-3.5 accent-zinc-900"
                    />
                    <span>All subjects</span>
                  </label>
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                  {importLoading ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="h-44 rounded-xl bg-zinc-100 animate-pulse" />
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
                        return <p className="text-center text-xs text-zinc-400 py-10">No uploads found.</p>;
                      }
                      return (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          {candidates.map(({ sub, page }) => (
                            <div key={page.id} className="rounded-xl border border-zinc-200 p-2.5 flex flex-col gap-2">
                              <div className="aspect-[4/3] rounded-lg bg-zinc-50 overflow-hidden flex items-center justify-center">
                                <img
                                  src={page.signed_url}
                                  alt={`${sub.task_title || 'Upload'} Pg ${page.page_number}`}
                                  referrerPolicy="no-referrer"
                                  style={{ transform: `rotate(${page.rotation}deg)` }}
                                  className="max-h-full max-w-full object-contain"
                                />
                              </div>
                              <div className="text-[11px] truncate text-zinc-700 font-medium">
                                {sub.task_title || 'Upload'} · Pg {page.page_number}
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
                                className="mt-auto h-7 w-full text-[11px] font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-md"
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
        title={`Delete "${taskDetail?.title || 'this chapter'}"?`}
        message="This permanently removes this chapter, its uploads, and stale PDFs."
        confirmLabel="Delete permanently"
        destructive={true}
        busy={deletingTask}
        onConfirm={handleDeleteCurrentTask}
        onCancel={() => setConfirmDeleteTask(false)}
      />
    </div>
  );
}
