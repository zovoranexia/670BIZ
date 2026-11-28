export interface Check {
  status: 'ok' | 'down' | 'disabled';
  latencyMs?: number;
  error?: string;
}
export interface QueueCounts {
  waiting: number;
  active: number;
  failed: number;
  delayed: number;
  /** Consumers connected to the queue (worker heartbeat). Absent on older API builds. */
  workers?: number;
}
export type Level = 'ok' | 'degraded' | 'down';

/** GET /system/health */
export interface HealthResponse {
  status: Level;
  checkedAt: string;
  checks: {
    database: Check;
    redis: Check;
    queues: Record<string, QueueCounts | { error: string }>;
    failedJobsLast24h: number | null;
    worker?: { lastJobAt: string | null; lastJobStatus: string | null };
  };
}

const RANK: Record<Level, number> = { ok: 0, degraded: 1, down: 2 };
export const worst = (...levels: Level[]): Level => levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok' as Level);

/** A queue is degraded when it cannot report, or work is waiting while no worker is connected. */
export function queueLevel(q: QueueCounts | { error: string }): Level {
  if ('error' in q) return 'degraded';
  return q.workers !== undefined && q.workers === 0 && q.waiting > 0 ? 'degraded' : 'ok';
}
