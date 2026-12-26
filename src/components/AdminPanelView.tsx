import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FileDown,
  GitMerge,
  KeyRound,
  Pencil,
  ShieldAlert,
  Trash2,
  Trophy,
  UserCheck,
  UserX,
} from 'lucide-react';
import type {
  AdminScoreboardEntry,
  AuditLogRecord,
  ClassRecord,
  ReportRecord,
  StudentProfile,
  SubjectRecord,
  SubmissionDuplicateReport,
  SubmissionRecord,
  TaskRecord,
} from '../types/classwork';
import { api, resolveApiUrl } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { DEFAULT_LIVE_APP_CONFIG, type LiveAppConfig } from '../utils/appConfig';
import { LiveControlPanel } from './LiveControlPanel';
import { PdfStudioModal } from './PdfStudioModal';
import { ConfirmDialog, TaskStatusText, UserAvatar } from './ui/CommonUI';

type AdminTab = 'students' | 'scoreboard' | 'live_control' | 'tasks' | 'moderation' | 'class_subjects' | 'audit';

export function AdminPanelView({
  user,
  classInfo,
  subjects,
  appConfig,
  onConfigSaved,
  onRefreshSession,
  onRefreshSubjects,
  onOpenTaskInNotebook,
  onToast,
}: {
  user: StudentProfile;
  classInfo: Pick<ClassRecord, 'id' | 'name' | 'description' | 'academic_year' | 'timezone'> & {
    invite_code?: string;
  };
  subjects: SubjectRecord[];
  appConfig?: LiveAppConfig;
  onConfigSaved?: (next: LiveAppConfig) => void;
  onRefreshSession: () => Promise<void>;
  onRefreshSubjects: () => Promise<void>;
  onOpenTaskInNotebook: (taskId: string) => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<AdminTab>(() => {
    const t = new URLSearchParams(window.location.search).get('tab') as AdminTab | null;
    return t && ['students', 'tasks', 'moderation', 'class', 'audit'].includes(t) ? t : 'students';
  });

  useEffect(() => {
    if (window.location.pathname !== '/admin') return;
    const url = new URL(window.location.href);
    if (tab === 'students') url.searchParams.delete('tab');
    else url.searchParams.set('tab', tab);
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }, [tab]);
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [hasMoreAudit, setHasMoreAudit] = useState(false);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [loading, setLoading] = useState(true);

  // Student inline edit
  const [editingStudent, setEditingStudent] = useState<StudentProfile | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentRoll, setEditStudentRoll] = useState('');
  const [editStudentEmail, setEditStudentEmail] = useState('');
  const [editStudentContact, setEditStudentContact] = useState('');
  const [confirmRemoveStudent, setConfirmRemoveStudent] = useState<StudentProfile | null>(null);
  const [removingStudent, setRemovingStudent] = useState(false);

  // Merge duplicates
  const [sourceTaskId, setSourceTaskId] = useState('');
  const [targetTaskId, setTargetTaskId] = useState('');
  const [mergeReason, setMergeReason] = useState('');
  const [editingTask, setEditingTask] = useState<TaskRecord | null>(null);
  const [editTaskTitle, setEditTaskTitle] = useState('');
  const [editTaskDate, setEditTaskDate] = useState('');
  const [editTaskSubject, setEditTaskSubject] = useState('');
  const [editTaskChapter, setEditTaskChapter] = useState('');
  const [editTaskExercise, setEditTaskExercise] = useState('');
  const [editTaskPages, setEditTaskPages] = useState('');
  const [editTaskQuestions, setEditTaskQuestions] = useState('');
  const [editTaskInstructions, setEditTaskInstructions] = useState('');
  const [savingTask, setSavingTask] = useState(false);
  const [confirmDeleteTask, setConfirmDeleteTask] = useState<TaskRecord | null>(null);
  const [deletingTask, setDeletingTask] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [confirmBulkDeleteTasks, setConfirmBulkDeleteTasks] = useState(false);
  const [deletingTasks, setDeletingTasks] = useState(false);

  // Class settings
  const [inviteCode, setInviteCode] = useState(classInfo.invite_code || '');
  const [academicYear, setAcademicYear] = useState(classInfo.academic_year || '2026-27');
  const [classDescription, setClassDescription] = useState(classInfo.description || '');
  const [savingClass, setSavingClass] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectShort, setNewSubjectShort] = useState('');
  const [addingSubject, setAddingSubject] = useState(false);
  const [editingSubjectId, setEditingSubjectId] = useState<string | null>(null);
  const [editSubjName, setEditSubjName] = useState('');
  const [editSubjShort, setEditSubjShort] = useState('');
  const [savingSubject, setSavingSubject] = useState(false);

  // Confirmation dialog for destructive deletion
  const [confirmDeleteSub, setConfirmDeleteSub] = useState<SubmissionRecord | null>(null);
  const [deletingSub, setDeletingSub] = useState(false);
  const [selectedSubmissionIds, setSelectedSubmissionIds] = useState<string[]>([]);
  const [confirmBulkDeleteSubs, setConfirmBulkDeleteSubs] = useState(false);
  const [deletingSubs, setDeletingSubs] = useState(false);
  const [approvingSubmissionId, setApprovingSubmissionId] = useState<string | null>(null);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [expandedSubId, setExpandedSubId] = useState<string | null>(null);
  const [duplicateReports, setDuplicateReports] = useState<Record<string, SubmissionDuplicateReport>>({});
  const [conflictSub, setConflictSub] = useState<{ submission: SubmissionRecord; message: string } | null>(null);
  const [pdfStudioOpen, setPdfStudioOpen] = useState(false);

  // Scoreboard Admin State
  const [scoreboard, setScoreboard] = useState<AdminScoreboardEntry[]>([]);
  const [editingScoreStudent, setEditingScoreStudent] = useState<AdminScoreboardEntry | null>(null);
  const [scoreAliasInput, setScoreAliasInput] = useState('');
  const [scorePointsInput, setScorePointsInput] = useState('0');
  const [scoreBadgeInput, setScoreBadgeInput] = useState('');
  const [scoreNoteInput, setScoreNoteInput] = useState('');
  const [savingScore, setSavingScore] = useState(false);

  useEffect(() => {
    setInviteCode(classInfo.invite_code || '');
    setAcademicYear(classInfo.academic_year || '2026-27');
    setClassDescription(classInfo.description || '');
  }, [classInfo]);

  async function loadAllAdminData() {
    setLoading(true);
    try {
      const [stRes, tRes, subRes, repRes, logRes, sbRes] = await Promise.all([
        api.listStudents(),
        api.listTasks({ includeMerged: '1' }),
        api.listSubmissions({ includeHidden: '1' }),
        api.listReports(),
        api.listAuditLogs(120),
        api.listAdminScoreboard().catch(() => ({ scoreboard: [] as AdminScoreboardEntry[] })),
      ]);
      setStudents(stRes.students);
      setScoreboard(sbRes.scoreboard ?? []);
      setTasks(tRes.tasks);
      setSelectedTaskIds((current) => current.filter((id) => tRes.tasks.some((task) => task.id === id)));
      setSubmissions(subRes.submissions);
      setSelectedSubmissionIds((current) => current.filter((id) => subRes.submissions.some((sub) => sub.id === id)));
      setReports(repRes.reports);
      setAuditLogs(logRes.logs);
      setHasMoreAudit(logRes.logs.length === 120);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load admin data');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAllAdminData();
  }, []);

  async function handleStudentStatus(student: StudentProfile, status: 'approved' | 'suspended') {
    try {
      await api.updateStudent(student.id, { status });
      onToast(
        'success',
        `${student.display_name} (Roll ${student.roll_number}) is now ${status}.`
      );
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update student status');
    }
  }

  async function handleSaveStudentEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingStudent) return;
    try {
      await api.updateStudent(editingStudent.id, {
        display_name: editStudentName,
        roll_number: editStudentRoll,
        email: editStudentEmail.trim(),
        contact: editStudentContact.trim() || null,
      });
      onToast('success', 'Student name, roll number, email, and contact updated.');
      setEditingStudent(null);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  }

  async function handleRemoveStudent() {
    if (!confirmRemoveStudent) return;
    setRemovingStudent(true);
    try {
      await api.removeStudent(confirmRemoveStudent.id, 'Removed by archive owner');
      onToast('success', 'Sign-in revoked and personal profile details removed. Academic submissions and audit history were retained.');
      setConfirmRemoveStudent(null);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Could not remove student account');
    } finally {
      setRemovingStudent(false);
    }
  }

  async function handleLoadMoreAudit() {
    if (loadingAudit || !hasMoreAudit) return;
    setLoadingAudit(true);
    try {
      const next = await api.listAuditLogs(120, auditLogs.length);
      setAuditLogs((current) => [...current, ...next.logs]);
      setHasMoreAudit(next.logs.length === 120);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to load older history');
    } finally {
      setLoadingAudit(false);
    }
  }

  async function handleMergeTasks(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceTaskId || !targetTaskId) return;
    try {
      await api.mergeTasks({ sourceTaskId, targetTaskId, reason: mergeReason });
      onToast('success', 'Merged duplicate task submissions into target task.');
      setSourceTaskId('');
      setTargetTaskId('');
      setMergeReason('');
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Merge failed');
    }
  }

  function startEditTask(task: TaskRecord) {
    setEditingTask(task);
    setEditTaskTitle(task.title);
    setEditTaskDate(task.academic_date);
    setEditTaskSubject(task.subject_id);
    setEditTaskChapter(task.chapter ?? '');
    setEditTaskExercise(task.exercise ?? '');
    setEditTaskPages(task.page_numbers ?? '');
    setEditTaskQuestions(task.question_numbers ?? '');
    setEditTaskInstructions(task.instructions ?? '');
  }

  async function handleSaveTaskEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTask) return;
    setSavingTask(true);
    try {
      await api.updateTask(editingTask.id, {
        title: editTaskTitle.trim(),
        academic_date: editTaskDate,
        subject_id: editTaskSubject,
        chapter: editTaskChapter.trim() || null,
        exercise: editTaskExercise.trim() || null,
        page_numbers: editTaskPages.trim() || null,
        question_numbers: editTaskQuestions.trim() || null,
        instructions: editTaskInstructions.trim() || null,
      });
      onToast('success', 'Task and its notebook listing updated.');
      setEditingTask(null);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Task update failed');
    } finally {
      setSavingTask(false);
    }
  }

  async function handleConfirmDeleteTask() {
    if (!confirmDeleteTask) return;
    setDeletingTask(true);
    try {
      await api.deleteTask(confirmDeleteTask.id, 'Permanently deleted by owner from Admin Panel');
      onToast('success', 'Task and its related uploads, notebook history, reports, and stale PDFs were permanently removed. Audit history was retained.');
      setConfirmDeleteTask(null);
      if (editingTask?.id === confirmDeleteTask.id) setEditingTask(null);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Task deletion failed');
    } finally {
      setDeletingTask(false);
    }
  }

  async function handleConfirmBulkDeleteTasks() {
    if (!selectedTaskIds.length) return;
    setDeletingTasks(true);
    try {
      const result = await api.deleteTasks(selectedTaskIds, 'Permanently bulk-deleted by owner from Admin Panel');
      onToast('success', `Permanently deleted ${result.deletedCount} tasks with their related uploads, notebook history, reports, and stale PDFs. Audit history was retained.`);
      setSelectedTaskIds([]);
      setConfirmBulkDeleteTasks(false);
      if (editingTask && selectedTaskIds.includes(editingTask.id)) setEditingTask(null);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Bulk task deletion failed');
      await loadAllAdminData();
    } finally {
      setDeletingTasks(false);
    }
  }

  async function handleReviewReport(
    report: ReportRecord,
    status: 'reviewed' | 'resolved' | 'dismissed'
  ) {
    try {
      await api.reviewReport(report.id, { status, owner_note: `Marked ${status} by owner` });
      onToast('success', `Report marked ${status}.`);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Report update failed');
    }
  }

  async function handleToggleHideSubmission(sub: SubmissionRecord) {
    try {
      await api.moderateSubmission(sub.id, {
        is_hidden: !sub.is_hidden,
        hidden_reason: !sub.is_hidden ? 'Hidden by owner during moderation review' : null,
      });
      onToast('success', sub.is_hidden ? 'Submission restored to students.' : 'Submission hidden.');
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Moderation failed');
    }
  }

  async function handleConfirmDeleteSubmission() {
    if (!confirmDeleteSub) return;
    setDeletingSub(true);
    try {
      await api.deleteSubmission(confirmDeleteSub.id, 'Permanently removed by owner');
      onToast('success', 'Submission and its stored files permanently deleted.');
      setConfirmDeleteSub(null);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Deletion failed');
    } finally {
      setDeletingSub(false);
    }
  }

  async function handleConfirmBulkDeleteSubmissions() {
    if (!selectedSubmissionIds.length) return;
    setDeletingSubs(true);
    try {
      const result = await api.deleteSubmissions(selectedSubmissionIds, 'Permanently bulk-deleted by owner from Admin Panel');
      onToast('success', `Permanently deleted ${result.deletedCount} selected submissions and stored page photos. Audit history was retained.`);
      setSelectedSubmissionIds([]);
      setConfirmBulkDeleteSubs(false);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Bulk submission deletion failed');
      await loadAllAdminData();
    } finally {
      setDeletingSubs(false);
    }
  }

  async function handleToggleExpandSubmission(submission: SubmissionRecord) {
    if (expandedSubId === submission.id) {
      setExpandedSubId(null);
      return;
    }
    setExpandedSubId(submission.id);
    if (!duplicateReports[submission.id]) {
      try {
        const rep = await api.getSubmissionDuplicates(submission.id);
        setDuplicateReports((prev) => ({ ...prev, [submission.id]: rep }));
      } catch {
        // non-blocking
      }
    }
  }

  async function handleApproveSubmission(
    submission: SubmissionRecord,
    conflictStrategy: 'fail' | 'replace' | 'shift' = 'fail'
  ) {
    setApprovingSubmissionId(submission.id);
    try {
      const result = await api.approveSubmission(submission.id, { conflictStrategy });
      setConflictSub(null);
      const resNote = result.fulfilledReservations
        ? ` Fulfilled ${result.fulfilledReservations} reserved missing page${result.fulfilledReservations === 1 ? '' : 's'}.`
        : '';
      onToast(
        'success',
        `Approved and automatically published into the Digital Notebook.${resNote}`
      );
      await loadAllAdminData();
      onOpenTaskInNotebook(submission.task_id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to approve work';
      if (/already (exists|used)|conflict/i.test(msg) && conflictStrategy === 'fail') {
        setConflictSub({ submission, message: msg });
      }
      onToast('error', msg);
    } finally {
      setApprovingSubmissionId(null);
    }
  }

  async function handleBulkApproveSubmissions() {
    if (selectedSubmissionIds.length === 0) return;
    setBulkApproving(true);
    try {
      const res = await api.bulkApproveSubmissions(selectedSubmissionIds, 'fail');
      const failed = res.results.filter((r) => !r.ok);
      onToast(
        failed.length > 0 ? 'info' : 'success',
        failed.length > 0
          ? `Approved ${res.approvedCount} submission(s). ${failed.length} skipped due to page conflicts: ${failed[0]?.error}`
          : `Approved & auto-published ${res.approvedCount} submission(s) to the notebook.`
      );
      setSelectedSubmissionIds([]);
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Bulk approval failed');
    } finally {
      setBulkApproving(false);
    }
  }

  async function handleRequestCorrections(submission: SubmissionRecord) {
    const note = window.prompt('Describe what needs to be fixed or re-photographed:', submission.review_note || '');
    if (note === null) return;
    try {
      await api.updateSubmissionLifecycle(submission.id, {
        status: 'changes_requested',
        review_note: note.trim() || 'Please check page clarity or page numbers and resubmit.',
      });
      onToast('success', 'Correction request sent to student.');
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to request corrections');
    }
  }

  async function handleSaveClassSettings(e: React.FormEvent) {
    e.preventDefault();
    setSavingClass(true);
    try {
      await api.updateClassSettings({
        invite_code: inviteCode,
        academic_year: academicYear,
        description: classDescription,
      });
      onToast('success', 'Class 5E settings & invite code updated.');
      await onRefreshSession();
      await loadAllAdminData();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to update class settings');
    } finally {
      setSavingClass(false);
    }
  }

  const pendingCount = students.filter((s) => s.status === 'pending').length;
  const openReportsCount = reports.filter((r) => r.status === 'open').length;
  const pendingInboxCount = submissions.filter((s) => !s.is_hidden && s.status !== 'approved' && s.status !== 'finalized').length;
  const allTasksSelected = tasks.length > 0 && selectedTaskIds.length === tasks.length;
  const allSubmissionsSelected = submissions.length > 0 && selectedSubmissionIds.length === submissions.length;

  return (
    <div className="space-y-6 min-w-0 w-full max-w-full">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">
            Sole Platform Owner Controls · All Actions Recorded in Audit History
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#603132]">
            Owner Admin Panel
          </h1>
        </div>

        <button
          type="button"
          onClick={() => setPdfStudioOpen(true)}
          className="min-h-[42px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-4 py-2 text-sm font-medium text-white hover:bg-[#4A2526] whitespace-nowrap self-start md:self-auto shrink-0"
        >
          <FileDown className="w-4 h-4" />
          <span>Manage &amp; Publish PDFs</span>
        </button>
      </div>

      {/* Admin Sub-Navigation */}
      <div className="w-full max-w-full min-w-0 flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[#E8E0D5]">
        {(
          [
            ['students', `Students (${pendingCount} pending)`],
            ['scoreboard', `Scoreboard (${scoreboard.length})`],
            ['live_control', 'Live Control'],
            ['tasks', `Tasks & Merge (${tasks.length})`],
            ['moderation', `Upload Inbox & Reports (${pendingInboxCount + openReportsCount})`],
            ['class_subjects', 'Class 5 & Subjects'],
            ['audit', `Audit History (${auditLogs.length})`],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => setTab(val)}
            className={`min-h-[40px] px-3.5 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              tab === val
                ? 'border-[#603132] text-[#603132]'
                : 'border-transparent text-slate-600 hover:text-[#603132]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rounded-xl border border-[#E8E0D5] bg-white p-8 animate-pulse h-48" />
      ) : null}

      {/* TAB 1: STUDENTS & APPROVALS */}
      {!loading && tab === 'students' ? (
        <section className="space-y-4">
          {editingTask ? (
            <form onSubmit={handleSaveTaskEdit} className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div><h3 className="text-sm font-semibold text-[#603132]">Edit task and notebook details</h3><p className="mt-1 text-xs text-slate-500">Changes apply wherever this task appears.</p></div>
                <button type="button" onClick={() => setEditingTask(null)} className="text-xs text-slate-600 underline">Cancel</button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="text-xs font-medium text-slate-700">Title<input required maxLength={180} value={editTaskTitle} onChange={(e) => setEditTaskTitle(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3" /></label>
                <label className="text-xs font-medium text-slate-700">Academic date<input required type="date" value={editTaskDate} onChange={(e) => setEditTaskDate(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3" /></label>
                <label className="text-xs font-medium text-slate-700">Subject<select required value={editTaskSubject} onChange={(e) => setEditTaskSubject(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] bg-white px-3">{subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>
                <label className="text-xs font-medium text-slate-700">Chapter<input maxLength={120} value={editTaskChapter} onChange={(e) => setEditTaskChapter(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3" /></label>
                <label className="text-xs font-medium text-slate-700">Exercise<input maxLength={120} value={editTaskExercise} onChange={(e) => setEditTaskExercise(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3" /></label>
                <label className="text-xs font-medium text-slate-700">Page numbers<input maxLength={80} value={editTaskPages} onChange={(e) => setEditTaskPages(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3" /></label>
                <label className="text-xs font-medium text-slate-700">Question numbers<input maxLength={120} value={editTaskQuestions} onChange={(e) => setEditTaskQuestions(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3" /></label>
                <label className="text-xs font-medium text-slate-700 md:col-span-2">Instructions<textarea maxLength={600} value={editTaskInstructions} onChange={(e) => setEditTaskInstructions(e.target.value)} rows={2} className="mt-1 w-full rounded-lg border border-[#E8E0D5] p-3" /></label>
              </div>
              <button type="submit" disabled={savingTask} className="min-h-[40px] px-4 text-xs font-semibold text-white bg-[#603132] rounded-lg disabled:opacity-50">{savingTask ? 'Saving…' : 'Save task changes'}</button>
            </form>
          ) : null}

          <div className="rounded-xl border border-[#E8E0D5] bg-white overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E8E0D5] bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Roll</th>
                  <th className="py-3 px-4">Display Name</th>
                  <th className="py-3 px-4">Account Email</th>
                  <th className="py-3 px-4">Email / Phone Provided</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Joined</th>
                  <th className="py-3 px-4 text-right">Owner Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2ECE3]">
                {students.map((st) => (
                  <tr key={st.id} className="hover:bg-slate-50/50">
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">{st.roll_number.startsWith('REMOVED-') ? 'Removed' : st.roll_number}</td>
                    <td className="py-3 px-4 font-medium text-[#603132]">
                      <span className="inline-flex items-center gap-2">
                        <UserAvatar
                          name={st.display_name}
                          photoUrl={st.profile_photo_url ? resolveApiUrl(st.profile_photo_url) : null}
                          size="sm"
                        />
                        <span>{st.display_name}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {st.id === user.id
                        ? st.email || 'Private owner email'
                        : st.email?.endsWith('@class5.classwork.local')
                          ? 'Roll-number sign-in'
                          : st.email || 'Not provided'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{st.contact || 'Not provided'}</td>
                    <td className="py-3 px-4 text-xs text-slate-600 capitalize">{st.role}</td>
                    <td className="py-3 px-4 text-xs font-medium">
                      <span
                        className={
                          st.status === 'approved'
                            ? 'text-[#128807]'
                            : st.status === 'pending'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {st.roll_number.startsWith('REMOVED-')
                          ? 'Removed (history retained)'
                          : st.status === 'approved'
                          ? 'Approved'
                          : st.status === 'pending'
                            ? 'Pending approval'
                            : 'Suspended'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatIstTimestamp(st.created_at)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      {st.role !== 'owner' && !st.roll_number.startsWith('REMOVED-') ? (
                        <>
                          {st.status !== 'approved' ? (
                            <button
                              type="button"
                              onClick={() => handleStudentStatus(st, 'approved')}
                              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-[#128807] hover:bg-[#0E6E05] rounded-lg"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Approve</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleStudentStatus(st, 'suspended')}
                              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg"
                            >
                              <UserX className="w-3.5 h-3.5" />
                              <span>Suspend</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingStudent(st);
                              setEditStudentName(st.display_name);
                              setEditStudentRoll(st.roll_number);
                              setEditStudentEmail(st.email || '');
                              setEditStudentContact(st.contact || '');
                            }}
                            className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-700 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveStudent(st)}
                            className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        </>
                      ) : st.role === 'owner' ? (
                        <span className="text-xs text-slate-400">Sole Owner</span>
                      ) : (
                        <span className="text-xs text-slate-400">Personal data cleared</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {editingStudent ? (
            <form
              onSubmit={handleSaveStudentEdit}
              className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4 max-w-lg"
            >
              <h3 className="text-sm font-semibold text-[#603132]">
                Edit Student Record — {editingStudent.display_name}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-st-name" className="block text-xs font-medium text-slate-700">
                    Display Name
                  </label>
                  <input
                    id="edit-st-name"
                    type="text"
                    required
                    value={editStudentName}
                    onChange={(e) => setEditStudentName(e.target.value)}
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="edit-st-email" className="block text-xs font-medium text-slate-700">
                    Sign-in Email
                  </label>
                  <input
                    id="edit-st-email"
                    type="email"
                    required
                    value={editStudentEmail}
                    onChange={(e) => setEditStudentEmail(e.target.value)}
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 text-sm"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">Google account emails are controlled by Google; update the contact field for those accounts.</p>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="edit-st-contact" className="block text-xs font-medium text-slate-700">
                    Email or Phone Provided by Student
                  </label>
                  <input
                    id="edit-st-contact"
                    type="text"
                    required
                    value={editStudentContact}
                    onChange={(e) => setEditStudentContact(e.target.value)}
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="edit-st-roll" className="block text-xs font-medium text-slate-700">
                    Roll Number
                  </label>
                  <input
                    id="edit-st-roll"
                    type="text"
                    required
                    value={editStudentRoll}
                    onChange={(e) => setEditStudentRoll(e.target.value)}
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 text-sm font-mono"
                  />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="min-h-[38px] px-4 text-xs font-medium text-white bg-[#603132] rounded-lg"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  onClick={() => setEditingStudent(null)}
                  className="min-h-[38px] px-4 text-xs text-slate-600 border border-[#E8E0D5] rounded-lg"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      {/* TAB 1B: STUDENT SCOREBOARD MANAGEMENT */}
      {!loading && tab === 'scoreboard' ? (
        <section className="space-y-4">
          <div className="rounded-xl border border-[#E8E0D5] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#603132] flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#FF9939]" />
                <span>Class 5E Student Scoreboard</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Assign scores, public display names, and badges. Emails and personal details stay hidden from other students.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#E8E0D5] bg-white">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E8E0D5] bg-[#FBF9F6] text-xs uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4 font-semibold">Rank</th>
                  <th className="py-3 px-4 font-semibold">Student</th>
                  <th className="py-3 px-4 font-semibold">Public Name</th>
                  <th className="py-3 px-4 font-semibold">Pages</th>
                  <th className="py-3 px-4 font-semibold">Points</th>
                  <th className="py-3 px-4 font-semibold">Badge</th>
                  <th className="py-3 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2ECE3]">
                {scoreboard.map((entry) => (
                  <tr key={entry.student_id} className="hover:bg-[#FBF9F6]">
                    <td className="py-3 px-4 font-bold text-[#603132] tabular-nums">#{entry.rank}</td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <UserAvatar
                          name={entry.display_name}
                          photoUrl={entry.profile_photo_url ? resolveApiUrl(entry.profile_photo_url) : null}
                          size="sm"
                        />
                        <div>
                          <p className="font-medium text-slate-800">{entry.display_name}</p>
                          <p className="text-xs text-slate-500 font-mono">Roll {entry.roll_number}</p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-sm font-medium text-[#603132]">{entry.public_name}</td>
                    <td className="py-3 px-4 text-xs text-slate-600 tabular-nums">
                      {entry.approved_pages_count} pages ({entry.approved_submissions_count} uploads)
                    </td>
                    <td className="py-3 px-4 font-bold text-[#128807] tabular-nums">{entry.score_points} pts</td>
                    <td className="py-3 px-4 text-xs">
                      {entry.badge_title ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold">
                          {entry.badge_title}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingScoreStudent(entry);
                          setScoreAliasInput(entry.display_alias || '');
                          setScorePointsInput(String(entry.score_points));
                          setScoreBadgeInput(entry.badge_title || '');
                          setScoreNoteInput(entry.admin_note || '');
                        }}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#603132] border border-[#E8E0D5] hover:bg-[#FAF8F5] rounded-lg"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Score / Edit</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {editingScoreStudent ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSavingScore(true);
                try {
                  const pts = Math.max(0, Number(scorePointsInput) || 0);
                  await api.updateStudentScore(editingScoreStudent.student_id, {
                    display_alias: scoreAliasInput.trim() || null,
                    score_points: pts,
                    badge_title: scoreBadgeInput.trim() || null,
                    admin_note: scoreNoteInput.trim() || null,
                  });
                  setEditingScoreStudent(null);
                  onToast('success', 'Student scoreboard updated.');
                  await loadAllAdminData();
                } catch (err) {
                  onToast('error', err instanceof Error ? err.message : 'Failed to update student score');
                } finally {
                  setSavingScore(false);
                }
              }}
              className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4 max-w-lg"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#603132]">
                  Scoreboard Settings — {editingScoreStudent.display_name}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingScoreStudent(null)}
                  className="text-xs text-slate-500 hover:text-slate-700"
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Public Display Name (optional)
                  </label>
                  <input
                    type="text"
                    value={scoreAliasInput}
                    onChange={(e) => setScoreAliasInput(e.target.value)}
                    placeholder={editingScoreStudent.display_name}
                    className="w-full min-h-[38px] rounded-lg border border-[#E8E0D5] px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Score Points</label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    value={scorePointsInput}
                    onChange={(e) => setScorePointsInput(e.target.value)}
                    className="w-full min-h-[38px] rounded-lg border border-[#E8E0D5] px-3 py-1.5 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Badge Title (optional)</label>
                <input
                  type="text"
                  value={scoreBadgeInput}
                  onChange={(e) => setScoreBadgeInput(e.target.value)}
                  placeholder="e.g. Neat Notebook Star"
                  className="w-full min-h-[38px] rounded-lg border border-[#E8E0D5] px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Private Admin Note</label>
                <input
                  type="text"
                  value={scoreNoteInput}
                  onChange={(e) => setScoreNoteInput(e.target.value)}
                  placeholder="Visible to admin only"
                  className="w-full min-h-[38px] rounded-lg border border-[#E8E0D5] px-3 py-1.5 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={savingScore}
                className="min-h-[40px] rounded-lg bg-[#603132] px-4 py-2 text-xs font-semibold text-white hover:bg-[#4A2526] disabled:opacity-50"
              >
                {savingScore ? 'Saving…' : 'Save Scoreboard Entry'}
              </button>
            </form>
          ) : null}
        </section>
      ) : null}

      {/* TAB 1C: LIVE APP & WEBSITE CONTROL (NO-CODE CMS) */}
      {!loading && tab === 'live_control' ? (
        <LiveControlPanel
          config={appConfig ?? DEFAULT_LIVE_APP_CONFIG}
          subjects={subjects}
          onConfigSaved={(next) => onConfigSaved?.(next)}
          onToast={onToast}
        />
      ) : null}

      {/* TAB 2: TASKS & MERGE DUPLICATES */}
      {!loading && tab === 'tasks' ? (
        <section className="space-y-6">
          <form
            onSubmit={handleMergeTasks}
            className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-[#603132] inline-flex items-center gap-2">
                <GitMerge className="w-4 h-4 text-[#603132]" />
                <span>Merge Duplicate Task Records</span>
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Moves all student submissions and reports from a duplicate task into the main task while preserving an audit record.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label htmlFor="merge-source" className="block text-xs font-medium text-slate-700">
                  Duplicate Task (Source)
                </label>
                <select
                  id="merge-source"
                  value={sourceTaskId}
                  onChange={(e) => setSourceTaskId(e.target.value)}
                  className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-3 text-xs"
                >
                  <option value="">— Select duplicate task —</option>
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.subject_short_name} · {formatAcademicDate(t.academic_date)} · {t.title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="merge-target" className="block text-xs font-medium text-slate-700">
                  Keep Task (Target)
                </label>
                <select
                  id="merge-target"
                  value={targetTaskId}
                  onChange={(e) => setTargetTaskId(e.target.value)}
                  className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-3 text-xs"
                >
                  <option value="">— Select primary task —</option>
                  {tasks
                    .filter((t) => t.id !== sourceTaskId)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.subject_short_name} · {formatAcademicDate(t.academic_date)} · {t.title}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label htmlFor="merge-reason" className="block text-xs font-medium text-slate-700">
                  Reason (optional)
                </label>
                <input
                  id="merge-reason"
                  type="text"
                  value={mergeReason}
                  onChange={(e) => setMergeReason(e.target.value)}
                  placeholder="e.g. Same exercise uploaded twice"
                  className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 text-xs"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={!sourceTaskId || !targetTaskId}
              className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-45"
            >
              Merge Duplicate into Target
            </button>
          </form>

          <div className="rounded-xl border border-[#E8E0D5] bg-white overflow-x-auto">
            {selectedTaskIds.length > 0 ? (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-[#E8E0D5] bg-[#FAF8F5] px-4 py-3">
                <p className="text-xs font-medium text-[#603132]">{selectedTaskIds.length} task{selectedTaskIds.length === 1 ? '' : 's'} selected</p>
                <button type="button" onClick={() => setConfirmBulkDeleteTasks(true)} disabled={selectedTaskIds.length > 100} className="min-h-[38px] inline-flex items-center justify-center gap-2 rounded-lg bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50">
                  <Trash2 className="w-4 h-4" /> Permanently delete selected
                </button>
              </div>
            ) : null}
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E8E0D5] bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">
                    <input type="checkbox" aria-label="Select all tasks" checked={allTasksSelected} onChange={(event) => setSelectedTaskIds(event.target.checked ? tasks.map((task) => task.id) : [])} className="h-4 w-4 accent-[#603132]" />
                  </th>
                  <th className="py-3 px-4">Academic Date</th>
                  <th className="py-3 px-4">Subject</th>
                  <th className="py-3 px-4">Task Title</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Uploads / Selected</th>
                  <th className="py-3 px-4 text-right">Admin actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2ECE3]">
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td className="py-3 px-4">
                      <input type="checkbox" aria-label={`Select ${t.title}`} checked={selectedTaskIds.includes(t.id)} onChange={(event) => setSelectedTaskIds((current) => event.target.checked ? [...new Set([...current, t.id])] : current.filter((id) => id !== t.id))} className="h-4 w-4 accent-[#603132]" />
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums whitespace-nowrap">
                      {formatAcademicDate(t.academic_date)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{t.subject_short_name}</td>
                    <td className="py-3 px-4 font-medium text-[#603132]">{t.title}</td>
                    <td className="py-3 px-4">
                      <TaskStatusText status={t.status} />
                    </td>
                    <td className="py-3 px-4 text-right text-xs text-slate-600 tabular-nums">
                      {t.submission_count} uploads · {t.selected_pages_count} selected
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button type="button" aria-label={`Edit ${t.title}`} title="Edit task" onClick={() => startEditTask(t)} className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-[#E8E0D5] text-[#603132] hover:bg-[#FAF8F5]"><Pencil className="w-4 h-4" /></button>
                      <button type="button" aria-label={`Permanently delete ${t.title}`} title="Permanently delete task and related records" onClick={() => setConfirmDeleteTask(t)} className="ml-2 inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-red-200 text-red-700 hover:bg-red-50"><Trash2 className="w-4 h-4" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* TAB 3: REPORTS & SUBMISSION MODERATION */}
      {!loading && tab === 'moderation' ? (
        <section className="space-y-6">
          <div className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F2ECE3]">
              <h3 className="text-sm font-semibold text-[#603132] inline-flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-700" />
                <span>Student Reports ({reports.length})</span>
              </h3>
            </div>
            {reports.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No student reports have been submitted.</p>
            ) : (
              <div className="divide-y divide-[#F2ECE3]">
                {reports.map((rep) => (
                  <div
                    key={rep.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[#603132]">
                        {rep.subject_name} · {rep.task_title}
                      </p>
                      <p className="text-xs text-slate-600">
                        Reason: <span className="font-medium">{rep.reason_category.replace(/_/g, ' ')}</span> —{' '}
                        {rep.details}
                      </p>
                      <p className="text-[11px] text-slate-400 tabular-nums">
                        Reported by {rep.reported_by_name} · {formatIstTimestamp(rep.created_at)} · Status:{' '}
                        <span className="font-medium text-slate-600">{rep.status}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {rep.status !== 'resolved' ? (
                        <button
                          type="button"
                          onClick={() => handleReviewReport(rep, 'resolved')}
                          className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-[#128807] hover:bg-[#0E6E05] rounded-lg"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Resolve</span>
                        </button>
                      ) : null}
                      {rep.status === 'open' ? (
                        <button
                          type="button"
                          onClick={() => handleReviewReport(rep, 'dismissed')}
                          className="min-h-[34px] px-2.5 py-1 text-xs text-slate-600 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg"
                        >
                          Dismiss
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F2ECE3]">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#603132]">
                    Upload Inbox ({pendingInboxCount} awaiting review · {submissions.length} total)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Preview uploaded pages, check exact photo duplicates or page conflicts, and approve to auto-publish into the notebook.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                    <input type="checkbox" aria-label="Select all submissions" checked={allSubmissionsSelected} onChange={(event) => setSelectedSubmissionIds(event.target.checked ? submissions.map((sub) => sub.id) : [])} className="h-4 w-4 accent-[#603132]" />
                    Select all
                  </label>
                  {selectedSubmissionIds.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleBulkApproveSubmissions()}
                        disabled={bulkApproving || selectedSubmissionIds.length > 50}
                        className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg bg-[#128807] px-3 text-xs font-semibold text-white hover:bg-[#0E6E05] disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{bulkApproving ? 'Publishing…' : `Bulk Approve (${selectedSubmissionIds.length})`}</span>
                      </button>
                      <button type="button" onClick={() => setConfirmBulkDeleteSubs(true)} disabled={selectedSubmissionIds.length > 100} className="min-h-[36px] inline-flex items-center gap-2 rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50">
                        <Trash2 className="w-3.5 h-3.5" /> Delete selected ({selectedSubmissionIds.length})
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
              {conflictSub ? (
                <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-amber-950">
                  <div>
                    <strong>Page Conflict on {conflictSub.submission.contributor_name}&apos;s upload:</strong> {conflictSub.message}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleApproveSubmission(conflictSub.submission, 'shift')}
                      className="px-2.5 py-1 rounded bg-[#603132] text-white font-semibold hover:bg-[#4A2526]"
                    >
                      Shift Existing Forward
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApproveSubmission(conflictSub.submission, 'replace')}
                      className="px-2.5 py-1 rounded bg-amber-700 text-white font-semibold hover:bg-amber-800"
                    >
                      Replace Existing Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => setConflictSub(null)}
                      className="px-2 py-1 rounded border border-amber-300 bg-white text-amber-900"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
            {submissions.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No submissions recorded yet.</p>
            ) : (
              <div className="divide-y divide-[#F2ECE3]">
                {submissions.map((sub) => {
                  const isExpanded = expandedSubId === sub.id;
                  const dupRep = duplicateReports[sub.id];
                  return (
                  <div key={sub.id} className="p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <input type="checkbox" aria-label={`Select submission from ${sub.contributor_name}`} checked={selectedSubmissionIds.includes(sub.id)} onChange={(event) => setSelectedSubmissionIds((current) => event.target.checked ? [...new Set([...current, sub.id])] : current.filter((id) => id !== sub.id))} className="mt-1 h-4 w-4 shrink-0 accent-[#603132]" />
                        <div>
                          <p className="text-sm font-semibold text-[#603132] flex flex-wrap items-center gap-2">
                            <span>{sub.subject_short_name} · {sub.chapter_title || sub.task_title}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                              sub.status === 'approved' || sub.status === 'finalized'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : sub.status === 'changes_requested'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {sub.status.replace(/_/g, ' ')}
                            </span>
                            {sub.is_hidden ? (
                              <span className="text-xs text-red-700 font-medium">(Hidden)</span>
                            ) : null}
                          </p>
                          <p className="text-xs text-slate-500 tabular-nums">
                            {sub.contributor_name} (Roll {sub.contributor_roll}) · {sub.pages.length} pages ·{' '}
                            {formatIstTimestamp(sub.submitted_at)}
                          </p>
                          {sub.review_note ? (
                            <p className="mt-1 text-xs text-amber-800">Note: {sub.review_note}</p>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleToggleExpandSubmission(sub)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#603132] border border-[#E8E0D5] hover:bg-[#FAF8F5] rounded-lg"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{isExpanded ? 'Hide Preview' : 'Preview & Check'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={approvingSubmissionId === sub.id || sub.is_hidden || sub.pages.length === 0}
                          title={sub.pages.length === 0 ? 'No saved page records are available for this submission.' : undefined}
                          onClick={() => void handleApproveSubmission(sub)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-[#128807] hover:bg-[#0E6E05] rounded-lg disabled:opacity-45"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{approvingSubmissionId === sub.id ? 'Publishing…' : 'Approve & Publish'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRequestCorrections(sub)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 border border-amber-200 hover:bg-amber-50 rounded-lg"
                        >
                          <span>Request Fix</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleHideSubmission(sub)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg"
                        >
                          {sub.is_hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                          <span>{sub.is_hidden ? 'Unhide' : 'Hide'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSub(sub)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>

                    {isExpanded ? (
                      <div className="rounded-xl border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-3">
                        {dupRep && (dupRep.exactFileMatches.length > 0 || dupRep.pageNumberConflicts.length > 0 || dupRep.reservedNumberMatches.length > 0) ? (
                          <div className="space-y-1.5 text-xs">
                            {dupRep.exactFileMatches.map((m) => (
                              <div key={m.pageId} className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-red-900">
                                <strong>Exact Photo Duplicate:</strong> {m.originalFilename} matches an earlier upload by {m.matchingContributorName}.
                              </div>
                            ))}
                            {dupRep.pageNumberConflicts.map((c) => (
                              <div key={c.pageId} className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-amber-900">
                                <strong>Page Conflict:</strong> Requested Pg #{c.requestedNumber} already exists in this subject{c.existingChapterTitle ? ` (${c.existingChapterTitle})` : ''}.
                              </div>
                            ))}
                            {dupRep.reservedNumberMatches.map((r) => (
                              <div key={r.pageId} className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-emerald-900">
                                <strong>Fulfills Reservation:</strong> Matches reserved Pg #{r.notebookPageNumber}{r.label ? ` (${r.label})` : ''}.
                              </div>
                            ))}
                          </div>
                        ) : dupRep ? (
                          <p className="text-xs text-emerald-700 font-medium">No exact photo duplicates or page-number conflicts detected.</p>
                        ) : (
                          <p className="text-xs text-slate-500">Checking duplicates and page numbers…</p>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                          {sub.pages.map((pg, idx) => (
                            <div key={pg.id} className="rounded-lg border border-[#E8E0D5] bg-white p-1.5 space-y-1">
                              <div className="aspect-[3/4] rounded bg-slate-50 overflow-hidden flex items-center justify-center">
                                {pg.signed_url ? (
                                  <img
                                    src={pg.signed_url}
                                    alt={`Page ${idx + 1}`}
                                    style={{ transform: `rotate(${pg.rotation}deg)` }}
                                    className="max-h-full max-w-full object-contain"
                                  />
                                ) : (
                                  <span className="text-[10px] text-slate-400">No preview</span>
                                )}
                              </div>
                              <p className="text-[10px] font-mono text-center text-[#603132]">
                                {pg.notebook_page_number ? `Pg #${pg.notebook_page_number}` : `Upload #${idx + 1}`}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
                })}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* TAB 4: CLASS 5 SETTINGS & SUBJECTS */}
      {!loading && tab === 'class_subjects' ? (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleSaveClassSettings}
            className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-[#603132] inline-flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#603132]" />
              <span>Class 5E Invite Code &amp; Archive Settings</span>
            </h3>

            <div>
              <label htmlFor="admin-invite-code" className="block text-xs font-medium text-slate-700">
                Private Class 5E Invite Code
              </label>
              <input
                id="admin-invite-code"
                type="text"
                required
                minLength={4}
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 text-sm font-mono"
              />
            </div>

            <div>
              <label htmlFor="admin-academic-year" className="block text-xs font-medium text-slate-700">
                Academic Year
              </label>
              <input
                id="admin-academic-year"
                type="text"
                required
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 text-sm"
              />
            </div>

            <div>
              <label htmlFor="admin-class-desc" className="block text-xs font-medium text-slate-700">
                Class Archive Description
              </label>
              <textarea
                id="admin-class-desc"
                rows={2}
                value={classDescription}
                onChange={(e) => setClassDescription(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={savingClass}
              className="min-h-[42px] px-4 py-2 text-sm font-medium text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-50"
            >
              {savingClass ? 'Saving...' : 'Save Class Settings'}
            </button>
          </form>

          <div className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[#603132]">
              Configured Class 5E Subjects ({subjects.length})
            </h3>
            <p className="text-xs text-slate-500">
              Add new subjects or toggle active subjects for daily work and digital notebooks.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newSubjectName.trim()) return;
                setAddingSubject(true);
                try {
                  const res = await api.createSubject({
                    name: newSubjectName.trim(),
                    short_name: newSubjectShort.trim() || newSubjectName.trim().slice(0, 12),
                  });
                  setNewSubjectName('');
                  setNewSubjectShort('');
                  await onRefreshSubjects();
                  onToast('success', `Subject "${res.subject.name}" added.`);
                } catch (err) {
                  onToast('error', err instanceof Error ? err.message : 'Failed to add subject');
                } finally {
                  setAddingSubject(false);
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2"
            >
              <input
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={newSubjectName}
                onChange={(e) => setNewSubjectName(e.target.value)}
                placeholder="New subject name (e.g. Sanskrit)"
                className="min-h-[38px] px-3 py-1.5 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
              />
              <input
                type="text"
                maxLength={20}
                value={newSubjectShort}
                onChange={(e) => setNewSubjectShort(e.target.value)}
                placeholder="Short name (e.g. Sanskrit)"
                className="min-h-[38px] px-3 py-1.5 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
              />
              <button
                type="submit"
                disabled={addingSubject || newSubjectName.trim().length < 2}
                className="min-h-[38px] px-4 py-1.5 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-50"
              >
                {addingSubject ? 'Adding…' : '+ Add Subject'}
              </button>
            </form>
            <div className="divide-y divide-[#F2ECE3] border-t border-[#F2ECE3]">
              {subjects.map((s) => (
                <div key={s.id} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-[#603132]">{s.name}</p>
                      <p className="text-xs text-slate-500 font-mono">{s.code} · {s.short_name}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (editingSubjectId === s.id) {
                            setEditingSubjectId(null);
                          } else {
                            setEditingSubjectId(s.id);
                            setEditSubjName(s.name);
                            setEditSubjShort(s.short_name);
                          }
                        }}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 text-xs font-medium text-[#603132] border border-[#E8E0D5] rounded-lg hover:bg-[#FBF9F6]"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>{editingSubjectId === s.id ? 'Cancel' : 'Edit'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.updateSubject(s.id, { is_active: !s.is_active });
                          await onRefreshSubjects();
                          onToast('success', `${s.short_name} updated.`);
                        }}
                        className="min-h-[34px] px-2.5 text-xs font-medium text-slate-600 border border-[#E8E0D5] rounded-lg hover:bg-slate-50"
                      >
                        {s.is_active ? 'Active' : 'Inactive'}
                      </button>
                    </div>
                  </div>
                  {editingSubjectId === s.id ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setSavingSubject(true);
                        try {
                          await api.updateSubject(s.id, {
                            name: editSubjName.trim(),
                            short_name: editSubjShort.trim(),
                          });
                          setEditingSubjectId(null);
                          await onRefreshSubjects();
                          onToast('success', 'Subject details updated.');
                        } catch (err) {
                          onToast('error', err instanceof Error ? err.message : 'Failed to update subject');
                        } finally {
                          setSavingSubject(false);
                        }
                      }}
                      className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1"
                    >
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={editSubjName}
                        onChange={(e) => setEditSubjName(e.target.value)}
                        placeholder="Subject name"
                        className="min-h-[34px] px-2.5 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
                      />
                      <input
                        type="text"
                        required
                        minLength={1}
                        value={editSubjShort}
                        onChange={(e) => setEditSubjShort(e.target.value)}
                        placeholder="Short name"
                        className="min-h-[34px] px-2.5 text-xs border border-[#E8E0D5] rounded-lg bg-[#FBF9F6]"
                      />
                      <button
                        type="submit"
                        disabled={savingSubject}
                        className="min-h-[34px] px-3 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-50"
                      >
                        {savingSubject ? 'Saving…' : 'Save Subject'}
                      </button>
                    </form>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {/* TAB 5: AUDIT HISTORY */}
      {!loading && tab === 'audit' ? (
        <section className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-[#F2ECE3]">
            <h3 className="text-sm font-semibold text-[#603132]">
              Owner Audit Trail (IST)
            </h3>
            <p className="text-xs text-slate-500">
              Chronological record of student approvals, academic date edits, page selections, merges, and PDF publications.
            </p>
          </div>
          {auditLogs.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No audit entries recorded yet.</p>
          ) : (
            <div className="divide-y divide-[#F2ECE3]">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-5 py-3.5 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#603132]">
                      {log.action.replace(/_/g, ' ')}
                    </span>
                    <span className="text-slate-400 tabular-nums">
                      {formatIstTimestamp(log.created_at)}
                    </span>
                  </div>
                  <p className="text-slate-600">
                    By {log.actor_name} · Entity: <span className="font-mono">{log.entity_type}</span>
                    {log.note ? ` · ${log.note}` : ''}
                  </p>
                  {log.previous_value || log.new_value ? (
                    <p className="font-mono text-[11px] text-slate-500 break-all">
                      {log.previous_value ? `Before: ${JSON.stringify(log.previous_value)}` : ''}{' '}
                      {log.new_value ? `→ After: ${JSON.stringify(log.new_value)}` : ''}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          {hasMoreAudit ? (
            <div className="border-t border-[#F2ECE3] p-4 text-center">
              <button type="button" onClick={handleLoadMoreAudit} disabled={loadingAudit} className="min-h-[40px] px-4 rounded-lg border border-[#E8E0D5] text-sm disabled:opacity-50">
                {loadingAudit ? 'Loading older history…' : 'Load Older History'}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      <ConfirmDialog
        open={confirmBulkDeleteTasks}
        title={`Permanently delete ${selectedTaskIds.length} selected task${selectedTaskIds.length === 1 ? '' : 's'}?`}
        message={`This permanently removes each selected task, its submissions and stored photos, notebook selections and version history, related reports, and compiled PDFs containing the selected work. Each task deletion is recorded in audit history. This cannot be undone.`}
        confirmLabel={`Delete ${selectedTaskIds.length} task${selectedTaskIds.length === 1 ? '' : 's'} permanently`}
        destructive={true}
        busy={deletingTasks}
        onConfirm={handleConfirmBulkDeleteTasks}
        onCancel={() => setConfirmBulkDeleteTasks(false)}
      />

      <ConfirmDialog
        open={confirmBulkDeleteSubs}
        title={`Permanently delete ${selectedSubmissionIds.length} selected submission${selectedSubmissionIds.length === 1 ? '' : 's'}?`}
        message="This permanently removes the selected work uploads, their stored page photos, and reports attached to those submissions. Notebook version history stays in the audit trail, with removed page references cleared. This cannot be undone."
        confirmLabel={`Delete ${selectedSubmissionIds.length} submission${selectedSubmissionIds.length === 1 ? '' : 's'} permanently`}
        destructive={true}
        busy={deletingSubs}
        onConfirm={handleConfirmBulkDeleteSubmissions}
        onCancel={() => setConfirmBulkDeleteSubs(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteTask)}
        title="Permanently delete this task and all related records?"
        message={confirmDeleteTask
          ? `This permanently removes “${confirmDeleteTask.title}” (${formatAcademicDate(confirmDeleteTask.academic_date)}), all submissions and stored photos, notebook selections and version history, reports, and compiled PDFs that contain this task. The action is recorded in audit history and cannot be undone.`
          : ''}
        confirmLabel="Delete task and related records"
        destructive={true}
        busy={deletingTask}
        onConfirm={handleConfirmDeleteTask}
        onCancel={() => setConfirmDeleteTask(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteSub)}
        title="Permanently remove submission?"
        message={
          confirmDeleteSub
            ? `This will permanently delete ${confirmDeleteSub.contributor_name}'s submission (${confirmDeleteSub.pages.length} page photos) from storage and record this removal in the audit log.`
            : ''
        }
        confirmLabel="Permanently Delete"
        destructive={true}
        busy={deletingSub}
        onConfirm={handleConfirmDeleteSubmission}
        onCancel={() => setConfirmDeleteSub(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmRemoveStudent)}
        title="Remove this student account and personal data?"
        message={confirmRemoveStudent
          ? `This revokes ${confirmRemoveStudent.display_name}'s sign-in and clears their email, contact number, and profile photo. Their old submissions and audit history remain linked to an anonymized record. The owner account cannot be removed.`
          : ''}
        confirmLabel="Remove & Anonymize"
        destructive={true}
        busy={removingStudent}
        onConfirm={handleRemoveStudent}
        onCancel={() => setConfirmRemoveStudent(null)}
      />

      <PdfStudioModal
        open={pdfStudioOpen}
        user={user}
        subjects={subjects}
        onClose={() => setPdfStudioOpen(false)}
        onToast={onToast}
      />
    </div>
  );
}
