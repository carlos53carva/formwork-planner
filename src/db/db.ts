import * as SQLite from "expo-sqlite";
import { SEED_ITEMS } from "./seed";

/**
 * Expo SQLite (SDK 54+): openDatabaseAsync + async queries
 *
 * Requirements:
 * - available_qty + damaged_qty
 * - damage_logs table with note + optional photo_uri
 */

export type SystemId = "peri_domino" | "doka_frami" | "filler";

export type ItemCategory =
  | "panel"
  | "corner"
  | "tie"
  | "waler"
  | "clamp"
  | "connector"
  | "alignment"
  | "handling"
  | "plywood"
  | "lumber"
  | "misc";

export type ItemRow = {
  id: string;
  system_id: SystemId;
  category: ItemCategory;
  name: string;

  width_mm: number;
  height_mm: number;
  thickness_mm: number;
  length_mm: number;

  unit_weight_kg: number;
  is_rental: number; // 0/1

  available_qty: number;
  damaged_qty: number;

  // legacy
  on_hand_qty?: number;

  created_at: string;
};

export type DamageLogRow = {
  id: string;
  item_id: string;
  qty: number;
  note: string;
  photo_uri: string | null;
  created_at: string;
};

let db: SQLite.SQLiteDatabase | null = null;

function uuid() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    })
  );
}

async function getDb() {
  if (!db) db = await SQLite.openDatabaseAsync("formwork_planner.db");
  return db;
}

async function columnExists(
  db: SQLite.SQLiteDatabase,
  table: string,
  column: string,
) {
  const rows = await db.getAllAsync<{ name: string }>(
    `PRAGMA table_info(${table});`,
  );
  return rows.some((r) => r.name === column);
}

async function ensureColumn(
  db: SQLite.SQLiteDatabase,
  table: string,
  column: string,
  sqlType: string,
  defaultSql: string,
) {
  const exists = await columnExists(db, table, column);
  if (exists) return;
  await db.execAsync(
    `ALTER TABLE ${table} ADD COLUMN ${column} ${sqlType} DEFAULT ${defaultSql};`,
  );
}

export async function initDb() {
  const db = await getDb();

  // 1) Create tables if they don't exist (safe)
  await db.execAsync(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY NOT NULL,
      system_id TEXT NOT NULL,
      category TEXT NOT NULL,
      name TEXT NOT NULL,

      width_mm REAL NOT NULL DEFAULT 0,
      height_mm REAL NOT NULL DEFAULT 0,
      thickness_mm REAL NOT NULL DEFAULT 0,
      length_mm REAL NOT NULL DEFAULT 0,

      unit_weight_kg REAL NOT NULL DEFAULT 0,
      is_rental INTEGER NOT NULL DEFAULT 0,

      available_qty INTEGER NOT NULL DEFAULT 0,
      damaged_qty INTEGER NOT NULL DEFAULT 0,

      -- legacy
      on_hand_qty INTEGER NOT NULL DEFAULT 0,

      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_items_system ON items(system_id);
    CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);

    CREATE TABLE IF NOT EXISTS damage_logs (
      id TEXT PRIMARY KEY NOT NULL,
      item_id TEXT NOT NULL,
      qty INTEGER NOT NULL,
      note TEXT NOT NULL,
      photo_uri TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(item_id) REFERENCES items(id)
    );

    CREATE INDEX IF NOT EXISTS idx_damage_item ON damage_logs(item_id);
  `);

  // 2) Migrate older installs: ADD missing columns to existing table
  // IMPORTANT: This fixes "table items has no column named width_mm"
  await ensureColumn(db, "items", "width_mm", "REAL", "0");
  await ensureColumn(db, "items", "height_mm", "REAL", "0");
  await ensureColumn(db, "items", "thickness_mm", "REAL", "0");
  await ensureColumn(db, "items", "length_mm", "REAL", "0");

  await ensureColumn(db, "items", "unit_weight_kg", "REAL", "0");
  await ensureColumn(db, "items", "is_rental", "INTEGER", "0");

  await ensureColumn(db, "items", "available_qty", "INTEGER", "0");
  await ensureColumn(db, "items", "damaged_qty", "INTEGER", "0");

  // legacy safety
  await ensureColumn(db, "items", "on_hand_qty", "INTEGER", "0");

  // 3) Seed if empty, otherwise one-time migrate on_hand -> available (best-effort)
  const count = await db.getFirstAsync<{ c: number }>(
    "SELECT COUNT(*) as c FROM items;",
  );

  if ((count?.c ?? 0) === 0) {
    await seedInitialInventory();
  } else {
    await db.execAsync(`
      UPDATE items
      SET available_qty = on_hand_qty
      WHERE (available_qty IS NULL OR available_qty = 0) AND on_hand_qty > 0;
    `);
  }
}

async function seedInitialInventory() {
  const db = await getDb();

  await db.execAsync("BEGIN;");
  try {
    for (const s of SEED_ITEMS) {
      // Deterministic ID so seed is idempotent
      const id = `${s.system_id}|${s.category}|${s.name}|${Math.round(
        s.width_mm ?? 0,
      )}|${Math.round(s.height_mm ?? 0)}|${s.is_rental ?? 0}`;

      const available = Math.floor(Number(s.available_qty ?? 0));
      const damaged = Math.floor(Number(s.damaged_qty ?? 0));

      await db.runAsync(
        `
        INSERT OR IGNORE INTO items (
          id, system_id, category, name,
          width_mm, height_mm, thickness_mm, length_mm,
          unit_weight_kg, is_rental,
          available_qty, damaged_qty, on_hand_qty
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
        `,
        [
          id,
          s.system_id,
          s.category,
          s.name,
          Number(s.width_mm ?? 0),
          Number(s.height_mm ?? 0),
          Number(s.thickness_mm ?? 0),
          Number(s.length_mm ?? 0),
          Number(s.unit_weight_kg ?? 0),
          Number(s.is_rental ?? 0),
          available,
          damaged,
          available, // legacy mirror
        ],
      );
    }
    await db.execAsync("COMMIT;");
  } catch (e) {
    await db.execAsync("ROLLBACK;");
    throw e;
  }
}

export async function listItems(): Promise<ItemRow[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<ItemRow>(`
    SELECT
      id, system_id, category, name,
      COALESCE(width_mm, 0) as width_mm,
      COALESCE(height_mm, 0) as height_mm,
      COALESCE(thickness_mm, 0) as thickness_mm,
      COALESCE(length_mm, 0) as length_mm,
      COALESCE(unit_weight_kg, 0) as unit_weight_kg,
      COALESCE(is_rental, 0) as is_rental,
      COALESCE(available_qty, on_hand_qty, 0) as available_qty,
      COALESCE(damaged_qty, 0) as damaged_qty,
      on_hand_qty,
      created_at
    FROM items
    ORDER BY system_id, category, name;
  `);
  return rows;
}

export async function addItem(input: {
  system_id: SystemId;
  category: ItemCategory;
  name: string;
  width_mm?: number;
  height_mm?: number;
  thickness_mm?: number;
  length_mm?: number;
  unit_weight_kg?: number;
  is_rental?: boolean;
  available_qty?: number;
}): Promise<void> {
  const db = await getDb();

  const id = uuid();
  const is_rental = input.is_rental ? 1 : 0;
  const available_qty = Math.floor(Number(input.available_qty ?? 0));

  await db.runAsync(
    `
    INSERT INTO items (
      id, system_id, category, name,
      width_mm, height_mm, thickness_mm, length_mm,
      unit_weight_kg, is_rental,
      available_qty, damaged_qty, on_hand_qty
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `,
    [
      id,
      input.system_id,
      input.category,
      input.name,
      Number(input.width_mm ?? 0),
      Number(input.height_mm ?? 0),
      Number(input.thickness_mm ?? 0),
      Number(input.length_mm ?? 0),
      Number(input.unit_weight_kg ?? 0),
      is_rental,
      available_qty,
      0,
      available_qty, // legacy mirror
    ],
  );
}

export async function deleteItem(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync("DELETE FROM items WHERE id = ?;", [id]);
}

export async function moveToDamaged(input: {
  item_id: string;
  qty: number;
  note: string;
  photo_uri?: string | null;
}): Promise<void> {
  const db = await getDb();
  const qty = Math.floor(input.qty);

  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error("Qty must be a positive integer.");
  }

  await db.execAsync("BEGIN;");
  try {
    const row = await db.getFirstAsync<{ available_qty: number }>(
      "SELECT COALESCE(available_qty, on_hand_qty, 0) AS available_qty FROM items WHERE id = ?;",
      [input.item_id],
    );

    const available = Number(row?.available_qty ?? 0);
    if (qty > available) {
      throw new Error(`Cannot damage ${qty}. Available is only ${available}.`);
    }

    await db.runAsync(
      `
      UPDATE items
      SET
        available_qty = COALESCE(available_qty, on_hand_qty, 0) - ?,
        damaged_qty = COALESCE(damaged_qty, 0) + ?,
        on_hand_qty = COALESCE(available_qty, on_hand_qty, 0) - ?
      WHERE id = ?;
      `,
      [qty, qty, qty, input.item_id],
    );

    await db.runAsync(
      `
      INSERT INTO damage_logs (id, item_id, qty, note, photo_uri)
      VALUES (?, ?, ?, ?, ?);
      `,
      [uuid(), input.item_id, qty, input.note, input.photo_uri ?? null],
    );

    await db.execAsync("COMMIT;");
  } catch (e) {
    await db.execAsync("ROLLBACK;");
    throw e;
  }
}

export async function listDamageLogs(item_id: string): Promise<DamageLogRow[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<DamageLogRow>(
    `
    SELECT id, item_id, qty, note, photo_uri, created_at
    FROM damage_logs
    WHERE item_id = ?
    ORDER BY datetime(created_at) DESC;
    `,
    [item_id],
  );
  return rows;
}

export async function adjustAvailableQty(input: {
  item_id: string;
  delta: number; // + adds to available, - removes from available
}): Promise<void> {
  const db = await getDb();
  const delta = Math.floor(Number(input.delta));

  if (!Number.isFinite(delta) || delta === 0) {
    throw new Error("Delta must be a non-zero integer.");
  }

  await db.execAsync("BEGIN;");
  try {
    const row = await db.getFirstAsync<{ available_qty: number }>(
      `
      SELECT COALESCE(available_qty, on_hand_qty, 0) AS available_qty
      FROM items
      WHERE id = ?;
      `,
      [input.item_id],
    );

    const available = Number(row?.available_qty ?? 0);
    const next = available + delta;

    if (next < 0) {
      throw new Error(
        `Not enough available. Current: ${available}, trying to remove: ${Math.abs(delta)}.`,
      );
    }

    await db.runAsync(
      `
      UPDATE items
      SET
        available_qty = ?,
        on_hand_qty = ?
      WHERE id = ?;
      `,
      [next, next, input.item_id],
    );

    await db.execAsync("COMMIT;");
  } catch (e) {
    await db.execAsync("ROLLBACK;");
    throw e;
  }
}
