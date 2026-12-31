import { createClient } from "@libsql/client/web";

/** Read-only: guard deployed builds against missing migrations. */
export async function assertDeployedCourtSchema(env = process.env, connect = createClient) {
  if (env.VERCEL !== "1") return;
  const preview = env.VERCEL_ENV === "preview";
  const url = preview ? env.PREVIEW_TURSO_DATABASE_URL : env.TURSO_DATABASE_URL;
  const authToken = preview ? env.PREVIEW_TURSO_AUTH_TOKEN : env.TURSO_AUTH_TOKEN;
  if (!["production", "preview"].includes(env.VERCEL_ENV) || !url || !authToken) {
    throw new Error("Deployment held: matching database credentials are required for the read-only court schema check.");
  }
  let client;
  try {
    client = connect({ url, authToken });
    const schema = await client.execute('PRAGMA table_info("Court")');
    if (!schema.rows.some(column => column.name === "isActive")) {
      throw new Error("Court availability migration is pending");
    }
    if (!["bookingStartAt", "bookingEndAt"].every(name => schema.rows.some(column => column.name === name))) {
      throw new Error("Court booking migration is pending");
    }
    const sessionSchema = await client.execute('PRAGMA table_info("Session")');
    if (!["venue", "venueMapUrl", "scheduledStartAt", "scheduledEndAt", "timeZone", "feeText", "notes"].every(name => sessionSchema.rows.some(column => column.name === name))) {
      throw new Error("Session details migration is pending");
    }
    const queueSchema = await client.execute('PRAGMA table_info("QueuedMatch")');
    if (!["requestedMatchType", "refreshToken"].every(name => queueSchema.rows.some(column => column.name === name))) {
      throw new Error("Queued doubles migration is pending");
    }
    const fees = await client.execute('PRAGMA table_info("SessionFees")');
    const preferences = await client.execute('PRAGMA table_info("FeePreferences")');
    if (!["sessionId", "billJson", "revision"].every(name => fees.rows.some(column => column.name === name)) ||
        !["userId", "defaultsJson", "instructions", "qrImage"].every(name => preferences.rows.some(column => column.name === name))) {
      throw new Error("Session fees migration is pending");
    }
  } catch {
    throw new Error("Deployment held: verify the required Court, Session, QueuedMatch and session fees migrations through the separately approved database release procedure. Builds never apply migrations.");
  } finally {
    client?.close();
  }
}
