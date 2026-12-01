import { createClient } from '@supabase/supabase-js';
import {
  LocalPrivateStorageService,
  SupabasePrivateStorageService,
  type PrivateStorageService,
} from '../storage';
import { SqliteClassworkRepository } from './sqliteAdapter';
import { SupabaseClassworkRepository } from './supabaseAdapter';
import type { ClassworkRepository } from './types';

export interface BackendServices {
  repo: ClassworkRepository;
  storage: PrivateStorageService;
  mode: 'supabase' | 'local_sqlite';
}

let cachedServices: BackendServices | null = null;
let initPromise: Promise<BackendServices> | null = null;

async function initializeBackendServices(): Promise<BackendServices> {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim();
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  const missingEnvVars: string[] = [];
  if (!supabaseUrl) missingEnvVars.push('SUPABASE_URL');
  if (!supabaseAnonKey) missingEnvVars.push('SUPABASE_ANON_KEY');
  if (!supabaseServiceRoleKey) missingEnvVars.push('SUPABASE_SERVICE_ROLE_KEY');

  if (missingEnvVars.length === 0 && supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey) {
    const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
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

      console.warn(
        `[Sangrah] Supabase credentials detected, but required database schema is not yet applied (${schemaCheck.reason}). Falling back cleanly to Local SQLite until supabase/migrations/0001_initial_schema.sql is executed.`
      );
      const localStorage = new LocalPrivateStorageService();
      const localRepo = new SqliteClassworkRepository(localStorage, [], undefined, {
        supabaseSchemaPending: true,
        supabaseSchemaMessage: schemaCheck.reason ?? null,
      });
      cachedServices = { repo: localRepo, storage: localStorage, mode: 'local_sqlite' };
      return cachedServices;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unable to connect to Supabase';
      console.warn(
        `[Sangrah] Supabase initialization check failed (${reason}). Falling back cleanly to Local SQLite.`
      );
      const localStorage = new LocalPrivateStorageService();
      const localRepo = new SqliteClassworkRepository(localStorage, [], undefined, {
        supabaseSchemaPending: true,
        supabaseSchemaMessage: reason,
      });
      cachedServices = { repo: localRepo, storage: localStorage, mode: 'local_sqlite' };
      return cachedServices;
    }
  }

  const storage = new LocalPrivateStorageService();
  const repo = new SqliteClassworkRepository(storage, missingEnvVars);
  cachedServices = { repo, storage, mode: 'local_sqlite' };
  return cachedServices;
}

export async function ensureBackendServices(): Promise<BackendServices> {
  if (cachedServices) return cachedServices;
  if (!initPromise) {
    initPromise = initializeBackendServices();
  }
  return initPromise;
}

export function getBackendServices(): BackendServices {
  if (cachedServices) return cachedServices;
  // Fallback if called synchronously before ensureBackendServices completes
  const storage = new LocalPrivateStorageService();
  const repo = new SqliteClassworkRepository(storage, []);
  return { repo, storage, mode: 'local_sqlite' };
}
