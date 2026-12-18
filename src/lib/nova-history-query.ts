export function parseNovaHistoryLimit(raw: string | null, fallback: number, maximum: number): number | null {
  if (raw === null) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? Math.min(value, maximum) : null;
}

/** A malformed/failed restore must never be interpreted as an empty history. */
export function parseNovaResumeThread(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("NOVA_RESUME_INVALID");
  const value = body as Record<string, unknown>;
  if (value.ok !== true) throw new Error("NOVA_RESUME_INVALID");
  if (value.thread_id === null) return null;
  if (typeof value.thread_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.thread_id)) throw new Error("NOVA_RESUME_INVALID");
  return value.thread_id;
}
