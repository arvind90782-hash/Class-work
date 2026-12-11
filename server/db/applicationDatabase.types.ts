import type { Database, Json } from './database.types.ts';

/**
 * The generated Database type reflects the verified live schema at audit time.
 * These RPC declarations are the application contract for the forward repair
 * migration. Regenerate the generated type from staging after reconciliation.
 */
type RepairFunctions = {
  admin_delete_submission: {
    Args: { p_actor_id: string; p_submission_id: string; p_reason?: string };
    Returns: Json;
  };
  admin_permanently_delete_tasks: {
    Args: { p_actor_id: string; p_task_ids: string[]; p_reason?: string };
    Returns: Json;
  };
  admin_permanently_delete_submissions: {
    Args: { p_actor_id: string; p_submission_ids: string[]; p_reason?: string };
    Returns: Json;
  };
};

export type ApplicationDatabase = Omit<Database, 'public'> & {
  public: Omit<Database['public'], 'Functions'> & {
    Functions: Database['public']['Functions'] & RepairFunctions;
  };
};
