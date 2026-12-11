import { createClient } from '@supabase/supabase-js';
import type { ApplicationDatabase } from './applicationDatabase.types.ts';
import {
  LocalPrivateStorageService,
  SupabasePrivateStorageService,
  type PrivateStorageService,
} from '../storage.ts';
import { InMemoryClassworkRepository } from './memoryAdapter.ts';
import { isSqliteSupported, SqliteClassworkRepository } from './sqliteAdapter.ts';
import { SupabaseClassworkRepository } from './supabaseAdapter.ts';
import type { ClassworkRepository } from './types.ts';

export interface BackendServices {
  repo: ClassworkRepository;
  storage: PrivateStorageService;
  mode: 'supabase' | 'local_sqlite';
}

let cachedServices: BackendServices | null = null;
let initPromise: Promise<BackendServices> | null = null;

function isVercelRuntime(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function backendUnavailable(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 503 });
}

function createFallbackRepository(
  storage: LocalPrivateStorageService,
  missingEnvVars: string[],
  options?: { supabaseSchemaPending?: boolean; supabaseSchemaMessage?: string | null }
): ClassworkRepository {
  if (isSqliteSupported()) {
    try {
      return new SqliteClassworkRepository(storage, missingEnvVars, undefined, options);
    } catch (err) {
      console.warn('[Sangrah] SQLite repository initialization error, using in-memory archive:', err);
    }
  }
  return new InMemoryClassworkRepository(storage, missingEnvVars, options);
}

async function initializeBackendServices(): Promise<BackendServices> {
  try {
    const supabaseUrl = process.env.SUPABASE_URL?.trim();
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim();
    const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

    const missingEnvVars: string[] = [];
    if (!supabaseUrl) missingEnvVars.push('SUPABASE_URL');
    if (!supabaseAnonKey) missingEnvVars.push('SUPABASE_ANON_KEY');
    if (!supabaseServiceRoleKey) missingEnvVars.push('SUPABASE_SERVICE_ROLE_KEY');

    if (isVercelRuntime() && missingEnvVars.length > 0) {
      throw backendUnavailable(`Missing required Vercel environment variables: ${missingEnvVars.join(', ')}.`);
    }

    if (missingEnvVars.length === 0 && supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey) {
      const adminClient = createClient<ApplicationDatabase>(supabaseUrl, supabaseServiceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const storage = new SupabasePrivateStorageService(adminClient);
      const repo = new SupabaseClassworkRepository(
        supabaseUrl,
        supabaseAnonKey,
        supabaseServiceRoleKey,
        storage
      );

      try {
        const schemaCheck = await repo.verifySchemaReady();
        if (schemaCheck.ok) {
          await repo.syncEnvOwnerIfConfigured();
          cachedServices = { repo, storage, mode: 'supabase' };
          return cachedServices;
        }

        if (isVercelRuntime()) {
          throw backendUnavailable(`Supabase is connected, but its schema is not ready: ${schemaCheck.reason}`);
        }
        console.warn(
          `[Sangrah] Supabase credentials detected, but required database schema is not yet applied (${schemaCheck.reason}). Using local storage for development until the migration is executed.`
        );
        const localStorage = new LocalPrivateStorageService();
        const localRepo = createFallbackRepository(localStorage, [], {
          supabaseSchemaPending: true,
          supabaseSchemaMessage: schemaCheck.reason ?? null,
        });
        cachedServices = { repo: localRepo, storage: localStorage, mode: 'local_sqlite' };
        return cachedServices;
      } catch (err) {
        if (isVercelRuntime()) {
          throw backendUnavailable(
            `Unable to initialize the Supabase backend: ${err instanceof Error ? err.message : 'unknown error'}`
          );
        }
        const reason = err instanceof Error ? err.message : 'Unable to connect to Supabase';
        console.warn(
          `[Sangrah] Supabase initialization check failed (${reason}). Falling back cleanly to local/memory archive.`
        );
        const localStorage = new LocalPrivateStorageService();
        const localRepo = createFallbackRepository(localStorage, [], {
          supabaseSchemaPending: true,
          supabaseSchemaMessage: reason,
        });
        cachedServices = { repo: localRepo, storage: localStorage, mode: 'local_sqlite' };
        return cachedServices;
      }
    }

    const storage = new LocalPrivateStorageService();
    const repo = createFallbackRepository(storage, missingEnvVars);
    cachedServices = { repo, storage, mode: 'local_sqlite' };
    return cachedServices;
  } catch (fatalErr) {
    console.error('[Sangrah Fatal Backend Service Initialization Error]:', fatalErr);
    if (isVercelRuntime()) {
      throw fatalErr instanceof Error
        ? backendUnavailable(fatalErr.message)
        : backendUnavailable('Supabase backend initialization failed.');
    }
    const storage = new LocalPrivateStorageService();
    const repo = new InMemoryClassworkRepository(storage, []);
    cachedServices = { repo, storage, mode: 'local_sqlite' };
    return cachedServices;
  }
}

export async function ensureBackendServices(): Promise<BackendServices> {
  if (cachedServices) return cachedServices;
  if (!initPromise) {
    initPromise = initializeBackendServices().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export function getBackendServices(): BackendServices {
  if (cachedServices) return cachedServices;
  // Fallback if called synchronously before ensureBackendServices completes
  const storage = new LocalPrivateStorageService();
  const repo = createFallbackRepository(storage, []);
  return { repo, storage, mode: 'local_sqlite' };
}
