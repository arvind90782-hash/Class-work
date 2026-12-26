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
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileDown,
  FileText,
  Flag,
  Folder,
  FolderOpen,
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
  ChapterRecord,
  NotebookPageSelectionRecord,
  PdfCompilationPayload,
  PdfCompilationTaskEntry,
  ReservedPageRecord,
  StudentProfile,
  SubjectNotebookData,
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
  reconcileSubjectPageOrder,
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
  const [readerLayout, setReaderLayout] = useState<'flip' | 'scroll'>(() => {
    try {
      return localStorage.getItem('sangrah_reader_layout') === 'continuous' ? 'scroll' : 'flip';
    } catch {
      return 'flip';
    }
  });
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

  // Unified Subject-Wide Studio Pages (no chapter isolation)
  const [subjectPages, setSubjectPages] = useState<Array<{ task: TaskRecord; slot: NotebookPageSelectionRecord }>>([]);
  const [subjectPagesDirty, setSubjectPagesDirty] = useState(false);
  const [activeStudioSlotId, setActiveStudioSlotId] = useState<string>('');
  const [loadingSubjectPages, setLoadingSubjectPages] = useState(false);
  const [blankPageCount, setBlankPageCount] = useState<number>(1);
  const [targetChapterId, setTargetChapterId] = useState<string>('');
  const [chapterFilterId, setChapterFilterId] = useState<string>('');
  const [selectedDeleteIds, setSelectedDeleteIds] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [confirmClearSubject, setConfirmClearSubject] = useState(false);
  const [clearingSubject, setClearingSubject] = useState(false);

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
  const [confirmDeleteChapter, setConfirmDeleteChapter] = useState<{ id: string; title: string } | null>(null);
  const [deletingChapter, setDeletingChapter] = useState(false);

  // Inline Quick Uploader (adds pages directly to current task OR creates new chapter)
  const [quickUploadMode, setQuickUploadMode] = useState<'closed' | 'existing' | 'new'>('closed');
  const [quickTitle, setQuickTitle] = useState('');
  const [quickDate, setQuickDate] = useState(() => getTodayIstDate());
  const [quickImages, setQuickImages] = useState<PreparedNotebookImage[]>([]);
  const [quickUploading, setQuickUploading] = useState(false);
  const [quickProgress, setQuickProgress] = useState(0);
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);

  // Cross-Task Photo Picker (single & batch multi-select)
  const [importPickerSlot, setImportPickerSlot] = useState<NotebookPageSelectionRecord | null>(null);
  const [importSubmissions, setImportSubmissions] = useState<SubmissionRecord[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importSearch, setImportSearch] = useState('');
  const [importAllSubjects, setImportAllSubjects] = useState(false);
  const [batchFillOpen, setBatchFillOpen] = useState(false);
  const [batchSelectedPages, setBatchSelectedPages] = useState<SubmissionPageRecord[]>([]);
  const [batchFilling, setBatchFilling] = useState(false);

  // Hierarchy Tree & Separate Reserved Pages state
  const [notebookTree, setNotebookTree] = useState<SubjectNotebookData | null>(null);
  const [expandedSubjects, setExpandedSubjects] = useState<Record<string, boolean>>({});
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>({});
  const [reservePageInput, setReservePageInput] = useState('');
  const [reserveLabelInput, setReserveLabelInput] = useState('');
  const [reservingPage, setReservingPage] = useState(false);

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
    for (const entry of readerPayload.entries) {
      for (const page of entry.pages) {
        items.push({ globalPage: 0, task: entry.task, entry, page });
      }
    }
    const order = readerPayload.subject_page_order;
    if (order && order.length > 0) {
      const pos = new Map(order.map((id, idx) => [id, idx]));
      items.sort((a, b) => {
        const pa = a.page.selection_id ? pos.get(a.page.selection_id) : undefined;
        const pb = b.page.selection_id ? pos.get(b.page.selection_id) : undefined;
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return 0;
      });
    }
    return items.map((item, idx) => ({ ...item, globalPage: idx + 1 }));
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
    setExpandedSubjects((prev) => ({ ...prev, [subjectId]: true }));
    try {
      const [payload, tree] = await Promise.all([
        api.getPdfCompilationPayload({
          pdfType: 'subject_notebook',
          subjectId,
        }),
        api.getSubjectNotebookTree(subjectId).catch(() => null),
      ]);
      setReaderPayload(payload);
      if (tree) {
        setNotebookTree(tree);
        if (tree.chapters.length > 0) {
          setExpandedChapters((prev) => ({ ...prev, [tree.chapters[0].id]: true }));
        }
      }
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

  async function loadSubjectStudioPages(subjectId: string, preferredOrder?: string[]) {
    if (!subjectId || !isOwner) return;
    setLoadingSubjectPages(true);
    try {
      const [tasksRes, payloadRes, treeRes] = await Promise.all([
        api.listTasks({ subjectId }),
        api.getPdfCompilationPayload({ pdfType: 'subject_notebook', subjectId }).catch(() => null),
        api.getSubjectNotebookTree(subjectId).catch(() => null),
      ]);
      if (treeRes) setNotebookTree(treeRes);
      const details = await Promise.all(
        tasksRes.tasks.map((t) => api.getTaskDetail(t.id).then((r) => r.task).catch(() => null))
      );
      const studioTasks: TaskRecord[] = [];
      const flat: Array<{ task: TaskRecord; slot: NotebookPageSelectionRecord }> = [];
      for (const detail of details) {
        if (!detail) continue;
        const hasSelectedPages = (detail.selections ?? []).some((s) => Boolean(s.selected_submission_page_id));
        // Hide unapproved student-created uploads from Work Management until Admin creates a chapter or selects pages into it
        const isUnapprovedStudentUpload =
          detail.status === 'awaiting_review' && detail.created_by !== user.id && !hasSelectedPages;
        if (isUnapprovedStudentUpload) continue;
        studioTasks.push(detail);
        for (const slot of detail.selections ?? []) {
          flat.push({ task: detail, slot });
        }
      }
      const order = preferredOrder ?? payloadRes?.subject_page_order;
      if (order && order.length > 0) {
        const reconciledIds = reconcileSubjectPageOrder(
          order,
          flat.map((f) => ({
            id: f.slot.id,
            notebook_page_number: f.slot.notebook_page_number ?? null,
            slot_number: f.slot.slot_number,
          }))
        );
        const pos = new Map(reconciledIds.map((id, idx) => [id, idx]));
        flat.sort((a, b) => (pos.get(a.slot.id) ?? 0) - (pos.get(b.slot.id) ?? 0));
      }
      setSubjectPages(flat);
      setSubjectPagesDirty(false);
      setTasks(studioTasks);
      if (studioTasks.length > 0 && !studioTasks.some((t) => t.id === selectedTaskId)) {
        setSelectedTaskId(studioTasks[0].id);
      }
      if (flat.length > 0) {
        setActiveStudioSlotId((prev) => (prev && flat.some((p) => p.slot.id === prev) ? prev : flat[0].slot.id));
      } else {
        setActiveStudioSlotId('');
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load subject pages');
    } finally {
      setLoadingSubjectPages(false);
    }
  }

  useEffect(() => {
    if (selectedSubjectId) {
      loadReaderNotebook(selectedSubjectId, initialTaskId);
      if (isOwner) {
        void loadSubjectStudioPages(selectedSubjectId);
      }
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
      const visibleTasks = res.tasks.filter(
        (t) => !(t.status === 'awaiting_review' && t.created_by !== user.id && (t.selected_pages_count ?? 0) === 0)
      );
      setTasks(visibleTasks);
      setDraftTasks(visibleTasks);
      setTasksDirty(false);
      if (visibleTasks.length > 0) {
        if (!visibleTasks.some((t) => t.id === selectedTaskId)) {
          setSelectedTaskId(visibleTasks[0].id);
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

  async function handleDownloadSinglePage(signedUrl: string | null | undefined, pageNum: number, title: string) {
    if (!signedUrl) {
      onToast('error', 'No image available to download for this page.');
      return;
    }
    const safeTitle = (title || 'notebook').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 40);
    try {
      const res = await fetch(signedUrl);
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const mime = (blob.type || '').toLowerCase();
      const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('pdf') ? 'pdf' : 'jpg';
      const filename = `${safeTitle}_Page_${pageNum}.${ext}`;
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
      onToast('success', `Downloaded Page ${pageNum}.`);
    } catch {
      window.open(signedUrl, '_blank', 'noopener,noreferrer');
      onToast('info', `Opened Page ${pageNum} in a new tab to save.`);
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

  function moveSubjectPageToIndex(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || toIdx < 0 || toIdx >= subjectPages.length) return;
    const next = [...subjectPages];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setSubjectPages(next);
    setSubjectPagesDirty(true);
  }

  function handleSubjectPageDrop(targetSlotId: string) {
    const sourceId = draggedSlotId;
    setDraggedSlotId(null);
    setDragOverSlotId(null);
    if (!sourceId || sourceId === targetSlotId) return;
    const fromIdx = subjectPages.findIndex((p) => p.slot.id === sourceId);
    const toIdx = subjectPages.findIndex((p) => p.slot.id === targetSlotId);
    if (fromIdx !== -1 && toIdx !== -1) {
      moveSubjectPageToIndex(fromIdx, toIdx);
    }
  }

  async function saveSubjectPageOrder() {
    if (!selectedSubjectId || !subjectPagesDirty) return;
    setSavingSlotOrder(true);
    try {
      const orderedIds = subjectPages.map((p) => p.slot.id);
      await api.reorderSubjectPages(selectedSubjectId, orderedIds);
      setSubjectPagesDirty(false);
      setReaderPayload((prev) => (prev ? { ...prev, subject_page_order: orderedIds } : prev));
      onToast('success', 'Subject notebook page order saved.');
      await loadReaderNotebook(selectedSubjectId);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not save page order');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  async function handleSortSubjectPagesByNumber() {
    if (!selectedSubjectId || subjectPages.length < 2) return;
    const sorted = [...subjectPages].sort((a, b) => {
      const na = a.slot.notebook_page_number ?? Number.MAX_SAFE_INTEGER;
      const nb = b.slot.notebook_page_number ?? Number.MAX_SAFE_INTEGER;
      if (na !== nb) return na - nb;
      return a.slot.slot_number - b.slot.slot_number;
    });
    setSubjectPages(sorted);
    setSavingSlotOrder(true);
    try {
      const orderedIds = sorted.map((p) => p.slot.id);
      await api.reorderSubjectPages(selectedSubjectId, orderedIds);
      setSubjectPagesDirty(false);
      setReaderPayload((prev) => (prev ? { ...prev, subject_page_order: orderedIds } : prev));
      onToast('success', 'Sorted and saved pages by Pg # order.');
      await loadReaderNotebook(selectedSubjectId);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to sort by Pg #');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  async function openBatchFillPicker() {
    setBatchSelectedPages([]);
    setBatchFillOpen(true);
    setImportLoading(true);
    try {
      const res = await api.listSubmissions({ subjectId: selectedSubjectId, includeHidden: '0' });
      setImportSubmissions(res.submissions);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load uploads');
    } finally {
      setImportLoading(false);
    }
  }

  async function handleAddBlankPageToSubject(countOverride?: number) {
    const targetTask =
      tasks.find((t) => t.id === (targetChapterId || chapterFilterId)) || tasks[0] || taskDetail;
    if (!targetTask) {
      onToast('info', 'Create an empty chapter folder first or upload your first photo.');
      return;
    }
    const count = Math.max(1, Math.min(10, countOverride ?? blankPageCount));
    const currentMaxPg = subjectPages.reduce(
      (m, p) => Math.max(m, p.slot.notebook_page_number ?? 0),
      0
    );
    setSavingSlotOrder(true);
    try {
      const addedItems: Array<{ task: TaskRecord; slot: NotebookPageSelectionRecord }> = [];
      for (let i = 0; i < count; i += 1) {
        const nextPgNum = currentMaxPg + i + 1;
        const res = await api.addNotebookSlot(
          targetTask.id,
          quickTitle.trim() || `Page ${nextPgNum}`
        );
        await api.updateNotebookSlotNumber(targetTask.id, res.selection.id, nextPgNum);
        addedItems.push({
          task: targetTask,
          slot: { ...res.selection, notebook_page_number: nextPgNum },
        });
      }
      setSubjectPages((prev) => [...prev, ...addedItems]);
      setActiveStudioSlotId(addedItems[0].slot.id);
      onToast(
        'success',
        `Added ${count} blank ${count === 1 ? 'page' : 'pages'} (Pg #${currentMaxPg + 1}${count > 1 ? `–#${currentMaxPg + count}` : ''}) under "${targetTask.title}".`
      );
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to add blank page');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  async function handleCreateEmptyChapter() {
    if (!selectedSubjectId) return;
    const title = window.prompt('Chapter name (existing chapters with the same name are reused):');
    if (!title || title.trim().length < 2) return;
    const cleanTitle = title.trim();
    setSavingSlotOrder(true);
    try {
      await api.createChapter(selectedSubjectId, cleanTitle).catch(() => undefined);
      const existingTask = tasks.find((t) => t.title.trim().toLowerCase() === cleanTitle.toLowerCase());
      if (!existingTask) {
        const res = await api.createTask({
          subjectId: selectedSubjectId,
          academicDate: quickDate || getTodayIstDate(),
          title: cleanTitle,
          chapter: cleanTitle,
          expectedPageCount: 1,
        });
        setTargetChapterId(res.task.id);
        setChapterFilterId(res.task.id);
      } else {
        setTargetChapterId(existingTask.id);
        setChapterFilterId(existingTask.id);
      }
      onToast('success', `Chapter "${cleanTitle}" ready. Add or import pages anytime.`);
      await Promise.all([loadTasksList(), loadSubjectStudioPages(selectedSubjectId), loadReaderNotebook(selectedSubjectId)]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to create chapter');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  async function handleReservePageSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSubjectId) return;
    const num = Math.trunc(Number(reservePageInput));
    if (!Number.isInteger(num) || num < 1 || num > 9999) {
      onToast('error', 'Enter a valid page number between 1 and 9999.');
      return;
    }
    setReservingPage(true);
    try {
      await api.reserveNotebookPageNumber(selectedSubjectId, {
        chapterId: chapterFilterId || null,
        notebookPageNumber: num,
        label: reserveLabelInput.trim() || null,
      });
      setReservePageInput('');
      setReserveLabelInput('');
      onToast('success', `Reserved Page #${num}. Future uploads for #${num} will fill it automatically.`);
      const tree = await api.getSubjectNotebookTree(selectedSubjectId).catch(() => null);
      if (tree) setNotebookTree(tree);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to reserve page number');
    } finally {
      setReservingPage(false);
    }
  }

  async function handleCancelReservation(reservation: ReservedPageRecord) {
    try {
      await api.cancelReservedPageNumber(reservation.id);
      onToast('success', `Reservation for Page #${reservation.notebook_page_number} cancelled.`);
      const tree = await api.getSubjectNotebookTree(selectedSubjectId).catch(() => null);
      if (tree) setNotebookTree(tree);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to cancel reservation');
    }
  }

  async function handleMoveSlotToChapter(slot: NotebookPageSelectionRecord, newTargetId: string) {
    if (!newTargetId || (newTargetId === slot.task_id && newTargetId === slot.chapter_id)) return;
    setBusySlot(slot.id);
    try {
      const targetChapter = notebookTree?.chapters.find((c) => c.id === newTargetId);
      if (targetChapter) {
        await api.moveNotebookPageToChapter(slot.id, newTargetId);
        setSubjectPages((prev) =>
          prev.map((p) =>
            p.slot.id === slot.id
              ? { ...p, slot: { ...p.slot, chapter_id: newTargetId } }
              : p
          )
        );
        onToast('success', `Moved page to "${targetChapter.title}" (Pg #${slot.notebook_page_number ?? slot.slot_number} preserved).`);
      } else {
        const targetTask = tasks.find((t) => t.id === newTargetId);
        if (!targetTask) return;
        await api.moveNotebookSlot(slot.id, newTargetId);
        setSubjectPages((prev) =>
          prev.map((p) =>
            p.slot.id === slot.id
              ? { ...p, task: targetTask, slot: { ...p.slot, task_id: newTargetId } }
              : p
          )
        );
        onToast('success', `Moved page to "${targetTask.title}" (Pg #${slot.notebook_page_number ?? slot.slot_number} preserved).`);
      }
      await Promise.all([loadReaderNotebook(selectedSubjectId), loadSubjectStudioPages(selectedSubjectId)]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to move page');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleRenameSlotNote(slot: NotebookPageSelectionRecord) {
    const nextName = window.prompt('Enter page name / tag:', slot.note || '');
    if (nextName === null) return;
    const trimmed = nextName.trim();
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(slot.task_id, slot.slot_number, {
        submissionPageId: slot.selected_submission_page_id,
        rotationOverride: slot.rotation_override,
        slotStatus: slot.slot_status,
        includeInCompilation: slot.include_in_compilation,
        note: trimmed || null,
        actionType: 'select',
      });
      setSubjectPages((prev) =>
        prev.map((p) =>
          p.slot.id === slot.id ? { ...p, slot: { ...p.slot, note: trimmed || null } } : p
        )
      );
      onToast('success', trimmed ? `Page named "${trimmed}".` : 'Page name cleared.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to rename page');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleMoveChapterOrder(index: number, delta: -1 | 1) {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= tasks.length) return;
    const copy = [...tasks];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    setTasks(copy);
    try {
      await api.reorderSubjectTasks(
        selectedSubjectId,
        copy.map((t) => t.id)
      );
      onToast('success', 'Chapter order saved.');
      void loadReaderNotebook(selectedSubjectId);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to reorder chapters');
    }
  }

  async function handleBulkDeleteSelectedPages() {
    if (selectedDeleteIds.length === 0) return;
    setBulkDeleting(true);
    try {
      await api.bulkDeleteNotebookSlots(selectedDeleteIds);
      const idSet = new Set(selectedDeleteIds);
      setSubjectPages((prev) => prev.filter((p) => !idSet.has(p.slot.id)));
      setSelectedDeleteIds([]);
      onToast('success', `Deleted ${idSet.size} ${idSet.size === 1 ? 'page' : 'pages'} from notebook.`);
      void loadReaderNotebook(selectedSubjectId);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to delete selected pages');
    } finally {
      setBulkDeleting(false);
    }
  }

  async function handleClearFullSubject() {
    if (!selectedSubjectId) return;
    setClearingSubject(true);
    try {
      const scopedChapterId = chapterFilterId || '';
      const scopePayload = scopedChapterId ? { chapterId: scopedChapterId } : undefined;
      const result = await api.clearSubjectNotebook(selectedSubjectId, scopePayload);
      setConfirmClearSubject(false);
      if (scopedChapterId) {
        setSubjectPages((prev) =>
          prev.filter((p) => p.task.chapter_id !== scopedChapterId && p.task.id !== scopedChapterId)
        );
      } else {
        setSubjectPages([]);
      }
      setSelectedDeleteIds([]);
      setActiveStudioSlotId('');
      const targetLabel = scopedChapterId
        ? (notebookTree?.chapters ?? []).find((c) => c.id === scopedChapterId)?.title ||
          tasks.find((t) => t.id === scopedChapterId)?.title ||
          'chapter'
        : selectedSubject?.name || 'subject';
      onToast(
        'success',
        `Cleared ${result.deletedPagesCount} notebook ${result.deletedPagesCount === 1 ? 'page' : 'pages'} in ${targetLabel}. Uploads & other subjects are untouched.`
      );
      await loadReaderNotebook(selectedSubjectId);
      await loadSubjectStudioPages(selectedSubjectId);
      if (selectedTaskId) {
        await loadTaskDetail(selectedTaskId);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to clear notebook pages');
    } finally {
      setClearingSubject(false);
    }
  }

  async function handleApplyBatchFill() {
    if (batchSelectedPages.length === 0) return;
    const chosenTask =
      tasks.find((t) => t.id === (targetChapterId || chapterFilterId)) || tasks[0] || taskDetail;
    if (!chosenTask) {
      onToast('info', 'Create a chapter first with + Add Chapter, then import student pages into it.');
      return;
    }
    const emptyTargets = subjectPages.filter(
      (p) => !p.slot.selected_page && p.task.id === chosenTask.id
    );
    setBatchFilling(true);
    try {
      const targets: Array<{ taskId: string; slotNumber: number }> = emptyTargets
        .slice(0, batchSelectedPages.length)
        .map((t) => ({ taskId: t.task.id, slotNumber: t.slot.slot_number }));

      // Create new slots inside the chosen chapter for remaining selected student photos
      const extraNeeded = batchSelectedPages.length - targets.length;
      if (extraNeeded > 0) {
        for (let i = 0; i < extraNeeded; i += 1) {
          const created = await api.addNotebookSlot(chosenTask.id, 'Imported from student uploads');
          targets.push({ taskId: chosenTask.id, slotNumber: created.selection.slot_number });
        }
      }

      await Promise.all(
        targets.map((target, idx) => {
          const page = batchSelectedPages[idx];
          return api.selectNotebookPage(target.taskId, target.slotNumber, {
            submissionPageId: page.id,
            rotationOverride: page.rotation,
            slotStatus: 'selected',
            includeInCompilation: true,
            actionType: 'select',
          });
        })
      );
      setBatchFillOpen(false);
      setBatchSelectedPages([]);
      onToast('success', `Added ${targets.length} ${targets.length === 1 ? 'page' : 'pages'} from submitted uploads.`);
      await Promise.all([
        loadSubjectStudioPages(selectedSubjectId),
        loadReaderNotebook(selectedSubjectId),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Batch fill failed');
    } finally {
      setBatchFilling(false);
    }
  }

  async function handleSubjectAutoRenumber() {
    if (subjectPages.length === 0) return;
    setSavingSlotOrder(true);
    try {
      const updates = computeSequentialRenumbering(
        subjectPages.map((p) => ({
          id: p.slot.id,
          display_position: p.slot.slot_number,
          notebook_page_number: p.slot.notebook_page_number ?? null,
          is_excluded: !p.slot.include_in_compilation,
        })),
        1
      );
      const slotTaskMap = new Map(subjectPages.map((p) => [p.slot.id, p.task.id]));
      await Promise.all(
        updates.map((u) =>
          api.updateNotebookSlotNumber(slotTaskMap.get(u.id) || '', u.id, u.notebook_page_number)
        )
      );
      onToast('success', 'Applied sequential notebook page numbers (1..N).');
      await loadSubjectStudioPages(selectedSubjectId);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to auto-renumber pages');
    } finally {
      setSavingSlotOrder(false);
    }
  }

  const subjectAnomalies = useMemo(() => {
    return detectPageNumberAnomalies(
      subjectPages.map((p, idx) => ({
        id: p.slot.id,
        display_position: idx + 1,
        notebook_page_number: p.slot.notebook_page_number ?? p.slot.selected_page?.notebook_page_number ?? null,
        is_excluded: !p.slot.include_in_compilation,
      }))
    );
  }, [subjectPages]);

  const activeSubjectPageIndex = Math.max(
    0,
    subjectPages.findIndex((p) => p.slot.id === activeStudioSlotId)
  );
  const activeSubjectPage = subjectPages[activeSubjectPageIndex] || subjectPages[0] || null;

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
        loadSubjectStudioPages(selectedSubjectId),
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
    const tid = slot.task_id || taskDetail?.id;
    if (!tid) return;
    const trimmed = rawValue.trim();
    const nextNum = trimmed === '' ? null : Math.max(1, Math.min(9999, Math.trunc(Number(trimmed))));
    if (trimmed !== '' && !Number.isFinite(nextNum)) return;

    setDraftSelections((prev) =>
      prev.map((s) => (s.id === slot.id ? { ...s, notebook_page_number: nextNum } : s))
    );
    setSubjectPages((prev) =>
      prev.map((p) => (p.slot.id === slot.id ? { ...p, slot: { ...p.slot, notebook_page_number: nextNum } } : p))
    );
    try {
      await api.updateNotebookSlotNumber(tid, slot.id, nextNum);
      onToast('success', nextNum ? `Notebook page number set to ${nextNum}.` : 'Notebook page number cleared.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update notebook page number');
      await loadSubjectStudioPages(selectedSubjectId);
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
  async function handleQuickFilesSelected(fileList: FileList | File[] | null) {
    const rawFiles = fileList ? Array.from(fileList) : [];
    if (rawFiles.length === 0) return;
    const prepared: PreparedNotebookImage[] = [];
    for (let i = 0; i < rawFiles.length; i += 3) {
      const chunk = rawFiles.slice(i, i + 3);
      const res = await Promise.allSettled(chunk.map((f) => prepareNotebookImage(f)));
      res.forEach((r, idx) => {
        if (r.status === 'fulfilled') prepared.push(r.value);
        else onToast('error', r.reason instanceof Error ? r.reason.message : `Skipped ${chunk[idx]?.name || 'file'}`);
      });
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
    setQuickProgress(5);
    try {
      const effectiveDate =
        quickUploadMode === 'existing' && taskDetail ? taskDetail.academic_date : quickDate;
      const existingTaskId =
        quickUploadMode === 'existing' && taskDetail ? taskDetail.id : undefined;

      // 1. Try fast direct-to-storage upload (supports up to 60 images cleanly)
      const directRes = await api
        .fastUploadSubmission(
          {
            taskId: existingTaskId,
            subjectId: existingTaskId ? undefined : selectedSubjectId,
            academicDate: effectiveDate,
            title: existingTaskId ? undefined : quickTitle.trim(),
            status: 'submitted',
            files: quickImages.map((img, idx) => ({
              file: img.file,
              width: img.width,
              height: img.height,
              rotation: img.rotation,
              displayPosition: idx + 1,
              notebookPageNumber: null,
            })),
          },
          setQuickProgress
        )
        .catch(() => ({ supported: false as const }));

      let finalTaskId = '';
      if (directRes.supported) {
        finalTaskId = directRes.taskId;
      } else {
        // 2. Chunked server upload fallback (3 images per chunk keeps every request safely under Vercel's 4.5 MB limit)
        const BATCH_SIZE = 3;
        const firstBatch = quickImages.slice(0, BATCH_SIZE);
        const hasMore = quickImages.length > BATCH_SIZE;
        const totalBatches = Math.ceil(quickImages.length / BATCH_SIZE);

        const fd = new FormData();
        fd.append('confirmationChecked', 'true');
        fd.append('academicDate', effectiveDate);
        fd.append('status', hasMore ? 'draft' : 'submitted');
        if (existingTaskId) {
          fd.append('taskId', existingTaskId);
        } else {
          fd.append('subjectId', selectedSubjectId);
          fd.append('title', quickTitle.trim());
        }
        fd.append(
          'pageMeta',
          JSON.stringify(
            firstBatch.map((img, idx) => ({
              width: img.width,
              height: img.height,
              rotation: img.rotation,
              displayPosition: idx + 1,
            }))
          )
        );
        for (const img of firstBatch) {
          fd.append('files', img.file, img.file.name);
        }

        const firstRes = await api.uploadSubmissionWithProgress(fd, (pct) =>
          setQuickProgress(Math.round(pct / totalBatches))
        );
        finalTaskId = firstRes.taskId;

        if (hasMore) {
          for (let batchIdx = 1; batchIdx < totalBatches; batchIdx += 1) {
            const start = batchIdx * BATCH_SIZE;
            const chunk = quickImages.slice(start, start + BATCH_SIZE);
            const chunkFd = new FormData();
            chunkFd.append(
              'pageMeta',
              JSON.stringify(
                chunk.map((img, offset) => ({
                  width: img.width,
                  height: img.height,
                  rotation: img.rotation,
                  displayPosition: start + offset + 1,
                }))
              )
            );
            for (const img of chunk) {
              chunkFd.append('files', img.file, img.file.name);
            }
            await api.appendSubmissionPages(firstRes.submission.id, chunkFd, (pct) => {
              const basePct = Math.round((batchIdx / totalBatches) * 100);
              setQuickProgress(Math.min(98, basePct + Math.round(pct / totalBatches)));
            });
          }
          await api.updateSubmissionLifecycle(firstRes.submission.id, { status: 'submitted' });
        }
      }

      const uploadedCount = quickImages.length;
      quickImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      setQuickImages([]);
      setQuickTitle('');
      setQuickUploadMode('closed');
      setSelectedTaskId(finalTaskId);
      onToast('success', `Uploaded all ${uploadedCount} ${uploadedCount === 1 ? 'page' : 'pages'} successfully.`);
      await Promise.all([
        loadTasksList(),
        loadTaskDetail(finalTaskId),
        loadSubjectStudioPages(selectedSubjectId),
        loadReaderNotebook(selectedSubjectId, finalTaskId),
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
    const tid = slot.task_id || taskDetail?.id;
    if (!tid) return;
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(tid, slot.slot_number, {
        submissionPageId: submissionPage.id,
        rotationOverride: submissionPage.rotation,
        slotStatus: 'selected',
        includeInCompilation: true,
        actionType,
      });
      onToast('success', 'Page updated.');
      await Promise.all([
        loadTaskDetail(tid),
        loadTasksList(),
        loadSubjectStudioPages(selectedSubjectId),
        loadReaderNotebook(selectedSubjectId, tid),
      ]);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update page');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleRotateSlot(slot: NotebookPageSelectionRecord, delta: number) {
    const tid = slot.task_id || taskDetail?.id;
    if (!tid || !slot.selected_submission_page_id) return;
    const nextRot = normalizeRotation((slot.rotation_override || 0) + delta);
    // Instant optimistic update
    setSubjectPages((prev) =>
      prev.map((p) => (p.slot.id === slot.id ? { ...p, slot: { ...p.slot, rotation_override: nextRot } } : p))
    );
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(tid, slot.slot_number, {
        submissionPageId: slot.selected_submission_page_id,
        rotationOverride: nextRot,
        slotStatus: slot.slot_status,
        includeInCompilation: slot.include_in_compilation,
        actionType: 'rotate',
        reason: `Rotated ${nextRot}°`,
      });
      void loadReaderNotebook(selectedSubjectId, tid);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Rotate failed');
      void loadSubjectStudioPages(selectedSubjectId);
    } finally {
      setBusySlot(null);
    }
  }

  async function handleToggleExcludeSlot(slot: NotebookPageSelectionRecord) {
    const tid = slot.task_id || taskDetail?.id;
    if (!tid) return;
    const nextInclude = !slot.include_in_compilation;
    const nextStatus = nextInclude
      ? slot.selected_submission_page_id
        ? 'selected'
        : 'missing'
      : 'awaiting_review';
    setSubjectPages((prev) =>
      prev.map((p) =>
        p.slot.id === slot.id
          ? { ...p, slot: { ...p.slot, include_in_compilation: nextInclude, slot_status: nextStatus } }
          : p
      )
    );
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(tid, slot.slot_number, {
        submissionPageId: slot.selected_submission_page_id,
        rotationOverride: slot.rotation_override,
        slotStatus: nextStatus,
        includeInCompilation: nextInclude,
        actionType: 'remove_from_compilation',
      });
      void loadReaderNotebook(selectedSubjectId, tid);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Update failed');
      void loadSubjectStudioPages(selectedSubjectId);
    } finally {
      setBusySlot(null);
    }
  }

  async function handleMarkMissing(slot: NotebookPageSelectionRecord) {
    const tid = slot.task_id || taskDetail?.id;
    if (!tid) return;
    setSubjectPages((prev) =>
      prev.map((p) =>
        p.slot.id === slot.id
          ? { ...p, slot: { ...p.slot, selected_submission_page_id: null, selected_page: null, slot_status: 'missing' } }
          : p
      )
    );
    setBusySlot(slot.id);
    try {
      await api.selectNotebookPage(tid, slot.slot_number, {
        submissionPageId: null,
        slotStatus: 'missing',
        includeInCompilation: true,
        actionType: 'mark_missing',
      });
      void loadReaderNotebook(selectedSubjectId, tid);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to mark missing');
      void loadSubjectStudioPages(selectedSubjectId);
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
        loadSubjectStudioPages(selectedSubjectId),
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
                  onClick={() => {
                    setViewMode('reader');
                    void loadReaderNotebook(selectedSubjectId);
                  }}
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
                  <span>Manage Notebook</span>
                </button>
              </div>

              {viewMode === 'studio' ? (
                <button
                  type="button"
                  onClick={() => setPdfStudioOpen(true)}
                  className="h-9 inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Compile PDF</span>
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
          <div className="space-y-4">
            {(notebookTree?.reservedPages ?? []).length > 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                  Reserved / Page Not Uploaded ({notebookTree!.reservedPages.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {notebookTree!.reservedPages.map((r) => (
                    <div
                      key={r.id}
                      className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-950"
                    >
                      <span className="font-mono font-semibold">Pg #{r.notebook_page_number}</span>
                      {r.label ? <span className="text-amber-800">· {r.label}</span> : null}
                      <button
                        type="button"
                        onClick={() => onUploadForTask(selectedSubjectId, '', getTodayIstDate())}
                        className="ml-1 px-2 py-0.5 rounded bg-amber-700 text-white text-[10px] font-semibold hover:bg-amber-800"
                      >
                        Upload
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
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
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left Expandable Hierarchy Sidebar: Class -> Subject -> Chapter -> Notebook Pages */}
            <aside className="lg:col-span-3 rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 truncate">
                  {subjects.find((s) => s.id === selectedSubjectId)?.name || 'Subject'} Notebook
                </span>
                <span className="text-[11px] font-medium text-zinc-400 tabular-nums shrink-0">
                  {readerPages.length} {readerPages.length === 1 ? 'page' : 'pages'}
                </span>
              </div>
              <div className="divide-y divide-zinc-100 max-h-[72vh] overflow-y-auto text-xs">
                {subjects.filter((subj) => subj.id === selectedSubjectId).map((subj) => {
                  const isActiveSubj = subj.id === selectedSubjectId;
                  const isSubjExpanded = isActiveSubj || Boolean(expandedSubjects[subj.id]);
                  const chaptersForSubj = isActiveSubj
                    ? (notebookTree?.chapters?.length
                        ? notebookTree.chapters.map((ch) => ({
                            id: ch.id,
                            title: ch.title,
                            pages: readerPages.filter(
                              (rp) =>
                                rp.task.chapter_id === ch.id ||
                                (rp.task.chapter || rp.task.title).trim().toLowerCase() === ch.normalized_title
                            ),
                          }))
                        : chapterIndex.map((ci) => ({
                            id: ci.task.id,
                            title: ci.task.chapter || ci.task.title,
                            pages: readerPages.slice(ci.startIndex, ci.startIndex + ci.pageCount),
                          })))
                    : [];
                  const reservationsForSubj = isActiveSubj ? (notebookTree?.reservedPages ?? []) : [];

                  return (
                    <div key={subj.id} className="bg-white">
                      <button
                        type="button"
                        onClick={() => {
                          if (!isActiveSubj) {
                            setSelectedSubjectId(subj.id);
                            setExpandedSubjects((prev) => ({ ...prev, [subj.id]: true }));
                          } else {
                            setExpandedSubjects((prev) => ({ ...prev, [subj.id]: !isSubjExpanded }));
                          }
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors ${
                          isActiveSubj ? 'bg-zinc-900 text-white font-semibold' : 'hover:bg-zinc-50 text-zinc-800 font-medium'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {isSubjExpanded ? (
                            <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-85" />
                          ) : (
                            <Folder className="w-3.5 h-3.5 shrink-0 opacity-70" />
                          )}
                          <span className="truncate">{subj.name}</span>
                        </span>
                        {isSubjExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-70" />
                        )}
                      </button>

                      {isActiveSubj && isSubjExpanded ? (
                        <div className="bg-zinc-50/70 border-t border-zinc-100 py-1">
                          {chaptersForSubj.length === 0 ? (
                            <p className="px-6 py-2 text-[11px] text-zinc-400">No chapters yet</p>
                          ) : (
                            chaptersForSubj.map((ch) => {
                              const isChOpen = expandedChapters[ch.id] ?? true;
                              return (
                                <div key={ch.id} className="border-b border-zinc-100/70 last:border-b-0">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedChapters((prev) => ({ ...prev, [ch.id]: !isChOpen }))
                                    }
                                    className="w-full flex items-center justify-between gap-2 pl-6 pr-3 py-2 text-left text-zinc-800 hover:bg-zinc-100/80"
                                  >
                                    <span className="flex items-center gap-1.5 min-w-0 font-medium">
                                      {isChOpen ? (
                                        <ChevronDown className="w-3 h-3 shrink-0 text-zinc-400" />
                                      ) : (
                                        <ChevronRight className="w-3 h-3 shrink-0 text-zinc-400" />
                                      )}
                                      <span className="truncate">{ch.title}</span>
                                    </span>
                                    <span className="text-[10px] font-mono text-zinc-400 shrink-0 tabular-nums">
                                      {ch.pages.length}
                                    </span>
                                  </button>
                                  {isChOpen && ch.pages.length > 0 ? (
                                    <div className="pb-1 space-y-0.5">
                                      {ch.pages.map((rp) => {
                                        const rpIdx = rp.globalPage - 1;
                                        const activePg = currentPageIndex === rpIdx;
                                        const treePg = notebookTree?.pages.find(
                                          (tp) => tp.selection_id === rp.page.selection_id
                                        );
                                        const pgNum = treePg?.notebook_page_number ?? rp.globalPage;
                                        return (
                                          <button
                                            key={`${rp.task.id}-${rp.page.selection_id || rp.globalPage}`}
                                            type="button"
                                            onClick={() => {
                                              setCurrentPageIndex(rpIdx);
                                              setReaderLayout('flip');
                                            }}
                                            className={`w-full flex items-center justify-between gap-2 pl-10 pr-3 py-1.5 text-left text-[11px] transition-colors ${
                                              activePg
                                                ? 'bg-[#603132] text-white font-semibold'
                                                : 'text-zinc-600 hover:bg-zinc-100'
                                            }`}
                                          >
                                            <span className="flex items-center gap-1.5 min-w-0 truncate">
                                              <FileText className="w-3 h-3 shrink-0 opacity-70" />
                                              <span className="truncate">
                                                Page {pgNum}{treePg?.note ? ` · ${treePg.note}` : ''}
                                              </span>
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })
                          )}

                          {reservationsForSubj.length > 0 ? (
                            <div className="px-4 py-2 border-t border-amber-200/70 bg-amber-50/70 space-y-1.5">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
                                Page Not Uploaded ({reservationsForSubj.length})
                              </p>
                              {reservationsForSubj.map((r) => (
                                <div key={r.id} className="flex items-center justify-between gap-2 text-[11px] text-amber-950">
                                  <span className="truncate font-mono">
                                    Pg #{r.notebook_page_number}{r.label ? ` · ${r.label}` : ''}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => onUploadForTask(selectedSubjectId, '', getTodayIstDate())}
                                    className="px-2 py-0.5 rounded bg-amber-700 text-white text-[10px] font-semibold hover:bg-amber-800 shrink-0"
                                  >
                                    Upload
                                  </button>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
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
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownloadSinglePage(
                            activeReaderItem.page.signed_url,
                            activeReaderItem.globalPage,
                            activeReaderItem.task.title
                          )
                        }
                        className="h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[#603132] border border-[#D7B56D] bg-[#FBF6EA] hover:bg-[#F3E8CE] rounded-lg"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Page {activeReaderItem.globalPage}</span>
                      </button>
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
                  </div>

                  <div className="p-4 sm:p-8 bg-zinc-100/80 flex items-center justify-center min-h-[480px] overflow-auto">
                    {activeReaderItem.page.signed_url ? (
                      <button
                        type="button"
                        onClick={() => setFullScreen(true)}
                        className="w-full flex items-center justify-center cursor-zoom-in transition-transform"
                        style={{ transform: `scale(${zoomScale})` }}
                      >
                        <div className="w-full max-w-[680px] h-[62vh] sm:h-[72vh] mx-auto rounded-lg border border-zinc-200 bg-white shadow-lg overflow-hidden flex items-center justify-center p-2">
                          <img
                            src={activeReaderItem.page.signed_url}
                            alt={`${activeReaderItem.task.title} — Page ${activeReaderItem.globalPage}`}
                            referrerPolicy="no-referrer"
                            style={{ transform: `rotate(${activeReaderItem.page.rotation}deg)` }}
                            className={`${
                              normalizeRotation(activeReaderItem.page.rotation) % 180 !== 0
                                ? 'max-w-[72%] max-h-[72%]'
                                : 'w-full h-full'
                            } object-contain`}
                          />
                        </div>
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
                  <section className="rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
                    <div className="p-4 sm:p-6 bg-zinc-100/70 space-y-5">
                      {readerPages.map((rp) => {
                        const pg = rp.page;
                        const gPage = rp.globalPage;
                        return (
                          <div key={`${rp.task.id}-${pg.selection_id || pg.slot_number}-${gPage}`} className="rounded-xl bg-white p-3.5 shadow-sm space-y-2.5">
                            <div className="flex items-center justify-between text-[11px] text-zinc-500">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-bold text-zinc-800 tabular-nums">Page {gPage}</span>
                                <span className="truncate text-zinc-400">
                                  · {rp.task.title} ({formatAcademicDate(rp.task.academic_date)})
                                </span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span>{pg.contributor_name}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleDownloadSinglePage(pg.signed_url, gPage, rp.task.title)
                                  }
                                  aria-label={`Download Page ${gPage}`}
                                  title={`Download Page ${gPage}`}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#E8E0D5] bg-[#FAF8F5] text-[#603132] font-semibold hover:bg-[#F3E8CE]"
                                >
                                  <Download className="w-3 h-3" />
                                  <span className="hidden sm:inline">Download</span>
                                </button>
                              </div>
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
                                <div className="w-full max-w-[680px] h-[62vh] sm:h-[72vh] mx-auto rounded-lg border border-zinc-200 bg-white overflow-hidden flex items-center justify-center p-2">
                                  <img
                                    src={pg.signed_url}
                                    alt={`${rp.task.title} — Page ${gPage}`}
                                    referrerPolicy="no-referrer"
                                    style={{ transform: `rotate(${pg.rotation}deg)` }}
                                    className={`${
                                      normalizeRotation(pg.rotation) % 180 !== 0
                                        ? 'max-w-[72%] max-h-[72%]'
                                        : 'w-full h-full'
                                    } object-contain rounded`}
                                  />
                                </div>
                              </button>
                            ) : (
                              <div className="py-10 text-center text-xs text-zinc-400">Image unavailable</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        /* =================================================================== */
        /* STUDIO MODE (Owner — Unified Subject Pages + Live Preview)          */
        /* =================================================================== */
        <div className="space-y-4">
          {/* Compact Chapters Strip (Create Empty Chapter, Reorder, Rename, Filter) */}
          <div className="rounded-2xl border border-zinc-200/80 bg-white px-3.5 py-2.5 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mr-1">
              Chapters:
            </span>
            <button
              type="button"
              onClick={() => setChapterFilterId('')}
              className={`h-7 px-2.5 rounded-lg text-xs font-medium transition-colors ${
                chapterFilterId === ''
                  ? 'bg-zinc-900 text-white'
                  : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
              }`}
            >
              All ({subjectPages.length})
            </button>
            {tasks.map((ch, cIdx) => {
              const activeCh = chapterFilterId === ch.id;
              return (
                <div
                  key={ch.id}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs ${
                    activeCh
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-800'
                  }`}
                >
                  <button
                    type="button"
                    disabled={cIdx === 0}
                    onClick={() => void handleMoveChapterOrder(cIdx, -1)}
                    aria-label={`Move ${ch.title} left`}
                    className="opacity-65 hover:opacity-100 disabled:opacity-25 px-0.5"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setChapterFilterId(activeCh ? '' : ch.id);
                      setTargetChapterId(ch.id);
                    }}
                    className="font-medium truncate max-w-[140px]"
                  >
                    {ch.title}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const nextTitle = window.prompt('Rename chapter:', ch.title);
                      if (!nextTitle || nextTitle.trim().length < 2 || nextTitle.trim() === ch.title) return;
                      const trimmed = nextTitle.trim();
                      try {
                        await api.updateTask(ch.id, { title: trimmed, chapter: trimmed });
                        const linkedCh =
                          (ch.chapter_id && (notebookTree?.chapters ?? []).find((c) => c.id === ch.chapter_id)) ||
                          (notebookTree?.chapters ?? []).find(
                            (c) => c.normalized_title === (ch.chapter || ch.title).trim().toLowerCase()
                          );
                        if (linkedCh) {
                          await api.updateChapter(linkedCh.id, { title: trimmed }).catch(() => undefined);
                        }
                        setTasks((prev) => prev.map((x) => (x.id === ch.id ? { ...x, title: trimmed, chapter: trimmed } : x)));
                        setSubjectPages((prev) =>
                          prev.map((p) => (p.task.id === ch.id ? { ...p, task: { ...p.task, title: trimmed, chapter: trimmed } } : p))
                        );
                        await loadReaderNotebook(selectedSubjectId);
                        onToast('success', 'Chapter renamed.');
                      } catch (err) {
                        onToast('error', err instanceof Error ? err.message : 'Rename failed');
                      }
                    }}
                    aria-label={`Rename ${ch.title}`}
                    className="opacity-65 hover:opacity-100 px-0.5"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteChapter({ id: ch.id, title: ch.title })}
                    aria-label={`Delete chapter ${ch.title}`}
                    title="Delete chapter"
                    className="opacity-65 hover:opacity-100 hover:text-red-500 px-0.5"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={cIdx === tasks.length - 1}
                    onClick={() => void handleMoveChapterOrder(cIdx, 1)}
                    aria-label={`Move ${ch.title} right`}
                    className="opacity-65 hover:opacity-100 disabled:opacity-25 px-0.5"
                  >
                    ›
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              disabled={savingSlotOrder}
              onClick={() => void handleCreateEmptyChapter()}
              className="h-7 px-2.5 rounded-lg border border-dashed border-zinc-400 bg-white hover:bg-zinc-50 text-xs font-semibold text-zinc-800 inline-flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              <span>Add Chapter</span>
            </button>
          </div>

          {/* Separate Reserved / Missing Page Numbers Manager */}
          <div className="rounded-2xl border border-zinc-200/80 bg-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mr-1">
                Reserved Pages:
              </span>
              {(notebookTree?.reservedPages ?? []).length === 0 ? (
                <span className="text-[11px] text-zinc-400">
                  No reserved missing numbers (next continuous page: #{notebookTree?.nextPageNumber ?? 1})
                </span>
              ) : (
                (notebookTree?.reservedPages ?? []).map((r) => (
                  <span
                    key={r.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-950"
                  >
                    <span className="font-mono font-semibold">Pg #{r.notebook_page_number}</span>
                    {r.label ? <span className="text-amber-800">({r.label})</span> : null}
                    <button
                      type="button"
                      onClick={() => onUploadForTask(selectedSubjectId, '', getTodayIstDate())}
                      className="text-[10px] font-semibold underline text-[#603132]"
                    >
                      Upload for Missing Pages
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCancelReservation(r)}
                      aria-label={`Cancel reservation for Page ${r.notebook_page_number}`}
                      className="text-amber-700 hover:text-red-700"
                    >
                      ×
                    </button>
                  </span>
                ))
              )}
            </div>
            <form onSubmit={handleReservePageSubmit} className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={9999}
                value={reservePageInput}
                onChange={(e) => setReservePageInput(e.target.value)}
                placeholder="Pg #"
                aria-label="Reserve page number"
                className="w-16 h-7 px-2 text-xs font-mono border border-zinc-200 rounded-md bg-zinc-50"
              />
              <input
                type="text"
                maxLength={80}
                value={reserveLabelInput}
                onChange={(e) => setReserveLabelInput(e.target.value)}
                placeholder="Optional note (e.g. Map page)"
                className="w-36 sm:w-44 h-7 px-2 text-xs border border-zinc-200 rounded-md bg-zinc-50"
              />
              <button
                type="submit"
                disabled={reservingPage || !reservePageInput}
                className="h-7 px-2.5 text-[11px] font-semibold bg-zinc-900 text-white rounded-md hover:bg-zinc-800 disabled:opacity-45"
              >
                {reservingPage ? 'Saving…' : 'Reserve Pg #'}
              </button>
            </form>
          </div>

          {/* Inline Quick Uploader (adds pages directly to subject) */}
          {quickUploadMode !== 'closed' ? (
            <form
              onSubmit={async (e) => {
                await handleQuickUploadSubmit(e);
                await loadSubjectStudioPages(selectedSubjectId);
              }}
              className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3 shadow-sm"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-700">
                  Add Pages to {selectedSubject?.name || 'Subject'}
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
                    placeholder="Topic / Work label *"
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
                  void handleQuickFilesSelected(e.dataTransfer.files);
                }}
                className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50 p-4 text-center space-y-2"
              >
                <input
                  ref={quickFileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    void handleQuickFilesSelected(picked);
                  }}
                />
                <p className="text-xs text-zinc-600">
                  Drag &amp; drop notebook photos here, or{' '}
                  <button
                    type="button"
                    onClick={() => quickFileInputRef.current?.click()}
                    className="font-semibold text-zinc-900 underline"
                  >
                    browse files
                  </button>
                </p>
                {quickImages.length > 0 ? (
                  <div className="flex flex-wrap gap-2 pt-2 justify-center">
                    {quickImages.map((img, i) => (
                      <div key={img.id} className="relative w-16 h-20 rounded-lg overflow-hidden border border-zinc-200 bg-white">
                        <img
                          src={img.previewUrl}
                          alt={`Queue ${i + 1}`}
                          style={{ transform: `rotate(${img.rotation}deg)` }}
                          className="w-full h-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => setQuickImages((prev) => prev.filter((x) => x.id !== img.id))}
                          className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white text-[10px] flex items-center justify-center"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {tasks.length > 0 ? (
                    <select
                      aria-label="Target Chapter"
                      value={targetChapterId || tasks[0]?.id || ''}
                      onChange={(e) => setTargetChapterId(e.target.value)}
                      className="h-8 px-2 text-xs border border-zinc-300 rounded-lg bg-white text-zinc-800 max-w-[180px]"
                    >
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          Under: {t.title}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <div className="inline-flex items-center rounded-lg border border-zinc-300 bg-zinc-50 overflow-hidden">
                    <select
                      aria-label="Blank page count"
                      value={blankPageCount}
                      onChange={(e) => setBlankPageCount(Number(e.target.value))}
                      className="h-8 px-1.5 text-xs bg-transparent border-r border-zinc-300 text-zinc-800"
                    >
                      <option value={1}>1</option>
                      <option value={2}>2</option>
                      <option value={3}>3</option>
                      <option value={5}>5</option>
                    </select>
                    <button
                      type="button"
                      disabled={savingSlotOrder || (!tasks[0] && !taskDetail)}
                      onClick={() => void handleAddBlankPageToSubject()}
                      className="h-8 px-2.5 text-xs font-medium hover:bg-zinc-100 text-zinc-800 inline-flex items-center gap-1 disabled:opacity-45"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Blank</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openBatchFillPicker()}
                    className="h-8 px-3 text-xs font-medium border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-800 rounded-lg inline-flex items-center gap-1"
                  >
                    <FolderSearch className="w-3.5 h-3.5" />
                    <span>Add from Submitted</span>
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  {quickUploading ? (
                    <span className="text-xs text-zinc-500 tabular-nums">Uploading {quickProgress}%</span>
                  ) : null}
                  <button
                    type="submit"
                    disabled={quickUploading || quickImages.length === 0}
                    className="h-8 px-4 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg disabled:opacity-50"
                  >
                    {quickUploading ? 'Uploading…' : `Upload ${quickImages.length || ''} Pages`}
                  </button>
                </div>
              </div>
            </form>
          ) : null}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Unified Subject Pages (Drag & Drop Reorder, NO Chapters Sidebar) */}
            <div className="lg:col-span-5 rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
              <div className="p-3.5 border-b border-zinc-100 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {subjectPages.length > 0 ? (
                      <input
                        type="checkbox"
                        aria-label="Select all pages"
                        checked={
                          subjectPages.length > 0 &&
                          selectedDeleteIds.length === subjectPages.length
                        }
                        onChange={(e) => {
                          setSelectedDeleteIds(
                            e.target.checked ? subjectPages.map((p) => p.slot.id) : []
                          );
                        }}
                        className="rounded border-zinc-300 text-zinc-900"
                      />
                    ) : (
                      <GripVertical className="w-4 h-4 text-zinc-400" />
                    )}
                    <span className="text-xs font-bold text-zinc-900">
                      All Pages ({subjectPages.length})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedDeleteIds.length > 0 ? (
                      <button
                        type="button"
                        disabled={bulkDeleting}
                        onClick={() => void handleBulkDeleteSelectedPages()}
                        className="h-7 px-2.5 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>{bulkDeleting ? 'Deleting…' : `Delete (${selectedDeleteIds.length})`}</span>
                      </button>
                    ) : null}
                    {subjectPages.length > 0 ? (
                      <button
                        type="button"
                        disabled={clearingSubject}
                        onClick={() => setConfirmClearSubject(true)}
                        className="h-7 px-2 text-[11px] font-medium border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 rounded-lg inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>{chapterFilterId ? 'Clear Chapter' : 'Clear Subject'}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void openBatchFillPicker()}
                      className="h-7 px-2.5 text-[11px] font-semibold border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-900 rounded-lg inline-flex items-center gap-1"
                    >
                      <FolderSearch className="w-3 h-3" />
                      <span>Student Uploads</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickUploadMode(quickUploadMode === 'closed' ? 'new' : 'closed');
                        setQuickImages([]);
                      }}
                      className="h-7 px-2.5 text-[11px] font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg inline-flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Pages</span>
                    </button>
                    <button
                      type="button"
                      disabled={savingSlotOrder || subjectPages.length === 0}
                      onClick={handleSubjectAutoRenumber}
                      className="h-7 px-2 text-[11px] font-medium border border-zinc-200 rounded-lg bg-zinc-50 text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                    >
                      Auto 1..N
                    </button>
                    <button
                      type="button"
                      disabled={savingSlotOrder || subjectPages.length < 2}
                      onClick={() => void handleSortSubjectPagesByNumber()}
                      className="h-7 px-2 text-[11px] font-medium border border-zinc-200 rounded-lg bg-white text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                    >
                      Sort by Pg #
                    </button>
                    {subjectPages.some((p) => !p.slot.selected_page) ? (
                      <button
                        type="button"
                        onClick={() => void openBatchFillPicker()}
                        className="h-7 px-2 text-[11px] font-semibold border border-amber-300 rounded-lg bg-amber-50 text-amber-900 hover:bg-amber-100"
                      >
                        Upload for Missing Pages ({subjectPages.filter((p) => !p.slot.selected_page).length})
                      </button>
                    ) : null}
                  </div>
                </div>

                {subjectPagesDirty ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5">
                    <span className="text-[11px] font-medium text-amber-800">Unsaved page order</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void loadSubjectStudioPages(selectedSubjectId)}
                        className="px-2 py-0.5 text-[11px] text-zinc-600 hover:text-zinc-900"
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        disabled={savingSlotOrder}
                        onClick={saveSubjectPageOrder}
                        className="h-6 inline-flex items-center gap-1 px-2.5 text-[11px] font-semibold bg-zinc-900 text-white rounded hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <Save className="w-3 h-3" />
                        <span>{savingSlotOrder ? 'Saving…' : 'Save Order'}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {subjectAnomalies.duplicates.length > 0 || subjectAnomalies.missing.length > 0 ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 flex flex-wrap items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-700" />
                    {subjectAnomalies.duplicates.length > 0 ? (
                      <span>
                        Duplicate Pg #:{' '}
                        <strong>{subjectAnomalies.duplicates.map((d) => d.pageNumber).join(', ')}</strong>
                      </span>
                    ) : null}
                    {subjectAnomalies.missing.length > 0 ? (
                      <span>
                        Missing Pg #:{' '}
                        <strong>{subjectAnomalies.missing.join(', ')}</strong>
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {loadingSubjectPages ? (
                <div className="p-4 space-y-2">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-16 rounded-xl bg-zinc-100 animate-pulse" />
                  ))}
                </div>
              ) : subjectPages.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs font-medium text-zinc-600">No notebook pages in this subject yet</p>
                  <button
                    type="button"
                    onClick={() => setQuickUploadMode('new')}
                    className="h-8 inline-flex items-center gap-1 px-3 text-xs font-semibold text-white bg-zinc-900 rounded-lg"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload First Pages</span>
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-zinc-100 max-h-[72vh] overflow-y-auto">
                  {subjectPages
                    .filter((p) => !chapterFilterId || p.task.id === chapterFilterId)
                    .map(({ task, slot }, idx) => {
                    const selPage = slot.selected_page;
                    const isActive = activeSubjectPage?.slot.id === slot.id;
                    const isDragging = draggedSlotId === slot.id;
                    const isOver = dragOverSlotId === slot.id && draggedSlotId !== slot.id;
                    const rot = slot.rotation_override || selPage?.rotation || 0;
                    return (
                      <div
                        key={slot.id}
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
                          handleSubjectPageDrop(slot.id);
                        }}
                        onDragEnd={() => {
                          setDraggedSlotId(null);
                          setDragOverSlotId(null);
                        }}
                        onClick={() => setActiveStudioSlotId(slot.id)}
                        className={`p-2.5 flex items-center gap-2.5 cursor-pointer select-none transition-colors ${
                          isActive
                            ? 'bg-zinc-900 text-white'
                            : isOver
                              ? 'bg-amber-50 border-y border-amber-400'
                              : 'hover:bg-zinc-50 text-zinc-800'
                        } ${isDragging ? 'opacity-40' : ''}`}
                      >
                        <input
                          type="checkbox"
                          aria-label={`Select Page ${idx + 1} for bulk action`}
                          checked={selectedDeleteIds.includes(slot.id)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedDeleteIds((prev) =>
                              checked ? [...new Set([...prev, slot.id])] : prev.filter((id) => id !== slot.id)
                            );
                          }}
                          className="rounded border-zinc-300 text-zinc-900 shrink-0"
                        />
                        <GripVertical className={`w-4 h-4 shrink-0 cursor-grab ${isActive ? 'text-zinc-400' : 'text-zinc-300'}`} />
                        <div className="w-11 h-14 rounded-md border border-zinc-200 bg-white overflow-hidden shrink-0 flex items-center justify-center">
                          {selPage?.signed_url ? (
                            <img
                              src={selPage.signed_url}
                              alt={`Page ${idx + 1}`}
                              referrerPolicy="no-referrer"
                              style={{ transform: `rotate(${rot}deg)` }}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="text-[9px] text-zinc-400 font-medium">Empty</span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold tabular-nums">Page {idx + 1}</span>
                            <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${isActive ? 'bg-white/15 text-zinc-200' : 'bg-zinc-100 text-zinc-600'}`}>
                              {slot.notebook_page_number ? `Pg #${slot.notebook_page_number}` : 'Unnumbered'}
                            </span>
                            {!slot.include_in_compilation ? (
                              <span className="text-[10px] text-amber-400">Excluded</span>
                            ) : null}
                          </div>
                          <p className={`text-[11px] truncate mt-0.5 ${isActive ? 'text-zinc-300' : 'text-zinc-500'}`}>
                            {slot.note ? `${slot.note} · ` : ''}
                            {task.title} · {formatAcademicDate(task.academic_date)}
                          </p>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            disabled={idx === 0 || savingSlotOrder}
                            onClick={() => moveSubjectPageToIndex(idx, idx - 1)}
                            aria-label={`Move Page ${idx + 1} up`}
                            className={`h-6 w-6 inline-flex items-center justify-center rounded ${isActive ? 'hover:bg-white/15 text-white' : 'hover:bg-zinc-200 text-zinc-500'} disabled:opacity-25`}
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === subjectPages.length - 1 || savingSlotOrder}
                            onClick={() => moveSubjectPageToIndex(idx, idx + 1)}
                            aria-label={`Move Page ${idx + 1} down`}
                            className={`h-6 w-6 inline-flex items-center justify-center rounded ${isActive ? 'hover:bg-white/15 text-white' : 'hover:bg-zinc-200 text-zinc-500'} disabled:opacity-25`}
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right: Live Page Preview & Controls */}
            <div className="lg:col-span-7 rounded-2xl border border-zinc-200/80 bg-white overflow-hidden">
              {!activeSubjectPage ? (
                <div className="p-12 text-center text-xs text-zinc-500">
                  Select a page on the left to preview, reorder, or edit its notebook page number.
                </div>
              ) : (() => {
                const { task, slot } = activeSubjectPage;
                const selPage = slot.selected_page;
                const effectiveRot = slot.rotation_override || selPage?.rotation || 0;
                const isBusy = busySlot === slot.id || savingSlotOrder;
                return (
                  <div>
                    <div className="px-4 py-3 bg-zinc-50/70 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-zinc-900 tabular-nums">
                          Live Preview · Page {activeSubjectPageIndex + 1} of {subjectPages.length}
                        </span>
                        <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600">
                          <span>Pg #</span>
                          <input
                            type="number"
                            min={1}
                            max={9999}
                            aria-label={`Notebook page number for Page ${activeSubjectPageIndex + 1}`}
                            value={slot.notebook_page_number ?? ''}
                            onChange={(e) => {
                              const v = e.target.value;
                              const parsed = v === '' ? null : Math.trunc(Number(v));
                              setSubjectPages((prev) =>
                                prev.map((p) =>
                                  p.slot.id === slot.id
                                    ? { ...p, slot: { ...p.slot, notebook_page_number: parsed } }
                                    : p
                                )
                              );
                            }}
                            onBlur={(e) => void handleUpdateNotebookPageNumber(slot, e.target.value)}
                            className="w-14 h-6 px-1.5 text-xs font-mono border border-zinc-200 rounded bg-white text-zinc-900 tabular-nums"
                          />
                        </label>
                        <SlotStatusIndicator status={slot.slot_status} />
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          disabled={activeSubjectPageIndex <= 0}
                          onClick={() => setActiveStudioSlotId(subjectPages[activeSubjectPageIndex - 1].slot.id)}
                          className="h-7 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-700 hover:bg-zinc-50 disabled:opacity-35"
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          disabled={activeSubjectPageIndex >= subjectPages.length - 1}
                          onClick={() => setActiveStudioSlotId(subjectPages[activeSubjectPageIndex + 1].slot.id)}
                          className="h-7 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-700 hover:bg-zinc-50 disabled:opacity-35"
                        >
                          Next
                        </button>
                        {selPage ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRotateSlot(slot, 90)}
                            className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-700 hover:bg-zinc-50"
                          >
                            <RotateCw className="w-3 h-3" />
                            <span>Rotate</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleExcludeSlot(slot)}
                          className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-700 hover:bg-zinc-50"
                        >
                          {slot.include_in_compilation ? (
                            <>
                              <EyeOff className="w-3 h-3" />
                              <span>Hide from Notebook</span>
                            </>
                          ) : (
                            <>
                              <Eye className="w-3 h-3" />
                              <span>Show in Notebook</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleMarkMissing(slot)}
                          className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-amber-200 bg-amber-50 rounded-md text-amber-800 hover:bg-amber-100"
                        >
                          <AlertTriangle className="w-3 h-3" />
                          <span>Page Not Uploaded</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openImportPicker(slot, false)}
                          className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium border border-zinc-200 bg-white rounded-md text-zinc-800 hover:bg-zinc-50"
                        >
                          <FolderSearch className="w-3 h-3" />
                          <span>Replace Photo</span>
                        </button>
                      </div>
                    </div>

                    <div className="p-4 bg-zinc-50/40 flex flex-col items-center justify-center min-h-[54vh]">
                      {selPage?.signed_url ? (
                        <div className="w-full max-w-[640px] h-[56vh] sm:h-[64vh] rounded-xl border border-zinc-200 bg-white shadow-sm overflow-hidden flex items-center justify-center p-2">
                          <img
                            src={selPage.signed_url}
                            alt={`Live preview Page ${activeSubjectPageIndex + 1}`}
                            referrerPolicy="no-referrer"
                            style={{ transform: `rotate(${effectiveRot}deg)` }}
                            className={`${
                              normalizeRotation(effectiveRot) % 180 !== 0
                                ? 'max-w-[72%] max-h-[72%]'
                                : 'w-full h-full'
                            } object-contain`}
                          />
                        </div>
                      ) : (
                        <div className="py-16 text-center space-y-2">
                          <p className="text-xs text-zinc-500">No page image selected for this slot.</p>
                          <button
                            type="button"
                            onClick={() => openImportPicker(slot, false)}
                            className="h-8 px-3 text-xs font-semibold text-white bg-zinc-900 rounded-lg"
                          >
                            Pick Uploaded Photo
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="px-4 py-2.5 border-t border-zinc-100 bg-white flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-zinc-700">
                          {slot.note ? `${slot.note} · ` : ''}
                          {task.title} ({formatAcademicDate(task.academic_date)})
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRenameSlotNote(slot)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 bg-zinc-50 hover:bg-zinc-100 text-zinc-700 font-medium"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Rename Page</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const nextTitle = window.prompt('Rename chapter / folder title:', task.title);
                            if (!nextTitle || nextTitle.trim().length < 2 || nextTitle.trim() === task.title) return;
                            const trimmed = nextTitle.trim();
                            try {
                              await api.updateTask(task.id, { title: trimmed, chapter: trimmed });
                              const linkedCh =
                                (task.chapter_id && (notebookTree?.chapters ?? []).find((c) => c.id === task.chapter_id)) ||
                                (notebookTree?.chapters ?? []).find(
                                  (c) => c.normalized_title === (task.chapter || task.title).trim().toLowerCase()
                                );
                              if (linkedCh) {
                                await api.updateChapter(linkedCh.id, { title: trimmed }).catch(() => undefined);
                              }
                              setTasks((prev) => prev.map((x) => (x.id === task.id ? { ...x, title: trimmed, chapter: trimmed } : x)));
                              setSubjectPages((prev) =>
                                prev.map((p) =>
                                  p.task.id === task.id
                                    ? { ...p, task: { ...p.task, title: trimmed, chapter: trimmed } }
                                    : p
                                )
                              );
                              onToast('success', 'Chapter renamed.');
                              await loadReaderNotebook(selectedSubjectId);
                            } catch (err) {
                              onToast('error', err instanceof Error ? err.message : 'Rename failed');
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 bg-zinc-50 hover:bg-zinc-100 text-zinc-700 font-medium"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Rename Chapter</span>
                        </button>
                        {tasks.length > 1 ? (
                          <select
                            aria-label="Move page to chapter"
                            value={task.id}
                            disabled={isBusy}
                            onChange={(e) => void handleMoveSlotToChapter(slot, e.target.value)}
                            className="h-6 px-1.5 rounded border border-zinc-200 bg-white text-zinc-700 text-[11px]"
                          >
                            {tasks.map((t) => (
                              <option key={t.id} value={t.id}>
                                Chapter: {t.title}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                      {selPage ? (
                        <span>
                          {selPage.contributor_name || 'Student'}
                          {selPage.contributor_roll ? ` (Roll ${selPage.contributor_roll})` : ''}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })()}
            </div>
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

      {batchFillOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Fill Empty Notebook Pages"
              className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
            >
              <div className="bg-white rounded-2xl border border-zinc-200 max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-2xl">
                <div className="px-5 py-3.5 border-b border-zinc-100 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-zinc-900">
                      Import Student Uploaded Pages
                    </h3>
                    <p className="text-xs text-zinc-500">
                      Pick a target chapter and click any uploaded student photos in order (no separate approval needed).
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {tasks.length > 0 ? (
                      <select
                        aria-label="Target Chapter for Import"
                        value={targetChapterId || chapterFilterId || tasks[0]?.id || ''}
                        onChange={(e) => setTargetChapterId(e.target.value)}
                        className="h-8 px-2.5 text-xs border border-zinc-300 rounded-lg bg-zinc-50 text-zinc-900 max-w-[190px]"
                      >
                        {tasks.map((t) => (
                          <option key={t.id} value={t.id}>
                            Into: {t.title}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <button
                      type="button"
                      disabled={batchFilling || batchSelectedPages.length === 0}
                      onClick={() => void handleApplyBatchFill()}
                      className="h-8 px-3.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg disabled:opacity-45"
                    >
                      {batchFilling
                        ? 'Assigning…'
                        : `Assign ${batchSelectedPages.length} Selected`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setBatchFillOpen(false)}
                      aria-label="Close Student Uploads modal"
                      className="text-zinc-400 hover:text-zinc-700"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                </div>
                <div className="p-4 overflow-y-auto grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {importSubmissions
                    .flatMap((sub) => sub.pages.map((page) => ({ sub, page })))
                    .map(({ sub, page }) => {
                      const selIdx = batchSelectedPages.findIndex((x) => x.id === page.id);
                      const isPicked = selIdx !== -1;
                      return (
                        <button
                          key={page.id}
                          type="button"
                          onClick={() => {
                            setBatchSelectedPages((prev) =>
                              isPicked ? prev.filter((x) => x.id !== page.id) : [...prev, page]
                            );
                          }}
                          className={`relative rounded-xl border p-2 text-left transition-all ${
                            isPicked
                              ? 'border-zinc-900 ring-2 ring-zinc-900/20 bg-zinc-50'
                              : 'border-zinc-200 hover:border-zinc-400'
                          }`}
                        >
                          {isPicked ? (
                            <span className="absolute top-2 right-2 z-10 w-6 h-6 rounded-full bg-zinc-900 text-white text-xs font-bold flex items-center justify-center">
                              {selIdx + 1}
                            </span>
                          ) : null}
                          <div className="aspect-[3/4] rounded-lg bg-zinc-50 overflow-hidden flex items-center justify-center">
                            <img
                              src={page.signed_url}
                              alt={sub.task_title || 'Upload'}
                              referrerPolicy="no-referrer"
                              className="max-h-full max-w-full object-contain"
                            />
                          </div>
                          <div className="mt-1.5 text-[11px] font-medium text-zinc-700 truncate">
                            {sub.task_title || 'Upload'} · Pg {page.page_number}
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      <ConfirmDialog
        open={confirmClearSubject}
        title={
          chapterFilterId
            ? `Clear pages in "${
                (notebookTree?.chapters ?? []).find((c) => c.id === chapterFilterId)?.title ||
                tasks.find((t) => t.id === chapterFilterId)?.title ||
                'this chapter'
              }"?`
            : `Clear pages in ${selectedSubject?.name || 'this subject'} notebook?`
        }
        message={
          chapterFilterId
            ? 'Removes only the arranged notebook pages inside this chapter. Student uploads in the Submissions Inbox, other chapters, and all other subjects remain untouched.'
            : 'Removes only the arranged notebook pages inside this subject. Student uploads in the Submissions Inbox and all other subjects remain untouched.'
        }
        confirmLabel={chapterFilterId ? 'Clear Chapter Pages' : 'Clear Subject Pages'}
        destructive={true}
        busy={clearingSubject}
        onConfirm={handleClearFullSubject}
        onCancel={() => setConfirmClearSubject(false)}
      />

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

      <ConfirmDialog
        open={Boolean(confirmDeleteChapter)}
        title={`Delete chapter "${confirmDeleteChapter?.title || ''}"?`}
        message="Removes this chapter cleanly. Existing uploaded pages remain preserved inside the subject notebook."
        confirmLabel="Delete Chapter"
        destructive={true}
        busy={deletingChapter}
        onConfirm={async () => {
          if (!confirmDeleteChapter) return;
          setDeletingChapter(true);
          try {
            await api.deleteChapter(confirmDeleteChapter.id, 'Removed by admin in Studio');
            if (chapterFilterId === confirmDeleteChapter.id) setChapterFilterId('');
            if (targetChapterId === confirmDeleteChapter.id) setTargetChapterId('');
            setConfirmDeleteChapter(null);
            await Promise.all([
              loadTasksList(),
              loadSubjectStudioPages(selectedSubjectId),
              loadReaderNotebook(selectedSubjectId),
            ]);
            onToast('success', 'Chapter deleted cleanly.');
          } catch (err) {
            onToast('error', err instanceof Error ? err.message : 'Failed to delete chapter');
          } finally {
            setDeletingChapter(false);
          }
        }}
        onCancel={() => setConfirmDeleteChapter(null)}
      />
    </div>
  );
}
