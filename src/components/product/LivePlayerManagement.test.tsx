// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MixedSide, PartnerPreference, PlayerGender, SessionCollabFormat, SessionCrossoverFrequency, SessionMode, SessionPool } from "@/types/enums";
import type { SessionData } from "@/components/session/sessionTypes";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock("./api", async importOriginal => ({ ...await importOriginal<typeof import("./api")>(), api: mocks.api }));
vi.mock("@/lib/adminClient", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/adminClient")>(), adminApi: (url: string, ...args: unknown[]) => url === "/api/sessions/LIVE01" ? Promise.resolve({ status: "ACTIVE", players: [] }) : mocks.api(url, ...args) }));
vi.mock("./Primitives", () => ({
  Avatar: ({ name }: { name: string }) => <span role="img" aria-label={name}>{name.slice(0, 1)}</span>,
  ErrorText: ({ error }: { error: string }) => error ? <p role="alert">{error}</p> : null,
  Sheet: ({ open, title, children }: { open?: boolean; title: string; children: React.ReactNode }) => open ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));

import { LivePlayerManagement } from "./LivePlayerManagement";

function sessionFixture(): SessionData {
  return {
    id: "session-1",
    code: "LIVE01",
    clubId: "club-1",
    name: "Tuesday session",
    type: "OPEN",
    mode: SessionMode.MEXICANO,
    status: "ACTIVE",
    isTest: false,
    autoQueueEnabled: false,
    respectPlayerRest: true,
    poolsEnabled: true,
    poolAName: "Competitive",
    poolBName: "Social",
    poolACourtAssignments: 0,
    poolBCourtAssignments: 0,
    poolAMissedTurns: 0,
    poolBMissedTurns: 0,
    crossoverMissThreshold: 1,
    crossoverFrequency: SessionCrossoverFrequency.BALANCED,
    viewerCanManage: true,
    viewerIsQuickAccess: false,
    courts: [],
    players: [{
      userId: "player-1",
      sessionPoints: 0,
      isPaused: false,
      isGuest: false,
      gender: PlayerGender.MALE,
      partnerPreference: PartnerPreference.OPEN,
      pool: SessionPool.A,
      user: { id: "player-1", name: "Ari Player", elo: 1000 },
    }],
  };
}

describe("LivePlayerManagement", () => {
  let container: HTMLDivElement;
  let root: Root;
  let changed: () => Promise<void>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.api.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    changed = vi.fn(async () => undefined);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(session = sessionFixture()) {
    await act(async () => root.render(
      <LivePlayerManagement
        code="LIVE01"
        session={session}
        open
        onClose={vi.fn()}
        onChanged={() => changed()}
      />,
    ));
  }

  it("shows only exceptional player states and keeps skip status compact", async () => {
    const session = sessionFixture();
    session.players.push(
      {
        ...session.players[0],
        userId: "player-2",
        isPaused: true,
        user: { id: "player-2", name: "Bea Paused", elo: 1100 },
      },
      {
        ...session.players[0],
        userId: "player-3",
        skipNextMatchAt: "2026-09-23T00:00:00.000Z",
        user: { id: "player-3", name: "Cal Skipping", elo: 1200 },
      },
    );

    await render(session);

    const rows = [...container.querySelectorAll(".pm-player-card")];
    const activeRow = rows.find((row) => row.textContent?.includes("Ari Player"));
    const pausedRow = rows.find((row) => row.textContent?.includes("Bea Paused"));
    const skippingRow = rows.find((row) => row.textContent?.includes("Cal Skipping"));

    expect(container.textContent).not.toContain("In rotation");
    expect(container.textContent).toContain("1 taking a break");
    expect(activeRow?.textContent).not.toContain("Paused");
    expect(pausedRow?.textContent).toContain("Paused");
    expect(skippingRow?.textContent).toContain("Skipping next");
    expect(rows.every((row) => !row.textContent?.includes("Skip next match"))).toBe(true);
    expect(container.querySelector('[aria-label="Options for Ari Player"]')).not.toBeNull();
  });

  it("keeps skip-next actions inside player options", async () => {
    mocks.api.mockResolvedValue({});
    const session = sessionFixture();
    await render(session);
    expect(container.textContent).not.toContain("0 taking a break");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Options for Ari Player"]')?.click();
    });
    expect(container.querySelector('[role="dialog"][aria-label="Players"]')).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Ari Player"]')).not.toBeNull();

    const skipButton = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Skip next match"));
    expect(skipButton).toBeTruthy();

    await act(async () => skipButton?.click());

    expect(mocks.api).toHaveBeenCalledWith(
      "/api/sessions/LIVE01/players/player-1/skip-next",
      "PATCH",
      { skipNextMatch: true },
    );
    expect(changed).toHaveBeenCalledOnce();
    expect(container.querySelector('[aria-label="Options for Ari Player"]')).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Ari Player"]')).not.toBeNull();

    session.players[0].skipNextMatchAt = "2026-09-23T00:00:00.000Z";
    await render(session);
    expect([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("Cancel skip"))).toBe(true);
    expect(container.querySelector('[role="dialog"][aria-label="Ari Player"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(".pm-back")?.click());
    expect(container.textContent).toContain("Skipping next");
    expect(container.querySelector('[role="dialog"][aria-label="Ari Player"]')).toBeNull();
  });

  it("offers Cancel skip inside options for a player with a scheduled skip", async () => {
    mocks.api.mockResolvedValue({});
    const session = sessionFixture();
    session.players[0].isPaused = true;
    session.players[0].skipNextMatchAt = "2026-09-23T00:00:00.000Z";
    await render(session);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Options for Ari Player"]')?.click();
    });
    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Cancel skip"))?.click();
    });

    expect(mocks.api).toHaveBeenCalledWith(
      "/api/sessions/LIVE01/players/player-1/skip-next",
      "PATCH",
      { skipNextMatch: false },
    );
    expect(changed).toHaveBeenCalledOnce();
  });

  it.each([
    {
      label: "male",
      gender: PlayerGender.MALE,
      partnerPreference: PartnerPreference.OPEN,
      defaultLabel: "Standard",
      alternateLabel: "Lower level",
      alternateSide: MixedSide.LOWER,
    },
    {
      label: "female",
      gender: PlayerGender.FEMALE,
      partnerPreference: PartnerPreference.FEMALE_FLEX,
      defaultLabel: "Standard",
      alternateLabel: "Higher level",
      alternateSide: MixedSide.UPPER,
    },
  ])("offers mixed sides for a $label player and saves the override", async ({
    gender, partnerPreference, defaultLabel, alternateLabel, alternateSide,
  }) => {
    mocks.api.mockResolvedValue({});
    const session = sessionFixture();
    session.mode = SessionMode.MIXICANO;
    session.status = "WAITING";
    session.players[0].gender = gender;
    session.players[0].partnerPreference = partnerPreference;

    await render(session);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Options for Ari Player"]')?.click();
    });

    const mixedSide = [...container.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Mixed-pairing level"))
      ?.querySelector("select");
    expect(Array.from(mixedSide?.options ?? []).map((option) => option.textContent?.trim()))
      .toEqual([defaultLabel, alternateLabel]);
    expect(mixedSide?.value).toBe("");
    expect(container.textContent).not.toContain("Female flex");

    await act(async () => {
      if (mixedSide) {
        mixedSide.value = alternateSide;
        mixedSide.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    expect(mocks.api).toHaveBeenLastCalledWith(
      "/api/sessions/LIVE01/players/player-1/preferences",
      "PATCH",
      { mixedSideOverride: alternateSide },
    );
    expect(changed).toHaveBeenCalledOnce();
  });

  it.each([
    { label: "explicit", mixedSideOverride: MixedSide.UPPER },
    { label: "legacy", mixedSideOverride: null },
  ])("clears a $label female Upper Side to the default", async ({ mixedSideOverride }) => {
    mocks.api.mockResolvedValue({});
    const session = sessionFixture();
    session.mode = SessionMode.MIXICANO;
    session.status = "WAITING";
    session.players[0].gender = PlayerGender.FEMALE;
    session.players[0].partnerPreference = PartnerPreference.OPEN;
    session.players[0].mixedSideOverride = mixedSideOverride;

    await render(session);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Options for Ari Player"]')?.click();
    });

    const mixedSide = [...container.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Mixed-pairing level"))
      ?.querySelector("select");
    expect(mixedSide?.value).toBe(MixedSide.UPPER);

    await act(async () => {
      if (mixedSide) {
        mixedSide.value = "";
        mixedSide.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    expect(mocks.api).toHaveBeenLastCalledWith(
      "/api/sessions/LIVE01/players/player-1/preferences",
      "PATCH",
      { mixedSideOverride: null },
    );
    expect(changed).toHaveBeenCalledOnce();
  });

  it("loads club members and adds one with their selected session pool", async () => {
    mocks.api.mockImplementation(async (url: string) => {
      if (url.endsWith("/members")) {
        return [{
          id: "member-2",
          name: "Bea Member",
          preferredPool: SessionPool.B,
          gender: PlayerGender.FEMALE,
          representingClubId: "club-1",
          representingClubName: "Club One",
          elo: 1100,
        }];
      }
      return { players: [{ playerId: "member-2", profileClubId: "club-1" }] };
    });
    const session = sessionFixture();
    session.poolsEnabled = false;
    await render(session);

    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add players"))?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.textContent).toContain("Bea Member");
    expect(mocks.api).toHaveBeenCalledWith("/api/clubs/club-1/members");

    await act(async () => container.querySelector<HTMLButtonElement>(".pm-back")?.click());
    expect(container.textContent).not.toContain("Bea Member");
    expect(container.textContent).toContain("Ari Player");

    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add players"))?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add to session"))?.click();
    });

    expect(mocks.api).toHaveBeenLastCalledWith(
      "/api/sessions/LIVE01/join",
      "POST",
      { playerId: "member-2", profileClubId: "club-1", pool: SessionPool.A },
    );
    expect(changed).toHaveBeenCalledOnce();
  });

  it("shows players already in the session without offering to recreate them", async () => {
    mocks.api.mockResolvedValueOnce([]);
    await render();
    await act(async () => {
      [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Add players"))!.click();
    });
    const search = container.querySelector<HTMLInputElement>('[aria-label="Search club members"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, " ari PLAYER ");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Already in session");
    expect(container.textContent).not.toMatch(/No players found|Add new player|Add “/);
  });

  it("prefills a missing roster search as a guest and submits gender, side, and rating", async () => {
    mocks.api.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce({});
    await render();
    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add players"))?.click();
    });
    const search = container.querySelector<HTMLInputElement>('[aria-label="Search club members"]');
    await act(async () => {
      if (search) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(search, "New Guest");
        search.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const addAsGuest = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add “New Guest”"));
    expect(addAsGuest).toBeDefined();
    await act(async () => addAsGuest?.click());
    const guestName = container.querySelector<HTMLInputElement>('.new-player-form input');
    expect(guestName?.value).toBe("New Guest");
    expect(container.querySelector('[aria-label="Starting rating"]')).toBeNull();
    const rating = container.querySelector<HTMLInputElement>('.new-player-form input[type="number"]');
    expect(rating?.value).toBe("1000");
    const selects = container.querySelectorAll<HTMLSelectElement>(".new-player-form select");
    expect(selects[0]?.value).toBe(PlayerGender.UNSPECIFIED);
    await act(async () => {
      selects[0].value = PlayerGender.FEMALE;
      selects[0].dispatchEvent(new Event("change", { bubbles: true }));
    });
    const guestMixedSide = [...container.querySelectorAll<HTMLSelectElement>(".new-player-form select")]
      .find((select) => select.parentElement?.textContent?.includes("Mixed-pairing level"));
    expect(guestMixedSide).toBeUndefined(); // Open pairing does not expose mixed-level overrides.
    const form = container.querySelector<HTMLFormElement>(".new-player-form");
    await act(async () => form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/LIVE01/guests", "POST", {
      name: "New Guest",
      initialElo: 1000,
      gender: PlayerGender.FEMALE,
      mixedSideOverride: null,
      pool: SessionPool.A,
      representingClubId: "club-1",
    });
    expect(changed).toHaveBeenCalledOnce();
  });

  it("uses the session roster and club side for accepted interclub sessions", async () => {
    mocks.api.mockImplementation(async (url: string) => {
      if (url.endsWith("/roster")) {
        return [{
          id: "member-2",
          name: "Bea Member",
          preferredPool: SessionPool.B,
          gender: PlayerGender.FEMALE,
          representingClubId: "club-2",
          representingClubName: "Club Two",
          elo: 1100,
        }];
      }
      return { players: [{ playerId: "member-2", profileClubId: "club-2" }] };
    });
    const session = sessionFixture();
    session.collabFormat = SessionCollabFormat.INTERCLUB;
    session.clubs = [
      { id: "club-1", name: "Club One", role: "HOST", status: "ACCEPTED" },
      { id: "club-2", name: "Club Two", role: "PARTNER", status: "ACCEPTED" },
    ];
    await render(session);

    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add players"))?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add to session"))?.click();
    });

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/LIVE01/roster");
    expect(mocks.api).toHaveBeenLastCalledWith(
      "/api/sessions/LIVE01/join",
      "POST",
      { playerId: "member-2", profileClubId: "club-2", pool: SessionPool.B, representingClubId: "club-2" },
    );
    expect(changed).toHaveBeenCalledOnce();
  });

  const memberToAdd = { id: "member-2", name: "Bea Member", preferredPool: SessionPool.B, gender: PlayerGender.FEMALE, elo: 1100 };
  async function click(label: string) {
    const button = [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === label);
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => button.click());
  }

  it.each([
    { label: "host's existing seat", result: { players: [{ userId: "player-1", profileClubId: "club-1" }] } },
    { label: "another club profile", result: { players: [{ playerId: "member-2", profileClubId: "club-2" }] } },
    { label: "missing roster", result: {} },
  ])("keeps the picker open when a success response contains $label, and allows retry", async ({ result }) => {
    mocks.api.mockResolvedValueOnce([memberToAdd]).mockResolvedValueOnce(result);
    await render();
    await click("Add players");
    await click("Add to session");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Bea Member wasn’t added. Try again.");
    expect(container.querySelector('[aria-label="Add players"]')).not.toBeNull();
    expect(changed).not.toHaveBeenCalled();

    mocks.api.mockResolvedValueOnce({ players: [{ playerId: "member-2", profileClubId: "club-1" }] });
    await click("Add to session");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[aria-label="Players"]')).not.toBeNull();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("preserves the chosen group and clears the roster search after confirmed addition", async () => {
    mocks.api.mockResolvedValueOnce([memberToAdd]).mockResolvedValueOnce({ players: [{ playerId: "member-2", profileClubId: "club-1" }] });
    await render();
    await click("Add players");
    const search = container.querySelector<HTMLInputElement>('[aria-label="Search club members"]')!;
    const group = container.querySelector<HTMLSelectElement>(".pm-pool-choice select")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Bea");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      group.value = SessionPool.A;
      group.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("Add to session");
    expect(mocks.api).toHaveBeenLastCalledWith("/api/sessions/LIVE01/join", "POST", { playerId: "member-2", profileClubId: "club-1", pool: SessionPool.A });
    // The prior roster search must not hide players on the refreshed list.
    expect(container.textContent).toContain("Ari Player");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("uses the selected partner profile in ordinary collaboration without interclub representation", async () => {
    mocks.api.mockResolvedValueOnce([{ ...memberToAdd, profileClubId: "club-2" }]).mockResolvedValueOnce({ players: [{ playerId: "member-2", profileClubId: "club-2" }] });
    const session = sessionFixture();
    session.collabFormat = SessionCollabFormat.FREE_PLAY;
    session.clubs = [
      { id: "club-1", name: "Club One", role: "HOST", status: "ACCEPTED" },
      { id: "club-2", name: "Club Two", role: "PARTNER", status: "ACCEPTED" },
    ];
    await render(session);
    await click("Add players");
    await click("Add to session");
    expect(mocks.api).toHaveBeenLastCalledWith("/api/sessions/LIVE01/join", "POST", { playerId: "member-2", profileClubId: "club-2", pool: SessionPool.B });
    expect(changed).toHaveBeenCalledOnce();
  });

  it("shows an authorization failure without implying that the member was added", async () => {
    mocks.api.mockResolvedValueOnce([memberToAdd]).mockRejectedValueOnce(new Error("Your club access changed."));
    await render();
    await click("Add players");
    await click("Add to session");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Your club access changed.");
    expect(container.querySelector('[aria-label="Add players"]')).not.toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });
});
