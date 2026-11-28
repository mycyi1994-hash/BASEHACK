import type { SettlementRequest, SettlementResult } from "./settlement";

/**
 * The MAG7 NAV job's D1 store: key-value state (records, history, snapshots, indexes), the job
 * lease, and the outcome of each settlement sent to the relayer. Plain SQL over the tables in
 * db/schema.ts (engine_state, worker_leases, settlements).
 */
export class EngineRepository {
  readonly db: D1Database;
  constructor(db: D1Database) { this.db = db; }

  async acquireLease(name: string, owner: string, ttlSeconds: number): Promise<boolean> {
    const now = new Date();
    const expires = new Date(now.getTime() + ttlSeconds * 1_000).toISOString();
    await this.db.prepare(`
      INSERT INTO worker_leases (name, owner, expires_at, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at, updated_at = CURRENT_TIMESTAMP
      WHERE worker_leases.expires_at < ? OR worker_leases.owner = ?
    `).bind(name, owner, expires, now.toISOString(), owner).run();
    const row = await this.db.prepare("SELECT owner FROM worker_leases WHERE name = ?").bind(name).first<{ owner: string }>();
    return row?.owner === owner;
  }

  async releaseLease(name: string, owner: string): Promise<void> {
    await this.db.prepare("DELETE FROM worker_leases WHERE name = ? AND owner = ?").bind(name, owner).run();
  }

  async saveSettlement(request: SettlementRequest, result: SettlementResult): Promise<void> {
    await this.db.prepare(`
      INSERT INTO settlements (
        id, entity_type, entity_id, action, payload_hash, status,
        tx_hash, block_number, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_type, entity_id, action) DO UPDATE SET
        status = excluded.status,
        tx_hash = COALESCE(excluded.tx_hash, settlements.tx_hash),
        block_number = COALESCE(excluded.block_number, settlements.block_number),
        error = excluded.error,
        updated_at = CURRENT_TIMESTAMP
    `).bind(result.id, request.entityType, request.entityId, request.action, result.payloadHash, result.status, result.txHash, result.blockNumber, result.error).run();
  }

  /** Confirmed NAV publications whose entity id starts with the prefix, newest first, older than `before` when given. */
  async confirmedNavSettlements(entityPrefix: string, before: string | null, limit: number): Promise<{ entityId: string; txHash: string }[]> {
    const pattern = `${entityPrefix.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    const olderThan = before ? " AND entity_id < ?" : "";
    const { results } = await this.db.prepare(`
      SELECT entity_id, tx_hash FROM settlements
      WHERE entity_type = 'nav' AND action = 'publish_nav' AND status = 'confirmed' AND tx_hash IS NOT NULL
        AND entity_id LIKE ? ESCAPE '\\'${olderThan}
      ORDER BY entity_id DESC LIMIT ?
    `).bind(...(before ? [pattern, before, limit] : [pattern, limit])).all<{ entity_id: string; tx_hash: string }>();
    return (results ?? []).map((row) => ({ entityId: row.entity_id, txHash: row.tx_hash }));
  }

  async getState(key: string): Promise<{ value: string; updatedAt: string } | null> {
    const row = await this.db.prepare("SELECT value, updated_at FROM engine_state WHERE key = ?").bind(key).first<{ value: string; updated_at: string }>();
    return row ? { value: row.value, updatedAt: row.updated_at } : null;
  }

  /** Delete every state row whose key starts with `prefix`, except the keys listed. */
  async deleteStatesWithPrefix(prefix: string, keep: string[]): Promise<void> {
    const pattern = `${prefix.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    const exclusions = keep.length ? ` AND key NOT IN (${keep.map(() => "?").join(", ")})` : "";
    await this.db.prepare(`DELETE FROM engine_state WHERE key LIKE ? ESCAPE '\\'${exclusions}`).bind(pattern, ...keep).run();
  }

  async setState(key: string, value: string): Promise<void> {
    await this.db.prepare(`
      INSERT INTO engine_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).bind(key, value).run();
  }

  /** For the operator API: settlements still waiting for the relayer, and the latest twenty. */
  async settlementStatus(): Promise<{ pending: number; recent: Record<string, unknown>[] }> {
    const [pending, recent] = await Promise.all([
      this.db.prepare("SELECT COUNT(*) AS count FROM settlements WHERE status IN ('queued','submitted')").first<{ count: number }>(),
      this.db.prepare("SELECT entity_type, entity_id, action, status, tx_hash, error, updated_at FROM settlements ORDER BY updated_at DESC LIMIT 20").all<Record<string, unknown>>(),
    ]);
    return { pending: Number(pending?.count ?? 0), recent: recent.results ?? [] };
  }
}
