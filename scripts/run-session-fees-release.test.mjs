import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { hash, splitSql, stable } from "./production-release59.mjs";
import { applySessionFees } from "./run-session-fees-release.mjs";

const migration = "20261223000000_session_fees";
const prior = "20261124000000_queued_doubles_type";
const statements = splitSql(readFileSync(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8"));
const plan = {priorMigrations: [prior], statements};

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE Account (id TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE Session (id TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE QueuedMatch (id TEXT PRIMARY KEY NOT NULL);
    INSERT INTO Account VALUES ('user');
    INSERT INTO Session VALUES ('game');
    CREATE TABLE _turso_sql_migrations (name TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL);
    INSERT INTO _turso_sql_migrations VALUES ('${prior}', '2026-11-24T00:00:00Z');
  `);
  const schema = () => hash(stable(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name, type").all()));
  const execute = async (input) => {
    const { sql, args = [] } = typeof input === "string" ? { sql: input } : input;
    const statement = db.prepare(sql);
    if (statement.columns().length) return { rows: statement.all(...args) };
    statement.run(...args);
    return { rows: [] };
  };
  return { db, tx: { execute }, schema };
}

test("fee tables and migration history commit together while retaining parent records", async () => {
  const { db, tx, schema } = fixture();
  try {
    db.exec("BEGIN IMMEDIATE");
    await applySessionFees(tx, plan, schema());
    db.exec("COMMIT");
    assert.equal(db.prepare("SELECT id FROM Account").get().id,"user");
    assert.equal(db.prepare("SELECT id FROM Session").get().id,"game");
    assert.deepEqual(db.prepare("SELECT name FROM _turso_sql_migrations ORDER BY name").all().map(r=>r.name),[prior,migration]);
    db.exec("INSERT INTO SessionFees(sessionId,billJson) VALUES('game','{}'); INSERT INTO FeePreferences(userId) VALUES('user')");
    assert.throws(()=>db.exec("INSERT INTO SessionFees(sessionId,billJson) VALUES('other','{}')"), /FOREIGN KEY/);
    await assert.rejects(applySessionFees(tx, plan, schema()),/ledger/);
  } finally { db.close(); }
});

test("a mismatch after DDL and ledger insert rolls back both changes", async () => {
  const { db, tx, schema } = fixture();
  try {
    const before = schema();
    db.exec("BEGIN IMMEDIATE");
    await assert.rejects(applySessionFees({execute: async input => {
      const result = await tx.execute(input);
      if (typeof input === "object") db.exec("UPDATE _turso_sql_migrations SET applied_at='changed'");
      return result;
    }}, plan, before), /ledger changed/);
    db.exec("ROLLBACK");
    assert.equal(schema(),before);
    assert.equal(db.prepare("SELECT count(*) AS n FROM _turso_sql_migrations").get().n,1);
  } finally { db.close(); }
});
