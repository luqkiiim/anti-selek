// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Match, SessionData } from "@/components/session/sessionTypes";
import {
  PartnerPreference,
  PlayerGender,
  SessionBalanceMetric,
  SessionCrossoverFrequency,
  SessionCollabFormat,
  SessionMatchmakingStyle,
  SessionMode,
  SessionPairingMode,
  SessionPool,
  SessionType,
} from "@/types/enums";

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  useResource: vi.fn(),
  useAction: vi.fn(),
  scheduleDeferredQueueRecovery: vi.fn(),
  cancelDeferredQueueRecovery: vi.fn(async (): Promise<void> => undefined),
  session: null as SessionData | null,
  sessionResource: null as { data: SessionData | null; error: string; refresh: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> } | null,
  standingsResource: null as { data: { currentLeaderboard: Array<{ userId: string; name: string; sessionPoints: number }> }; error: string; refresh: ReturnType<typeof vi.fn> } | null,
}));

vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("./useSessionController", () => ({ useSessionController: (code: string, globalClubId?: string) => ({ ...mocks.useResource(`/api/sessions/${code}${globalClubId ? `?view=global&clubId=${encodeURIComponent(globalClubId)}` : ""}`), scheduleDeferredQueueRecovery: mocks.scheduleDeferredQueueRecovery, cancelDeferredQueueRecovery: mocks.cancelDeferredQueueRecovery }) }));
vi.mock("./api", async (importOriginal) => ({
  ...await importOriginal<typeof import("./api")>(),
  api: mocks.api,
  useResource: mocks.useResource,
  useAction: mocks.useAction,
}));
vi.mock("@/lib/adminClient", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/adminClient")>(), adminApi: (...args: unknown[]) => mocks.api(...args) }));
vi.mock("./Pager", () => ({
  Pager: ({
    children,
    active,
    pages,
    onChange,
  }: {
    children: (tab: string) => React.ReactNode;
    active: string;
    pages: string[];
    onChange: (tab: string) => void;
  }) => <>
    <nav aria-label="Session tabs">
      {pages.map((page) => <button key={page} onClick={() => onChange(page)}>{page}</button>)}
    </nav>
    <div>{children(active)}</div>
  </>,
}));
vi.mock("./Primitives", () => ({
  Avatar: ({ name, url }: { name: string; url?: string | null }) => <span role="img" aria-label={name}>{url ? "" : name.slice(0, 1)}</span>,
  ErrorText: ({ error }: { error: string }) => error ? <p role="alert">{error}</p> : null,
  Row: ({ title, onClick }: { title: string; onClick: () => void }) => <button onClick={onClick}>{title}</button>,
  Sheet: ({ open, title, children }: { open?: boolean; title: string; children: React.ReactNode }) => open ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));

import LiveSession from "./LiveSession";

type TestPlayer = SessionData["players"][number];

function player(id: string, name: string, isPaused = false): TestPlayer {
  return {
    userId: id,
    sessionPoints: 0,
    isPaused,
    isGuest: false,
    gender: PlayerGender.UNSPECIFIED,
    partnerPreference: PartnerPreference.OPEN,
    pool: SessionPool.A,
    user: { id, name, avatarUrl: null, elo: 1000 },
  };
}

function match(id: string, courtNumber: number, team1Score = 0, team2Score = 0): Match {
  return {
    id,
    status: "IN_PROGRESS",
    team1Score,
    team2Score,
    team1User1: { id: `${id}-a`, name: `Score Player ${courtNumber}A`, avatarUrl: null },
    team1User2: { id: `${id}-b`, name: `Score Player ${courtNumber}B`, avatarUrl: null },
    team2User1: { id: `${id}-c`, name: `Score Player ${courtNumber}C`, avatarUrl: null },
    team2User2: { id: `${id}-d`, name: `Score Player ${courtNumber}D`, avatarUrl: null },
  };
}

function sessionWithCourts(courts: SessionData["courts"], players = courts.flatMap((court) => court.currentMatch ? [
  player(court.currentMatch.team1User1.id, court.currentMatch.team1User1.name),
  player(court.currentMatch.team1User2.id, court.currentMatch.team1User2.name),
  player(court.currentMatch.team2User1.id, court.currentMatch.team2User1.name),
  player(court.currentMatch.team2User2.id, court.currentMatch.team2User2.name),
] : [])): SessionData {
  return {
    id: "session-1",
    code: "TEST01",
    name: "Test session",
    type: "OPEN",
    mode: SessionMode.MEXICANO,
    status: "ACTIVE",
    isTest: true,
    autoQueueEnabled: false,
    respectPlayerRest: true,
    poolsEnabled: false,
    poolACourtAssignments: 0,
    poolBCourtAssignments: 0,
    poolAMissedTurns: 0,
    poolBMissedTurns: 0,
    crossoverMissThreshold: 0,
    crossoverFrequency: SessionCrossoverFrequency.BALANCED,
    viewerCanManage: true,
    viewerIsQuickAccess: false,
    courts,
    players,
  };
}

function setup(session: SessionData) {
  mocks.session = session;
  const sessionResource = { data: session, error: "", refresh: vi.fn(async () => undefined), update: vi.fn((updater: (current: SessionData) => SessionData) => {
    if (sessionResource.data) sessionResource.data = updater(sessionResource.data);
  }) };
  mocks.sessionResource = sessionResource;
  mocks.standingsResource = {
    data: { currentLeaderboard: session.players.map((p) => ({ userId: p.userId, name: p.user.name, sessionPoints: p.sessionPoints })) },
    error: "",
    refresh: vi.fn(async () => undefined),
  };
  mocks.useResource.mockImplementation((url: string | null) => url?.split("?")[0].endsWith("/leaderboard") ? mocks.standingsResource : mocks.sessionResource);
  mocks.useAction.mockImplementation((refresh: () => Promise<unknown>) => ({
    busy: false,
    error: "",
    setError: vi.fn(),
    run: async (action: () => Promise<unknown>, success?: () => void | Promise<void>) => {
      await action();
      await refresh();
      await success?.();
    },
  }));
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("LiveSession score and player controls", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    mocks.api.mockReset().mockResolvedValue({});
    mocks.useResource.mockReset();
    mocks.useAction.mockReset();
    mocks.scheduleDeferredQueueRecovery.mockReset();
    mocks.cancelDeferredQueueRecovery.mockReset().mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("leaves a fresh zeroed match blank", async () => {
    const currentMatch = match("match-1", 1, 0, 0);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    const inputs = container.querySelectorAll<HTMLInputElement>('.court-card input[aria-label$="score"]');
    expect(inputs).toHaveLength(2);
    expect(inputs[0].value).toBe("");
    expect(inputs[1].value).toBe("");
  });

  it("advances from a two-digit score on court two only", async () => {
    const first = match("match-1", 1, 0, 0);
    const second = match("match-2", 2, 0, 0);
    setup(sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: first },
      { id: "court-2", courtNumber: 2, currentMatch: second },
    ]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    const courtTwo = container.querySelectorAll<HTMLElement>(".court-card")[1];
    const inputs = courtTwo.querySelectorAll<HTMLInputElement>('input[aria-label$="score"]');
    inputs[0].focus();
    await act(async () => setInputValue(inputs[0], "21"));
    expect(document.activeElement).toBe(inputs[1]);
    await act(async () => setInputValue(inputs[1], "9"));
    expect(inputs[1].value).toBe("9");
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it("confirms inline, resets confirmation after editing, and clears the finished court", async () => {
    const currentMatch = match("match-1", 1, 0, 0);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]);
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    const inputs = container.querySelectorAll<HTMLInputElement>('.court-card input[aria-label$="score"]');
    const save = () => container.querySelector(".court-card .primary") as HTMLButtonElement;
    await act(async () => setInputValue(inputs[0], "21"));
    await act(async () => setInputValue(inputs[1], "19"));
    await act(async () => save().click());
    expect(save().textContent).toBe("Confirm");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => setInputValue(inputs[0], "20"));
    expect(save().textContent).toBe("Save score");
    await act(async () => save().click());
    await act(async () => save().click());
    expect(mocks.api).toHaveBeenCalledWith("/api/matches/match-1/score", "POST", { team1Score: 20, team2Score: 19 });
    session.courts[0].currentMatch = null;
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(container.querySelector('.court-card input')).toBeNull();
    expect(container.textContent).not.toContain("Result saved");
    expect(container.textContent).not.toContain("Correct score");
    expect(Array.from(container.querySelectorAll("nav[aria-label='Session tabs'] button")).map(button => button.textContent)).toEqual(["Players", "Courts", "Standings"]);
  });

  it("keeps the original score revision with an unsaved draft across shared refreshes", async () => {
    const currentMatch = { ...match("match-1", 1, 0, 0), scoreRevision: 2 };
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]);
    setup(session);
    const render = () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />);
    await act(async () => render());
    const inputs = container.querySelectorAll<HTMLInputElement>('.court-card input[aria-label$="score"]');
    await act(async () => setInputValue(inputs[0], "21"));
    await act(async () => setInputValue(inputs[1], "19"));
    currentMatch.scoreRevision = 3;
    await act(async () => render());
    const save = container.querySelector<HTMLButtonElement>(".court-card .primary")!;
    await act(async () => save.click());
    await act(async () => save.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/matches/match-1/score", "POST", { team1Score: 21, team2Score: 19, scoreRevision: 2 });
  });

  it("clears an approved court as soon as the score POST resolves, while refreshes remain pending", async () => {
    const currentMatch = match("match-1", 1, 0, 0);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]);
    const pendingSave = deferred<unknown>();
    const pendingSessionRefresh = deferred<void>();
    const pendingStandingsRefresh = deferred<void>();
    setup(session);
    mocks.sessionResource!.refresh.mockImplementation(() => pendingSessionRefresh.promise);
    mocks.standingsResource!.refresh.mockImplementation(() => pendingStandingsRefresh.promise);
    mocks.api.mockImplementation((url: string) => url === "/api/matches/match-1/score" ? pendingSave.promise : Promise.resolve({}));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    const inputs = container.querySelectorAll<HTMLInputElement>('.court-card input[aria-label$="score"]');
    await act(async () => setInputValue(inputs[0], "21"));
    await act(async () => setInputValue(inputs[1], "18"));
    const save = container.querySelector<HTMLButtonElement>(".court-card .primary")!;
    await act(async () => save.click());
    await act(async () => save.click());
    expect(save.disabled).toBe(true);

    await act(async () => pendingSave.resolve({
      id: "match-1",
      status: "COMPLETED",
      team1Score: 21,
      team2Score: 18,
      winnerTeam: 1,
    }));

    expect(mocks.sessionResource!.data?.courts[0].currentMatch).toBeNull();
    expect(container.querySelector(".court-card input")).toBeNull();
    expect(mocks.sessionResource!.refresh).toHaveBeenCalledOnce();
    expect(mocks.standingsResource!.refresh).not.toHaveBeenCalled();

    await act(async () => {
      pendingSessionRefresh.resolve();
      pendingStandingsRefresh.resolve();
    });
  });

  it("keeps score saving scoped to one court and prevents duplicate submissions", async () => {
    const first = match("match-1", 1, 0, 0);
    const second = match("match-2", 2, 0, 0);
    const pendingSave = deferred<unknown>();
    setup(sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: first },
      { id: "court-2", courtNumber: 2, currentMatch: second },
    ]));
    mocks.api.mockImplementation((url: string) => url === "/api/matches/match-1/score" ? pendingSave.promise : Promise.resolve({}));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    const courts = container.querySelectorAll<HTMLElement>(".court-card");
    const courtOne = courts[0];
    const courtTwo = courts[1];
    const inputsOne = courtOne.querySelectorAll<HTMLInputElement>('input[aria-label$="score"]');
    const inputsTwo = courtTwo.querySelectorAll<HTMLInputElement>('input[aria-label$="score"]');
    const saveOne = courtOne.querySelector<HTMLButtonElement>(".primary")!;
    const saveTwo = courtTwo.querySelector<HTMLButtonElement>(".primary")!;
    await act(async () => setInputValue(inputsOne[0], "21"));
    await act(async () => setInputValue(inputsOne[1], "18"));
    await act(async () => setInputValue(inputsTwo[0], "21"));
    await act(async () => setInputValue(inputsTwo[1], "17"));
    await act(async () => saveOne.click());
    expect(saveOne.textContent).toBe("Confirm");
    await act(async () => saveOne.click());
    await act(async () => saveOne.click());

    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api).toHaveBeenCalledWith("/api/matches/match-1/score", "POST", { team1Score: 21, team2Score: 18 });
    expect(Array.from(inputsOne).every((input) => input.disabled)).toBe(true);
    expect(saveOne.disabled).toBe(true);
    expect(Array.from(inputsTwo).every((input) => !input.disabled)).toBe(true);
    expect(saveTwo.disabled).toBe(false);

    await act(async () => pendingSave.resolve({}));
  });

  it("recovers and retries a failed score save on only the affected court", async () => {
    const first = match("match-1", 1, 0, 0);
    const second = match("match-2", 2, 0, 0);
    const failedSave = deferred<unknown>();
    setup(sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: first },
      { id: "court-2", courtNumber: 2, currentMatch: second },
    ]));
    let attempts = 0;
    mocks.api.mockImplementation((url: string) => {
      if (url === "/api/matches/match-1/score" && attempts++ === 0) return failedSave.promise;
      return Promise.resolve({});
    });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    const courts = container.querySelectorAll<HTMLElement>(".court-card");
    const courtOne = courts[0];
    const courtTwo = courts[1];
    const inputsOne = courtOne.querySelectorAll<HTMLInputElement>('input[aria-label$="score"]');
    const inputsTwo = courtTwo.querySelectorAll<HTMLInputElement>('input[aria-label$="score"]');
    const saveOne = courtOne.querySelector<HTMLButtonElement>(".primary")!;
    const saveTwo = courtTwo.querySelector<HTMLButtonElement>(".primary")!;
    await act(async () => setInputValue(inputsOne[0], "21"));
    await act(async () => setInputValue(inputsOne[1], "18"));
    await act(async () => setInputValue(inputsTwo[0], "21"));
    await act(async () => setInputValue(inputsTwo[1], "17"));
    await act(async () => saveOne.click());
    await act(async () => saveOne.click());

    expect(Array.from(inputsOne).every((input) => input.disabled)).toBe(true);
    expect(Array.from(inputsTwo).every((input) => !input.disabled)).toBe(true);
    await act(async () => {
      failedSave.reject(new Error("Network unavailable"));
      await failedSave.promise.catch(() => undefined);
    });

    expect(courtOne.querySelector('[role="alert"]')?.textContent).toContain("Network unavailable");
    expect(Array.from(inputsOne).every((input) => !input.disabled)).toBe(true);
    expect(saveOne.disabled).toBe(false);
    expect(Array.from(inputsTwo).every((input) => !input.disabled)).toBe(true);
    expect(saveTwo.disabled).toBe(false);
    expect(courtTwo.querySelector('[role="alert"]')).toBeNull();
    expect(inputsOne[0].value).toBe("21");
    expect(inputsTwo[0].value).toBe("21");

    await act(async () => saveOne.click());
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.api).toHaveBeenLastCalledWith("/api/matches/match-1/score", "POST", { team1Score: 21, team2Score: 18 });
    expect(courtTwo.querySelector('[role="alert"]')).toBeNull();
    expect(Array.from(inputsTwo).every((input) => !input.disabled)).toBe(true);
  });

  it.each([false, true])("opens removal directly from a roster row (paused: %s) and confirms before deleting", async isPaused => {
    setup(sessionWithCourts([], [player("unused", "Unused Player", isPaused)]));
    await act(async () => root.render(<LiveSession code="TEST01" activeTab="Players" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.roster [aria-label="Options for Unused Player"]')!.click());
    const options = container.querySelector('[role="dialog"][aria-label="Unused Player"]')!;
    await act(async () => [...options.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "Remove from session")!.click());
    expect(mocks.api).not.toHaveBeenCalled();
    const confirmation = container.querySelector('[role="dialog"][aria-label="Remove player"]')!;
    expect(confirmation.textContent).toContain("Unused Player");
    await act(async () => [...confirmation.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "Remove player")!.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/players/unused", "DELETE");
    expect(mocks.sessionResource?.refresh).toHaveBeenCalledWith(true);
    expect(container.querySelector('[role="dialog"][aria-label="Remove player"]')).toBeNull();
  });

  function rosterButton(name: string) {
    return container.querySelector<HTMLButtonElement>(`button[aria-label="Options for ${name}"]`)!;
  }

  async function playerAction(name: string, label: string) {
    await act(async () => rosterButton(name).click());
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find(item => item.textContent === label);
    expect(button).toBeTruthy();
    await act(async () => button!.click());
  }

  it("restricts availability to the signed-in player and hides host actions", async () => {
    const session = sessionWithCourts([], [player("a", "Alice"), player("b", "Bob")]);
    setup({ ...session, viewerCanManage: false, viewerPlayerId: "a" });
    const view = <LiveSession code="TEST01" activeTab="Players" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />;
    await act(async () => root.render(view));
    expect(rosterButton("Bob")).toBeNull();
    await act(async () => rosterButton("Alice").click());
    expect(container.textContent).not.toContain("Remove from session");
    expect(container.textContent).toContain("Skip next match");
    mocks.sessionResource!.data = { ...session, viewerIsQuickAccess: true, viewerPlayerId: "a" };
    await act(async () => root.render(<LiveSession code="TEST01" activeTab="Players" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(rosterButton("Alice")).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps an active paused player on court and sends pause/resume payloads", async () => {
    const currentMatch = match("match-1", 1, 0, 0);
    const active = player(currentMatch.team1User1.id, currentMatch.team1User1.name);
    const pausedWaiting = player("waiting-paused", "Paused Waiting", true);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }], [active, pausedWaiting]);
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("nav[aria-label='Session tabs'] button")).find((button) => button.textContent === "Players")?.click());

    await playerAction(active.user.name, "Pause after game");
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/pause-player", "POST", { playerId: active.userId, isPaused: true });

    active.isPaused = true;
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(container.textContent).toContain("Break after this game");

    await playerAction(pausedWaiting.user.name, "Resume");
    expect(mocks.api).toHaveBeenLastCalledWith("/api/sessions/TEST01/pause-player", "POST", { playerId: pausedWaiting.userId, isPaused: false });
    pausedWaiting.isPaused = false;
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(container.textContent).toContain("Waiting");
  });

  it("updates a paused player immediately without waiting for POST or standings", async () => {
    const session = sessionWithCourts([], [player("a", "Alice"), player("b", "Bob")]);
    setup(session);
    const save = deferred<unknown>();
    const refresh = deferred<void>();
    mocks.api.mockReturnValue(save.promise);
    mocks.sessionResource!.refresh.mockReturnValue(refresh.promise);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("nav[aria-label='Session tabs'] button")).find(button => button.textContent === "Players")?.click());
    await playerAction("Alice", "Pause");
    const resume = rosterButton("Alice");
    expect(resume.textContent).toContain("On break");
    expect(resume!.disabled).toBe(true);
    expect(rosterButton("Bob").disabled).toBe(false);
    await act(async () => resume!.click());
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.standingsResource!.refresh).not.toHaveBeenCalled();
    // A poll started before the click must not undo the pending state.
    mocks.sessionResource!.data = { ...session, players: session.players.map(p => ({ ...p })) };
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(rosterButton("Alice").textContent).toContain("On break");
    await act(async () => save.resolve({}));
    expect(rosterButton("Alice").textContent).toContain("On break");
    expect(mocks.standingsResource!.refresh).not.toHaveBeenCalled();
    session.players[0].isPaused = true;
    await act(async () => refresh.resolve());
  });

  it("restores the player and shows the server error when pausing fails", async () => {
    setup(sessionWithCourts([], [player("a", "Alice")]));
    const save = deferred<unknown>();
    mocks.api.mockReturnValue(save.promise);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("nav[aria-label='Session tabs'] button")).find(button => button.textContent === "Players")?.click());
    await playerAction("Alice", "Pause");
    expect(rosterButton("Alice").textContent).toContain("On break");
    await act(async () => save.reject(new Error("Unable to pause Alice")));
    expect(rosterButton("Alice").disabled).toBe(false);
    expect(container.textContent).toContain("Unable to pause Alice");
  });

  it("confirms a court reshuffle before sending the existing generate-match request", async () => {
    const currentMatch = match("match-1", 1);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Court 1 options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Reshuffle match")?.click());
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Reshuffle this match?");
    expect(container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.parentElement?.textContent).toBe("Best Match");
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Reshuffle match")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", {
      courtId: "court-1",
      forceReshuffle: true,
      expectedMatchId: currentMatch.id,
    });
  });

  it("adds details to the active court menu alongside reshuffle and clear", async () => {
    const currentMatch = match("match-1", 1);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Court 1 options"]')?.click());
    const actions = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] .court-action-row'));
    expect(actions.map((button) => button.textContent?.trim())).toEqual(["Details", "Reshuffle match", "Clear court"]);
    expect(container.textContent).not.toContain("Replace one player");
    expect(container.textContent).not.toContain("Reshuffle without one player");

    await act(async () => actions[2].click());
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Clear court?");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Clear court")?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", {
      courtId: "court-1",
      undoCurrentMatch: true,
    });
  });

  it("applies the confirmed cleared court before a follow-up refresh completes", async () => {
    const currentMatch = match("cleared-match", 1);
    const otherMatch = match("other-match", 2);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }, { id: "court-2", courtNumber: 2, currentMatch: otherMatch }]));
    mocks.api.mockResolvedValue({ ok: true, undoneMatchId: currentMatch.id, autoAssignedMatch: null, queuedMatch: null });
    const refresh = deferred<void>(); mocks.sessionResource!.refresh.mockReturnValue(refresh.promise);
    try {
      await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Court 1 options"]')!.click());
      await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(b => b.textContent === "Clear court")!.click());
      await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(b => b.textContent === "Clear court")!.click());
      expect(mocks.sessionResource!.data!.courts[0].currentMatch).toBeNull();
      expect(mocks.sessionResource!.data!.courts[1].currentMatch?.id).toBe(otherMatch.id);
      expect(mocks.sessionResource!.update).toHaveBeenCalledWith(expect.any(Function), { urgent: true });
    } finally { await act(async () => refresh.resolve()); }
  });

  it("applies the queued match automatically assigned by a confirmed clear", async () => {
    const currentMatch = match("cleared-match", 1);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]));
    mocks.api.mockResolvedValue({ ok: true, undoneMatchId: currentMatch.id, autoAssignedMatch: { ...currentMatch, id: "assigned-match", courtId: "court-1" }, queuedMatch: null });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Court 1 options"]')!.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(b => b.textContent === "Clear court")!.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(b => b.textContent === "Clear court")!.click());
    expect(mocks.sessionResource!.data!.courts[0].currentMatch?.id).toBe("assigned-match");
    expect(mocks.sessionResource!.data!.queuedMatch).toBeNull();
  });

  it("does not clear a newer lineup when an older clear response arrives late", async () => {
    const currentMatch = match("cleared-match", 1);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]));
    const response = deferred<unknown>(); mocks.api.mockReturnValue(response.promise);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Court 1 options"]')!.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(b => b.textContent === "Clear court")!.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(b => b.textContent === "Clear court")!.click());
    mocks.sessionResource!.data = { ...mocks.sessionResource!.data!, courts: [{ id: "court-1", courtNumber: 1, currentMatch: match("newer-match", 1) }] };
    await act(async () => response.resolve({ ok: true, undoneMatchId: currentMatch.id, autoAssignedMatch: null, queuedMatch: null }));
    expect(mocks.sessionResource!.data!.courts[0].currentMatch?.id).toBe("newer-match");
  });

  it("lets a player open numeric pairing details directly from the court menu", async () => {
    const currentMatch = { ...match("match-details", 1), createdAt: "2026-09-28T10:30:00Z" };
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]);
    session.viewerCanManage = false;
    session.players[0].user.elo = 1200;
    session.players[2].user.elo = 1100;
    const prior = {
      id: "prior", status: "COMPLETED", winnerTeam: 1,
      createdAt: "2026-09-28T10:00:00Z", completedAt: "2026-09-28T10:20:00Z",
      team1User1Id: currentMatch.team1User1.id, team1User2Id: currentMatch.team1User2.id,
      team2User1Id: currentMatch.team2User1.id, team2User2Id: currentMatch.team2User2.id,
    };
    session.matches = [prior, { ...prior, id: "later", createdAt: "2026-09-28T10:40:00Z", completedAt: "2026-09-28T10:50:00Z" }];
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    const court = container.querySelector(".court-card")!;
    expect(court.textContent).not.toContain("Details");
    await act(async () => court.querySelector<HTMLButtonElement>('[aria-label="Court 1 options"]')!.click());
    const actions = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] .court-action-row'));
    expect(actions.map((button) => button.textContent?.trim())).toEqual(["Details"]);
    await act(async () => actions[0].click());
    const dialog = container.querySelector('[role="dialog"][aria-label="Details"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Rating gap50");
    expect(dialog.textContent).toContain("Average1100");
    expect(dialog.textContent).toContain("Average1050");
    expect(Array.from(dialog.querySelectorAll('[aria-label="Shared court repeats"] dd')).map((node) => node.textContent)).toEqual(["1", "1", "1", "1", "1", "1"]);
    expect(Array.from(dialog.querySelectorAll('[aria-label="Partner repeats"] dd')).map((node) => node.textContent)).toEqual(["1", "1"]);
    expect(Array.from(dialog.querySelectorAll('[aria-label="Opponent repeats"] dd')).map((node) => node.textContent)).toEqual(["1", "1", "1", "1"]);
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it("offers reshuffle, rest, and pause from court player actions", async () => {
    const currentMatch = match("match-1", 1);
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    const playerAction = container.querySelector<HTMLButtonElement>('[aria-label="Player actions for Score Player 1A"]');
    expect(playerAction).toBeTruthy();
    await act(async () => playerAction?.click());
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Player actions");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Score Player 1A");
    expect(container.querySelectorAll('[role="dialog"] .court-action-row')).toHaveLength(3);

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Reshuffle without Score Player 1A"]')?.click());
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>('[role="dialog"] .primary')!.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", {
      courtId: "court-1",
      forceReshuffle: true,
      excludedUserId: "match-1-a",
      expectedMatchId: "match-1",
    });
  });

  it("asks before resting a court player and sends the confirmed match identity", async () => {
    const currentMatch = match("match-rest", 1);
    setup(sessionWithCourts([{ id: "court-rest", courtNumber: 1, currentMatch }]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Player actions for Score Player 1A"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Sit out this game")?.click());
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Sit out this game?");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("This counts as their turn.");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Cancel")?.click());
    expect(mocks.api).not.toHaveBeenCalled();

    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Sit out this game")?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Confirm sit out")?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", {
      courtId: "court-rest",
      forceReshuffle: true,
      excludedUserId: "match-rest-a",
      restUserId: "match-rest-a",
      expectedMatchId: "match-rest",
    });
  });

  it("pauses and clears a court player when fewer than four eligible players remain", async () => {
    const currentMatch = match("match-1", 1);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]);
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Player actions for Score Player 1A"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Pause & clear game")?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Pause & clear game")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/pause-player", "POST", {
      playerId: "match-1-a",
      isPaused: true,
      courtId: "court-1",
      currentMatchId: "match-1",
    });
    expect(mocks.api).not.toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", expect.anything());
  });

  it("rebuilds the court after pausing when four eligible players remain", async () => {
    const currentMatch = match("match-1", 1);
    const waitingPlayer = player("waiting-1", "Waiting Player");
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }], [
      player(currentMatch.team1User1.id, currentMatch.team1User1.name),
      player(currentMatch.team1User2.id, currentMatch.team1User2.name),
      player(currentMatch.team2User1.id, currentMatch.team2User1.name),
      player(currentMatch.team2User2.id, currentMatch.team2User2.name),
      waitingPlayer,
    ]));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Player actions for Score Player 1A"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Pause & clear game")?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((button) => button.textContent === "Pause & clear game")?.click());

    expect(mocks.api.mock.calls.slice(-2)).toEqual([
      ["/api/sessions/TEST01/pause-player", "POST", {
        playerId: "match-1-a",
        isPaused: true,
        courtId: "court-1",
        currentMatchId: "match-1",
      }],
      ["/api/sessions/TEST01/generate-match", "POST", { courtId: "court-1" }],
    ]);
  });

  it("creates a court manual match from four selected active players", async () => {
    const session = sessionWithCourts(
      [{ id: "court-1", courtNumber: 1, currentMatch: null }],
      [player("a", "Ari"), player("b", "Bea"), player("c", "Chen"), player("d", "Dee")],
    );
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Match options for Court 1"]')!.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Manual")!.click());
    for (let i = 0; i < 4; i += 1) {
      const option = container.querySelectorAll<HTMLButtonElement>(".manual-player-option")[i];
      await act(async () => option.click());
    }
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Create match")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", {
      courtId: "court-1",
      manualTeams: { team1: ["a", "b"], team2: ["c", "d"] },
    });
  });

  it("replaces a queued player's spot using the queue-match route", async () => {
    const queued = match("queued-1", 2);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: match("court-match", 1) }]);
    session.queuedMatch = queued;
    session.players.push(
      player(queued.team1User1.id, queued.team1User1.name),
      player(queued.team1User2.id, queued.team1User2.name),
      player(queued.team2User1.id, queued.team2User1.name),
      player(queued.team2User2.id, queued.team2User2.name),
    );
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next up options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent?.includes(`Replace ${queued.team1User1.name}`))?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/queue-match", "POST", {
      replaceUserId: queued.team1User1.id,
    });
  });

  it("edits a queued lineup manually by clearing it and posting the selected teams", async () => {
    const queued = match("queued-1", 2);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: match("court-match", 1) }]);
    session.queuedMatch = queued;
    session.players.push(
      player(queued.team1User1.id, queued.team1User1.name),
      player(queued.team1User2.id, queued.team1User2.name),
      player(queued.team2User1.id, queued.team2User1.name),
      player(queued.team2User2.id, queued.team2User2.name),
    );
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next up options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Edit manually")?.click());
    for (let i = 0; i < 4; i += 1) {
      const option = container.querySelectorAll<HTMLButtonElement>(".manual-player-option")[i];
      await act(async () => option.click());
    }
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Save next match")?.click());

    expect(mocks.api).toHaveBeenNthCalledWith(1, "/api/sessions/TEST01/queue-match", "DELETE");
    expect(mocks.api).toHaveBeenNthCalledWith(2, "/api/sessions/TEST01/queue-match", "POST", {
      manualTeams: {
        team1: [queued.team1User1.id, queued.team1User2.id],
        team2: [queued.team2User1.id, queued.team2User2.id],
      },
    });
  });

  it("saves live settings through the active-session settings contract", async () => {
    const session = sessionWithCourts([
      { id: "court-1", courtNumber: 1, label: null, currentMatch: null },
      { id: "court-2", courtNumber: 2, label: "Show court", currentMatch: null },
    ]);
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Session settings")?.click());

    const courtLabel = container.querySelector<HTMLInputElement>('[aria-label="Court 1 label"]');
    expect(container.querySelector('[aria-label="Session name"]')).toBeNull();
    expect(courtLabel).toBeTruthy();
    await act(async () => setInputValue(courtLabel!, "North"));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Prepare the next game"]')?.click());
    expect(container.textContent).not.toContain("Respect extra rest");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Save settings")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01", "PATCH", {
      autoQueueEnabled: true,
      respectPlayerRest: true,
      courtLabels: [
        { courtNumber: 1, label: "North" },
        { courtNumber: 2, label: "Show court" },
      ],
    });
  });

  it("saves court quantity during play without sending locked gameplay settings", async () => {
    setup(sessionWithCourts([1, 2, 3].map(courtNumber => ({ id: `court-${courtNumber}`, courtNumber, currentMatch: null }))));
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(button => button.textContent === "Session settings")?.click());
    await act(async () => setSelectValue(container.querySelector<HTMLSelectElement>('[aria-label="Court count"]')!, "1"));
    expect(container.textContent).toContain("Scores and history stay.");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find(button => button.textContent === "Save settings")?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01", "PATCH", {
      autoQueueEnabled: false, respectPlayerRest: true, courtCount: 1,
      courtLabels: [{ courtNumber: 1, label: null }],
    });
  });

  it("confirms the queued-match removal before saving auto queue off", async () => {
    const session = sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: null },
    ]);
    session.autoQueueEnabled = true;
    session.queuedMatch = match("queued-1", 2);
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Session settings")?.click());
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Prepare the next game"]')?.click());

    expect(container.textContent).toContain("Saving with “Prepare the next game” off will remove it.");
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Turn off and clear on save")?.click());
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Prepare the next game"]')?.getAttribute("aria-checked")).toBe("false");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Save settings")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01", "PATCH", {
      autoQueueEnabled: false,
      respectPlayerRest: true,
      courtLabels: [{ courtNumber: 1, label: null }],
    });
  });

  it("keeps unsaved court-label edits when the session poll refreshes", async () => {
    const session = sessionWithCourts([
      { id: "court-1", courtNumber: 1, label: null, currentMatch: null },
    ]);
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Session settings")?.click());
    await act(async () => setInputValue(container.querySelector<HTMLInputElement>('[aria-label="Court 1 label"]')!, "North"));

    const polledSession = { ...session, courts: [{ ...session.courts[0], label: "Server label" }] };
    mocks.sessionResource = { data: polledSession, error: "", refresh: vi.fn(async () => undefined), update: vi.fn() };
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    expect(container.querySelector<HTMLInputElement>('[aria-label="Court 1 label"]')?.value).toBe("North");
  });

  it("edits the full session setup while waiting, then keeps the session ready to start", async () => {
    const session = sessionWithCourts(
      [{ id: "court-1", courtNumber: 1, currentMatch: null }],
      [player("a", "Ari"), player("b", "Bea"), player("c", "Chen"), player("d", "Dee")],
    );
    session.status = "WAITING";
    session.type = SessionType.SOCIAL_MIX;
    session.matchmakingStyle = SessionMatchmakingStyle.SOCIAL;
    session.balanceMetric = SessionBalanceMetric.RATING;
    session.pairingMode = SessionPairingMode.OPEN;
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.getAttribute("aria-label") === "Review session settings")?.click());
    await act(async () => setSelectValue(container.querySelector<HTMLSelectElement>('[aria-label="Matchmaking style"]')!, SessionMatchmakingStyle.BALANCED));
    await act(async () => setSelectValue(container.querySelector<HTMLSelectElement>('[aria-label="Balance teams using"]')!, SessionBalanceMetric.SESSION_POINTS));
    await act(async () => setSelectValue(container.querySelector<HTMLSelectElement>('[aria-label="Pairing"]')!, SessionPairingMode.MIXED));
    await act(async () => setSelectValue(container.querySelector<HTMLSelectElement>('[aria-label="Court count"]')!, "3"));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Player groups"]')?.click());
    await act(async () => setSelectValue(container.querySelector<HTMLSelectElement>('[aria-label="Mix groups"]')!, SessionCrossoverFrequency.FREQUENT));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Save settings")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01", "PATCH", {
      autoQueueEnabled: false,
      respectPlayerRest: true,
      courtLabels: [
        { courtNumber: 1, label: null },
      ],
      courtCount: 3,
      gameplaySettings: {
        matchmakingStyle: SessionMatchmakingStyle.BALANCED,
        balanceMetric: SessionBalanceMetric.SESSION_POINTS,
        pairingMode: SessionPairingMode.MIXED,
        poolsEnabled: true,
        crossoverFrequency: SessionCrossoverFrequency.FREQUENT,
        courtCount: 3,
      },
    });
    expect(container.textContent).toContain("Not started");
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((button) => button.textContent === "Start session")).toBe(true);
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((button) => button.textContent === "Manage players")).toBe(true);
  });

  it("saves a trimmed session name before starting and rejects a blank draft", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    session.status = "WAITING";
    session.viewerCanRename = true;
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Review session settings"]')?.click());
    const nameInput = container.querySelector<HTMLInputElement>('[aria-label="Session name"]')!;
    expect(nameInput.value).toBe("Test session");
    const save = Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Save settings")!;
    expect(save.disabled).toBe(true);
    await act(async () => setInputValue(nameInput, "   "));
    expect(save.disabled).toBe(true);
    await act(async () => setInputValue(nameInput, "  Friday games  "));
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01", "PATCH", expect.objectContaining({ name: "Friday games" }));
  });

  it("hides the name field from a partner operator", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    session.status = "WAITING";
    session.viewerCanRename = false;
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Review session settings"]')?.click());
    expect(container.querySelector('[aria-label="Session name"]')).toBeNull();
  });

  it("confirms reset data loss and returns to a ready state for setup changes", async () => {
    const session = sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: match("match-1", 1) },
    ]);
    setup(session);
    mocks.api.mockImplementation(async (url: string) => {
      if (url.endsWith("/reset")) {
        return {
          ...session,
          status: "WAITING",
          resultsRevision: 1,
          courts: session.courts.map(court => ({ ...court, currentMatch: null })),
          matches: [],
          queuedMatch: null,
        };
      }
      return {};
    });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Session settings")?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Reset session to change setup")?.click());

    expect(container.textContent).toContain("permanently removes every match, score, and standing");
    expect(container.textContent).toContain("reverses its rating changes");
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Reset session")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/reset", "POST");
    expect(container.textContent).toContain("Not started");
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((button) => button.getAttribute("aria-label") === "Review session settings")).toBe(true);
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((button) => button.textContent === "Manage players")).toBe(true);
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((button) => button.textContent === "Start session")).toBe(true);
  });

  it("requires confirmation before a host admin deletes a waiting session", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    session.status = "WAITING";
    session.viewerCanDelete = true;
    setup(session);
    const onDeleted = vi.fn(async () => undefined);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} onDeleted={onDeleted} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Delete session")?.click());
    expect(container.textContent).toContain("This cannot be undone");
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Delete session")?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/delete", "DELETE");
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("rolls back an eligible completed session only after confirmation", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    session.status = "COMPLETED";
    session.isTest = false;
    session.viewerCanRollback = true;
    setup(session);
    const onDeleted = vi.fn(async () => undefined);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} onDeleted={onDeleted} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    const menu = container.querySelector('[role="dialog"][aria-label="Options"]');
    expect(menu?.textContent).toContain("Rollback session");
    expect(menu?.textContent).not.toContain("Cancel session");
    await act(async () => Array.from(menu?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((button) => button.textContent === "Rollback session")?.click());

    const confirmation = container.querySelector('[role="dialog"][aria-label="Rollback this session?"]');
    expect(confirmation).not.toBeNull();
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => Array.from(confirmation?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((button) => button.textContent === "Rollback and delete session")?.click());

    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/rollback", "POST");
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("hides rollback for a completed session that is not eligible", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    session.status = "COMPLETED";
    session.isTest = false;
    session.viewerCanRollback = false;
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    const menu = container.querySelector('[role="dialog"][aria-label="Options"]');
    expect(menu?.textContent).toContain("Match history");
    expect(menu?.textContent).not.toContain("Rollback session");
  });

  it("keeps the completed results visible after the host ends a session", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }], [player("winner", "Winner")]);
    setup(session);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      new Blob(["png"], { type: "image/png" }),
      { headers: { "content-type": "image/png" } },
    )));
    const onEnded = vi.fn(async () => undefined);
    mocks.api.mockImplementation(async (url: string) => {
      if (url.endsWith("/end")) session.status = "COMPLETED";
      return {};
    });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={onEnded} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Finish session")?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=dialog] button")).find((button) => button.textContent === "Finish & show results")?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/end", "POST", { discardUnfinishedMatches: [] });
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Session complete");
    expect(container.textContent).toContain("Save standings as image");
    expect(container.textContent).toContain("No completed games yet.");
  });

  it("requires a second deliberate finish after the server reports changed unfinished games", async () => {
    setup(sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]));
    const { useAction, ApiError } = await vi.importActual<typeof import("./api")>("./api");
    mocks.useAction.mockImplementation(useAction);
    const updatedReview = [{ id: "new-game", status: "PENDING_APPROVAL", scoreRevision: 3, courtNumber: 2 }];
    mocks.api.mockRejectedValueOnce(new ApiError("Review the unfinished games before finishing this session.", 409, "UNFINISHED_MATCHES", { unfinishedMatches: updatedReview })).mockResolvedValue({});
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn()} />));
    const click = async (label: string) => act(async () => { Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === label)!.click(); });
    await click("Finish session");
    await click("Finish & show results");
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Court 2 · awaiting score approval");
    expect(container.textContent).toContain("Review scores");
    await click("Finish & discard unfinished games");
    expect(mocks.api).toHaveBeenLastCalledWith("/api/sessions/TEST01/end", "POST", { discardUnfinishedMatches: updatedReview });
  });

  it("refreshes after a confirmed finish whose follow-up read failed without sending another finish", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    setup(session);
    const { useAction } = await vi.importActual<typeof import("./api")>("./api");
    mocks.useAction.mockImplementation(useAction);
    mocks.sessionResource!.refresh.mockRejectedValueOnce(new Error("Unable to refresh session."));
    mocks.api.mockResolvedValueOnce({}).mockResolvedValueOnce({ ...session, status: "COMPLETED" });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn()} />));
    const click = async (label: string) => act(async () => { Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === label)!.click(); });
    await click("Finish session");
    await click("Finish & show results");
    expect(container.textContent).toContain("Unable to refresh session.");
    await click("Refresh to check");
    expect(mocks.api.mock.calls.filter(call => call[1] === "POST")).toHaveLength(1);
    expect(mocks.api).toHaveBeenLastCalledWith("/api/sessions/TEST01");
  });

  it("opens the native recap share synchronously once the image is prepared", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }], [player("winner", "Winner")]);
    session.status = "COMPLETED";
    setup(session);
    const imageResponse = deferred<Response>();
    const fetchImage = vi.fn(() => imageResponse.promise);
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchImage);
    vi.stubGlobal("navigator", { ...navigator, share, canShare: () => true });

    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    const shareButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Preparing image"));
    expect(shareButton?.disabled).toBe(true);
    expect(fetchImage).toHaveBeenCalledTimes(1);

    await act(async () => imageResponse.resolve(new Response(
      new Blob(["png"], { type: "image/png" }),
      { headers: { "content-type": "image/png" } },
    )));

    const readyButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Save standings as image"));
    expect(readyButton?.disabled).toBe(false);
    act(() => {
      readyButton?.click();
      expect(share).toHaveBeenCalledTimes(1);
    });
    expect(share.mock.calls[0]?.[0].files[0]).toBeInstanceOf(File);
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it("creates matches across eligible open courts and offers per-court formats", async () => {
    const session = sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: null },
      { id: "court-2", courtNumber: 2, currentMatch: null },
    ], Array.from({ length: 8 }, (_, index) => player(`p${index}`, `Player ${index + 1}`)));
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));

    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.includes("Create matches"))?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/generate-match", "POST", { courtIds: ["court-1", "court-2"] });
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.getAttribute("aria-label") === "Match options for Court 1")?.click());
    expect(container.textContent).toContain("Men's Court");
    expect(container.textContent).toContain("Women's Court");
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Best Match")?.click());
    expect(mocks.api).toHaveBeenLastCalledWith("/api/sessions/TEST01/generate-match", "POST", { courtId: "court-1" });
  });

  it("queues the next match on demand when every court is busy", async () => {
    const currentMatch = match("match-1", 1);
    const session = sessionWithCourts(
      [{ id: "court-1", courtNumber: 1, currentMatch }],
      [
        ...[currentMatch.team1User1, currentMatch.team1User2, currentMatch.team2User1, currentMatch.team2User2].map((entry) => player(entry.id, entry.name)),
        ...Array.from({ length: 4 }, (_, index) => player(`waiting-${index}`, `Waiting ${index + 1}`)),
      ],
    );
    setup(session);
    const queuedMatch = {
      id: "queue-1",
      team1User1: { id: "waiting-0", name: "Waiting 1" },
      team1User2: { id: "waiting-1", name: "Waiting 2" },
      team2User1: { id: "waiting-2", name: "Waiting 3" },
      team2User2: { id: "waiting-3", name: "Waiting 4" },
    };
    mocks.api.mockResolvedValue({ queuedMatch });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.includes("Queue next match"))?.click());
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Best Match")?.click());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/queue-match", "POST");
    expect(mocks.sessionResource!.data?.queuedMatch).toMatchObject(queuedMatch);
  });

  it("patches committed courts and schedules deferred recovery before a slow refresh finishes", async () => {
    const session = sessionWithCourts([
      { id: "court-1", courtNumber: 1, currentMatch: null },
      { id: "court-2", courtNumber: 2, currentMatch: null },
    ], Array.from({ length: 8 }, (_, index) => player(`p${index}`, `Player ${index + 1}`)));
    setup(session);
    const pendingRefresh = deferred<void>();
    mocks.sessionResource!.refresh.mockImplementation(() => pendingRefresh.promise);
    mocks.api.mockResolvedValue({ matches: [
      { ...match("created-1", 1), courtId: "court-1" },
      { ...match("created-2", 2), courtId: "court-2" },
    ], queuedMatch: null, deferredQueueRecovery: true });
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.includes("Create matches"))?.click());

    expect(mocks.sessionResource!.data?.courts.map(court => court.currentMatch?.id)).toEqual(["created-1", "created-2"]);
    expect(mocks.sessionResource!.update).toHaveBeenLastCalledWith(expect.any(Function), { urgent: true });
    expect(mocks.scheduleDeferredQueueRecovery).toHaveBeenCalledOnce();
    expect(mocks.sessionResource!.refresh).toHaveBeenCalledOnce();
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(container.textContent).toContain("Score Player 1A");
    await act(async () => pendingRefresh.resolve());
  });

  it("waits for deferred recovery before clearing the visible next match", async () => {
    const currentMatch = match("match-1", 1);
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch }]);
    session.queuedMatch = { ...match("queued-1", 2), createdAt: "2026-10-17T00:00:00Z" };
    setup(session);
    const pendingRecovery = deferred<void>();
    mocks.cancelDeferredQueueRecovery.mockImplementation(() => pendingRecovery.promise);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next up options"]')?.click());
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Clear next match")?.click());
    await act(async () => container.querySelector<HTMLButtonElement>('[role="dialog"] .primary')?.click());
    expect(mocks.cancelDeferredQueueRecovery).toHaveBeenCalledOnce();
    expect(mocks.api).not.toHaveBeenCalled();

    await act(async () => pendingRecovery.resolve());
    expect(mocks.api).toHaveBeenCalledWith("/api/sessions/TEST01/queue-match", "DELETE");
    expect(mocks.sessionResource!.data?.queuedMatch).toBeNull();
    expect(container.querySelector('[aria-label="Next up options"]')).toBeNull();
  });

  it("shows the interclub lead using completed results only", async () => {
    const session = sessionWithCourts([{ id: "court-1", courtNumber: 1, currentMatch: null }]);
    session.collabFormat = SessionCollabFormat.INTERCLUB;
    session.clubs = [
      { id: "club-a", name: "Alpha", role: "HOST", status: "ACCEPTED" },
      { id: "club-b", name: "Beta", role: "PARTNER", status: "ACCEPTED" },
    ];
    session.matches = [{
      id: "done", status: "COMPLETED", team1ClubId: "club-a", team2ClubId: "club-b",
      team1User1Id: "a", team1User2Id: "b", team2User1Id: "c", team2User2Id: "d",
      team1Score: 21, team2Score: 18, winnerTeam: 1,
    }];
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(container.textContent).toContain("Club score");
    expect(container.textContent).toContain("Alpha leads");
  });
  it("propagates global club context to both session reads and hides scoring", async () => {
    const session = sessionWithCourts([{ id: "court", courtNumber: 1, currentMatch: match("match", 1) }]);
    setup(session);
    await act(async () => root.render(<LiveSession globalClubId="club with spaces" code="TEST01" onBack={vi.fn()} onEnded={vi.fn(async () => undefined)} />));
    expect(mocks.useResource).toHaveBeenCalledWith("/api/sessions/TEST01?view=global&clubId=club%20with%20spaces");
    expect(mocks.useResource).toHaveBeenCalledWith("/api/sessions/TEST01/leaderboard?view=global&clubId=club%20with%20spaces", expect.objectContaining({ enabled: true }));
    expect(container.querySelector('[aria-label="Team 1 score"]')).toBeNull();
    expect(container.textContent).not.toContain("Save score");
    expect(container.querySelector('[aria-label="Player actions for Score Player 1A"]')).toBeNull();
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it("shares the regular session URL when the viewer is browsing globally", async () => {
    const session = sessionWithCourts([{ id: "court", courtNumber: 1, currentMatch: null }]);
    session.viewerCanManage = false;
    setup(session);
    await act(async () => root.render(<LiveSession globalClubId="club with spaces" code="TEST01" onBack={vi.fn()} onEnded={vi.fn()} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More options"]')!.click());
    const share = [...container.querySelectorAll("button")].find(button => button.textContent === "Share session")!;
    await act(async () => share.click());
    const message = container.querySelector('[aria-label="Session message"]')!.textContent!;
    const url = new URL(message.split("\n").find(line => line.startsWith("Session: "))!.slice(9));
    expect(url.pathname).toBe("/session/TEST01");
    expect(url.searchParams.has("view")).toBe(false);
    expect(url.searchParams.has("clubId")).toBe(false);
  });

  it("allows a participating account to submit its own match without host controls", async () => {
    const currentMatch = match("participant-match", 1);
    const session = sessionWithCourts([{ id: "court", courtNumber: 1, currentMatch }]);
    session.viewerCanManage = false;
    session.viewerUserId = "account-a";
    session.viewerPlayerId = currentMatch.team1User1.id;
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn()} />));
    expect(container.querySelector('[aria-label="Team 1 score"]')).not.toBeNull();
    expect(Array.from(container.querySelectorAll("button")).some(b => b.textContent === "Save score")).toBe(true);
    expect(container.querySelector('[aria-label="Player actions for Score Player 1A"]')).toBeNull();
  });

  it("offers approval only to the opposing participating account", async () => {
    const currentMatch = { ...match("pending-match", 1, 21, 18), status: "PENDING_APPROVAL", scoreSubmittedByUserId: "account-a", scoreSubmittedByPlayerId: "pending-match-a" };
    const session = sessionWithCourts([{ id: "court", courtNumber: 1, currentMatch }]);
    session.viewerCanManage = false;
    session.viewerUserId = "account-b";
    session.viewerPlayerId = currentMatch.team2User1.id;
    setup(session);
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn()} />));
    expect(Array.from(container.querySelectorAll("button")).some(b => b.textContent === "Approve score")).toBe(true);
    session.viewerUserId = "account-a";
    session.viewerPlayerId = currentMatch.team1User1.id;
    await act(async () => root.render(<LiveSession code="TEST01" onBack={vi.fn()} onEnded={vi.fn()} />));
    expect(Array.from(container.querySelectorAll("button")).some(b => b.textContent === "Approve score")).toBe(false);
    expect(container.querySelector('[aria-label="Team 1 score"]')).toBeNull();
  });

});
