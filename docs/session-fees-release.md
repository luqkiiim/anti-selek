# Session fees production release

This online release uses the queued doubles procedure with a writer pinned to
the session fees migration. It creates only SessionFees and FeePreferences.
The previous app ignores these tables. No existing session or account data
needs to change. Keep the new tables and their contents on app rollback.

Use the protected, ignored private/production-session-fees folder for approval,
review, deployment and attempt evidence. The general rehearsal stays disabled.
Approval must cover this migration, deployment and the release-specific
fresh-credential exception. Use a fresh dedicated read-only token in
private/production-rehearsal.env and a separate short-lived writer in
private/production-session-fees/writer.env (SESSION_FEES_WRITER_URL and
SESSION_FEES_WRITER_TOKEN). Keep files owner-only. Never reuse the incident
token or export credentials as app variables.

1. Bind approval to the full commit, SQL hash and pinned production endpoint.
   Review the writer separately against scripts/run-queued-doubles-release.mjs
   and record both reviewers on the reviewed commit before apply.
2. Run the read-only command below with a fresh attempt name. It backs up
   production in a read transaction and tests the migration on a local copy.
   Check the exact predecessor deployment, main SHA, both production aliases and
   protected deployment URL within two minutes of apply.
3. Apply within 15 minutes of starting the backup. One write transaction
   checks the predecessor ledger and schema, creates the two empty tables,
   inserts the ledger entry and checks the definitions, existing schema,
   parent counts and prior ledger entries before commit.
4. Verify with the reader. If acknowledgement is uncertain, verify before
   deciding on any retry. Push the verified commit to main without force only
   after the reader confirms the migrated schema, ledger and integrity.
5. Check READY and both production aliases on the pushed commit, live
   requests and fresh runtime logs. Retain protected evidence and remove the
   temporary credentials. Never restore the entire backup over newer writes.

```sh
npm run db:rehearse:production -- --session-fees-release <commit> <attempt>
node scripts/run-session-fees-release.mjs apply <commit> <attempt> --approved-production-release
node scripts/run-session-fees-release.mjs verify <commit> <attempt>
```
