import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { expect, test } from "@playwright/test";
import { e2eBaseURL, e2eDatabaseUrl } from "./env";
import { adminUserId, hostClubId, signIn, signInAsAdmin } from "./helpers";
import { expectCurrentUi } from "./current-ui";

const clubId = "club-code-joining-e2e";
const openClubId = "club-open-joining-e2e";
const clubName = "E2E Join Code Club";
const openClubName = "E2E Open Joining Club";
const joinCode = "Court2026!";
const accountPassword = "Password123!";
const variants = ["desktop", "mobile"] as const;
const db = () => new PrismaClient({ datasources: { db: { url: e2eDatabaseUrl } } });

test.beforeAll(async () => {
  const prisma = db();
  try {
    const passwordHash = await bcrypt.hash(accountPassword, 10);
    await prisma.club.upsert({ where: { id: clubId }, update: {}, create: { id: clubId, name: clubName, createdById: `account-${adminUserId}`, allowJoinRequests: true, isPasswordProtected: true, passwordHash: await bcrypt.hash(joinCode, 10), accountAccess: { create: { userId: `account-${adminUserId}`, role: "OWNER" } } } });
    await prisma.club.upsert({ where: { id: openClubId }, update: {}, create: { id: openClubId, name: openClubName, createdById: `account-${adminUserId}`, allowJoinRequests: true, accountAccess: { create: { userId: `account-${adminUserId}`, role: "OWNER" } } } });
    for (const variant of [...variants, "new", "link", "legacy"]) {
      await prisma.user.upsert({ where: { id: `account-joining-${variant}` }, update: {}, create: { id: `account-joining-${variant}`, name: `Joining ${variant}`, email: `joining-${variant}@example.com`, gender: variant === "legacy" ? "UNSPECIFIED" : "FEMALE", passwordHash } });
    }
    for (let index = 0; index < 28; index += 1) {
      const id = `player-joining-roster-${index}`;
      await prisma.player.upsert({ where: { id }, update: {}, create: { id, name: `Roster ${String(index).padStart(2, "0")}`, gender: "FEMALE" } });
      await prisma.clubMember.upsert({ where: { clubId_playerId: { clubId, playerId: id } }, update: {}, create: { clubId, playerId: id } });
    }
    for (const variant of variants) {
      await prisma.player.upsert({ where: { id: `player-joining-${variant}` }, update: {}, create: { id: `player-joining-${variant}`, name: `Returning ${variant}`, gender: "FEMALE" } });
      await prisma.clubMember.upsert({ where: { clubId_playerId: { clubId, playerId: `player-joining-${variant}` } }, update: {}, create: { clubId, playerId: `player-joining-${variant}`, elo: 1120 } });
    }
  } finally { await prisma.$disconnect(); }
});

for (const variant of variants) {
  test(`${variant}: search and join code lead to the question, then a reviewed claim`, async ({ page }) => {
    await page.setViewportSize(variant === "mobile" ? { width: 390, height: 844 } : { width: 1440, height: 1000 });
    await signIn(page, { email: `joining-${variant}@example.com`, password: accountPassword });
    await expectCurrentUi(page);
    await page.getByRole("button", { name: "Join a club", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Join a club" });
    await dialog.getByLabel("Search clubs by name").fill("join code");
    await dialog.getByRole("button", { name: new RegExp(clubName) }).click();
    await expect(dialog.getByLabel("Club join code", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Have you played with this club before?")).toHaveCount(0);
    const locked = await page.evaluate(async id => {
      const discovery = await (await fetch(`/api/clubs/join-requests?clubId=${id}`)).json();
      const submit = await fetch("/api/clubs/join-requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clubId: id, kind: "NEW_PLAYER", proposedPlayerName: "Unauthorized candidate", proposedGender: "FEMALE" }) });
      return { requiresJoinCode: discovery.requiresJoinCode, players: discovery.players, status: submit.status };
    }, clubId);
    expect(locked).toEqual({ requiresJoinCode: true, players: [], status: 403 });
    await dialog.getByLabel("Club join code", { exact: true }).fill("wrong-code");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(dialog.getByText("Invalid join code", { exact: true })).toBeVisible();
    await dialog.getByLabel("Club join code", { exact: true }).fill(joinCode);
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(dialog.getByText("Have you played with this club before?")).toBeVisible();
    const cookie = (await page.context().cookies()).find(item => item.name.startsWith("club-entry-"));
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    await page.reload();
    await page.getByRole("button", { name: "Join a club", exact: true }).click();
    await dialog.getByText("Have an invite link or club ID?").click();
    await dialog.getByLabel("Invite link or club ID").fill(clubId);
    await dialog.getByRole("button", { name: "Find club", exact: true }).click();
    await expect(dialog.getByText("Have you played with this club before?")).toBeVisible();
    await dialog.getByRole("button", { name: "Yes, find my profile" }).click();
    await expect.poll(() => dialog.locator(".admission-player-choice").count()).toBeGreaterThanOrEqual(29);
    const back = dialog.getByRole("button", { name: "Back", exact: true });
    const backBox = await back.boundingBox(); expect(backBox?.height).toBeGreaterThanOrEqual(44);
    const search = dialog.getByLabel("Search by name");
    const selected = dialog.getByRole("status", { name: "Selected player" });
    await search.fill("Roster 20");
    await expect(dialog.locator(".admission-player-choice")).toHaveCount(1);
    await dialog.getByRole("button", { name: /Roster 20/ }).click();
    await expect(selected).toContainText("Roster 20");
    await expect(selected).toBeInViewport();
    await expect(search).toHaveCount(0);
    await expect(dialog.getByText("This is me")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Change player" }).click();
    await expect(search).toHaveValue("Roster 20");
    await search.fill(`Returning ${variant}`);
    await expect(dialog.getByRole("button", { name: "Send request" })).toHaveCount(0);
    await dialog.getByRole("button", { name: new RegExp(`Returning ${variant}`) }).click();
    await expect(selected).toContainText(`Returning ${variant}`);
    await expect(search).toHaveCount(0);
    const footer = dialog.locator(".sheet-footer"); const send = footer.getByRole("button", { name: "Send request", exact: true });
    await expect(footer).not.toContainText(`Returning ${variant}`);
    await expect(send).toBeVisible();
    const initialFooterBox = await send.boundingBox();
    expect(initialFooterBox!.y + initialFooterBox!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await dialog.locator(".sheet-content").evaluate(node => { node.scrollTop = node.scrollHeight; });
    const afterScroll = await send.boundingBox(); expect(Math.abs(afterScroll!.y - initialFooterBox!.y)).toBeLessThan(2);
    const beforeNoteFocus = await dialog.evaluate(node => Object.fromEntries([".sheet-panel", ".sheet-content", ".sheet-footer"].map(selector => { const element = node.querySelector<HTMLElement>(selector)!; return [selector, { clientHeight: element.clientHeight, scrollHeight: element.scrollHeight, scrollTop: element.scrollTop }]; })));
    console.log(`${variant} before note focus`, JSON.stringify(beforeNoteFocus));
    const note = dialog.locator(".admission-note"); await expect(note).not.toHaveAttribute("open", "");
    await note.locator("summary").click(); await expect(dialog.getByLabel("Note for the admin")).toBeVisible();
    await dialog.getByLabel("Note for the admin").fill("This is my club profile.");
    const focusedLayout = await dialog.evaluate(node => Object.fromEntries([".sheet-panel", ".sheet-content", ".sheet-footer"].map(selector => { const element = node.querySelector<HTMLElement>(selector)!; const rect = element.getBoundingClientRect(); return [selector, { clientHeight: element.clientHeight, scrollHeight: element.scrollHeight, scrollTop: element.scrollTop, y: rect.y, bottom: rect.bottom }]; })));
    console.log(`${variant} note-focus layout`, JSON.stringify(focusedLayout));
    const focusedFooter = await send.boundingBox();
    expect(focusedFooter!.y).toBeGreaterThanOrEqual(0);
    expect(focusedFooter!.y + focusedFooter!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    expect(Math.abs(focusedFooter!.y - initialFooterBox!.y)).toBeLessThan(2);
    expect(focusedLayout[".sheet-panel"].scrollTop).toBe(0);
    const content = focusedLayout[".sheet-content"];
    if (content.scrollHeight > content.clientHeight) expect(content.scrollTop).toBeGreaterThan(0);
    await expect(dialog.getByRole("heading", { name: "Join a club", exact: true })).toBeInViewport();
    await expect(dialog.getByLabel("Note for the admin")).toBeInViewport();
    const noteScreenshot = test.info().outputPath(`${variant}-note-focused-footer.png`);
    await page.screenshot({ path: noteScreenshot });
    await test.info().attach(`${variant}-note-focused-footer`, { path: noteScreenshot, contentType: "image/png" });
    await dialog.getByRole("button", { name: "Send request", exact: true }).click();
    await expect(dialog.getByText("Waiting for admin approval")).toBeVisible();
    await expect(dialog.locator(".admission-pending")).toContainText(`Returning ${variant}`);
    const prisma = db();
    let requestId: string;
    let revision: number;
    try {
      const request = await prisma.clubAdmissionRequest.findFirstOrThrow({ where: { clubId, requesterUserId: `account-joining-${variant}`, status: "PENDING" } });
      requestId = request.id; revision = request.revision;
      expect(request.requestedPlayerId).toBe(`player-joining-${variant}`);
      expect((await prisma.clubMember.findUniqueOrThrow({ where: { clubId_playerId: { clubId, playerId: request.requestedPlayerId! } } })).ownerUserId).toBeNull();
      expect(await prisma.clubAccess.findUnique({ where: { clubId_userId: { clubId, userId: `account-joining-${variant}` } } })).toBeNull();
    } finally { await prisma.$disconnect(); }
    const adminContext = await page.context().browser()!.newContext({ baseURL: e2eBaseURL });
    try {
      const admin = await adminContext.newPage();
      await signInAsAdmin(admin);
      const status = await admin.evaluate(async ({ id, requestId, revision }) => (await fetch(`/api/clubs/${id}/join-requests/${requestId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "APPROVE", revision }) })).status, { id: clubId, requestId, revision });
      expect(status).toBe(200);
    } finally { await adminContext.close(); }
    await dialog.getByRole("button", { name: "Refresh status" }).click();
    await expect(dialog.getByRole("button", { name: "Open club", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Open club", exact: true }).click();
    await expect(page.getByRole("button", { name: `Switch club, current ${clubName}`, exact: true })).toBeVisible();
  });
}

test("old and new protected invite links require a code and unprotected clubs go straight to the question", async ({ page }) => {
  await signIn(page, { email: "joining-link@example.com", password: accountPassword });
  const dialog = page.getByRole("dialog", { name: "Join a club" });
  for (const invitePath of [`/?join=${clubId}`, `/join/${clubId}`]) {
    await page.goto(invitePath);
    await expectCurrentUi(page);
    await expect(dialog.getByLabel("Club join code", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Have you played with this club before?")).toHaveCount(0);
  }
  await dialog.getByRole("button", { name: "Find a different club" }).click();
  await dialog.getByText("Have an invite link or club ID?").click();
  await dialog.getByLabel("Invite link or club ID").fill(openClubId);
  await dialog.getByRole("button", { name: "Find club", exact: true }).click();
  await expect(dialog.getByText("Have you played with this club before?")).toBeVisible();
  await expect(dialog.getByLabel("Club join code", { exact: true })).toHaveCount(0);
});

test("signed-out preview crawlers only see names for clubs accepting requests", async ({ request }) => {
  const previews = [
    [openClubId, `Join ${openClubName} on antiselek.com`],
    [clubId, `Join ${clubName} on antiselek.com`],
    [hostClubId, "Club invite on antiselek.com"],
    ["missing-club", "Club invite on antiselek.com"],
  ];
  await Promise.all(previews.map(async ([id, title]) => {
    const response = await request.get(`/join/${id}`, { headers: { "User-Agent": "WhatsApp" } });
    expect(response.ok()).toBe(true);
    const head = (await response.text()).match(/<head>([\s\S]*?)<\/head>/)?.[1];
    expect(head).toContain(`property="og:title" content="${title}"`);
    expect(head).toContain(`property="og:image" content="${e2eBaseURL}/apple-icon.png"`);
    expect(head).toContain('name="robots" content="noindex, nofollow"');
  }));
});

test("a new profile confirms account details and stays unallocated until approval", async ({ page }) => {
  await signIn(page, { email: "joining-new@example.com", password: accountPassword });
  await page.goto(`/?join=${openClubId}`);
  const dialog = page.getByRole("dialog", { name: "Join a club" });
  await dialog.getByRole("button", { name: "I’m new to this club" }).click();
  await expect(dialog.locator(".admission-account-summary")).toContainText("Joining new");
  await expect(dialog.locator(".admission-account-summary")).toContainText("Female");
  await expect(dialog.getByLabel("Player name", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Gender for mixed pairing")).toHaveCount(0);
  const requestResponse = page.waitForResponse(response => response.url().endsWith("/api/clubs/join-requests") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Send request" }).click();
  const submitted = (await requestResponse).request().postDataJSON();
  expect(submitted).not.toHaveProperty("proposedPlayerName"); expect(submitted).not.toHaveProperty("proposedGender");
  await expect(dialog.getByText("Waiting for admin approval")).toBeVisible();
  const prisma = db();
  try {
    expect(await prisma.clubMember.count({ where: { clubId: openClubId, ownerUserId: "account-joining-new" } })).toBe(0);
    expect(await prisma.player.count({ where: { name: "Joining new" } })).toBe(0);
    expect(await prisma.clubAccess.count({ where: { clubId: openClubId, userId: "account-joining-new" } })).toBe(0);
  } finally { await prisma.$disconnect(); }
  await dialog.getByRole("button", { name: "Cancel request" }).click();
  await dialog.getByRole("button", { name: "Yes, cancel request" }).click();
  await expect(dialog.getByText("Have you played with this club before?")).toBeVisible();
  await dialog.getByRole("button", { name: "I’m new to this club" }).click();
  await dialog.getByRole("button", { name: "Send request", exact: true }).click();
  await expect(dialog.getByText("Waiting for admin approval")).toBeVisible();
  const pendingDb = db();
  const requests = page.getByRole("region", { name: "Join requests" });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(requests.getByRole("button", { name: /E2E Open Joining Club.*Waiting for approval/ })).toBeVisible();
  await page.reload();
  await expectCurrentUi(page);
  await expect(requests.getByRole("button", { name: /E2E Open Joining Club.*Waiting for approval/ })).toBeVisible();
  let pending: { id: string; revision: number };
  try { pending = await pendingDb.clubAdmissionRequest.findFirstOrThrow({ where: { clubId: openClubId, requesterUserId: "account-joining-new", status: "PENDING" } }); } finally { await pendingDb.$disconnect(); }
  const adminContext = await page.context().browser()!.newContext({ baseURL: e2eBaseURL });
  try {
    const admin = await adminContext.newPage(); await signInAsAdmin(admin);
    const status = await admin.evaluate(async ({ clubId, request }) => (await fetch(`/api/clubs/${clubId}/join-requests/${request.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "APPROVE", revision: request.revision }) })).status, { clubId: openClubId, request: pending });
    expect(status).toBe(200);
  } finally { await adminContext.close(); }
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const approved = page.getByRole("button", { name: /E2E Open Joining Club.*Member/ });
  await expect(approved).toBeVisible();
  await expect(requests).toHaveCount(0);
  await approved.click();
  await expectCurrentUi(page, "club");
  await expect(page.getByRole("button", { name: "Switch club, current E2E Open Joining Club", exact: true })).toBeVisible();
});


test("a legacy account completes missing details and returns to its club confirmation", async ({ page }) => {
  await signIn(page, { email: "joining-legacy@example.com", password: accountPassword });
  await page.goto(`/?join=${openClubId}`);
  const dialog = page.getByRole("dialog", { name: "Join a club" });
  await dialog.getByRole("button", { name: "I’m new to this club" }).click();
  await expect(dialog.getByRole("button", { name: "Send request", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Complete account details", exact: true }).click();
  const account = page.getByRole("dialog", { name: "Your account", exact: true });
  await expect(account).toBeVisible(); await expect(dialog).toHaveCount(0);
  await account.getByLabel("Account gender", { exact: true }).selectOption("FEMALE");
  await account.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByRole("dialog", { name: "Confirm account changes" }).getByRole("button", { name: "Confirm changes" }).click();
  await expect(dialog.getByRole("heading", { name: "New player profile", exact: true })).toBeVisible();
  await expect(dialog.locator(".admission-account-summary")).toContainText("Joining legacy");
  await expect(dialog.locator(".admission-account-summary")).toContainText("Female");
  await expect(dialog.getByRole("button", { name: "Send request", exact: true })).toBeEnabled();
  await expect(dialog.getByLabel("Player name", { exact: true })).toHaveCount(0);
});


test("a copied invite keeps its context through signup and the player can reopen a decline", async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const adminContext = await browser.newContext({ baseURL: e2eBaseURL, permissions: ["clipboard-read", "clipboard-write"] });
  try {
    const admin = await adminContext.newPage();
    await signInAsAdmin(admin);

    await admin.goto(`/club/${hostClubId}/admin?tab=settings`);
    await expectCurrentUi(admin, "club");
    await admin.getByRole("button", { name: "Invite link", exact: true }).click();
    const share = admin.getByRole("dialog", { name: "Invite to your club" });
    await expect(share.getByText("Turn on join requests to share this invite.")).toBeVisible();
    await expect(share.getByRole("button", { name: "Copy invite message" })).toHaveCount(0);
    await expect(share.getByRole("button", { name: "Copy link", exact: true })).toHaveCount(0);

    await admin.goto(`/club/${clubId}/admin?tab=settings`);
    await expectCurrentUi(admin, "club");
    await admin.getByRole("button", { name: "Invite link", exact: true }).click();
    await expect(share.getByText("Share the club join code separately.")).toBeVisible();
    const protectedMessage = await share.getByRole("textbox", { name: "Invite message" }).inputValue();

    await admin.goto(`/club/${openClubId}/admin?tab=settings`);
    await expectCurrentUi(admin, "club");
    await admin.getByRole("button", { name: "Invite link", exact: true }).click();
    const inviteUrl = `${e2eBaseURL}/join/${openClubId}`;
    await share.getByRole("button", { name: "Copy invite message" }).click();
    await expect(share.getByRole("status")).toHaveText("Invite message copied");
    expect(await admin.evaluate(() => navigator.clipboard.readText())).toBe(`Join ${openClubName} on antiselek.com\n${inviteUrl}`);
    await share.getByRole("button", { name: "Copy link", exact: true }).click();
    await expect(share.getByRole("status")).toHaveText("Invite link copied");
    const invite = await admin.evaluate(() => navigator.clipboard.readText());
    expect(invite).toBe(inviteUrl);

    await page.goto(invite);
    await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
    await expect(page.getByText(/^Club invitation$/i)).toBeVisible();
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page.getByText(/^Club invitation$/i)).toBeVisible();
    await page.getByLabel("Display name", { exact: true }).fill("Join Audit Player");
    await page.getByLabel("Email", { exact: true }).fill("join-audit-player@example.com");
    await page.getByRole("combobox", { name: /^Gender/ }).selectOption("FEMALE");
    await page.getByLabel(/^Password/).fill(accountPassword);
    await page.getByLabel("Confirm password", { exact: true }).fill(accountPassword);
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(page.getByText("Account created. Sign in to continue to your club invite.")).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill("join-audit-player@example.com");
    await page.getByLabel("Password", { exact: true }).fill(accountPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expectCurrentUi(page);

    const dialog = page.getByRole("dialog", { name: "Join a club" });
    const newPlayer = dialog.getByRole("button", { name: "I’m new to this club" });
    await expect(dialog.getByRole("heading", { name: openClubName, exact: true })).toBeVisible();
    await newPlayer.click();
    await dialog.getByText("Add note (optional)", { exact: true }).click();
    const note = dialog.getByLabel("Note for the admin");
    await note.fill("Intended only for the first club");
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await newPlayer.click();
    await expect(note).toHaveValue("Intended only for the first club");
    await dialog.getByRole("button", { name: "Find a different club" }).click();
    await dialog.getByText("Have an invite link or club ID?").click();
    await dialog.getByLabel("Invite link or club ID").fill(protectedMessage);
    await dialog.getByRole("button", { name: "Find club", exact: true }).click();
    await dialog.getByLabel("Club join code", { exact: true }).fill(joinCode);
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await newPlayer.click();
    await dialog.getByText("Add note (optional)", { exact: true }).click();
    await expect(note).toHaveValue("");
    await dialog.getByRole("button", { name: "Send request", exact: true }).click();
    await expect(dialog.getByText("Waiting for admin approval")).toBeVisible();
    await expect(dialog.locator(".admission-pending")).toContainText("Join Audit Player");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page).toHaveURL(`${e2eBaseURL}/?chooser=1`);

    await admin.goto(`/club/${clubId}/admin?tab=requests`);
    await expectCurrentUi(admin, "club");
    const card = admin.locator("article").filter({ hasText: "Join Audit Player" });
    const correction = "Please check which roster name you played under.";
    await card.getByLabel("Note to the player (optional)").fill(correction);
    await card.getByRole("button", { name: "Reject request", exact: true }).click();
    await expect(card).toHaveCount(0);

    for (const cookie of await page.context().cookies()) {
      if (cookie.name.startsWith("club-entry-")) await page.context().clearCookies({ name: cookie.name });
    }
    await page.reload();
    await expectCurrentUi(page);
    await page.getByRole("region", { name: "Join requests" }).getByRole("button", { name: /E2E Join Code Club.*Declined/ }).click();
    await expect(dialog.getByText("Request declined", { exact: true })).toBeVisible();
    await expect(dialog.getByText(correction, { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("Club join code", { exact: true })).toBeVisible();
  } finally {
    await adminContext.close();
  }
});
