import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { parse } from "dotenv";
import { backupLibsqlReadOnly, backupLocalSqlite } from "./account-player-preservation.mjs";
import { loadProductionRehearsalCredentials } from "./production-rehearsal-credentials.mjs";
import { hash, quote, splitSql, stable } from "./production-release59.mjs";
import { validateWriterToken } from "./production-release63-security.mjs";
import { tursoEndpointFingerprint } from "./turso-local-target-guard.mjs";

const root = path.resolve(import.meta.dirname, "..");
const predecessor = "1682e024a5dae8b162a3d56132c8f6e41dd71a3c";
const predecessorDeployment = "dpl_2Mhd1Du12EF7cDm5MME2zGnoyRPq";
const productionAliases = ["anti-selek.vercel.app", "antiselek.com"];
const migration = "20261223000000_session_fees";
const sqlHash = "8fb937a8983f4bdaa8dc5f816bdd560e6439e43cdc533ca82f5a02f72341e826";
const endpoint = "af6c24a4939dcfccb80220dffc4f164896015ca83380547609a3e29d178f6a6d";
const migrationFile = `prisma/migrations/${migration}/migration.sql`;
const tables = ["SessionFees", "FeePreferences"];
const ledgerSql = 'SELECT name, applied_at FROM "_turso_sql_migrations" ORDER BY name';

class ReleaseError extends Error {}
function requireRelease(condition, message) {
  if (!condition) throw new ReleaseError(message);
}

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function readPlan(commit) {
  requireRelease(/^[a-f0-9]{40}$/.test(commit ?? "") && git("rev-parse", "HEAD") === commit, "Pin the current full commit SHA.");
  requireRelease(!git("status", "--porcelain") && !/^[a-zS] /m.test(git("ls-files", "-v")),
    "Use the clean reviewed worktree with all files tracked normally.");
  requireRelease(git("merge-base", predecessor, commit) === predecessor, "The pinned production predecessor is not part of this commit.");
  requireRelease(git("diff", "--name-status", predecessor, commit, "--", "prisma/migrations") === `A\t${migrationFile}`,
    "The release must add exactly the session fees migration.");
  const sql = fs.readFileSync(path.join(root, migrationFile), "utf8");
  requireRelease(hash(sql) === sqlHash, "The session fees SQL hash changed.");
  const priorMigrations = git("ls-tree", "--name-only", `${predecessor}:prisma/migrations`)
    .split("\n").filter((name) => /^\d{14}_/.test(name)).sort();
  requireRelease(priorMigrations.at(-1) === "20261124000000_queued_doubles_type", "Unexpected predecessor migration chain.");
  const statements = splitSql(sql);
  requireRelease(statements.length === 2 && statements.every((sql, i) =>
    sql.startsWith('-- CreateTable\nCREATE TABLE "' + tables[i] + '" (')), "Unexpected fee migration statements.");
  return { commit, priorMigrations, statements };
}

function protectedPath(filename, directory) {
  const stat = fs.lstatSync(filename);
  requireRelease((directory ? stat.isDirectory() : stat.isFile()) && (stat.mode & 0o077) === 0
    && stat.uid === process.getuid(), "The release inputs must be private files owned by the current user.");
  return filename;
}

function readReader() {
  const credentials = loadProductionRehearsalCredentials();
  requireRelease(tursoEndpointFingerprint(credentials.url) === endpoint, "The reader target does not match production.");
  const { exp } = JSON.parse(Buffer.from(credentials.authToken.split(".")[1], "base64url"));
  requireRelease(Number.isFinite(exp) && exp <= Date.now() / 1000 + 86400, "Use a short-lived reader.");
  return credentials;
}

function readWriter(filename) {
  const entries = parse(fs.readFileSync(protectedPath(filename, false)));
  const { SESSION_FEES_WRITER_URL: url, SESSION_FEES_WRITER_TOKEN: authToken } = entries;
  requireRelease(Object.keys(entries).length === 2 && url && authToken, "The dedicated writer file is incomplete.");
  requireRelease(tursoEndpointFingerprint(url) === endpoint, "The writer target does not match production.");
  validateWriterToken(authToken);
  return { url, authToken };
}

async function migrationState(db, plan, applied) {
  const ledger = (await db.execute(ledgerSql)).rows.map(({ name, applied_at }) => ({ name, applied_at }));
  const expected = applied ? [...plan.priorMigrations, migration] : plan.priorMigrations;
  requireRelease(stable(ledger.map((row) => row.name)) === stable(expected) &&
    ledger.every((row) => typeof row.applied_at === "string" && row.applied_at.length > 0),
  "The live migration ledger does not match the reviewed history.");
  const schema = (await db.execute(
    "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name, type"
  )).rows.map(({type, name, tbl_name, sql}) => ({type, name, tbl_name, sql}));
  for (const name of ["Session", "Account", "QueuedMatch", "_turso_sql_migrations"]) {
    requireRelease(schema.some(row => row.type === "table" && row.name === name), "Required predecessor table missing.");
  }
  requireRelease(!schema.some(row => row.type === "trigger" && row.tbl_name === "_turso_sql_migrations"),
    "Unexpected ledger trigger.");
  for (const [index, name] of tables.entries()) {
    const rows = schema.filter(row => row.tbl_name.toLowerCase() === name.toLowerCase());
    const definition = plan.statements[index].replace(/^-- CreateTable\s+/, "").replace(/;$/, "");
    requireRelease(applied
      ? rows.length === 1 && rows[0].type === "table" && rows[0].sql === definition
      : !rows.length, "Unexpected fee table definition.");
  }
  const predecessorSchema = hash(stable(schema.filter(row => !tables.includes(row.name))));
  return { predecessorSchema, ledger };
}

async function parentCounts(tx) {
  const row = (await tx.execute('SELECT (SELECT count(*) FROM "Session") AS sessions, (SELECT count(*) FROM "Account") AS accounts')).rows[0];
  return [Number(row.sessions), Number(row.accounts)];
}

async function verifyIntegrity(db) {
  const integrity = (await db.execute("PRAGMA integrity_check")).rows;
  const violations = (await db.execute("PRAGMA foreign_key_check")).rows;
  requireRelease(integrity.length === 1 && integrity[0].integrity_check === "ok" && violations.length === 0,
    "Database integrity or foreign-key verification failed.");
}

/** The caller owns the transaction, including rollback on any failed check. */
export async function applySessionFees(tx, plan, expectedSchema) {
  const before = await migrationState(tx, plan, false);
  requireRelease(before.predecessorSchema === expectedSchema, "The schema changed since rehearsal.");
  const counts = await parentCounts(tx);
  for (const sql of plan.statements) await tx.execute(sql);
  for (const name of tables) {
    const row = (await tx.execute(`SELECT count(*) AS count FROM ${quote(name)}`)).rows[0];
    requireRelease(Number(row.count) === 0, "New fee tables must be empty.");
  }
  await tx.execute({
    sql: 'INSERT INTO "_turso_sql_migrations" (name, applied_at) VALUES (?, ?)',
    args: [migration, new Date().toISOString()],
  });
  const after = await migrationState(tx, plan, true);
  requireRelease(after.predecessorSchema === expectedSchema &&
    stable(after.ledger.slice(0, -1)) === stable(before.ledger) &&
    stable(await parentCounts(tx)) === stable(counts), "Existing schema, parent counts or ledger changed.");
}

async function rehearse(plan, directory, reader) {
  const source = path.join(directory, "source.db");
  const restored = path.join(directory, "rehearsal.db");
  const backupStartedAt = Date.now();
  await backupLibsqlReadOnly(reader, source);
  await backupLocalSqlite(source, restored);
  const db = new DatabaseSync(restored, { enableDoubleQuotedStringLiterals: true });
  try {
    const execute = async (input) => {
      const { sql, args = [] } = typeof input === "string" ? { sql: input } : input;
      const statement = db.prepare(sql);
      if (statement.columns().length) return { rows: statement.all(...args) };
      statement.run(...args);
      return { rows: [] };
    };
    const wrapper = { execute };
    const before = await migrationState(wrapper, plan, false);
    await verifyIntegrity(wrapper);
    db.exec("BEGIN IMMEDIATE");
    await applySessionFees(wrapper, plan, before.predecessorSchema);
    db.exec("COMMIT");
    await verifyIntegrity(wrapper);
    fs.writeFileSync(path.join(directory, "rehearsal.json"), JSON.stringify({
      commit: plan.commit, sqlHash, endpoint, predecessorSchema: before.predecessorSchema,
      backupSha256: hash(fs.readFileSync(source)), backupStartedAt,
    }), { flag: "wx", mode: 0o600 });
    console.log("Read-only production backup and local session fees rehearsal passed.");
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

function loadEvidence(directory, name) {
  return JSON.parse(fs.readFileSync(protectedPath(path.join(directory, name), false), "utf8"));
}

function checkFreshness(timestamp, maxMs, message) {
  const age = Date.now() - timestamp;
  requireRelease(Number.isFinite(age) && age >= 0 && age < maxMs, message);
}

export async function runSessionFeesRelease(mode, commit, attempt, approval) {
  process.umask(0o077);
  requireRelease(["rehearse", "apply", "verify"].includes(mode) && /^[a-z0-9][a-z0-9-]{0,39}$/.test(attempt ?? ""),
    "Supply a release mode, commit SHA, and fresh attempt name.");
  requireRelease(mode === "apply" ? approval === "--approved-production-release" : approval === undefined,
    "Apply requires explicit production approval.");
  const plan = readPlan(commit);
  const privateRoot = protectedPath(path.join(root, "private"), true);
  const releaseRoot = path.join(privateRoot, "production-session-fees");
  if (!fs.existsSync(releaseRoot)) fs.mkdirSync(releaseRoot, { mode: 0o700 });
  protectedPath(releaseRoot, true);
  // This finite release uses fresh credentials under an explicit exception.
  // The separate incident guard on the generic rehearsal remains active.
  const authorization = loadEvidence(releaseRoot, "approval.json");
  requireRelease(authorization.commit === commit && authorization.sqlHash === sqlHash &&
    authorization.endpoint === endpoint && authorization.onlineMigrationApproved === true &&
    authorization.freshCredentialExceptionApproved === true,
  "This exact release requires approval and an explicit fresh-credential exception.");
  const directory = path.join(releaseRoot, attempt);
  if (mode === "rehearse") fs.mkdirSync(directory, { mode: 0o700 });
  protectedPath(directory, true);
  const reader = createClient(readReader());
  try {
    if (mode === "rehearse") {
      return await rehearse(plan, directory, reader);
    }
    const report = loadEvidence(directory, "rehearsal.json");
    requireRelease(report.commit === commit && report.sqlHash === sqlHash && report.endpoint === endpoint &&
      report.backupSha256 === hash(fs.readFileSync(protectedPath(path.join(directory, "source.db"), false))),
    "The rehearsal does not match the reviewed commit, migration, and backup.");

    if (mode === "apply") {
      const review = loadEvidence(releaseRoot, "review.json");
      requireRelease(review.passed === true && review.commit === commit && Array.isArray(review.reviewers) &&
        new Set(review.reviewers).size >= 2 && review.reviewers.every((name) => /^\/root\/[a-z0-9_]+$/.test(name)),
      "A separate review bound to this exact commit is required.");
      requireRelease(git("ls-remote", "--heads", "origin", "refs/heads/main") === `${predecessor}\trefs/heads/main`,
        "Remote main changed. Recheck the deployment before proceeding.");
      const live = loadEvidence(releaseRoot, "deployment.json");
      requireRelease(live.releaseCommit === commit && live.commit === predecessor &&
        live.deployment === predecessorDeployment && live.production === true && live.ready === true &&
        stable(live.verifiedAliases) === stable(productionAliases) && live.predecessorHostProtected === true,
      "The reviewed live production deployment and aliases must be verified.");
      const writer = createClient(readWriter(path.join(releaseRoot, "writer.env")));
      try {
        checkFreshness(live.checkedAt, 2 * 60 * 1000, "Refresh the live deployment verification.");
        checkFreshness(report.backupStartedAt, 15 * 60 * 1000, "The rehearsal backup has expired.");
        const tx = await writer.transaction("write");
        try {
          checkFreshness(report.backupStartedAt, 15 * 60 * 1000, "The rehearsal backup has expired.");
          await applySessionFees(tx, plan, report.predecessorSchema);
          await tx.commit();
        } catch (error) {
          await tx.rollback().catch(() => {});
          throw error;
        } finally {
          tx.close();
        }
      } finally {
        writer.close();
      }
      console.log("Production session fees migration and ledger committed together.");
    }

    const read = await reader.transaction("read");
    try {
      const result = await read.execute({
        sql: 'SELECT name FROM "_turso_sql_migrations" WHERE name = ?',
        args: [migration],
      });
      const applied = result.rows.length === 1;
      const { predecessorSchema } = await migrationState(read, plan, applied);
      assert.equal(predecessorSchema, report.predecessorSchema);
      await verifyIntegrity(read);
      if (applied) {
        console.log("Production fee tables, migration ledger, integrity, and foreign keys verified.");
      } else {
        throw new ReleaseError("Verified intact predecessor schema and ledger. The session fees migration has not committed.");
      }
    } finally {
      await read.rollback().catch(() => {});
      read.close();
    }
  } finally {
    reader.close();
  }
}

export function reportReleaseError(error) {
  console.error(error instanceof ReleaseError ? error.message : "Release stopped. Inspect the production schema and ledger before retrying any write.");
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSessionFeesRelease(...process.argv.slice(2)).catch(reportReleaseError);
}
