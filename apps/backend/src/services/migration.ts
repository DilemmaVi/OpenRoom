/**
 * 数据库迁移系统
 * 
 * 简单的基于版本号的迁移管理。
 * 迁移文件命名：{version}_{description}.sql
 * 例如：001_add_sessions_table.sql
 */

import Database from 'better-sqlite3';
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const MIGRATIONS_DIR = join(__dirname, 'migrations');

/**
 * 初始化迁移系统
 */
export function initMigrationSystem(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

/**
 * 获取已应用的迁移版本
 */
function getAppliedMigrations(db: Database.Database): Set<number> {
  const rows = db.prepare('SELECT version FROM _migrations ORDER BY version').all() as any[];
  return new Set(rows.map(r => r.version));
}

/**
 * 获取所有迁移文件
 */
function getMigrationFiles(): Array<{ version: number; name: string; path: string }> {
  if (!existsSync(MIGRATIONS_DIR)) {
    mkdirSync(MIGRATIONS_DIR, { recursive: true });
    return [];
  }

  const files = readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort();

  return files.map(f => {
    const match = f.match(/^(\d+)_(.+)\.sql$/);
    if (!match) throw new Error(`Invalid migration filename: ${f}`);
    return {
      version: parseInt(match[1], 10),
      name: match[2].replace(/_/g, ' '),
      path: join(MIGRATIONS_DIR, f),
    };
  });
}

/**
 * 运行所有待执行的迁移
 */
export function runMigrations(db: Database.Database): number {
  initMigrationSystem(db);

  const applied = getAppliedMigrations(db);
  const migrations = getMigrationFiles();
  let count = 0;

  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;

    console.log(`[Migration] Applying v${migration.version}: ${migration.name}`);

    const sql = readFileSync(migration.path, 'utf-8');

    const run = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (version, name) VALUES (?, ?)').run(migration.version, migration.name);
    });

    try {
      run();
      count++;
      console.log(`[Migration] ✅ v${migration.version} applied`);
    } catch (err) {
      console.error(`[Migration] ❌ v${migration.version} failed:`, err);
      throw err;
    }
  }

  if (count === 0) {
    console.log('[Migration] All migrations up to date');
  } else {
    console.log(`[Migration] Applied ${count} migration(s)`);
  }

  return count;
}

/**
 * 获取迁移状态
 */
export function getMigrationStatus(db: Database.Database): Array<{
  version: number;
  name: string;
  applied: boolean;
  appliedAt?: string;
}> {
  initMigrationSystem(db);

  const applied = new Map<number, string>();
  const rows = db.prepare('SELECT version, applied_at FROM _migrations').all() as any[];
  for (const row of rows) {
    applied.set(row.version, row.applied_at);
  }

  const migrations = getMigrationFiles();
  return migrations.map(m => ({
    version: m.version,
    name: m.name,
    applied: applied.has(m.version),
    appliedAt: applied.get(m.version),
  }));
}
