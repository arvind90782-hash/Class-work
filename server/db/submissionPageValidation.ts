import { z } from 'zod';
import { normalizeRotation } from '../../src/utils/notebookRules.ts';

const submissionPageSchema = z.object({
  pageNumber: z.number().int().positive(),
  storageBucket: z.literal('notebook-pages'),
  storagePath: z.string().trim().min(1).max(1024),
  originalFilename: z.string().trim().min(1).max(140),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  fileSizeBytes: z.number().int().positive().max(15 * 1024 * 1024),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  rotation: z.number().finite(),
  displayPosition: z.number().int().positive().max(200).optional(),
  notebookPageNumber: z.number().int().positive().max(9999).nullable().optional(),
  fileHash: z.string().trim().regex(/^[a-fA-F0-9]{64}$/).nullable().optional(),
});

export type ValidSubmissionPage = z.infer<typeof submissionPageSchema> & {
  rotation: 0 | 90 | 180 | 270;
};

export function toSubmissionPageInsertRow(submissionId: string, page: ValidSubmissionPage) {
  return {
    submission_id: submissionId,
    page_number: page.pageNumber,
    storage_bucket: page.storageBucket,
    storage_path: page.storagePath,
    original_filename: page.originalFilename,
    mime_type: page.mimeType,
    file_size: page.fileSizeBytes,
    file_size_bytes: page.fileSizeBytes,
    width: page.width,
    height: page.height,
    rotation: page.rotation,
  };
}

/** Reject incomplete metadata before writing any database rows; never invent file metadata. */
export function validateSubmissionPages(value: unknown): ValidSubmissionPage[] {
  const pages = z.array(submissionPageSchema).min(1).max(60).parse(value);
  const seenPageNumbers = new Set<number>();
  for (const page of pages) {
    if (seenPageNumbers.has(page.pageNumber)) {
      throw new Error(`Duplicate submission page number: ${page.pageNumber}.`);
    }
    seenPageNumbers.add(page.pageNumber);
  }
  return pages.map((page) => ({ ...page, rotation: normalizeRotation(page.rotation) }));
}

export function validateUploadPageMetadata(value: unknown, expectedCount: number): Array<{
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  displayPosition?: number;
  notebookPageNumber?: number | null;
}> {
  const schema = z.array(z.object({
    width: z.number().int().positive().max(20_000),
    height: z.number().int().positive().max(20_000),
    rotation: z.number().finite(),
    displayPosition: z.number().int().positive().max(200).optional(),
    notebookPageNumber: z.number().int().positive().max(9999).nullable().optional(),
    fileHash: z.string().trim().regex(/^[a-fA-F0-9]{64}$/).nullable().optional(),
  })).length(expectedCount).max(60);
  const metadata = schema.parse(value);
  return metadata.map((page) => {
    const out: {
      width: number;
      height: number;
      rotation: 0 | 90 | 180 | 270;
      displayPosition?: number;
      notebookPageNumber?: number | null;
      fileHash?: string | null;
    } = {
      width: page.width,
      height: page.height,
      rotation: normalizeRotation(page.rotation),
    };
    if (page.displayPosition !== undefined) out.displayPosition = page.displayPosition;
    if (page.notebookPageNumber !== undefined) out.notebookPageNumber = page.notebookPageNumber;
    if (page.fileHash !== undefined) out.fileHash = page.fileHash;
    return out;
  });
}
