import type {
  AccountStatus,
  AdminScoreboardEntry,
  AuditLogRecord,
  AuthSessionResponse,
  ChapterRecord,
  ClassRecord,
  DashboardSummary,
  FeedbackCategory,
  FeedbackRecord,
  FeedbackStatus,
  NotebookPageSelectionRecord,
  PageSlotStatus,
  PdfArchiveRecord,
  PdfArchiveStatus,
  PdfArchiveType,
  PdfCompilationPayload,
  ReportCategory,
  ReportRecord,
  ReportStatus,
  ReservedPageRecord,
  ScoreboardEntry,
  SimilarTaskSuggestion,
  StudentProfile,
  SubjectNotebookData,
  SubjectRecord,
  SubmissionDuplicateReport,
  SubmissionLifecycleStatus,
  SubmissionRecord,
  TaskRecord,
} from '../types/classwork';

export function resolveApiUrl(path: string): string {
  return path;
}

export function invalidateApiCache(): void {
  // web api client uses fresh fetch calls
}

export async function computeFileSha256(file: Blob): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

// Held strictly in JS memory (never localStorage or sessionStorage)
let memoryBearerToken: string | null = null;
let sessionExpiryEventDispatched = false;

export function setMemoryBearerToken(token: string | null): void {
  memoryBearerToken = token;
  if (token) sessionExpiryEventDispatched = false;
}

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'Classwork-App',
    ...extra,
  };
  if (memoryBearerToken) {
    headers.Authorization = `Bearer ${memoryBearerToken}`;
  }
  return headers;
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: buildHeaders(
      init.body && !(init.body instanceof FormData)
        ? { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) }
        : (init.headers as Record<string, string>)
    ),
  });

  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || `Request failed (${res.status})` };
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed with status ${res.status}`;
    if (
      res.status === 401 &&
      !sessionExpiryEventDispatched &&
      typeof window !== 'undefined' &&
      !url.startsWith('/api/auth/login') &&
      !url.startsWith('/api/auth/register') &&
      !url.startsWith('/api/auth/bootstrap-owner') &&
      !url.startsWith('/api/auth/session') &&
      !url.startsWith('/api/auth/logout')
    ) {
      memoryBearerToken = null;
      sessionExpiryEventDispatched = true;
      window.dispatchEvent(new Event('classwork:session-expired'));
    }
    throw new Error(errMsg);
  }

  return data as T;
}

export const api = {
  // Auth
  getSession(): Promise<AuthSessionResponse> {
    return requestJson('/api/auth/session');
  },

  getMyProfile(): Promise<{ profile: StudentProfile }> {
    return requestJson('/api/profile');
  },

  updateMyProfile(updates: { display_name?: string; contact?: string | null }): Promise<{ profile: StudentProfile }> {
    return requestJson('/api/profile', { method: 'PATCH', body: JSON.stringify(updates) });
  },

  uploadMyProfilePhoto(file: File): Promise<{ profile: StudentProfile }> {
    const formData = new FormData();
    formData.append('photo', file);
    return requestJson('/api/profile/photo', { method: 'POST', body: formData });
  },

  async bootstrapOwner(input: {
    displayName: string;
    email: string;
    password: string;
    inviteCode: string;
  }): Promise<{ user: StudentProfile; token: string }> {
    const res = await requestJson<{ user: StudentProfile; token: string }>(
      '/api/auth/bootstrap-owner',
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    setMemoryBearerToken(res.token);
    return res;
  },

  async registerStudent(input: {
    inviteCode: string;
    displayName: string;
    rollNumber: string;
    contact: string;
    password: string;
  }): Promise<{ user: StudentProfile; token: string }> {
    const res = await requestJson<{ user: StudentProfile; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setMemoryBearerToken(res.token);
    return res;
  },

  async login(input: {
    identifier: string;
    password: string;
  }): Promise<{ user: StudentProfile; token: string }> {
    const res = await requestJson<{ user: StudentProfile; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setMemoryBearerToken(res.token);
    return res;
  },

  async logout(): Promise<void> {
    await requestJson('/api/auth/logout', { method: 'POST' });
    setMemoryBearerToken(null);
  },

  changePassword(input: {
    currentPassword: string;
    newPassword: string;
  }): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async firebaseLogin(idToken: string): Promise<
    | { needsClassJoin: false; user: StudentProfile; token: string }
    | { needsClassJoin: true; firebaseUser: { email: string | null; name: string | null } }
  > {
    const res = await requestJson<
      | { needsClassJoin: false; user: StudentProfile; token: string }
      | { needsClassJoin: true; firebaseUser: { email: string | null; name: string | null } }
    >('/api/auth/firebase-login', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    });
    if (!res.needsClassJoin) {
      setMemoryBearerToken(res.token);
    }
    return res;
  },

  async firebaseJoin(input: {
    idToken: string;
    inviteCode: string;
    displayName: string;
    rollNumber: string;
    contact: string;
  }): Promise<{ user: StudentProfile; token: string }> {
    const res = await requestJson<{ user: StudentProfile; token: string }>('/api/auth/firebase-join', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setMemoryBearerToken(res.token);
    return res;
  },

  // Dashboard & Subjects
  getDashboard(date: string): Promise<DashboardSummary> {
    return requestJson(`/api/dashboard?date=${encodeURIComponent(date)}`);
  },

  getSubjects(): Promise<{ subjects: SubjectRecord[] }> {
    return requestJson('/api/subjects');
  },

  // Tasks
  listTasks(params: Record<string, string | undefined> = {}): Promise<{ tasks: TaskRecord[] }> {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) sp.set(k, v);
    });
    const qs = sp.toString();
    return requestJson(`/api/tasks${qs ? `?${qs}` : ''}`);
  },

  getTaskDetail(taskId: string): Promise<{ task: TaskRecord }> {
    return requestJson(`/api/tasks/${encodeURIComponent(taskId)}`);
  },

  findSimilarTasks(params: {
    subjectId: string;
    academicDate: string;
    title: string;
    chapter?: string;
    exercise?: string;
  }): Promise<{ suggestions: SimilarTaskSuggestion[] }> {
    const sp = new URLSearchParams({
      subjectId: params.subjectId,
      academicDate: params.academicDate,
      title: params.title,
    });
    if (params.chapter) sp.set('chapter', params.chapter);
    if (params.exercise) sp.set('exercise', params.exercise);
    return requestJson(`/api/tasks/similar?${sp.toString()}`);
  },

  updateTask(
    taskId: string,
    updates: {
      academic_date?: string;
      title?: string;
      subject_id?: string;
      chapter?: string | null;
      exercise?: string | null;
      page_numbers?: string | null;
      question_numbers?: string | null;
      instructions?: string | null;
      date_change_reason?: string;
    }
  ): Promise<{ task: TaskRecord }> {
    return requestJson(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  deleteTask(taskId: string, reason?: string): Promise<void> {
    return requestJson(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    });
  },

  deleteTasks(taskIds: string[], reason?: string): Promise<{ deletedCount: number }> {
    return requestJson('/api/tasks/permanent-delete', {
      method: 'POST',
      body: JSON.stringify({ taskIds, reason }),
    });
  },

  reorderSubjectTasks(subjectId: string, orderedTaskIds: string[]): Promise<{ tasks: TaskRecord[] }> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/tasks/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ orderedTaskIds }),
    });
  },

  mergeTasks(input: {
    sourceTaskId: string;
    targetTaskId: string;
    reason?: string;
  }): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks/merge', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  finaliseTask(taskId: string, finalised: boolean): Promise<{ task: TaskRecord }> {
    return requestJson(`/api/tasks/${encodeURIComponent(taskId)}/finalise`, {
      method: 'POST',
      body: JSON.stringify({ finalised }),
    });
  },

  // Submissions
  listSubmissions(
    params: Record<string, string | undefined> = {}
  ): Promise<{ submissions: SubmissionRecord[] }> {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) sp.set(k, v);
    });
    const qs = sp.toString();
    return requestJson(`/api/submissions${qs ? `?${qs}` : ''}`);
  },

  async fastUploadSubmission(
    input: {
      submissionId?: string;
      taskId?: string;
      subjectId?: string;
      chapterId?: string | null;
      academicDate: string;
      title?: string;
      chapter?: string | null;
      exercise?: string | null;
      pageNumbers?: string | null;
      questionNumbers?: string | null;
      instructions?: string | null;
      notes?: string | null;
      status: 'draft' | 'submitted';
      files: Array<{
        file: File;
        width: number;
        height: number;
        rotation: 0 | 90 | 180 | 270;
        displayPosition: number;
        notebookPageNumber: number | null;
        fileHash?: string | null;
      }>;
    },
    onProgress: (percent: number) => void
  ): Promise<{ supported: true; submission: SubmissionRecord; taskId: string } | { supported: false }> {
    onProgress(10);
    const [hashes, prep] = await Promise.all([
      Promise.all(input.files.map((f) => f.fileHash ?? computeFileSha256(f.file))),
      requestJson<
        | { directUpload: false }
        | {
            directUpload: true;
            taskId: string;
            targets: Array<{ index: number; storagePath: string; signedUrl: string }>;
          }
      >('/api/submissions/prepare-upload', {
        method: 'POST',
        body: JSON.stringify({
          submissionId: input.submissionId,
          taskId: input.taskId,
          subjectId: input.subjectId,
          chapterId: input.chapterId ?? null,
          academicDate: input.academicDate,
          title: input.title,
          chapter: input.chapter,
          exercise: input.exercise,
          pageNumbers: input.pageNumbers,
          questionNumbers: input.questionNumbers,
          instructions: input.instructions,
          files: input.files.map((f) => ({
            originalFilename: f.file.name,
            mimeType: f.file.type || 'image/jpeg',
            fileSizeBytes: f.file.size,
            width: f.width,
            height: f.height,
            rotation: f.rotation,
            displayPosition: f.displayPosition,
            notebookPageNumber: f.notebookPageNumber,
          })),
        }),
      }),
    ]);

    if (!prep.directUpload) {
      return { supported: false };
    }

    onProgress(18);
    const totalBytes = Math.max(
      1,
      input.files.reduce((sum, f) => sum + f.file.size, 0)
    );
    const loadedPerFile = new Array<number>(input.files.length).fill(0);
    const emitByteProgress = () => {
      const uploadedBytes = loadedPerFile.reduce((a, b) => a + b, 0);
      const pct = 18 + Math.round((uploadedBytes / totalBytes) * 74);
      onProgress(Math.min(92, pct));
    };

    const uploadSingle = (signedUrl: string, file: File, idx: number): Promise<void> => {
      const attemptUpload = (attempt: number): Promise<void> =>
        new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('PUT', signedUrl);
          xhr.withCredentials = false;
          xhr.timeout = 45_000;
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable) {
              loadedPerFile[idx] = Math.min(file.size, evt.loaded);
              emitByteProgress();
            }
          };
          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
              loadedPerFile[idx] = file.size;
              emitByteProgress();
              resolve();
            } else {
              reject(new Error(`Storage upload error (${xhr.status})`));
            }
          };
          xhr.onerror = () => reject(new Error('Network error during storage upload.'));
          xhr.ontimeout = () => reject(new Error('Storage upload timed out.'));
          const fd = new FormData();
          fd.append('cacheControl', '3600');
          fd.append('', file);
          xhr.send(fd);
        }).catch((err) => {
          if (attempt < 2) {
            return new Promise<void>((r) => setTimeout(r, 300 * (attempt + 1))).then(() => attemptUpload(attempt + 1));
          }
          throw err;
        });
      return attemptUpload(0);
    };

    const CONCURRENCY = 4;
    try {
      for (let i = 0; i < prep.targets.length; i += CONCURRENCY) {
        const wave = prep.targets.slice(i, i + CONCURRENCY);
        await Promise.all(
          wave.map((t) => uploadSingle(t.signedUrl, input.files[t.index].file, t.index))
        );
      }
    } catch (directErr) {
      console.warn('[upload] Direct storage PUT failed, falling back to chunked server upload:', directErr);
      return { supported: false };
    }

    onProgress(95);
    const fin = await requestJson<{ submission: SubmissionRecord; taskId: string }>(
      '/api/submissions/finalize-upload',
      {
        method: 'POST',
        body: JSON.stringify({
          submissionId: input.submissionId,
          taskId: prep.taskId,
          chapterId: input.chapterId ?? null,
          academicDate: input.academicDate,
          notes: input.notes ?? null,
          confirmationChecked: true,
          status: input.status,
          pages: prep.targets.map((t) => {
            const item = input.files[t.index];
            return {
              pageNumber: t.index + 1,
              displayPosition: item.displayPosition,
              notebookPageNumber: item.notebookPageNumber,
              storagePath: t.storagePath,
              originalFilename: item.file.name,
              mimeType: item.file.type || 'image/jpeg',
              fileSizeBytes: item.file.size,
              fileHash: hashes[t.index] ?? null,
              width: item.width,
              height: item.height,
              rotation: item.rotation,
            };
          }),
        }),
      }
    );
    onProgress(100);
    return { supported: true, submission: fin.submission, taskId: fin.taskId };
  },

  uploadSubmissionWithProgress(
    formData: FormData,
    onProgress: (percent: number) => void
  ): Promise<{ submission: SubmissionRecord; taskId: string }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/submissions');
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'Classwork-App');
      if (memoryBearerToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${memoryBearerToken}`);
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable) {
          onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
        }
      };

      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress(100);
            resolve(parsed);
          } else {
            reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => {
        reject(new Error('Network error while uploading notebook pages. Your form data was preserved.'));
      };

      xhr.send(formData);
    });
  },

  appendSubmissionPages(
    submissionId: string,
    formData: FormData,
    onProgress?: (percent: number) => void
  ): Promise<{ submission: SubmissionRecord }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/submissions/${encodeURIComponent(submissionId)}/pages`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'Classwork-App');
      if (memoryBearerToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${memoryBearerToken}`);
      }
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
        }
      };
      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(100);
            resolve(parsed);
          } else {
            reject(new Error(parsed.error || `Append failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Append failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error while appending pages.'));
      xhr.send(formData);
    });
  },

  replaceSubmissionPage(
    submissionId: string,
    pageId: string,
    formData: FormData
  ): Promise<{ submission: SubmissionRecord }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', `/api/submissions/${encodeURIComponent(submissionId)}/pages/${encodeURIComponent(pageId)}/replace`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'Classwork-App');
      if (memoryBearerToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${memoryBearerToken}`);
      }
      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) resolve(parsed);
          else reject(new Error(parsed.error || `Replace failed (${xhr.status})`));
        } catch {
          reject(new Error(`Replace failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error while replacing page.'));
      xhr.send(formData);
    });
  },

  reorderSubmissionPages(
    submissionId: string,
    orderedPageIds: string[],
    expectedVersion?: number
  ): Promise<{ submission: SubmissionRecord }> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/pages/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ orderedPageIds, expectedVersion }),
    });
  },

  updateSubmissionPageMetadata(
    submissionId: string,
    updates: Array<{
      pageId: string;
      notebook_page_number?: number | null;
      is_excluded?: boolean;
      rotation?: number;
    }>
  ): Promise<{ submission: SubmissionRecord }> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/pages/metadata`, {
      method: 'PATCH',
      body: JSON.stringify({ updates }),
    });
  },

  updateSubmissionLifecycle(
    submissionId: string,
    updates: {
      status: SubmissionLifecycleStatus;
      review_note?: string | null;
      expectedVersion?: number;
    }
  ): Promise<{ submission: SubmissionRecord }> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/lifecycle`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  moderateSubmission(
    submissionId: string,
    updates: { is_hidden: boolean; hidden_reason?: string | null }
  ): Promise<{ submission: SubmissionRecord }> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/moderate`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  deleteSubmission(submissionId: string, reason?: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    });
  },

  deleteSubmissions(submissionIds: string[], reason?: string): Promise<{ deletedCount: number }> {
    return requestJson('/api/submissions/permanent-delete', {
      method: 'POST',
      body: JSON.stringify({ submissionIds, reason }),
    });
  },

  // Digital Notebook
  selectNotebookPage(
    taskId: string,
    slotNumber: number,
    payload: {
      submissionPageId?: string | null;
      rotationOverride?: number;
      slotStatus?: PageSlotStatus;
      includeInCompilation?: boolean;
      note?: string | null;
      reason?: string | null;
      actionType?:
        | 'select'
        | 'replace'
        | 'restore'
        | 'rotate'
        | 'remove_from_compilation'
        | 'mark_missing'
        | 'mark_needs_replacement'
        | 'student_suggestion';
    }
  ): Promise<{ selection: NotebookPageSelectionRecord }> {
    return requestJson(
      `/api/notebook/tasks/${encodeURIComponent(taskId)}/slots/${slotNumber}/select`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  addNotebookSlot(taskId: string, note?: string): Promise<{ selection: NotebookPageSelectionRecord }> {
    return requestJson(`/api/notebook/tasks/${encodeURIComponent(taskId)}/slots`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
  },

  reorderNotebookSlots(
    taskId: string,
    orderedSelectionIds: string[]
  ): Promise<{ selections: NotebookPageSelectionRecord[] }> {
    return requestJson(`/api/notebook/tasks/${encodeURIComponent(taskId)}/slots/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ orderedSelectionIds }),
    });
  },

  updateNotebookSlotNumber(
    taskId: string,
    selectionId: string,
    notebookPageNumber: number | null
  ): Promise<{ selection: NotebookPageSelectionRecord }> {
    return requestJson(`/api/notebook/tasks/${encodeURIComponent(taskId)}/slots/${encodeURIComponent(selectionId)}/number`, {
      method: 'PATCH',
      body: JSON.stringify({ notebookPageNumber }),
    });
  },

  reorderSubjectPages(
    subjectId: string,
    orderedSelectionIds: string[]
  ): Promise<{ orderedSelectionIds: string[] }> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/pages/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ orderedSelectionIds }),
    });
  },

  getSubjectReservedPages(subjectId: string): Promise<{
    reservedPages: Array<{
      notebook_page_number: number;
      task_id: string;
      task_title: string;
      academic_date: string;
      selection_id: string;
      contributor_name: string;
    }>;
    openReservations?: ReservedPageRecord[];
    nextPageNumber?: number;
    archivedNumbers?: number[];
  }> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/reserved-pages`);
  },

  // Chapters, Reservations, Duplicates & Auto-Publish Approval
  listChapters(subjectId?: string): Promise<{ chapters: ChapterRecord[] }> {
    const q = subjectId ? `?subjectId=${encodeURIComponent(subjectId)}` : '';
    return requestJson(`/api/chapters${q}`);
  },

  createChapter(subjectId: string, title: string): Promise<{ chapter: ChapterRecord }> {
    return requestJson('/api/chapters', {
      method: 'POST',
      body: JSON.stringify({ subjectId, title }),
    });
  },

  updateChapter(
    chapterId: string,
    updates: { title?: string; display_order?: number; is_archived?: boolean }
  ): Promise<{ chapter: ChapterRecord }> {
    return requestJson(`/api/chapters/${encodeURIComponent(chapterId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  deleteChapter(chapterId: string, reason?: string): Promise<{ deletedChapterId: string; detachedPages: number }> {
    return requestJson(`/api/chapters/${encodeURIComponent(chapterId)}`, {
      method: 'DELETE',
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },

  reorderSubjectChapters(subjectId: string, orderedChapterIds: string[]): Promise<{ chapters: ChapterRecord[] }> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/chapters/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ orderedChapterIds }),
    });
  },

  getSubjectNotebookTree(subjectId: string): Promise<SubjectNotebookData> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/tree`);
  },

  moveNotebookPageToChapter(
    selectionId: string,
    targetChapterId: string
  ): Promise<{ selection: NotebookPageSelectionRecord }> {
    return requestJson(`/api/notebook/pages/${encodeURIComponent(selectionId)}/move-chapter`, {
      method: 'POST',
      body: JSON.stringify({ targetChapterId }),
    });
  },

  archiveNotebookPage(selectionId: string, archived: boolean = true, reason?: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/notebook/pages/${encodeURIComponent(selectionId)}/archive`, {
      method: 'POST',
      body: JSON.stringify({ archived, reason }),
    });
  },

  reserveNotebookPageNumber(
    subjectId: string,
    input: { chapterId?: string | null; notebookPageNumber: number; label?: string | null }
  ): Promise<{ reservation: ReservedPageRecord }> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/reservations`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  cancelReservedPageNumber(reservationId: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/notebook/reservations/${encodeURIComponent(reservationId)}`, {
      method: 'DELETE',
    });
  },

  getSubmissionDuplicates(submissionId: string): Promise<SubmissionDuplicateReport> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/duplicates`);
  },

  approveSubmission(
    submissionId: string,
    options?: {
      chapterId?: string | null;
      conflictStrategy?: 'fail' | 'replace' | 'shift';
      pageNumbers?: Record<string, number | null>;
    }
  ): Promise<{ taskId: string; finalised: boolean; publishedSelectionIds?: string[]; fulfilledReservations?: number }> {
    return requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/approve`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  bulkApproveSubmissions(
    submissionIds: string[],
    conflictStrategy?: 'fail' | 'replace' | 'shift'
  ): Promise<{ approvedCount: number; results: Array<{ submissionId: string; ok: boolean; error?: string }> }> {
    return requestJson('/api/submissions/bulk-approve', {
      method: 'POST',
      body: JSON.stringify({ submissionIds, conflictStrategy }),
    });
  },

  createTask(input: {
    subjectId: string;
    academicDate: string;
    title: string;
    chapter?: string | null;
    expectedPageCount?: number;
  }): Promise<{ task: TaskRecord }> {
    return requestJson('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  moveNotebookSlot(selectionId: string, targetTaskId: string): Promise<{ selection: NotebookPageSelectionRecord }> {
    return requestJson(`/api/notebook/slots/${encodeURIComponent(selectionId)}/move`, {
      method: 'POST',
      body: JSON.stringify({ targetTaskId }),
    });
  },

  bulkDeleteNotebookSlots(selectionIds: string[]): Promise<{ deletedCount: number }> {
    return requestJson('/api/notebook/slots/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ selectionIds }),
    });
  },

  clearSubjectNotebook(
    subjectId: string,
    scope?: { taskId?: string; chapterId?: string }
  ): Promise<{ deletedPagesCount: number; deletedTasksCount: number; scope?: string }> {
    return requestJson(`/api/notebook/subjects/${encodeURIComponent(subjectId)}/clear-all`, {
      method: 'POST',
      body: JSON.stringify(scope ?? {}),
    });
  },

  restorePageVersion(
    historyId: string,
    reason?: string
  ): Promise<{ selection: NotebookPageSelectionRecord }> {
    return requestJson(`/api/notebook/history/${encodeURIComponent(historyId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  // Reports
  listReports(): Promise<{ reports: ReportRecord[] }> {
    return requestJson('/api/reports');
  },

  createReport(input: {
    taskId: string;
    submissionId: string;
    submissionPageId?: string | null;
    reasonCategory: ReportCategory;
    details: string;
  }): Promise<{ report: ReportRecord }> {
    return requestJson('/api/reports', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  reviewReport(
    reportId: string,
    updates: { status: ReportStatus; owner_note?: string | null }
  ): Promise<{ report: ReportRecord }> {
    return requestJson(`/api/reports/${encodeURIComponent(reportId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  // PDF Compilation & Archive
  listPdfArchives(): Promise<{ archives: PdfArchiveRecord[] }> {
    return requestJson('/api/pdfs');
  },

  getPdfCompilationPayload(params: {
    pdfType: PdfArchiveType;
    academicDate?: string | null;
    subjectId?: string | null;
  }): Promise<PdfCompilationPayload> {
    const sp = new URLSearchParams({ pdfType: params.pdfType });
    if (params.academicDate) sp.set('academicDate', params.academicDate);
    if (params.subjectId) sp.set('subjectId', params.subjectId);
    return requestJson(`/api/pdfs/compile?${sp.toString()}`);
  },

  publishPdfArchive(formData: FormData): Promise<{ archive: PdfArchiveRecord }> {
    return requestJson('/api/pdfs/publish', {
      method: 'POST',
      body: formData,
    });
  },

  updatePdfArchiveStatus(
    archiveId: string,
    status: PdfArchiveStatus
  ): Promise<{ archive: PdfArchiveRecord }> {
    return requestJson(`/api/pdfs/${encodeURIComponent(archiveId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  // Owner Admin
  listStudents(): Promise<{ students: StudentProfile[] }> {
    return requestJson('/api/admin/students');
  },

  updateStudent(
    studentId: string,
    updates: { display_name?: string; roll_number?: string; email?: string; contact?: string | null; status?: AccountStatus }
  ): Promise<{ student: StudentProfile }> {
    return requestJson(`/api/admin/students/${encodeURIComponent(studentId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  removeStudent(studentId: string, reason: string): Promise<{ student: StudentProfile; historyPreserved: boolean }> {
    return requestJson(`/api/admin/students/${encodeURIComponent(studentId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    });
  },

  updateSubject(
    subjectId: string,
    updates: { name?: string; short_name?: string; is_active?: boolean }
  ): Promise<{ subject: SubjectRecord }> {
    return requestJson(`/api/admin/subjects/${encodeURIComponent(subjectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  createSubject(input: { name: string; short_name: string; code?: string }): Promise<{ subject: SubjectRecord }> {
    return requestJson('/api/admin/subjects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listFeedback(): Promise<{ feedback: FeedbackRecord[] }> {
    return requestJson('/api/feedback');
  },

  createFeedback(input: {
    category: FeedbackCategory;
    subjectId?: string | null;
    rating: number;
    message: string;
  }): Promise<{ feedback: FeedbackRecord }> {
    return requestJson('/api/feedback', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  reviewFeedback(
    feedbackId: string,
    updates: { status: FeedbackStatus; owner_reply?: string | null }
  ): Promise<{ feedback: FeedbackRecord }> {
    return requestJson(`/api/feedback/${encodeURIComponent(feedbackId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  updateClassSettings(updates: {
    description?: string | null;
    academic_year?: string;
    invite_code?: string;
  }): Promise<{ classInfo: ClassRecord }> {
    return requestJson('/api/admin/class', {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  listScoreboard(): Promise<{ scoreboard: ScoreboardEntry[] }> {
    return requestJson('/api/scoreboard');
  },

  listAdminScoreboard(): Promise<{ scoreboard: AdminScoreboardEntry[] }> {
    return requestJson('/api/admin/scoreboard');
  },

  updateStudentScore(
    studentId: string,
    updates: {
      display_alias?: string | null;
      score_points?: number;
      badge_title?: string | null;
      admin_note?: string | null;
    }
  ): Promise<{ entry: AdminScoreboardEntry }> {
    return requestJson(`/api/admin/scoreboard/${encodeURIComponent(studentId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  getAppConfig(): Promise<{ config: import('../utils/appConfig').LiveAppConfig }> {
    return requestJson('/api/app-config');
  },

  updateAppConfig(
    config: Partial<import('../utils/appConfig').LiveAppConfig>
  ): Promise<{ config: import('../utils/appConfig').LiveAppConfig }> {
    return requestJson('/api/admin/app-config', {
      method: 'PUT',
      body: JSON.stringify({ config }),
    });
  },

  uploadAppConfigImage(file: File): Promise<{ path: string; url: string }> {
    const fd = new FormData();
    fd.append('image', file);
    return requestJson('/api/admin/app-config/upload-image', {
      method: 'POST',
      body: fd,
    });
  },

  listAuditLogs(limit: number = 120, offset: number = 0): Promise<{ logs: AuditLogRecord[] }> {
    return requestJson(`/api/admin/audit-logs?limit=${limit}&offset=${offset}`);
  },
};
