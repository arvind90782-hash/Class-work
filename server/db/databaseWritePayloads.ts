export interface ReportWriteInput {
  taskId: string;
  submissionId: string;
  submissionPageId?: string | null;
  reportedBy: string;
  reasonCategory: string;
  details: string;
}

export function toReportInsertRow(input: ReportWriteInput) {
  const details = input.details.trim();
  if (!details) throw new Error('A report description is required.');
  return {
    task_id: input.taskId,
    submission_id: input.submissionId,
    submission_page_id: input.submissionPageId ?? null,
    reporter_id: input.reportedBy,
    reported_by: input.reportedBy,
    reason: details,
    reason_category: input.reasonCategory,
    details,
  };
}

export interface PdfArchiveWriteInput {
  classId: string;
  pdfType: string;
  subjectId?: string | null;
  academicDate?: string | null;
  title: string;
  version: number;
  status: string;
  storageBucket: string;
  storagePath: string;
  fileSizeBytes: number;
  pageCount: number;
  taskCount: number;
  missingPagesCount: number;
  generationWarnings: string[];
  actorId: string;
}

export function toPdfArchiveInsertRow(input: PdfArchiveWriteInput) {
  const title = input.title.trim();
  if (!title) throw new Error('PDF archive title is required.');
  if (!Number.isSafeInteger(input.version) || input.version < 1) throw new Error('PDF archive version must be a positive integer.');
  if (!Number.isSafeInteger(input.fileSizeBytes) || input.fileSizeBytes < 1) throw new Error('PDF archive size must come from the generated file.');
  return {
    class_id: input.classId,
    pdf_type: input.pdfType,
    subject_id: input.subjectId ?? null,
    academic_date: input.academicDate ?? null,
    title,
    version: input.version,
    version_number: input.version,
    published_by: input.actorId,
    status: input.status,
    storage_bucket: input.storageBucket,
    storage_path: input.storagePath,
    file_size_bytes: input.fileSizeBytes,
    page_count: input.pageCount,
    task_count: input.taskCount,
    missing_pages_count: input.missingPagesCount,
    generation_warnings: input.generationWarnings,
    generated_by: input.actorId,
  };
}
