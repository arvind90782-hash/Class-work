import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ApplicationDatabase } from './db/applicationDatabase.types.ts';
import { createSignedStorageUrl, resolveSafeStoragePath } from './security.ts';

export interface PrivateStorageService {
  uploadObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars' | 'student-avatars',
    storagePath: string,
    buffer: Buffer,
    contentType: string
  ): Promise<void>;
  getSignedUrl(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars' | 'student-avatars',
    storagePath: string,
    ttlSeconds?: number
  ): Promise<string>;
  readLocalObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars' | 'student-avatars',
    storagePath: string
  ): Promise<Buffer | null>;
  deleteObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars' | 'student-avatars',
    storagePath: string
  ): Promise<void>;
  deleteObjects(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[]
  ): Promise<void>;
}

export class LocalPrivateStorageService implements PrivateStorageService {
  private readonly baseDir: string;

  public static resolveDefaultStorageDir(): string {
    if (process.env.CLASSWORK_STORAGE_DIR) return process.env.CLASSWORK_STORAGE_DIR;
    if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      return path.join('/tmp', '.classwork_storage');
    }
    try {
      const defaultDir = path.resolve(process.cwd(), '.classwork_storage');
      fs.mkdirSync(defaultDir, { recursive: true });
      return defaultDir;
    } catch {
      return path.join('/tmp', '.classwork_storage');
    }
  }

  constructor(baseDir?: string) {
    this.baseDir = baseDir || LocalPrivateStorageService.resolveDefaultStorageDir();
    fs.mkdirSync(path.join(this.baseDir, 'notebook-pages'), { recursive: true });
    fs.mkdirSync(path.join(this.baseDir, 'pdf-archives'), { recursive: true });
    fs.mkdirSync(path.join(this.baseDir, 'student-avatars'), { recursive: true });
  }

  async uploadObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string,
    buffer: Buffer
  ): Promise<void> {
    const fullPath = resolveSafeStoragePath(this.baseDir, bucket, storagePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buffer);
  }

  async getSignedUrl(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string,
    ttlSeconds: number = 3600
  ): Promise<string> {
    return createSignedStorageUrl(bucket, storagePath, ttlSeconds);
  }

  async readLocalObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string
  ): Promise<Buffer | null> {
    const fullPath = resolveSafeStoragePath(this.baseDir, bucket, storagePath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath);
  }

  async deleteObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string
  ): Promise<void> {
    const fullPath = resolveSafeStoragePath(this.baseDir, bucket, storagePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  }

  async deleteObjects(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[]
  ): Promise<void> {
    for (const storagePath of storagePaths) await this.deleteObject(bucket, storagePath);
  }
}

export class SupabasePrivateStorageService implements PrivateStorageService {
  private readonly client: SupabaseClient<ApplicationDatabase>;

  constructor(client: SupabaseClient<ApplicationDatabase>) {
    this.client = client;
  }

  async uploadObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string,
    buffer: Buffer,
    contentType: string
  ): Promise<void> {
    const { error } = await this.client.storage
      .from(bucket)
      .upload(storagePath, buffer, {
        contentType,
        upsert: false,
      });
    if (error) {
      throw new Error(`Supabase Storage upload failed: ${error.message}`);
    }
  }

  async getSignedUrl(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string,
    ttlSeconds: number = 3600
  ): Promise<string> {
    const { data, error } = await this.client.storage
      .from(bucket)
      .createSignedUrl(storagePath, ttlSeconds);
    if (error || !data?.signedUrl) {
      throw new Error(`Failed to generate signed URL: ${error?.message ?? 'unknown error'}`);
    }
    return data.signedUrl;
  }

  async readLocalObject(): Promise<Buffer | null> {
    return null;
  }

  async deleteObject(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePath: string
  ): Promise<void> {
    await this.deleteObjects(bucket, [storagePath]);
  }

  async deleteObjects(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[]
  ): Promise<void> {
    if (!storagePaths.length) return;
    const { error } = await this.client.storage.from(bucket).remove(storagePaths);
    if (error) {
      throw new Error(`Supabase Storage delete failed: ${error.message}`);
    }
  }
}
