import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileText,
  RefreshCw,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  PdfArchiveRecord,
  PdfArchiveType,
  PdfCompilationPayload,
  StudentProfile,
  SubjectRecord,
} from '../types/classwork';
import { api } from '../services/api';
import { formatAcademicDate, formatIstTimestamp, getTodayIstDate } from '../utils/academicDate';
import { formatBytes } from '../utils/notebookRules';
import { generateClassworkPdf, type GeneratedPdfResult } from '../utils/pdfGenerator';

export function PdfStudioModal({
  open,
  user,
  subjects,
  defaultDate,
  defaultSubjectId,
  onClose,
  onToast,
}: {
  open: boolean;
  user: StudentProfile;
  subjects: SubjectRecord[];
  defaultDate?: string;
  defaultSubjectId?: string;
  onClose: () => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const isOwner = user.role === 'owner';
  const [pdfType, setPdfType] = useState<PdfArchiveType>('daily_combined');
  const [academicDate, setAcademicDate] = useState(defaultDate || getTodayIstDate());
  const [subjectId, setSubjectId] = useState(defaultSubjectId || subjects[0]?.id || '');

  const [archives, setArchives] = useState<PdfArchiveRecord[]>([]);
  const [loadingArchives, setLoadingArchives] = useState(false);

  const [payload, setPayload] = useState<PdfCompilationPayload | null>(null);
  const [generated, setGenerated] = useState<GeneratedPdfResult | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [progress, setProgress] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultDate) setAcademicDate(defaultDate);
  }, [defaultDate]);

  useEffect(() => {
    if (defaultSubjectId) setSubjectId(defaultSubjectId);
  }, [defaultSubjectId]);

  useEffect(() => {
    if (!open) return;
    loadArchives();
  }, [open]);

  useEffect(() => {
    return () => {
      if (generated?.previewUrl) URL.revokeObjectURL(generated.previewUrl);
    };
  }, [generated]);

  async function loadArchives() {
    setLoadingArchives(true);
    try {
      const res = await api.listPdfArchives();
      setArchives(res.archives);
    } catch {
      setArchives([]);
    } finally {
      setLoadingArchives(false);
    }
  }

  async function handleGeneratePreview() {
    setError(null);
    setGenerating(true);
    setProgress(3);
    setStatusMessage('Preparing selected notebook pages...');

    if (generated?.previewUrl) {
      URL.revokeObjectURL(generated.previewUrl);
      setGenerated(null);
    }

    try {
      const compPayload = await api.getPdfCompilationPayload({
        pdfType,
        academicDate: pdfType === 'daily_combined' ? academicDate : null,
        subjectId: pdfType === 'subject_notebook' ? subjectId : null,
      });
      setPayload(compPayload);

      if (compPayload.entries.length === 0) {
        setError(
          'No explicitly selected notebook pages exist for this scope yet. Open a task in Digital Notebook and select clear pages first.'
        );
        return;
      }

      const result = await generateClassworkPdf(compPayload, (msg, pct) => {
        setStatusMessage(msg);
        setProgress(pct);
      });
      setGenerated(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PDF generation failed';
      setError(msg);
      onToast('error', msg);
    } finally {
      setGenerating(false);
    }
  }

  async function handlePublishPdf() {
    if (!generated || !payload) return;
    setPublishing(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('pdf', generated.blob, generated.filename);
      fd.append('pdfType', payload.pdfType);
      fd.append('title', payload.title);
      if (payload.academicDate) fd.append('academicDate', payload.academicDate);
      if (payload.pdfType === 'subject_notebook' && subjectId) fd.append('subjectId', subjectId);
      fd.append('pageCount', String(generated.pageCount));
      fd.append('taskCount', String(generated.taskCount));
      fd.append('missingPagesCount', String(generated.missingPagesCount));
      fd.append('generationWarnings', JSON.stringify(generated.warnings));

      const res = await api.publishPdfArchive(fd);
      onToast(
        'success',
        `Published ${res.archive.title} (v${res.archive.version_number}) to Class 5E PDF Archive.`
      );
      await loadArchives();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to publish PDF';
      setError(msg);
      onToast('error', msg);
    } finally {
      setPublishing(false);
    }
  }

  async function handleToggleArchiveStatus(item: PdfArchiveRecord) {
    try {
      const nextStatus = item.status === 'published' ? 'archived' : 'published';
      await api.updatePdfArchiveStatus(item.id, nextStatus);
      onToast('success', `Marked "${item.title}" v${item.version_number} as ${nextStatus}.`);
      await loadArchives();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Status update failed');
    }
  }

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-studio-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 sm:p-6"
    >
      <div className="w-full max-w-6xl max-h-[92vh] flex flex-col rounded-2xl border border-[#E8E0D5] bg-[#FAF8F5] overflow-hidden shadow-xl">
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-[#E8E0D5] flex items-center justify-between gap-4">
          <div>
            <h2 id="pdf-studio-title" className="text-lg font-semibold text-[#603132]">
              Compile &amp; Publish A4 Notebook PDF
            </h2>
            <p className="text-xs text-slate-500">
              Compiles only pages explicitly selected in the Digital Notebook — preserving original aspect ratios for portrait &amp; landscape photos.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PDF studio"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] text-slate-600 hover:bg-slate-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
          {/* Owner Compilation Controls */}
          {isOwner ? (
            <section className="rounded-xl border border-[#E8E0D5] bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#603132]">
                    Compile &amp; Preview New Version
                  </h3>
                  <p className="text-xs text-slate-500">
                    Generate a live A4 preview first, verify warnings, then publish to make it downloadable for all Class 5E students.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      ['daily_combined', 'Daily Combined'],
                      ['subject_notebook', 'Subject Notebook'],
                      ['complete_class_notebook', 'Complete Class 5E'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setPdfType(val);
                        setError(null);
                      }}
                      className={`min-h-[36px] px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        pdfType === val
                          ? 'bg-white text-[#603132] shadow-xs'
                          : 'text-slate-600 hover:text-[#603132]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                {pdfType === 'daily_combined' ? (
                  <div>
                    <label htmlFor="pdf-date-picker" className="block text-xs font-medium text-slate-700">
                      Academic Date (IST)
                    </label>
                    <input
                      id="pdf-date-picker"
                      type="date"
                      value={academicDate}
                      onChange={(e) => setAcademicDate(e.target.value)}
                      className="mt-1 min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                ) : null}

                {pdfType === 'subject_notebook' ? (
                  <div className="min-w-[240px]">
                    <label htmlFor="pdf-subject-picker" className="block text-xs font-medium text-slate-700">
                      Class 5E Subject
                    </label>
                    <select
                      id="pdf-subject-picker"
                      value={subjectId}
                      onChange={(e) => setSubjectId(e.target.value)}
                      className="mt-1 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] bg-white px-3 py-2 text-sm"
                    >
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <button
                  type="button"
                  disabled={generating}
                  onClick={handleGeneratePreview}
                  className="min-h-[42px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-4 py-2 text-sm font-medium text-white hover:bg-[#4A2526] disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-4 h-4 ${generating ? 'animate-spin' : ''}`} />
                  <span>{generating ? 'Generating PDF...' : 'Generate Draft & Preview'}</span>
                </button>
              </div>

              {generating ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>{statusMessage}</span>
                    <span className="font-mono tabular-nums">{progress}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-[#603132] transition-all duration-150"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              ) : null}

              {error ? (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                  {error}
                </div>
              ) : null}

              {generated && payload ? (
                <div className="pt-4 border-t border-[#F2ECE3] space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-[#603132]">
                        Draft Ready: {payload.title} (v{payload.nextVersionNumber})
                      </p>
                      <p className="text-xs text-slate-500 tabular-nums">
                        {generated.pageCount} A4 pages · {generated.taskCount} tasks ·{' '}
                        {formatBytes(generated.blob.size)} · {generated.missingPagesCount} missing slots
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={generated.previewUrl}
                        download={generated.filename}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 border border-[#E8E0D5] rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Draft</span>
                      </a>
                      <button
                        type="button"
                        disabled={publishing}
                        onClick={handlePublishPdf}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg disabled:opacity-50 whitespace-nowrap"
                      >
                        <UploadCloud className="w-3.5 h-3.5" />
                        <span>
                          {publishing
                            ? 'Publishing...'
                            : `Publish v${payload.nextVersionNumber} to Archive`}
                        </span>
                      </button>
                    </div>
                  </div>

                  {generated.warnings.length > 0 ? (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 space-y-1.5">
                      <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Compilation Notices ({generated.warnings.length})</span>
                      </p>
                      <ul className="list-disc pl-5 text-xs text-amber-900/90 space-y-0.5">
                        {generated.warnings.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="rounded-xl border border-[#E8E0D5] overflow-hidden bg-slate-200 h-[440px]">
                    <iframe
                      title={`Preview of ${payload.title}`}
                      src={generated.previewUrl}
                      className="w-full h-full"
                    />
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Published & Versioned Archive List */}
          <section className="rounded-xl border border-[#E8E0D5] bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F2ECE3] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[#603132]">
                  Versioned PDF Archive ({archives.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Previous versions remain downloadable whenever the owner regenerates a notebook PDF.
                </p>
              </div>
              <button
                type="button"
                onClick={loadArchives}
                className="min-h-[36px] px-3 text-xs font-medium text-slate-600 border border-[#E8E0D5] rounded-lg hover:bg-slate-50"
              >
                Refresh
              </button>
            </div>

            {loadingArchives ? (
              <div className="p-6 text-sm text-slate-500">Loading published PDFs...</div>
            ) : archives.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No PDF versions have been published yet.
              </div>
            ) : (
              <div className="divide-y divide-[#F2ECE3]">
                {archives.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <FileText className="w-4 h-4 text-[#603132] shrink-0" />
                        <p className="text-sm font-semibold text-[#603132] truncate">
                          {item.title}
                        </p>
                        <span className="font-mono text-xs text-slate-500">
                          v{item.version_number}
                        </span>
                        <span
                          className={`text-xs font-medium ${
                            item.status === 'published' ? 'text-[#128807]' : 'text-slate-500'
                          }`}
                        >
                          · {item.status === 'published' ? 'Current Published' : 'Archived Version'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 tabular-nums">
                        <span>{item.page_count} A4 pages</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.task_count} tasks</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(item.file_size_bytes)}</span>
                        {item.academic_date ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Date {formatAcademicDate(item.academic_date)}</span>
                          </>
                        ) : null}
                        <span aria-hidden="true">·</span>
                        <span>Published {formatIstTimestamp(item.published_at)}</span>
                      </div>
                      {item.missing_pages_count > 0 ? (
                        <p className="mt-1 text-xs text-amber-700">
                          Note: {item.missing_pages_count} missing page slot(s) reported at publication.
                        </p>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {item.signed_url ? (
                        <a
                          href={`${item.signed_url}${item.signed_url.includes('?') ? '&' : '?'}download=1`}
                          download
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#603132] bg-[#F5EFE6] hover:bg-[#EDE3D4] rounded-lg whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download PDF</span>
                        </a>
                      ) : null}
                      {isOwner ? (
                        <button
                          type="button"
                          onClick={() => handleToggleArchiveStatus(item)}
                          className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-600 border border-[#E8E0D5] hover:bg-slate-50 rounded-lg whitespace-nowrap"
                        >
                          {item.status === 'published' ? (
                            <>
                              <Archive className="w-3.5 h-3.5" />
                              <span>Archive</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Set Current</span>
                            </>
                          )}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>,
    document.body
  );
}
