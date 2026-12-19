// Cursor's Agents window (its "glass" mode) shows every project's chats in one window and has none of
// the IDE's chat panel. Helm presents it to the phone as one window per project, and drives it
// through Cursor's services and the Agents window's own components instead of the IDE's DOM.

export interface GlassPage {
  eval<T = any>(fn: string, ...args: unknown[]): Promise<T>;
  evalFor<T = any>(timeout: number, fn: string, ...args: unknown[]): Promise<T>;
  call(method: string, params?: Record<string, unknown>, timeout?: number): Promise<any>;
  clickWhere(finder: string, ...args: unknown[]): Promise<boolean>;
}

/** True in an Agents window. Runs in the page; IDE windows always have the auxiliary bar. */
export const IS_GLASS = `() => !document.querySelector("#workbench\\\\.parts\\\\.auxiliarybar") && (/cursor-glass/.test(document.body.className) || !!document.querySelector(".ui-prompt-input-editor__input"))`;

/** Parks the Agents window's own services on `window.__helmGlass`. Needs `window.__helmSvc`. */
const SERVICES = `(() => {
  if (window.__helmGlass?.agents) return window.__helmGlass;
  const is = window.__helmSvc?.instantiationService;
  if (!is) return undefined;
  const get = (name) => { for (let c = is; c; c = c._parent) for (const [k, v] of c._services._entries) if (String(k) === name) return v; };
  const active = get("glassActiveAgentService"), commands = get("commandService"), order = get("glassSidebarAgentOrderService"), agents = get("agentRepositoryService");
  if (!active?.getActiveAgentId || !commands?.executeCommand) return undefined;
  // Cursor only loads its most recent chat headers; the sidebar lists the rest from elsewhere.
  try { window.__helmSvc.composerDataService.ensureAllComposerHeadersLoaded?.(); } catch {}
  return (window.__helmGlass = { active, commands, order, agents });
})()`;

/** Where the open chat's input, approvals, queue and question card live. */
const INPUT = `[...document.querySelectorAll(".ui-prompt-input-editor__input[contenteditable=true]")].find(e => e.getBoundingClientRect().width > 0)`;

export const ACTIVE = `() => { const g = ${SERVICES}; return g?.active.getActiveAgentId() || undefined; }`;

export interface GlassGroup {
  path: string;
  name: string;
  at: number;
  chats: Array<{ title: string; age: string; status: string; selected: boolean; composerId: string; updatedAt: number }>;
  archived: Array<{ title: string; composerId: string; age: string }>;
}

export interface GlassState {
  ready: boolean;
  active?: string;
  activeWorking: boolean;
  groups: GlassGroup[];
  pending?: { label: string; approve: string; reject?: string };
  question?: { questions: Array<{ index: number; prompt: string; options: string[]; freeform: boolean; active: boolean }> };
}

export const READ_GLASS = `() => {
  const s = window.__helmSvc, g = ${SERVICES};
  if (!s || !g) return { ready: false, activeWorking: false, groups: [] };
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const active = g.active.getActiveAgentId() || undefined;
  const now = Date.now();
  const age = (t) => { const x = (now - t) / 1000; return !t ? "" : x < 60 ? "now" : x < 3600 ? Math.floor(x / 60) + "m" : x < 86400 ? Math.floor(x / 3600) + "h" : x < 604800 ? Math.floor(x / 86400) + "d" : Math.floor(x / 604800) + "w"; };
  const stop = [...document.querySelectorAll("button[aria-label='Stop generation']")].find(visible);
  // The sidebar lists the Agents window's own agent records, which can hold chats the composer
  // store lacks and know where worktree chats came from; the store fills in what they leave out.
  const val = (x) => x && typeof x === "object" && "_value" in x ? x._value : x;
  const store = new Map((s.composerDataService.allComposersData.allComposers || []).filter(h => h && h.type === "head").map(h => [h.composerId, h]));
  const record = (id) => {
    let a;
    try { a = g.agents?.getAgentHeader?.(id); } catch {}
    const h = store.get(id);
    if ((!a && !h) || val(a?.subagentParentId) || h?.subagentInfo || h?.isBestOfNSubcomposer) return undefined;
    const name = String(val(a?.name) ?? h?.name ?? "").trim();
    if (!name) return undefined;
    const loc = val(a?.location);
    const path = (loc?.type === "worktree" && (loc.sourceRepoRootPath || loc.worktreePath)) || val(a?.environment)?.uri?.fsPath || h?.workspaceIdentifier?.uri?.fsPath || "";
    return {
      id, name, path,
      archived: !!(val(a?.isArchived) ?? h?.isArchived),
      at: val(a?.lastUpdatedAt) || h?.lastUpdatedAt || a?.createdAt || h?.createdAt || 0,
      unfinished: a?.unfinishedRunAt ?? h?.unfinishedRunAt,
      agentStatus: val(a?.status),
      blocking: !!(val(a?.hasPendingInteraction) || val(a?.status) === "needs_attention" || h?.hasBlockingPendingActions),
      unread: !!(val(a?.hasUnreadMessages) ?? h?.hasUnreadMessages),
    };
  };
  let ids;
  try { const v = g.order?.getVisibleAgentIds?.(); if (Array.isArray(v) && v.length) ids = v.filter(id => !String(id).startsWith("bc-")); } catch {}
  const shown = ids ? ids.map(record).filter(r => r && !r.archived) : [];
  const archivedIds = [...store.values()].filter(h => h.isArchived).map(h => h.composerId);
  const rest = (ids ? archivedIds : [...store.keys()]).map(record).filter(r => r && (r.archived || !ids));
  const records = [...shown, ...rest].sort((a, b) => b.at - a.at);
  const groups = new Map();
  for (const r of records) {
    let grp = groups.get(r.path);
    if (!grp) groups.set(r.path, (grp = { path: r.path, name: r.path ? r.path.split("/").filter(Boolean).pop() : "No folder", at: 0, chats: [], archived: [], seen: new Set() }));
    if (r.archived) { if (grp.archived.length < 40) grp.archived.push({ title: r.name, composerId: r.id, age: age(r.at) }); continue; }
    if (grp.chats.length >= 400) continue;
    // The phone tells chats apart by title, so number repeats like Finder does.
    let title = r.name;
    for (let n = 2; grp.seen.has(title); n++) title = r.name + " (" + n + ")";
    grp.seen.add(title);
    grp.at = Math.max(grp.at, r.at);
    // An agent record's lastUpdatedAt stays at its run's start, so only its status tells a long run apart.
    const running = r.agentStatus ? r.agentStatus === "in_progress" : r.id === active ? !!stop : !!r.unfinished && now - r.at < 15 * 60000;
    const status = r.blocking ? "attention" : running ? "working" : r.unread && now - r.at < 86400000 ? "done" : "idle";
    grp.chats.push({ title, age: age(r.at), status, selected: r.id === active, composerId: r.id, updatedAt: r.at });
  }
  const approveSel = "button.ui-shell-tool-call__run-btn, button.ui-shell-tool-call__allowlist-button";
  let approve = [...document.querySelectorAll(approveSel)].find(visible);
  if (!approve) approve = [...document.querySelectorAll("button")].find(b => visible(b) && /^(Run|Accept|Accept All|Allow|Approve)\\b/.test(b.innerText.trim()) && b.closest("[data-message-kind=tool], [data-tool-call-id]"));
  let pending;
  if (approve) {
    const row = approve.closest("[data-tool-call-id], [data-message-kind=tool], .ui-shell-tool-call") || approve.parentElement;
    const reject = row && ([...row.querySelectorAll("button.ui-shell-tool-call__skip-btn")].find(visible) || [...row.querySelectorAll("button")].find(b => visible(b) && /^(Skip|Reject|Deny|Cancel)\\b/.test(b.innerText.trim())));
    pending = { label: (row?.innerText || "").replace(/\\s+\\n/g, "\\n").trim().slice(0, 600), approve: approve.innerText.trim() || "Run", reject: reject?.innerText.trim() };
  }
  const steps = [...document.querySelectorAll(".glass-questionnaire-tray .ui-tray-step")];
  const question = steps.length ? {
    questions: steps.map((q, index) => ({
      index,
      prompt: (q.querySelector(".ui-tray-step__title")?.innerText || "").trim(),
      options: [...q.querySelectorAll(".ui-tray-option:not(.questionnaire-freeform-option) .ui-tray-option__label")].map(o => o.innerText.trim()).filter(Boolean),
      freeform: !!q.querySelector(".questionnaire-freeform-option"),
      active: q.dataset.active === "true",
    })),
  } : undefined;
  return {
    ready: true,
    active,
    activeWorking: !!stop,
    groups: [...groups.values()].filter(x => x.chats.length).map(({ seen, ...x }) => x),
    pending,
    question,
  };
}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens a chat and waits until the window shows it. */
export async function openChat(page: GlassPage, id: string): Promise<boolean> {
  if ((await page.eval<string | undefined>(ACTIVE)) === id) return true;
  // Setting the active id directly drops chats Cursor hasn't loaded onto a blank new chat. Chats
  // older than the Agents window still fail (after ~15s), so put the previous chat back then.
  const r = await page.evalFor<"ok" | "failed" | "unavailable">(
    25000,
    `async (id) => {
      const g = ${SERVICES};
      if (!g) return "unavailable";
      const back = g.active.getActiveAgentId();
      await Promise.race([g.commands.executeCommand("glass.openAgentById", id).catch(() => {}), new Promise((r) => setTimeout(r, 20000))]);
      if (g.active.getActiveAgentId() === id) return "ok";
      if (back) g.commands.executeCommand("glass.openAgentById", back).catch(() => {});
      return "failed";
    }`,
    id,
  );
  if (r === "ok") await sleep(250);
  return r === "ok";
}

/** The chat called `title` in project `path`, preferring one that isn't archived. */
export function findChat(page: GlassPage, path: string, title: string) {
  return page.eval<string | undefined>(
    `(path, title) => {
      const all = (window.__helmSvc?.composerDataService.allComposersData.allComposers || [])
        .filter(h => h.type === "head" && (h.workspaceIdentifier?.uri?.fsPath || "") === path && (h.name || "").trim() === title)
        .sort((a, b) => (a.isArchived ? 1 : 0) - (b.isArchived ? 1 : 0) || (b.lastUpdatedAt || 0) - (a.lastUpdatedAt || 0));
      return all[0]?.composerId;
    }`,
    path,
    title,
  );
}

/** Starts a new agent in `path` (or with no folder) and waits for its input to appear. */
export async function newChat(page: GlassPage, path: string): Promise<void> {
  const before = await page.eval<string | undefined>(ACTIVE);
  const ok = await page.eval<boolean>(
    `async (path) => {
      const g = ${SERVICES};
      if (!g) return false;
      await g.commands.executeCommand("glass.newAgent", path ? { folderUri: "file://" + encodeURI(path), source: "cli" } : undefined);
      return true;
    }`,
    path,
  );
  if (!ok) throw new Error("Helm can't reach the Agents window's controls yet. Try again in a moment.");
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    const now = await page.eval<string | undefined>(ACTIVE);
    if ((now !== before || i > 10) && (await page.eval<boolean>(`() => !!(${INPUT})`))) break;
  }
  await sleep(300);
}

/** Every chat id Cursor knows, so a new chat can be told apart from older ones. */
export const KNOWN_IDS = `() => (window.__helmSvc?.composerDataService.allComposersData.allComposers || []).map(h => h.composerId)`;

/**
 * The chat a send from the new-agent screen created. The active id can still name an older chat
 * there, so only a chat that wasn't in `known` before the send counts.
 */
export async function sentChat(page: GlassPage, known: string[], text: string): Promise<string | undefined> {
  for (let t = 0; t < 100; t++) {
    const id = await page.eval<string | undefined>(
      `(known, text) => {
        const old = new Set(known);
        const fresh = (window.__helmSvc?.composerDataService.allComposersData.allComposers || [])
          .filter(h => h.type === "head" && !old.has(h.composerId) && !h.subagentInfo && !h.isBestOfNSubcomposer);
        const active = window.__helmGlass?.active.getActiveAgentId();
        const said = (h) => (h.text || h.richText || h.name || "").includes(text.slice(0, 12));
        return (fresh.find(h => h.composerId === active) || fresh.find(said) || (fresh.length === 1 ? fresh[0] : undefined))?.composerId;
      }`,
      known,
      text,
    );
    if (id) return id;
    await sleep(100);
  }
  return undefined;
}

export const glassInput = INPUT;

/** Text to compare with a chat box's innerText, which reads each typed line break back as a blank line. */
export const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export const isBusy = (page: GlassPage) =>
  page.eval<boolean>(`() => [...document.querySelectorAll("button[aria-label='Stop generation']")].some(e => e.getBoundingClientRect().width > 0)`);

export const imageCount = `() => document.querySelectorAll(".ui-prompt-input-image-preview, .ui-prompt-input-attachment-preview").length`;

/**
 * Body for the send script, where `input` is the chat box and `dt` holds the file. A pasted
 * image only gets a preview here and is dropped on send, so go through the box's file picker.
 */
export const ATTACH = `{
  const picker = (input.closest(".agent-prompt-input-root") || document).querySelector("input[type=file]");
  if (!picker) return false;
  picker.files = dt.files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
}`;

export async function respond(page: GlassPage, approve: boolean) {
  return page.clickWhere(
    `(approve) => {
      const visible = (e) => e.getBoundingClientRect().width > 0;
      const sel = approve ? "button.ui-shell-tool-call__run-btn, button.ui-shell-tool-call__allowlist-button" : "button.ui-shell-tool-call__skip-btn";
      const re = approve ? /^(Run|Accept|Accept All|Allow|Approve)\\b/ : /^(Skip|Reject|Deny|Cancel)\\b/;
      return [...document.querySelectorAll(sel)].find(visible) || [...document.querySelectorAll("button")].find(b => visible(b) && re.test(b.innerText.trim()) && b.closest("[data-message-kind=tool], [data-tool-call-id], .ui-shell-tool-call"));
    }`,
    approve,
  );
}

const STEP = `(i) => [...document.querySelectorAll(".glass-questionnaire-tray .ui-tray-step")][i]`;
const TRAY = `() => document.querySelector(".glass-questionnaire-tray")`;

/** Answers the Agents window's question card: one question at a time, Continue after each. */
export async function answer(page: GlassPage, answers: Array<{ index: number; option?: string; text?: string }>) {
  if (!(await page.eval<boolean>(`() => !!(${TRAY})()`))) throw Object.assign(new Error("That question was already answered"), { status: 409 });
  const sorted = [...answers].sort((a, b) => a.index - b.index);
  for (const a of sorted) {
    for (let t = 0; t < 20 && (await page.eval<string | undefined>(`(i) => (${STEP})(i)?.dataset.active`, a.index)) !== "true"; t++) await sleep(100);
    if (a.option) {
      const ok = await page.clickWhere(
        `(i, label) => {
          const q = (${STEP})(i);
          const o = q && [...q.querySelectorAll(".ui-tray-option:not(.questionnaire-freeform-option)")].find(o => (o.querySelector(".ui-tray-option__label")?.innerText || "").trim() === label);
          return o && o.getAttribute("aria-pressed") === "true" ? { already: true } : o;
        }`,
        a.index,
        a.option,
      );
      if (!ok) throw Object.assign(new Error(`"${a.option}" isn't an option anymore`), { status: 409 });
    } else if (a.text) {
      await page.clickWhere(`(i) => (${STEP})(i)?.querySelector(".questionnaire-freeform-option")`, a.index);
      await sleep(200);
      const focused = await page.eval<boolean>(
        `(i) => { const q = (${STEP})(i); const t = q && q.querySelector("textarea, input, [contenteditable=true]"); if (!t) return false; t.focus(); return true; }`,
        a.index,
      );
      if (!focused) throw new Error("Couldn't find the text box for that question");
      await page.call("Input.insertText", { text: a.text });
    }
    await sleep(200);
    await page.clickWhere(`() => { const b = (${TRAY})()?.querySelector(".ui-tray-footer__primary button"); return b && !b.hasAttribute("data-disabled") ? b : null; }`);
    await sleep(300);
  }
  for (let t = 0; t < 15; t++) {
    if (!(await page.eval<boolean>(`() => !!(${TRAY})()`))) return { ok: true, submitted: true };
    await sleep(150);
  }
  return { ok: false, submitted: false };
}

const ROW = `(id) => document.querySelector('.ui-tray-row[data-queue-item-id="' + id + '"]')`;

const hasQueued = (page: GlassPage, id: string) => page.eval<boolean>(`(id) => !!(${ROW})(id)`, id);

async function queueAction(page: GlassPage, id: string, action: string) {
  if (!(await hasQueued(page, id))) throw Object.assign(new Error("That message isn't queued anymore"), { status: 409 });
  return page.eval<boolean>(
    `async (id, action) => {
      const row = (${ROW})(id);
      for (const t of ["pointerover", "pointerenter", "mouseover", "mouseenter", "mousemove"]) row.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, { bubbles: t.endsWith("over") || t === "mousemove" }));
      await new Promise((r) => setTimeout(r, 120));
      const btn = row.querySelector('[data-queue-action="' + action + '"]');
      if (!btn) return false;
      const o = { bubbles: true, cancelable: true, view: window, button: 0 };
      for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) btn.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, o));
      return true;
    }`,
    id,
    action,
  );
}

export async function sendQueuedNow(page: GlassPage, id: string) {
  if (!(await queueAction(page, id, "send"))) throw new Error("Couldn't find Send Now on that queued message");
  for (let t = 0; t < 15; t++) {
    await sleep(150);
    if (!(await hasQueued(page, id))) return { ok: true };
  }
  throw new Error("Cursor didn't send it. Try again, or send it on the Mac.");
}

export async function removeQueued(page: GlassPage, id: string) {
  if (!(await queueAction(page, id, "remove"))) throw Object.assign(new Error("Couldn't remove that queued message"), { status: 409 });
  for (let t = 0; t < 10; t++) {
    await sleep(100);
    if (!(await hasQueued(page, id))) return { ok: true };
  }
  throw Object.assign(new Error("Couldn't remove that queued message"), { status: 409 });
}

/** Cursor loads a queued message into the input to edit it; replace the text and save with Enter. */
export async function editQueued(page: GlassPage, id: string, text: string, queuedText: () => string | undefined) {
  if ((await page.eval<string>(`() => (${INPUT})?.innerText || ""`)).trim()) {
    throw Object.assign(new Error("There's a draft in that chat's box on the Mac. Clear it first so it isn't lost."), { status: 409 });
  }
  const original = queuedText();
  if (!(await queueAction(page, id, "edit"))) throw new Error("Couldn't open that queued message for editing");
  const key = async (k: string, code: string, vk: number, modifiers = 0) => {
    await page.call("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await page.call("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  };
  let loaded = false;
  for (let t = 0; t < 20 && !loaded; t++) {
    await sleep(100);
    const now = (await page.eval<string>(`() => (${INPUT})?.innerText || ""`)).trim();
    loaded = !!now && (!original || squash(now) === squash(original));
  }
  if (!loaded) {
    await key("Escape", "Escape", 27);
    throw new Error("Cursor didn't open that message for editing");
  }
  await page.eval(`() => (${INPUT})?.focus()`);
  await key("a", "KeyA", 65, 4);
  await page.call("Input.insertText", { text });
  await sleep(120);
  if (squash(await page.eval<string>(`() => (${INPUT})?.innerText || ""`)) !== squash(text)) {
    await key("Escape", "Escape", 27);
    throw new Error("Cursor didn't take the new text");
  }
  await key("Enter", "Enter", 13);
  for (let t = 0; t < 15; t++) {
    await sleep(120);
    if (queuedText()?.trim() === text.trim()) return { ok: true };
  }
  throw new Error("Cursor didn't save the edit");
}

/**
 * The queue is a pointer-driven sortable list (no HTML drag and drop, and Space sends the
 * highlighted message), so replay a pointer drag from the message to where it should land.
 */
export async function reorderQueued(page: GlassPage, id: string, to: number) {
  const order = await page.eval<string[] | string>(
    `async (id, to) => {
      const items = () => [...document.querySelectorAll(".ui-tray-row[data-queue-item-id]")];
      const list = items();
      const src = list.find((e) => e.dataset.queueItemId === id);
      if (!src) return "missing";
      const from = list.indexOf(src);
      to = Math.max(0, Math.min(list.length - 1, to));
      if (from === to) return list.map((e) => e.dataset.queueItemId);
      const s = src.getBoundingClientRect(), d = list[to].getBoundingClientRect();
      const x = s.left + 30, y0 = s.top + s.height / 2, y1 = to < from ? d.top + 2 : d.bottom - 2;
      const ptr = (type, y) => src.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
      const mouse = (type, y) => (type === "mousedown" ? src : document).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons: type === "mouseup" ? 0 : 1 }));
      ptr("pointerdown", y0);
      mouse("mousedown", y0);
      for (let i = 1; i <= 12; i++) {
        const y = y0 + ((y1 - y0) * i) / 12;
        ptr("pointermove", y);
        mouse("mousemove", y);
        await new Promise((res) => setTimeout(res, 30));
      }
      await new Promise((res) => setTimeout(res, 120));
      ptr("pointerup", y1);
      mouse("mouseup", y1);
      await new Promise((res) => setTimeout(res, 400));
      return items().map((e) => e.dataset.queueItemId);
    }`,
    id,
    to,
  );
  if (order === "missing") throw Object.assign(new Error("That message isn't queued anymore"), { status: 409 });
  if (!Array.isArray(order) || order.indexOf(id) !== Math.min(to, order.length - 1)) throw Object.assign(new Error("Cursor didn't move that message"), { status: 409 });
  return { ok: true, order };
}

/** Stops the open chat with its Stop button, or through Cursor's services when it has none. */
export async function stop(page: GlassPage, id: string | undefined) {
  const clicked = await page.clickWhere(`() => [...document.querySelectorAll("button[aria-label='Stop generation']")].find(e => e.getBoundingClientRect().width > 0)`);
  if (clicked || !id) return clicked;
  return page.eval<boolean>(`(id) => { try { window.__helmSvc.composerService.cancelChat(id); return true; } catch { return false; } }`, id);
}
