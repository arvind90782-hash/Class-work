const unsafeDiagnostic = /supabase|postgres|postgrest|sqlstate|pgrst\d|constraint|\bcolumn\b|\brelation\b|permission denied|service.?role|api.?key|token|password|secret|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;

/** Keep database internals in server logs, and return a safe endpoint fallback to clients. */
export function safeApiError(error: unknown, fallback: string): string {
  console.error('[api] Request failed:', error);
  if (!(error instanceof Error)) return fallback;
  return unsafeDiagnostic.test(error.message) ? fallback : error.message;
}
