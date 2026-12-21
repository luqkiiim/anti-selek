// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HomeScreen from "./HomeScreen";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({
  data: { user: { id: "creator", name: "Ari", canBrowseAllClubs: true } },
  status: "authenticated",
}) }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./Primitives", () => ({
  Avatar: () => <span />,
  ErrorText: ({ error }: { error: string }) => error ? <p role="alert">{error}</p> : null,
  Sheet: ({ open, title, onClose, children }: { open?: boolean; title: string; onClose: () => void; children: ReactNode }) => open ? (
    <div role="dialog" aria-label={title}><button onClick={onClose}>Close</button>{children}</div>
  ) : null,
}));

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  localStorage.clear(); sessionStorage.clear();
  history.replaceState(null, "", "/?chooser=1");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => ({
    ok: true,
    json: async () => String(url) === "/api/user/me"
      ? { user: { id: "creator", name: "Ari", gender: "FEMALE", isQuickAccess: false } }
      : init?.method === "POST" ? { id: "created-club" } : [],
  }) as Response));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

function createButton() {
  return container.querySelector<HTMLButtonElement>('[aria-label="Create club"] .primary')!;
}
async function input(node: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openCreate() {
  await act(async () => Array.from(container.querySelectorAll("button")).find(button => button.textContent?.trim() === "Create club")!.click());
}

async function toggleCode() {
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
}

it.each(["", " club-secret "])("creates a club with an optional join code %j", async (password) => {
  await act(async () => root.render(<HomeScreen />));
  await openCreate();
  const dialog = container.querySelector('[aria-label="Create club"]')!;
  await input(dialog.querySelector<HTMLInputElement>('input[autocomplete="organization"]')!, "Riverside");
  expect(dialog.querySelector('input[type="password"]')).toBeNull();
  if (password) {
    await toggleCode();
    expect(createButton().disabled).toBe(true);
    const code = dialog.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(code.labels?.[0].textContent).toBe("Club join code");
    await input(code, password);
  }
  expect(createButton().disabled).toBe(false);
  await act(async () => createButton().click());

  const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(post[0]).toBe("/api/clubs");
  expect(JSON.parse(post[1]!.body as string)).toEqual({ name: "Riverside", allowJoinRequests: true, ...(password ? { password } : {}) });
  expect(router.push).toHaveBeenCalledWith("/club/created-club?tab=club", { scroll: false });
});

it("blocks short join codes and clears the code and visibility on toggle or close", async () => {
  await act(async () => root.render(<HomeScreen />));
  await openCreate();
  const dialog = container.querySelector('[aria-label="Create club"]')!;
  await input(dialog.querySelector<HTMLInputElement>('input[autocomplete="organization"]')!, "Riverside");
  await toggleCode();
  const code = dialog.querySelector<HTMLInputElement>('input[type="password"]')!;
  await input(code, "123");
  expect(code.getAttribute("aria-invalid")).toBe("true");
  expect(createButton().disabled).toBe(true);
  await act(async () => createButton().click());
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Show code"]')!.click());
  expect(code.type).toBe("text");
  await toggleCode();
  expect(createButton().disabled).toBe(false);
  await toggleCode();
  expect(dialog.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("");
  await act(async () => dialog.querySelector<HTMLButtonElement>("button")!.click());
  await openCreate();
  expect(container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(container.querySelector('input[type="password"]')).toBeNull();
});

it("keeps a duplicate name error on the name until it is edited", async () => {
  await act(async () => root.render(<HomeScreen />));
  await openCreate();
  const name = container.querySelector<HTMLInputElement>('input[autocomplete="organization"]')!;
  await input(name, "AB");
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(createButton().disabled).toBe(true);
  await input(name, "Riverside");
  vi.mocked(fetch).mockResolvedValueOnce({
    ok: false, status: 409, json: async () => ({ field: "clubName", error: "Club name already exists" }),
  } as Response);
  await act(async () => createButton().click());
  expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe("Club name already exists");
  expect(createButton().disabled).toBe(true);
  await input(name, "Riverside East");
  expect(name.getAttribute("aria-invalid")).toBe("false");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(createButton().disabled).toBe(false);
});

it("shows progress and blocks duplicate submissions while creating", async () => {
  await act(async () => root.render(<HomeScreen />));
  await openCreate();
  await input(container.querySelector<HTMLInputElement>('input[autocomplete="organization"]')!, "Riverside");
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  await act(async () => createButton().click());
  expect(createButton().textContent).toBe("Creating…");
  expect(createButton().disabled).toBe(true);
  await act(async () => createButton().click());
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  await act(async () => finish({ ok: true, json: async () => ({ id: "created-club" }) } as Response));
  expect(router.push).toHaveBeenCalledOnce();
});
