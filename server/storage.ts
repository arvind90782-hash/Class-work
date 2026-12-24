import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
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
  getSignedUrls(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[],
    ttlSeconds?: number
  ): Promise<Record<string, string>>;
  createSignedUploadUrls?(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[]
  ): Promise<Record<string, string>>;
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

  async getSignedUrls(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[],
    ttlSeconds: number = 3600
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const p of storagePaths) {
      if (p) out[p] = createSignedStorageUrl(bucket, p, ttlSeconds);
    }
    return out;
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
  private readonly client: SupabaseClient;
  private readonly signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  private getCachedUrl(bucket: string, storagePath: string): string | null {
    const key = `${bucket}:${storagePath}`;
    const entry = this.signedUrlCache.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.signedUrlCache.delete(key);
      return null;
    }
    return entry.url;
  }

  private setCachedUrl(bucket: string, storagePath: string, url: string, ttlSeconds: number): void {
    if (this.signedUrlCache.size > 1500) {
      this.signedUrlCache.clear();
    }
    // Cache for at most half the TTL (capped at 20 min) so URLs never expire on the client
    const cacheMs = Math.min(20 * 60 * 1000, Math.max(30 * 1000, (ttlSeconds * 1000) / 2));
    this.signedUrlCache.set(`${bucket}:${storagePath}`, {
      url,
      expiresAt: Date.now() + cacheMs,
    });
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
    const cached = this.getCachedUrl(bucket, storagePath);
    if (cached) return cached;
    const { data, error } = await this.client.storage
      .from(bucket)
      .createSignedUrl(storagePath, ttlSeconds);
    if (error || !data?.signedUrl) {
      throw new Error(`Failed to generate signed URL: ${error?.message ?? 'unknown error'}`);
    }
    this.setCachedUrl(bucket, storagePath, data.signedUrl, ttlSeconds);
    return data.signedUrl;
  }

  async getSignedUrls(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[],
    ttlSeconds: number = 3600
  ): Promise<Record<string, string>> {
    const unique = [...new Set(storagePaths.filter(Boolean))];
    const out: Record<string, string> = {};
    const missing: string[] = [];

    for (const p of unique) {
      const cached = this.getCachedUrl(bucket, p);
      if (cached) out[p] = cached;
      else missing.push(p);
    }

    if (missing.length > 0) {
      const { data, error } = await this.client.storage
        .from(bucket)
        .createSignedUrls(missing, ttlSeconds);
      if (!error && Array.isArray(data)) {
        for (const item of data) {
          if (item.path && item.signedUrl) {
            out[item.path] = item.signedUrl;
            this.setCachedUrl(bucket, item.path, item.signedUrl, ttlSeconds);
          }
        }
      } else {
        // Fallback to individual signing if batch API is unavailable
        await Promise.all(
          missing.map(async (p) => {
            try {
              out[p] = await this.getSignedUrl(bucket, p, ttlSeconds);
            } catch {
              out[p] = '';
            }
          })
        );
      }
    }
    return out;
  }

  async readLocalObject(): Promise<Buffer | null> {
    return null;
  }

  async createSignedUploadUrls(
    bucket: 'notebook-pages' | 'pdf-archives' | 'student-avatars',
    storagePaths: string[]
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const unique = [...new Set(storagePaths.filter(Boolean))];
    await Promise.all(
      unique.map(async (p) => {
        const { data, error } = await this.client.storage.from(bucket).createSignedUploadUrl(p);
        if (error || !data?.signedUrl) {
          throw new Error(`Failed to create signed upload URL: ${error?.message ?? 'unknown error'}`);
        }
        out[p] = data.signedUrl;
      })
    );
    return out;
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
