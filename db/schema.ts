import { sql } from "drizzle-orm";
import { sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * The app's D1 tables, all used by the MAG7 NAV job and the public reads (lib/engine/repository.ts):
 * the relayer outcome of each NAV and rebalance publication, key-value state, and the job lease.
 */

const timestamps = {
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
};

export const settlements = sqliteTable("settlements", {
  id: text("id").primaryKey(),
  entityType: text("entity_type", { enum: ["nav", "rebalance"] }).notNull(),
  entityId: text("entity_id").notNull(),
  action: text("action").notNull(),
  payloadHash: text("payload_hash").notNull(),
  status: text("status", { enum: ["queued", "submitted", "confirmed", "failed", "simulated"] }).notNull(),
  txHash: text("tx_hash"),
  blockNumber: text("block_number"),
  error: text("error"),
  ...timestamps,
}, (table) => [uniqueIndex("settlement_entity_action_idx").on(table.entityType, table.entityId, table.action)]);

export const engineState = sqliteTable("engine_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const workerLeases = sqliteTable("worker_leases", {
  name: text("name").primaryKey(),
  owner: text("owner").notNull(),
  expiresAt: text("expires_at").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});
