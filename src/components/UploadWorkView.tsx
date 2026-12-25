import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Crop,
  Eye,
  FileText,
  GitMerge,
  ImagePlus,
  RotateCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ChapterRecord,
  ReservedPageRecord,
  SimilarTaskSuggestion,
  SubjectRecord,
  SubmissionRecord,
  TaskRecord,
} from '../types/classwork';
import userDashboardUpload from '../assets/images/user_dashboard_upload.webp';
import { api } from '../services/api';
import { formatAcademicDate, getTodayIstDate } from '../utils/academicDate';
import {
  prepareNotebookImage,
  type PreparedNotebookImage,
} from '../utils/imageCompressor';
import {
  formatBytes,
  MANDATORY_UPLOAD_CHECKBOX_LABEL,
  MANDATORY_UPLOAD_WARNING,
} from '../utils/notebookRules';
import { ImageCropModal } from './ui/ImageCropModal';
import { ImageLightbox } from './ui/CommonUI';

const DRAFT_STORAGE_KEY = 'classwork_upload_form_draft_v1';
const IDB_NAME = 'classwork_upload_cache';
const IDB_STORE = 'queued_pages';

type UploadQueueItem = PreparedNotebookImage & {
  notebookPageNumber?: number | null;
  pageLabel?: string;
  isPdf?: boolean;
};

function openQueueDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveQueuedImagesToIdb(items: UploadQueueItem[]): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openQueueDb();
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const serialized = items.map((item) => ({
      id: item.id,
      file: item.file,
      originalName: item.originalName,
      originalSize: item.originalSize,
      compressedSize: item.compressedSize,
      width: item.width,
      height: item.height,
      rotation: item.rotation,
      notebookPageNumber: item.notebookPageNumber ?? null,
      pageLabel: item.pageLabel ?? '',
      isPdf: Boolean(item.isPdf),
    }));
    tx.objectStore(IDB_STORE).put(serialized, 'current');
  } catch {
    // Ignore IndexedDB unavailability (e.g. private browsing)
  }
}

async function loadQueuedImagesFromIdb(): Promise<UploadQueueItem[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const db = await openQueueDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get('current');
      req.onsuccess = () => {
        const raw = Array.isArray(req.result) ? req.result : [];
        const restored: UploadQueueItem[] = raw
          .filter((x) => x && x.file instanceof Blob)
          .map((x) => {
            const fileObj = x.file instanceof File ? x.file : new File([x.file], x.originalName || 'page.jpg', { type: x.file.type || 'image/jpeg' });
            return {
              id: String(x.id || crypto.randomUUID()),
              file: fileObj,
              previewUrl: URL.createObjectURL(fileObj),
              originalName: String(x.originalName || fileObj.name),
              originalSize: Number(x.originalSize || fileObj.size),
              compressedSize: Number(x.compressedSize || fileObj.size),
              width: Number(x.width || 1200),
              height: Number(x.height || 1600),
              rotation: (x.rotation ?? 0) as 0 | 90 | 180 | 270,
              notebookPageNumber: x.notebookPageNumber ?? null,
              pageLabel: x.pageLabel ? String(x.pageLabel) : '',
              isPdf: Boolean(x.isPdf),
            };
          });
        resolve(restored);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export function UploadWorkView({
  subjects,
  initialSubjectId,
  initialTaskId,
  initialDate,
  onToast,
  onUploadComplete,
}: {
  subjects: SubjectRecord[];
  initialSubjectId?: string;
  initialTaskId?: string;
  initialDate?: string;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
  onUploadComplete: (taskId: string, academicDate: string) => void;
}) {
  const savedDraft = (() => {
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : null;
    } catch {
      return null;
    }
  })();

  // Do not silently default to the first subject (English). Requiring an
  // explicit choice prevents work from being filed under the wrong subject.
  const [subjectId, setSubjectId] = useState(initialSubjectId || savedDraft?.subjectId || '');
  const [taskMode, setTaskMode] = useState<'new' | 'existing'>(
    initialTaskId ? 'existing' : (savedDraft?.taskMode === 'existing' ? 'existing' : 'new')
  );
  const [existingTasks, setExistingTasks] = useState<TaskRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState(initialTaskId || savedDraft?.selectedTaskId || '');
  const [chapters, setChapters] = useState<ChapterRecord[]>([]);
  const [selectedChapterId, setSelectedChapterId] = useState<string>('');

  const [academicDate, setAcademicDate] = useState(initialDate || savedDraft?.academicDate || getTodayIstDate());
  const [isUndatedWork, setIsUndatedWork] = useState(savedDraft?.isUndatedWork === '1');
  const [title, setTitle] = useState(savedDraft?.title || '');
  const [chapter, setChapter] = useState(savedDraft?.chapter || '');
  const [exercise, setExercise] = useState(savedDraft?.exercise || '');
  const [pageNumbers, setPageNumbers] = useState(savedDraft?.pageNumbers || '');
  const [questionNumbers, setQuestionNumbers] = useState(savedDraft?.questionNumbers || '');
  const [instructions, setInstructions] = useState(savedDraft?.instructions || '');
  const [notes, setNotes] = useState(savedDraft?.notes || '');

  // Smart duplicate-task suggestions (gentle helper — never auto-merges)
  const [similarSuggestions, setSimilarSuggestions] = useState<SimilarTaskSuggestion[]>([]);
  const [reservedPages, setReservedPages] = useState<
    Array<{
      notebook_page_number: number;
      task_id: string;
      task_title: string;
      academic_date: string;
      selection_id: string;
      contributor_name: string;
    }>
  >([]);
  const [openReservations, setOpenReservations] = useState<ReservedPageRecord[]>([]);
  const [nextPageNumber, setNextPageNumber] = useState<number>(1);
  const [archivedNumbers, setArchivedNumbers] = useState<number[]>([]);

  const [images, setImages] = useState<UploadQueueItem[]>([]);
  const [queueHydrated, setQueueHydrated] = useState(false);
  const [processingImages, setProcessingImages] = useState(false);
  const [confirmationChecked, setConfirmationChecked] = useState(savedDraft?.confirmationChecked === '1');

  // Server-persisted drafts / changes_requested submissions for this student
  const [myEditableSubmissions, setMyEditableSubmissions] = useState<SubmissionRecord[]>([]);
  const [activeSubmissionId, setActiveSubmissionId] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [previewImg, setPreviewImg] = useState<UploadQueueItem | null>(null);
  const [croppingImg, setCroppingImg] = useState<UploadQueueItem | null>(null);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetPageId, setReplaceTargetPageId] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  // Persist form fields across page refreshes & mobile camera switches
  useEffect(() => {
    try {
      localStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({
          subjectId,
          taskMode,
          selectedTaskId,
          academicDate,
          isUndatedWork: isUndatedWork ? '1' : '0',
          confirmationChecked: confirmationChecked ? '1' : '0',
          title,
          chapter,
          exercise,
          pageNumbers,
          questionNumbers,
          instructions,
          notes,
        })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [subjectId, taskMode, selectedTaskId, academicDate, isUndatedWork, confirmationChecked, title, chapter, exercise, pageNumbers, questionNumbers, instructions, notes]);

  // Restore queued photos from IndexedDB after mobile tab reload
  useEffect(() => {
    let active = true;
    loadQueuedImagesFromIdb().then((restored) => {
      if (!active) return;
      if (restored.length > 0) {
        setImages((prev) => (prev.length === 0 ? restored : prev));
      }
      setQueueHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Persist queued photos to IndexedDB whenever queue changes
  useEffect(() => {
    if (!queueHydrated) return;
    void saveQueuedImagesToIdb(images);
  }, [images, queueHydrated]);

  // Load user's existing draft or changes_requested submissions
  useEffect(() => {
    let active = true;
    api
      .listSubmissions({ mine: '1' })
      .then((res) => {
        if (!active) return;
        const editable = res.submissions.filter(
          (s) => s.status === 'draft' || s.status === 'changes_requested'
        );
        setMyEditableSubmissions(editable);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Load chapters & reserved notebook page numbers for the selected subject
  useEffect(() => {
    if (!subjectId) {
      setReservedPages([]);
      setOpenReservations([]);
      setChapters([]);
      setSelectedChapterId('');
      setNextPageNumber(1);
      setArchivedNumbers([]);
      return;
    }
    let active = true;
    Promise.all([
      api.getSubjectReservedPages(subjectId),
      api.listChapters(subjectId).catch(() => ({ chapters: [] as ChapterRecord[] })),
    ])
      .then(([res, chRes]) => {
        if (!active) return;
        setReservedPages(res.reservedPages ?? []);
        setOpenReservations(res.openReservations ?? []);
        const maxTaken = (res.reservedPages ?? []).reduce((m, r) => Math.max(m, r.notebook_page_number), 0);
        setNextPageNumber(res.nextPageNumber ?? maxTaken + 1);
        setArchivedNumbers(res.archivedNumbers ?? []);
        setChapters(chRes.chapters ?? []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [subjectId]);

  useEffect(() => {
    if (initialSubjectId) setSubjectId(initialSubjectId);
  }, [initialSubjectId]);

  useEffect(() => {
    if (initialTaskId) {
      setTaskMode('existing');
      setSelectedTaskId(initialTaskId);
    }
  }, [initialTaskId]);

  // Load existing tasks for selected subject so students can attach alternative versions cleanly
  useEffect(() => {
    if (!subjectId) return;
    let active = true;
    api
      .listTasks({ subjectId })
      .then((res) => {
        if (!active) return;
        setExistingTasks(res.tasks);
        if (initialTaskId && res.tasks.some((t) => t.id === initialTaskId)) {
          const found = res.tasks.find((t) => t.id === initialTaskId);
          if (found) setAcademicDate(found.academic_date);
        }
      })
      .catch(() => {
        if (active) setExistingTasks([]);
      });
    return () => {
      active = false;
    };
  }, [subjectId, initialTaskId]);

  // Debounced smart check for similar existing tasks when typing a new task
  useEffect(() => {
    if (taskMode !== 'new' || !subjectId || title.trim().length < 3) {
      setSimilarSuggestions([]);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api
        .findSimilarTasks({
          subjectId,
          academicDate,
          title: title.trim(),
          chapter: chapter.trim() || undefined,
          exercise: exercise.trim() || undefined,
        })
        .then((res) => {
          if (active) setSimilarSuggestions(res.suggestions);
        })
        .catch(() => {
          if (active) setSimilarSuggestions([]);
        });
    }, 320);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [taskMode, subjectId, academicDate, title, chapter, exercise]);

  const activeExistingTask = existingTasks.find((t) => t.id === selectedTaskId) || null;

  async function handleFileSelect(fileList: FileList | File[] | null) {
    const rawFiles = fileList ? Array.from(fileList) : [];
    if (rawFiles.length === 0) return;
    setFormError(null);
    setProcessingImages(true);
    const added: UploadQueueItem[] = [];
    const errors: string[] = [];

    try {
      const remainingSlots = Math.max(0, 60 - images.length);
      const filesToProcess = rawFiles.slice(0, remainingSlots);
      if (rawFiles.length > remainingSlots) {
        errors.push('Maximum 60 notebook pages allowed per submission.');
      }

      // Process 1 image at a time so mobile WebView decoders never drop photos with "source image could not be decoded"
      const COMPRESS_BATCH = 1;
      for (let i = 0; i < filesToProcess.length; i += COMPRESS_BATCH) {
        const chunk = filesToProcess.slice(i, i + COMPRESS_BATCH);
        const results = await Promise.allSettled(
          chunk.map(async (file): Promise<UploadQueueItem> => {
            if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
              if (file.size <= 0 || file.size > 15 * 1024 * 1024) {
                throw new Error(`PDF "${file.name}" must be between 1 B and 15 MB.`);
              }
              const pdfFile =
                file.type === 'application/pdf'
                  ? file
                  : new File([file], file.name, { type: 'application/pdf' });
              return {
                id: crypto.randomUUID(),
                file: pdfFile,
                previewUrl: URL.createObjectURL(pdfFile),
                originalName: pdfFile.name,
                originalSize: pdfFile.size,
                compressedSize: pdfFile.size,
                width: 1240,
                height: 1754,
                rotation: 0,
                isPdf: true,
                notebookPageNumber: null,
              };
            }
            const prepared = await prepareNotebookImage(file);
            return { ...prepared, notebookPageNumber: null };
          })
        );
        results.forEach((res, idx) => {
          if (res.status === 'fulfilled') added.push(res.value);
          else errors.push(res.reason instanceof Error ? res.reason.message : `Failed to process ${chunk[idx]?.name || 'file'}`);
        });
      }

      if (added.length > 0) {
        setImages((prev) => [...prev, ...added]);
      }
      if (errors.length > 0) {
        setFormError(errors.join(' '));
      }
    } finally {
      setProcessingImages(false);
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      if (galleryInputRef.current) galleryInputRef.current.value = '';
    }
  }

  function rotateImage(id: string) {
    setImages((prev) =>
      prev.map((img) =>
        img.id === id
          ? { ...img, rotation: ((img.rotation + 90) % 360) as 0 | 90 | 180 | 270 }
          : img
      )
    );
  }

  function moveImage(index: number, delta: -1 | 1) {
    setImages((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, item);
      return copy;
    });
  }

  function removeImage(id: string) {
    setImages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  }

  function updateNotebookPageNumber(id: string, value: string) {
    const parsed = value.trim() === '' ? null : Math.max(1, Math.min(9999, Math.trunc(Number(value))));
    setImages((prev) =>
      prev.map((img) =>
        img.id === id
          ? { ...img, notebookPageNumber: parsed && Number.isFinite(parsed) ? parsed : null }
          : img
      )
    );
  }

  function updatePageLabel(id: string, value: string) {
    setImages((prev) =>
      prev.map((img) => (img.id === id ? { ...img, pageLabel: value.slice(0, 80) } : img))
    );
  }

  function getOccupiedPageSet(): Set<number> {
    const taken = new Set<number>();
    reservedPages.forEach((r) => taken.add(r.notebook_page_number));
    archivedNumbers.forEach((n) => taken.add(n));
    return taken;
  }

  function findNextFreePage(from: number, extraUsed?: Set<number>): number {
    const taken = getOccupiedPageSet();
    let candidate = Math.max(1, from);
    while (taken.has(candidate) || extraUsed?.has(candidate)) {
      candidate += 1;
    }
    return candidate;
  }

  function autoFillPageNumbersFromFirst() {
    if (images.length === 0) return;
    const taken = getOccupiedPageSet();
    const startAt =
      images[0]?.notebookPageNumber && images[0].notebookPageNumber >= 1
        ? images[0].notebookPageNumber
        : nextPageNumber;
    const used = new Set<number>();
    let skipped = 0;
    let cursor = startAt;
    const nextAssigned: number[] = [];

    for (let i = 0; i < images.length; i++) {
      while (taken.has(cursor) || used.has(cursor)) {
        if (taken.has(cursor)) skipped += 1;
        cursor += 1;
      }
      nextAssigned.push(cursor);
      used.add(cursor);
      cursor += 1;
    }

    setImages((prev) => prev.map((img, idx) => ({ ...img, notebookPageNumber: nextAssigned[idx] ?? null })));
    const summaryRange =
      nextAssigned.length > 0
        ? `Page Nos. ${nextAssigned[0]}–${nextAssigned[nextAssigned.length - 1]}`
        : '';
    onToast(
      'success',
      skipped > 0
        ? `Auto-filled free ${summaryRange} (skipped ${skipped} reserved/archived page${skipped === 1 ? '' : 's'}).`
        : `Auto-filled free ${summaryRange}.`
    );
  }

  async function submitWithMode(targetStatus: 'draft' | 'submitted') {
    if (submitLockRef.current || submitting || savingDraft) return;
    setFormError(null);

    if (!subjectId) {
      setFormError('Please select a Class 5E subject.');
      return;
    }
    if (taskMode === 'existing' && !selectedTaskId) {
      setFormError('Select an existing task or switch to "Create New Task".');
      return;
    }
    if (taskMode === 'new' && title.trim().length < 2) {
      setFormError('Please enter a clear task title.');
      return;
    }
    if (images.length === 0 && !activeSubmissionId) {
      setFormError('Attach at least one clear notebook photograph or PDF.');
      return;
    }
    if (targetStatus === 'submitted' && !confirmationChecked) {
      setFormError('You must check the confirmation box before submitting.');
      return;
    }

    submitLockRef.current = true;
    if (targetStatus === 'draft') setSavingDraft(true);
    else setSubmitting(true);
    setUploadProgress(5);

    try {
      const effectiveDate =
        taskMode === 'existing' && activeExistingTask
          ? activeExistingTask.academic_date
          : isUndatedWork
            ? getTodayIstDate()
            : academicDate;

      // If resuming an existing server draft / changes_requested submission:
      if (activeSubmissionId) {
        if (images.length > 0) {
          const basePos = activeEditableSubmission?.pages.length ?? 0;
          const directAppend = await api.fastUploadSubmission(
            {
              submissionId: activeSubmissionId,
              taskId: activeEditableSubmission?.task_id || selectedTaskId,
              subjectId,
              academicDate: effectiveDate,
              status: targetStatus,
              files: images.map((img, idx) => ({
                file: img.file,
                width: img.width,
                height: img.height,
                rotation: img.rotation,
                displayPosition: basePos + idx + 1,
                notebookPageNumber: img.notebookPageNumber ?? null,
              })),
            },
            (pct) => setUploadProgress(pct)
          );
          if (!directAppend.supported) {
            const appendFd = new FormData();
            const appendMeta = images.map((img, idx) => ({
              width: img.width,
              height: img.height,
              rotation: img.rotation,
              displayPosition: basePos + idx + 1,
              notebookPageNumber: img.notebookPageNumber ?? null,
            }));
            appendFd.append('pageMeta', JSON.stringify(appendMeta));
            for (const img of images) appendFd.append('files', img.file, img.file.name);
            await api.appendSubmissionPages(activeSubmissionId, appendFd, (pct) => setUploadProgress(pct));
          }
        }

        if (targetStatus === 'submitted') {
          const res = await api.updateSubmissionLifecycle(activeSubmissionId, { status: 'submitted' });
          images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
          setImages([]);
          setConfirmationChecked(false);
          setActiveSubmissionId(null);
          setMyEditableSubmissions((prev) => prev.filter((s) => s.id !== res.submission.id));
          try { localStorage.removeItem(DRAFT_STORAGE_KEY); } catch {}
        void saveQueuedImagesToIdb([]);
          onToast('success', 'Submission finalized and sent for review.');
          onUploadComplete(res.submission.task_id, res.submission.academic_date);
        } else {
          const refreshed = await api.listSubmissions({ mine: '1' });
          setMyEditableSubmissions(refreshed.submissions.filter((s) => s.status === 'draft' || s.status === 'changes_requested'));
          images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
          setImages([]);
          onToast('success', 'Draft saved to server.');
        }
        return;
      }

      const pageLabelsSummary = images
        .map((img, idx) => (img.pageLabel?.trim() ? `P${idx + 1}: ${img.pageLabel.trim()}` : ''))
        .filter(Boolean)
        .join(' | ');
      const combinedNotes = [notes.trim(), pageLabelsSummary].filter(Boolean).join(' — ');
      const chosenChapterObj = chapters.find((c) => c.id === selectedChapterId) ?? null;
      const effectiveChapter = chosenChapterObj?.title || chapter.trim() || (isUndatedWork ? 'Index / Drawing' : '');

      // Fast Direct-to-Storage upload path (bypasses Vercel body limits & double-hop)
      const directResult = await api.fastUploadSubmission(
        {
          taskId: taskMode === 'existing' ? selectedTaskId : undefined,
          subjectId,
          chapterId: selectedChapterId || null,
          academicDate: effectiveDate,
          title: taskMode === 'new' ? title.trim() : undefined,
          chapter: taskMode === 'new' && effectiveChapter ? effectiveChapter : undefined,
          exercise: taskMode === 'new' && exercise.trim() ? exercise.trim() : undefined,
          pageNumbers: taskMode === 'new' && pageNumbers.trim() ? pageNumbers.trim() : undefined,
          questionNumbers: taskMode === 'new' && questionNumbers.trim() ? questionNumbers.trim() : undefined,
          instructions: taskMode === 'new' && instructions.trim() ? instructions.trim() : undefined,
          notes: combinedNotes ? combinedNotes.slice(0, 500) : null,
          status: targetStatus,
          files: images.map((img, idx) => ({
            file: img.file,
            width: img.width,
            height: img.height,
            rotation: img.rotation,
            displayPosition: idx + 1,
            notebookPageNumber: img.notebookPageNumber ?? null,
          })),
        },
        (pct) => setUploadProgress(pct)
      );

      let result: { submission: SubmissionRecord; taskId: string };
      if (directResult.supported) {
        result = { submission: directResult.submission, taskId: directResult.taskId };
      } else {
        const BATCH_SIZE = 3;
        const firstBatch = images.slice(0, BATCH_SIZE);
        const hasMoreBatches = images.length > BATCH_SIZE;

        const fd = new FormData();
        fd.append('subjectId', subjectId);
        fd.append('academicDate', effectiveDate);
        fd.append('confirmationChecked', 'true');
        fd.append('status', hasMoreBatches ? 'draft' : targetStatus);
        if (combinedNotes) fd.append('notes', combinedNotes.slice(0, 500));

        if (taskMode === 'existing') {
          fd.append('taskId', selectedTaskId);
        } else {
          fd.append('title', title.trim());
          if (effectiveChapter) fd.append('chapter', effectiveChapter);
          if (exercise.trim()) fd.append('exercise', exercise.trim());
          if (pageNumbers.trim()) fd.append('pageNumbers', pageNumbers.trim());
          if (questionNumbers.trim()) fd.append('questionNumbers', questionNumbers.trim());
          if (instructions.trim()) fd.append('instructions', instructions.trim());
        }

        const firstMeta = firstBatch.map((img, idx) => ({
          width: img.width,
          height: img.height,
          rotation: img.rotation,
          displayPosition: idx + 1,
          notebookPageNumber: img.notebookPageNumber ?? null,
        }));
        fd.append('pageMeta', JSON.stringify(firstMeta));

        for (const img of firstBatch) {
          fd.append('files', img.file, img.file.name);
        }

        const totalBatches = Math.ceil(images.length / BATCH_SIZE);
        result = await api.uploadSubmissionWithProgress(fd, (pct) => {
          setUploadProgress(Math.round(pct / totalBatches));
        });

        if (hasMoreBatches) {
          for (let batchIdx = 1; batchIdx < totalBatches; batchIdx += 1) {
            const start = batchIdx * BATCH_SIZE;
            const chunk = images.slice(start, start + BATCH_SIZE);
            const chunkFd = new FormData();
            chunkFd.append(
              'pageMeta',
              JSON.stringify(
                chunk.map((img, offset) => ({
                  width: img.width,
                  height: img.height,
                  rotation: img.rotation,
                  displayPosition: start + offset + 1,
                  notebookPageNumber: img.notebookPageNumber ?? null,
                }))
              )
            );
            for (const img of chunk) {
              chunkFd.append('files', img.file, img.file.name);
            }
            const appRes = await api.appendSubmissionPages(result.submission.id, chunkFd, (pct) => {
              const basePct = Math.round((batchIdx / totalBatches) * 100);
              const spanPct = Math.round((pct / totalBatches));
              setUploadProgress(Math.min(98, basePct + spanPct));
            });
            result = { submission: appRes.submission, taskId: result.taskId };
          }
          if (targetStatus === 'submitted') {
            const fin = await api.updateSubmissionLifecycle(result.submission.id, { status: 'submitted' });
            result = { submission: fin.submission, taskId: result.taskId };
          }
        }
      }

      const uploadedCount = images.length;
      images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      setImages([]);

      if (targetStatus === 'draft') {
        setActiveSubmissionId(result.submission.id);
        setMyEditableSubmissions((prev) => [result.submission, ...prev.filter((s) => s.id !== result.submission.id)]);
        onToast('success', `Saved draft with ${uploadedCount} ${uploadedCount === 1 ? 'page' : 'pages'}. You can resume anytime.`);
      } else {
        setConfirmationChecked(false);
        setNotes('');
        try { localStorage.removeItem(DRAFT_STORAGE_KEY); } catch {}
        void saveQueuedImagesToIdb([]);
        onToast(
          'success',
          `Uploaded ${uploadedCount} notebook ${uploadedCount === 1 ? 'page' : 'pages'} successfully.`
        );
        onUploadComplete(result.taskId, effectiveDate);
      }
    } catch (err) {
      // Preserve ALL form data and attached images after recoverable errors!
      const msg = err instanceof Error ? err.message : 'Upload failed. Your form inputs were kept.';
      setFormError(msg);
      onToast('error', msg);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
      setSavingDraft(false);
      setUploadProgress(0);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submitWithMode('submitted');
  }

  const activeEditableSubmission = myEditableSubmissions.find((s) => s.id === activeSubmissionId) || null;

  async function handleReplaceExistingPage(fileList: FileList | null) {
    if (!fileList || !fileList[0] || !activeSubmissionId || !replaceTargetPageId) return;
    try {
      const file = fileList[0];
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const fd = new FormData();
      if (isPdf) {
        fd.append('pageMeta', JSON.stringify([{ width: 1240, height: 1754, rotation: 0 }]));
        fd.append('file', file, file.name);
      } else {
        const prepared = await prepareNotebookImage(file);
        fd.append('pageMeta', JSON.stringify([{ width: prepared.width, height: prepared.height, rotation: prepared.rotation }]));
        fd.append('file', prepared.file, prepared.file.name);
        URL.revokeObjectURL(prepared.previewUrl);
      }
      const res = await api.replaceSubmissionPage(activeSubmissionId, replaceTargetPageId, fd);
      setMyEditableSubmissions((prev) => prev.map((s) => (s.id === res.submission.id ? res.submission : s)));
      onToast('success', 'Page replaced successfully.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to replace page');
    } finally {
      setReplaceTargetPageId(null);
      if (replaceInputRef.current) replaceInputRef.current.value = '';
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Header banner with sunlit student notebook desk illustration */}
      <div className="rounded-2xl border border-[#E8E0D5] bg-white overflow-hidden grid grid-cols-1 md:grid-cols-12">
        <div className="md:col-span-8 p-5 sm:p-6 flex flex-col justify-center">
          <p className="text-xs font-semibold text-[#B45309]">
            संग्रह · Class 5E Fast Notebook Capture
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#603132]">
            Upload Schoolwork
          </h1>
          <p className="mt-1.5 text-sm text-[#6B5E58] leading-relaxed">
            Photograph clear notebook pages in order. Your student identity and upload timestamp are recorded automatically in Indian Standard Time (IST).
          </p>
        </div>
        <div className="hidden md:block md:col-span-4 border-l border-[#E8E0D5]">
          <img
            src={userDashboardUpload}
            alt="Kendriya Vidyalaya New Cantt campus grounds and assembly stage"
            className="w-full h-full aspect-[16/9] object-cover"
          />
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {myEditableSubmissions.length > 0 ? (
          <section className="rounded-xl border border-[#D7B56D] bg-[#FBF6EA] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-[#603132]">
                  Saved Drafts &amp; Revision Requests ({myEditableSubmissions.length})
                </p>
                <p className="text-xs text-[#6B5E58]">
                  Resume an in-progress draft or update a submission where changes were requested.
                </p>
              </div>
              {activeSubmissionId ? (
                <button
                  type="button"
                  onClick={() => setActiveSubmissionId(null)}
                  className="rounded-lg border border-[#D7B56D] bg-white px-3 py-1.5 text-xs font-semibold text-[#603132] hover:bg-[#FAF8F5]"
                >
                  Start New Submission Instead
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {myEditableSubmissions.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => {
                    setActiveSubmissionId(sub.id);
                    if (sub.subject_id) setSubjectId(sub.subject_id);
                    setTaskMode('existing');
                    setSelectedTaskId(sub.task_id);
                    setAcademicDate(sub.academic_date);
                  }}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                    activeSubmissionId === sub.id
                      ? 'border-[#603132] bg-[#603132] text-white'
                      : 'border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#FAF8F5]'
                  }`}
                >
                  <div className="font-bold">
                    {sub.task_title || 'Submission'} · {sub.pages.length} {sub.pages.length === 1 ? 'page' : 'pages'}
                  </div>
                  <div className="opacity-85">
                    {sub.status === 'changes_requested' ? 'Changes Requested' : 'Draft'}
                    {sub.review_note ? ` — ${sub.review_note}` : ''}
                  </div>
                </button>
              ))}
            </div>
            {activeEditableSubmission ? (
              <div className="rounded-lg border border-[#E8E0D5] bg-white p-3 space-y-2">
                <input
                  ref={replaceInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf,.pdf"
                  className="sr-only"
                  onChange={(e) => {
                    void handleReplaceExistingPage(e.currentTarget.files);
                  }}
                />
                <div className="text-xs font-semibold text-[#603132]">
                  Existing Saved Pages ({activeEditableSubmission.pages.length}) — attach more pages below or replace any page:
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeEditableSubmission.pages.map((pg, idx) => (
                    <div key={pg.id} className="flex items-center gap-2 rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] px-2.5 py-1.5 text-xs">
                      <span className="font-bold text-[#603132]">
                        #{idx + 1}{pg.notebook_page_number ? ` (P.${pg.notebook_page_number})` : ''}
                      </span>
                      <span className="text-[#6B5E58] truncate max-w-[120px]">{pg.original_filename}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setReplaceTargetPageId(pg.id);
                          replaceInputRef.current?.click();
                        }}
                        className="rounded border border-[#D7B56D] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#603132] hover:bg-[#F5EFE6]"
                      >
                        Replace
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
        {formError ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {formError}
          </div>
        ) : null}

        {/* Step 1: Subject & Task Choice */}
        <section className="rounded-xl border border-[#E8E0D5] bg-white p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#603132]">1. Subject &amp; Task Details</h2>
              <p className="text-xs text-[#6B5E58]">
                Attach your photos to an existing task if a classmate already created it, or start a new task.
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-[#F5EFE6] rounded-lg self-start">
              <button
                type="button"
                onClick={() => {
                  setTaskMode('new');
                  setSelectedTaskId('');
                }}
                className={`min-h-[36px] px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  taskMode === 'new'
                    ? 'bg-white text-[#603132] shadow-xs'
                    : 'text-[#6B5E58] hover:text-[#603132]'
                }`}
              >
                Create New Task
              </button>
              <button
                type="button"
                onClick={() => setTaskMode('existing')}
                className={`min-h-[36px] px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  taskMode === 'existing'
                    ? 'bg-white text-[#603132] shadow-xs'
                    : 'text-[#6B5E58] hover:text-[#603132]'
                }`}
              >
                Add to Existing Task
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="upload-subject" className="block text-xs font-medium text-[#4A3E3A]">
                Subject
              </label>
              <select
                id="upload-subject"
                required
                value={subjectId}
                onChange={(e) => {
                  setSubjectId(e.target.value);
                  setSelectedTaskId('');
                }}
                className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
              >
                <option value="" disabled>Select a subject before uploading</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="upload-date" className="block text-xs font-medium text-[#4A3E3A]">
                  Academic Work Date (IST)
                </label>
                {taskMode === 'new' ? (
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#603132] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isUndatedWork}
                      onChange={(e) => setIsUndatedWork(e.target.checked)}
                      className="rounded border-[#D7B56D] text-[#603132]"
                    />
                    <span>No Date (Index / Drawing)</span>
                  </label>
                ) : null}
              </div>
              {isUndatedWork && taskMode === 'new' ? (
                <div className="mt-1.5 w-full min-h-[44px] rounded-lg border border-dashed border-[#D7B56D] bg-[#FBF6EA] px-3 py-2.5 text-xs text-[#603132] flex items-center">
                  Undated item (Index / Drawing / Cover — no date required)
                </div>
              ) : (
                <input
                  id="upload-date"
                  type="date"
                  required
                  disabled={taskMode === 'existing' && Boolean(activeExistingTask)}
                  value={
                    taskMode === 'existing' && activeExistingTask
                      ? activeExistingTask.academic_date
                      : academicDate
                  }
                  onChange={(e) => setAcademicDate(e.target.value)}
                  className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm text-[#2C1B1B] tabular-nums disabled:bg-[#FAF8F5] disabled:text-[#8C7B73] focus:border-[#603132] focus:outline-none"
                />
              )}
            </div>
          </div>

          {taskMode === 'existing' ? (
            <div>
              <label htmlFor="existing-task-select" className="block text-xs font-medium text-[#4A3E3A]">
                Select Existing Task in This Subject
              </label>
              {existingTasks.length === 0 ? (
                <p className="mt-2 text-xs text-[#6B5E58]">
                  No tasks have been created in this subject yet. Switch to &ldquo;Create New Task&rdquo; above.
                </p>
              ) : (
                <select
                  id="existing-task-select"
                  value={selectedTaskId}
                  onChange={(e) => {
                    setSelectedTaskId(e.target.value);
                    const found = existingTasks.find((t) => t.id === e.target.value);
                    if (found) setAcademicDate(found.academic_date);
                  }}
                  className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                >
                  <option value="">— Choose an existing task —</option>
                  {existingTasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {formatAcademicDate(t.academic_date)} · {t.title} ({t.submission_count} existing)
                    </option>
                  ))}
                </select>
              )}
              {activeExistingTask ? (
                <p className="mt-2 text-xs text-[#6B5E58]">
                  Adding an alternative submission to <strong className="text-[#603132]">{activeExistingTask.title}</strong>
                  {activeExistingTask.chapter ? ` · ${activeExistingTask.chapter}` : ''}
                  {activeExistingTask.exercise ? ` · ${activeExistingTask.exercise}` : ''}.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <label htmlFor="task-title" className="block text-xs font-medium text-[#4A3E3A]">
                  Task Title <span className="text-red-600">*</span>
                </label>
                <input
                  id="task-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Fractions Exercise 4.2 — Word Problems"
                  className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                />
              </div>

              {/* Smart Duplicate-Task Suggestion Helper (Non-destructive, never auto-merges) */}
              {similarSuggestions.length > 0 ? (
                <div className="rounded-xl border border-[#D7B56D] bg-[#FFFBEB] p-4 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <GitMerge className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#603132]">
                        Similar Class 5E task already exists — avoid duplicates?
                      </p>
                      <p className="text-xs text-[#6B5E58]">
                        If this is the same homework or classwork, attach your pages directly so classmates can compare both versions side by side.
                      </p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {similarSuggestions.map((s) => (
                      <div
                        key={s.task.id}
                        className="rounded-lg border border-[#E8E0D5] bg-white px-3 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#2C1B1B] truncate">
                            {s.task.title}
                          </p>
                          <p className="text-[11px] text-[#6B5E58]">
                            {formatAcademicDate(s.task.academic_date)} · {s.task.submission_count} uploads · {s.matchReasons.join(' · ')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setTaskMode('existing');
                            setSelectedTaskId(s.task.id);
                            setAcademicDate(s.task.academic_date);
                            setSimilarSuggestions([]);
                          }}
                          className="min-h-[34px] px-3 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg whitespace-nowrap shrink-0"
                        >
                          Attach to this task
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="task-chapter-select" className="block text-xs font-medium text-[#4A3E3A]">
                    Chapter (reuse or request new)
                  </label>
                  {chapters.length > 0 ? (
                    <select
                      id="task-chapter-select"
                      value={selectedChapterId}
                      onChange={(e) => {
                        const cid = e.target.value;
                        setSelectedChapterId(cid);
                        const ch = chapters.find((c) => c.id === cid);
                        if (ch) setChapter(ch.title);
                      }}
                      className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-2.5 py-2 text-xs text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                    >
                      <option value="">+ Request / type new chapter below</option>
                      {chapters.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} ({c.page_count ?? 0} pages)
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {!selectedChapterId ? (
                    <input
                      id="task-chapter"
                      type="text"
                      value={chapter}
                      onChange={(e) => setChapter(e.target.value)}
                      placeholder="e.g. Ch 4 Fractions"
                      className="mt-1.5 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                    />
                  ) : null}
                </div>
                <div>
                  <label htmlFor="task-exercise" className="block text-xs font-medium text-[#4A3E3A]">
                    Exercise (optional)
                  </label>
                  <input
                    id="task-exercise"
                    type="text"
                    value={exercise}
                    onChange={(e) => setExercise(e.target.value)}
                    placeholder="e.g. Ex 4.2"
                    className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="task-pages" className="block text-xs font-medium text-[#4A3E3A]">
                    Textbook Pages (optional)
                  </label>
                  <input
                    id="task-pages"
                    type="text"
                    value={pageNumbers}
                    onChange={(e) => setPageNumbers(e.target.value)}
                    placeholder="e.g. 54-56"
                    className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="task-questions" className="block text-xs font-medium text-[#4A3E3A]">
                    Questions (optional)
                  </label>
                  <input
                    id="task-questions"
                    type="text"
                    value={questionNumbers}
                    onChange={(e) => setQuestionNumbers(e.target.value)}
                    placeholder="e.g. Q1 to Q6"
                    className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="task-instructions" className="block text-xs font-medium text-[#4A3E3A]">
                  Teacher Instructions (optional)
                </label>
                <textarea
                  id="task-instructions"
                  rows={2}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="e.g. Draw diagrams neatly with pencil and submit notebook tomorrow."
                  className="mt-1.5 w-full rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="submission-notes" className="block text-xs font-medium text-[#4A3E3A]">
              Submission Note for Classmates (optional)
            </label>
            <input
              id="submission-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Includes Q4 diagram from blackboard"
              className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
            />
          </div>
        </section>

        {/* Step 2: Multi-Page Notebook Capture & Reordering */}
        <section className="rounded-xl border border-[#E8E0D5] bg-white p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#603132]">2. Notebook Page Photos</h2>
              <p className="text-xs text-[#6B5E58]">
                Select or photograph multiple pages (JPEG, PNG, WebP). Rotate sideways photos and verify page order before uploading.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={cameraInputRef}
                id="notebook-camera-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={(e) => {
                  const picked = Array.from(e.currentTarget.files || []);
                  e.currentTarget.value = '';
                  void handleFileSelect(picked);
                }}
                className="sr-only"
              />
              <input
                ref={galleryInputRef}
                id="notebook-gallery-input"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf,.pdf"
                multiple
                onChange={(e) => {
                  const picked = Array.from(e.currentTarget.files || []);
                  e.currentTarget.value = '';
                  void handleFileSelect(picked);
                }}
                className="sr-only"
              />
              <button
                type="button"
                disabled={processingImages}
                onClick={() => cameraInputRef.current?.click()}
                className="min-h-[44px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4A2526] disabled:opacity-50 whitespace-nowrap"
              >
                <Camera className="w-4 h-4" />
                <span>{processingImages ? 'Optimising photos...' : 'Take Photo'}</span>
              </button>
              <button
                type="button"
                disabled={processingImages}
                onClick={() => galleryInputRef.current?.click()}
                className="min-h-[44px] inline-flex items-center gap-2 rounded-lg border border-[#D7B56D] bg-[#FBF6EA] px-4 py-2 text-sm font-semibold text-[#603132] hover:bg-[#F5EFE6] disabled:opacity-50 whitespace-nowrap"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Choose from Gallery</span>
              </button>
            </div>
          </div>

          {images.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#D7B56D] bg-[#FAF8F5] px-6 py-10 text-center"
            >
              <div className="flex items-center gap-3 text-[#603132]">
                <Camera className="w-6 h-6" />
                <Upload className="w-6 h-6" />
              </div>
              <p className="mt-3 text-sm font-semibold text-[#603132]">
                Use Take Photo or Choose from Gallery above
              </p>
              <p className="mt-1 text-xs text-[#6B5E58]">
                Up to 60 pages · Automatic gentle compression keeps handwriting crisp
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {openReservations.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                  <span className="font-semibold">Reserved missing pages in this notebook:</span>
                  {openReservations.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        const first = images[0];
                        if (first) updateNotebookPageNumber(first.id, String(r.notebook_page_number));
                      }}
                      className="px-2 py-0.5 rounded-md bg-white border border-amber-300 font-mono text-[11px] font-semibold hover:bg-amber-100"
                    >
                      Pg #{r.notebook_page_number}{r.label ? ` (${r.label})` : ''}
                    </button>
                  ))}
                </div>
              ) : null}
              {images.length > 1 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E8E0D5] bg-[#FBF6EA] px-3.5 py-2.5">
                  <p className="text-xs text-[#603132]">
                    Set <strong>Page No.</strong> on Display #1 (next continuous: #{nextPageNumber}) and auto-number sequentially:
                  </p>
                  <button
                    type="button"
                    onClick={autoFillPageNumbersFromFirst}
                    className="h-8 px-3 rounded-lg bg-[#603132] text-white text-xs font-semibold hover:bg-[#4A2526] whitespace-nowrap"
                  >
                    {(() => {
                      const start = images[0]?.notebookPageNumber && images[0].notebookPageNumber >= 1 ? images[0].notebookPageNumber : nextPageNumber;
                      return `Auto-Fill Page Nos. (${start}–${start + images.length - 1})`;
                    })()}
                  </button>
                </div>
              ) : null}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {images.map((img, idx) => (
                <div
                  key={img.id}
                  className="rounded-xl border border-[#E8E0D5] bg-[#FAF8F5] p-3 flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#603132] tabular-nums">
                      Display #{idx + 1}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <label className="text-[11px] text-[#6B5E58]" htmlFor={`nb-pg-${img.id}`}>
                        Page No.
                      </label>
                      <input
                        id={`nb-pg-${img.id}`}
                        type="number"
                        min={1}
                        max={9999}
                        placeholder="—"
                        value={img.notebookPageNumber ?? ''}
                        onChange={(e) => updateNotebookPageNumber(img.id, e.target.value)}
                        className="w-14 rounded border border-[#E8E0D5] bg-white px-1.5 py-0.5 text-xs font-mono text-[#603132] tabular-nums"
                      />
                    </div>
                    <span className="text-[#6B5E58] font-mono tabular-nums">
                      {formatBytes(img.compressedSize)}
                    </span>
                  </div>

                  <div className="relative aspect-[3/4] rounded-lg bg-white border border-[#E8E0D5] overflow-hidden flex items-center justify-center">
                    {img.isPdf ? (
                      <div className="flex flex-col items-center justify-center gap-2 p-4 text-center text-[#603132]">
                        <FileText className="w-10 h-10" />
                        <span className="text-xs font-bold break-all line-clamp-2">{img.originalName}</span>
                        <span className="rounded-full bg-[#FBF6EA] border border-[#D7B56D] px-2 py-0.5 text-[10px] font-semibold">PDF Document</span>
                      </div>
                    ) : (
                      <img
                        src={img.previewUrl}
                        alt={`Notebook page ${idx + 1}`}
                        style={{ transform: `rotate(${img.rotation}deg)` }}
                        className="max-h-full max-w-full object-contain transition-transform duration-150"
                      />
                    )}
                  </div>

                  <input
                    type="text"
                    value={img.pageLabel ?? ''}
                    onChange={(e) => updatePageLabel(img.id, e.target.value)}
                    placeholder="Optional details (e.g. Index, Diagram, Q1-Q3)"
                    aria-label={`Optional details for Display ${idx + 1}`}
                    className="w-full rounded-lg border border-[#E8E0D5] bg-white px-2.5 py-1.5 text-xs text-[#2C1B1B] placeholder:text-[#8C7B73]"
                  />

                  {(() => {
                    const num = img.notebookPageNumber;
                    if (!num) return null;
                    const resMatch = openReservations.find((r) => r.notebook_page_number === num);
                    if (resMatch) {
                      return (
                        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-[11px] text-emerald-900 leading-snug">
                          Fulfills reserved missing page <strong>#{num}</strong>
                          {resMatch.label ? ` (${resMatch.label})` : ''}.
                        </div>
                      );
                    }
                    if (archivedNumbers.includes(num)) {
                      return (
                        <div className="rounded-lg border border-red-300 bg-red-50 px-2.5 py-2 text-[11px] text-red-900 leading-snug">
                          <strong>Page #{num}</strong> was previously archived and cannot be reused. Pick another page number (next free: #{nextPageNumber}).
                        </div>
                      );
                    }
                    const existing = reservedPages.find((r) => r.notebook_page_number === num);
                    if (!existing) return null;
                    const replaceTag = `[REPLACE #${existing.notebook_page_number}]`;
                    const isMarkedReplace = (img.pageLabel || '').includes(replaceTag);
                    const nextFree = findNextFreePage(num + 1);
                    return (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-950 leading-snug space-y-1.5">
                        <p>
                          <strong>Page #{existing.notebook_page_number} is reserved</strong> — already uploaded in{' '}
                          <strong>&ldquo;{existing.task_title}&rdquo;</strong>.
                        </p>
                        <p className="text-[10px] text-amber-800">
                          Stays pending for admin approval (never added to the live notebook or Studio automatically).
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              setImages((prev) =>
                                prev.map((it) => {
                                  if (it.id !== img.id) return it;
                                  const clean = (it.pageLabel || '').replace(replaceTag, '').trim();
                                  return {
                                    ...it,
                                    pageLabel: isMarkedReplace
                                      ? clean
                                      : `${replaceTag}${clean ? ` ${clean}` : ''}`,
                                  };
                                })
                              )
                            }
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-bold transition-colors ${
                              isMarkedReplace
                                ? 'bg-[#603132] text-white border-[#603132]'
                                : 'bg-white text-[#603132] border-amber-400 hover:bg-amber-100'
                            }`}
                          >
                            {isMarkedReplace ? '✓ Marked to Replace (pending admin)' : `Replace #${existing.notebook_page_number} with this`}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setImages((prev) =>
                                prev.map((it) =>
                                  it.id === img.id ? { ...it, notebookPageNumber: nextFree } : it
                                )
                              )
                            }
                            className="px-2 py-0.5 rounded-md border border-[#E8E0D5] bg-white text-[#1E1414] text-[10px] font-semibold hover:bg-[#FAF8F5]"
                          >
                            Use next free (#{nextFree})
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveImage(idx, -1)}
                        disabled={idx === 0}
                        aria-label={`Move page ${idx + 1} left`}
                        className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#F5EFE6] disabled:opacity-35"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveImage(idx, 1)}
                        disabled={idx === images.length - 1}
                        aria-label={`Move page ${idx + 1} right`}
                        className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#F5EFE6] disabled:opacity-35"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => rotateImage(img.id)}
                        aria-label={`Rotate page ${idx + 1}`}
                        className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#F5EFE6]"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      {!img.isPdf ? (
                        <button
                          type="button"
                          onClick={() => setCroppingImg(img)}
                          aria-label={`Crop page ${idx + 1}`}
                          title="Crop page"
                          className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#F5EFE6]"
                        >
                          <Crop className="w-3.5 h-3.5" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setPreviewImg(img)}
                        aria-label={`Preview page ${idx + 1} full screen`}
                        className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#F5EFE6]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeImage(img.id)}
                      aria-label={`Remove page ${idx + 1}`}
                      className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
              </div>
            </div>
          )}
        </section>

        {/* Step 3: Mandatory Upload Warning & Confirmation Checkbox (EXACT VERBATIM TEXT) */}
        <section className="rounded-xl border border-[#FF9939]/60 bg-[#FFF7ED] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[#C2410C] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-2">
              <p className="text-sm font-semibold text-[#7C2D12] leading-relaxed">
                {MANDATORY_UPLOAD_WARNING}
              </p>
              <p className="text-xs text-[#9A3412]/90">
                Note: संग्रह (Sangrah) organises student-contributed notebook pages and does not guarantee academic correctness.
              </p>
            </div>
          </div>

          <label className="flex items-start gap-3 pt-3 border-t border-[#FF9939]/35 cursor-pointer">
            <input
              id="mandatory-confirmation-checkbox"
              type="checkbox"
              checked={confirmationChecked}
              onChange={(e) => setConfirmationChecked(e.target.checked)}
              className="mt-0.5 h-5 w-5 rounded border-[#D7B56D] text-[#603132] focus:ring-[#603132] shrink-0"
            />
            <span className="text-sm font-semibold text-[#603132] leading-snug">
              {MANDATORY_UPLOAD_CHECKBOX_LABEL}
            </span>
          </label>
        </section>

        {submitting ? (
          <div className="rounded-xl border border-[#E8E0D5] bg-white p-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-[#603132]">
              <span>Uploading private notebook pages...</span>
              <span className="font-mono tabular-nums">{uploadProgress}%</span>
            </div>
            <div className="h-2 rounded-full bg-[#F5EFE6] overflow-hidden">
              <div
                className="h-full bg-[#128807] transition-all duration-150"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        ) : null}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2">
          <p className="text-xs text-[#6B5E58] tabular-nums">
            {images.length} {images.length === 1 ? 'page' : 'pages'} queued · Academic date{' '}
            {formatAcademicDate(
              taskMode === 'existing' && activeExistingTask
                ? activeExistingTask.academic_date
                : academicDate
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void submitWithMode('draft')}
              disabled={(images.length === 0 && !activeSubmissionId) || submitting || savingDraft || processingImages}
              className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-lg border border-[#D7B56D] bg-[#FBF6EA] px-4 py-2.5 text-sm font-semibold text-[#603132] hover:bg-[#F5EFE6] transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Save className="w-4 h-4" />
              <span>{savingDraft ? 'Saving Draft...' : 'Save Draft'}</span>
            </button>
            <button
              type="submit"
              disabled={!confirmationChecked || (images.length === 0 && !activeSubmissionId) || submitting || savingDraft || processingImages}
              className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#128807] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0E6E05] transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {submitting
                  ? 'Submitting Work...'
                  : activeSubmissionId
                    ? 'Submit Updated Work'
                    : 'Submit for Review'}
              </span>
            </button>
          </div>
        </div>
      </form>

      <ImageLightbox
        imageUrl={previewImg?.previewUrl ?? null}
        title={previewImg ? previewImg.originalName : ''}
        initialRotation={previewImg?.rotation ?? 0}
        onClose={() => setPreviewImg(null)}
      />

      <ImageCropModal
        open={Boolean(croppingImg)}
        imageSrc={croppingImg?.previewUrl ?? null}
        fileName={croppingImg?.originalName ?? 'page.jpg'}
        mode="rect"
        title={croppingImg ? `Crop Page: ${croppingImg.originalName}` : 'Crop Notebook Page'}
        onCancel={() => setCroppingImg(null)}
        onConfirm={(res) => {
          if (!croppingImg) return;
          const targetId = croppingImg.id;
          setImages((prev) =>
            prev.map((item) => {
              if (item.id !== targetId) return item;
              if (item.previewUrl && item.previewUrl !== res.previewUrl) {
                URL.revokeObjectURL(item.previewUrl);
              }
              return {
                ...item,
                file: res.file,
                previewUrl: res.previewUrl,
                compressedSize: res.file.size,
                width: res.width,
                height: res.height,
                rotation: 0,
              };
            })
          );
          setCroppingImg(null);
          onToast('success', 'Page cropped! Ready to upload.');
        }}
      />
    </div>
  );
}
