// Small helpers every page uses: DOM, escaping, the API, times, icons, tooltips,
// toasts, dialogs and the clipboard.

export type Tone = "good" | "warning" | "serious" | "critical" | "neutral" | "merged";

export const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// Replace an element's content only when it changed, so images and focus survive redraws.
const drawn = new WeakMap<Element, string>();
export function setHtml(target: string | HTMLElement, html: string) {
  const e = typeof target === "string" ? el(target) : target;
  if (!e || drawn.get(e) === html) return;
  drawn.set(e, html);
  e.innerHTML = html;
}
export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function api<T = any>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(path, init && {
    method: init.method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(init.body),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body;
}

export function ago(iso: string | null): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
// "5d", "3w": how long something has waited, without "ago".
export function age(iso: string | null): string {
  if (!iso) return "";
  const d = (Date.now() - new Date(iso).getTime()) / 86400_000;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))}h`;
  if (d < 14) return `${Math.round(d)}d`;
  if (d < 60) return `${Math.round(d / 7)}w`;
  return `${Math.round(d / 30)}mo`;
}
export const days = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 86400_000 : 0);
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");
export const n = (v: number) => v.toLocaleString();
export const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;

// ------------------------------------------------------------------ icons --

const ICON: Record<string, string> = {
  open: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M12 10.7V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6"/>',
  draft: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M12 4v.5M12 7.5v1"/>',
  merged: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="8" r="1.8"/><path d="M4 5.3v5.4M4 5.5c0 2 2 2.5 6.2 2.5"/>',
  closed: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M10.3 3.3l3.4 3.4M13.7 3.3l-3.4 3.4M12 9v1.7"/>',
  check: '<path d="M3 8.5 6.5 12 13 4.5"/>',
  x: '<path d="m4.5 4.5 7 7m0-7-7 7"/>',
  dot: '<circle cx="8" cy="8" r="3" fill="currentColor"/>',
  clock: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.6"/>',
  cancel: '<circle cx="8" cy="8" r="5.8"/><path d="M5 11 11 5"/>',
  minus: '<path d="M4 8h8"/>',
  comment: '<path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z"/>',
  thread: '<path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z"/><path d="M5.5 7.3h5"/>',
  conflict: '<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3M8 11.5v.2"/>',
  stack: '<path d="M2.5 6 8 3l5.5 3L8 9z"/><path d="m2.5 9.5 5.5 3 5.5-3"/>',
  chevron: '<path d="m6 4 4 4-4 4"/>',
  down: '<path d="m4 6 4 4 4-4"/>',
  back: '<path d="M10 4 6 8l4 4"/>',
  external: '<path d="M9.5 2.5h4v4M13.5 2.5 8 8M6.5 3.5h-4v10h10v-4"/>',
  bolt: '<path d="M9 1.8 3.5 9h4l-.5 5.2L12.5 7h-4z"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7"/>',
  link: '<path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.6.6M9.2 6.8a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.6-.6"/>',
  more: '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
  user: '<circle cx="8" cy="5.5" r="2.7"/><path d="M2.8 13.8c.6-2.5 2.7-4 5.2-4s4.6 1.5 5.2 4"/>',
  users: '<circle cx="6" cy="5.8" r="2.4"/><path d="M1.8 13.5c.5-2.2 2.2-3.5 4.2-3.5s3.7 1.3 4.2 3.5M10.5 3.6a2.4 2.4 0 0 1 0 4.4M12 10.2c1.2.5 2 1.6 2.3 3.3"/>',
  search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.3 3.3"/>',
  sort: '<path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5"/>',
  repo: '<path d="M4 2.5h8.5v9.5H4.7c-.9 0-1.7.7-1.7 1.6V4.1c0-.9.5-1.6 1-1.6Z"/><path d="M3 13.6c0 .3.3.9 1 .9h2M10 14.5h2.5V12"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 6.6c0 2.6-3 2.4-6.2 4.6"/>',
  markdown: '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M4 10.5v-5l2 2.5 2-2.5v5M11 5.5v5M9.5 9 11 10.5 12.5 9"/>',
  terminal: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="m4.5 6 2 2-2 2M8.5 10.5h3"/>',
  files: '<path d="M9.5 1.5h-5c-.6 0-1 .4-1 1v11c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V4.5z"/><path d="M9.5 1.5v3h3M6 8.5h4M6 11h4"/>',
  commits: '<circle cx="8" cy="8" r="2.3"/><path d="M1.5 8h4.2M10.3 8h4.2"/>',
  details: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5 6h6M5 8.5h6M5 11h3.5"/>',
  trash: '<path d="M2.5 4.5h11M6 4.5V3c0-.3.2-.5.5-.5h3c.3 0 .5.2.5.5v1.5M4 4.5l.6 8.6c0 .5.5.9 1 .9h4.8c.5 0 1-.4 1-.9l.6-8.6M6.7 7v4.5M9.3 7v4.5"/>',
  github: '<path class="fill" d="M8 .5a7.5 7.5 0 0 0-2.4 14.6c.4.1.5-.2.5-.4v-1.3c-2.1.5-2.5-1-2.5-1-.3-.9-.8-1.1-.8-1.1-.7-.5 0-.5 0-.5.8.1 1.2.8 1.2.8.7 1.2 1.8.8 2.2.6.1-.5.3-.8.5-1-1.7-.2-3.4-.8-3.4-3.7 0-.8.3-1.5.8-2-.1-.2-.3-1 .1-2 0 0 .6-.2 2.1.8a7 7 0 0 1 3.8 0c1.4-1 2.1-.8 2.1-.8.4 1 .2 1.8.1 2 .5.5.8 1.2.8 2 0 2.9-1.8 3.5-3.4 3.7.3.2.5.7.5 1.4v2.1c0 .2.1.5.6.4A7.5 7.5 0 0 0 8 .5Z"/>',
  refresh: '<path d="M13 3.5v3h-3M3 12.5v-3h3"/><path d="M12.6 6.5A5 5 0 0 0 3.8 5M3.4 9.5a5 5 0 0 0 8.8 1.5"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  home: '<path d="M2.5 7.5 8 2.8l5.5 4.7V13a.5.5 0 0 1-.5.5h-3.2V10H6.2v3.5H3a.5.5 0 0 1-.5-.5z"/>',
  group: '<rect x="1.8" y="2.3" width="5.4" height="5.4" rx="1.2"/><rect x="8.8" y="2.3" width="5.4" height="5.4" rx="1.2"/><rect x="1.8" y="9.3" width="5.4" height="4.4" rx="1.2"/><rect x="8.8" y="9.3" width="5.4" height="4.4" rx="1.2"/>',
  filter: '<path d="M2 3.5h12l-4.6 5.3v4.2l-2.8 1.3V8.8z"/>',
  layers: '<path d="M2 5.5 8 2.5l6 3-6 3z"/><path d="m2 8.3 6 3 6-3M2 11 8 14l6-3"/>',
  help: '<circle cx="8" cy="8" r="6"/><path d="M6.3 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4M8 11.3v.2"/>',
  edit: '<path d="M10.5 2.8 13.2 5.5 5.7 13H3v-2.7z"/><path d="m9.2 4.1 2.7 2.7"/>',
  archive: '<rect x="1.8" y="2.5" width="12.4" height="3" rx=".8"/><path d="M3 5.5v7.2c0 .4.3.8.8.8h8.4c.5 0 .8-.4.8-.8V5.5M6.5 8.5h3"/>',
  unarchive: '<rect x="1.8" y="2.5" width="12.4" height="3" rx=".8"/><path d="M3 5.5v7.2c0 .4.3.8.8.8h8.4c.5 0 .8-.4.8-.8V5.5M8 12V8M6.3 9.6 8 8l1.7 1.6"/>',
  sparkle: '<path d="M8 1.8 9.3 6.7 14.2 8 9.3 9.3 8 14.2 6.7 9.3 1.8 8l4.9-1.3z"/>',
  eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  checklist: '<path d="m2 4 1.2 1.2L5.5 3M2 10l1.2 1.2L5.5 9M7.5 4.2h6.5M7.5 10.2h6.5"/>',
  bot: '<rect x="2.5" y="5" width="11" height="8" rx="2"/><path d="M8 5V2.5M5.8 9h.1M10.1 9h.1"/>',
  flag: '<path d="M3.5 14V2.5M3.5 3h8l-1.8 3 1.8 3h-8"/>',
  inbox: '<path d="M2 9.5 3.8 3.5h8.4L14 9.5V13H2z"/><path d="M2 9.5h3.5l.8 1.5h3.4l.8-1.5H14"/>',
  hourglass: '<path d="M4 2h8M4 14h8M5 2c0 3.5 6 4.5 6 12M11 2c0 3.5-6 4.5-6 12"/>',
  tag: '<path d="M2.5 2.5h5.3l6 6-5.3 5.3-6-6z"/><circle cx="5.3" cy="5.3" r=".9"/>',
};
export const icon = (name: string, cls = "") =>
  `<svg class="i ${cls}" viewBox="0 0 16 16" aria-hidden="true">${ICON[name] ?? ""}</svg>`;

// --------------------------------------------------------------- tooltips --

// `tip("…")` gives the attributes for a hover/focus tooltip. Icon-only controls also
// get an aria-label, so screen readers read the same words.
export const tip = (text: string, label = false) =>
  ` data-tip="${esc(text)}"${label ? ` aria-label="${esc(text.split("\n")[0])}"` : ""}`;
// A small "?" that explains the thing beside it, on hover, focus or tap.
export const help = (text: string) =>
  `<button type="button" class="help" data-tip="${esc(text)}" data-help aria-label="${esc(`Help: ${text}`)}">${icon("help")}</button>`;

export const badge = (tone: Tone, iconName: string, label: string, tipText = "") =>
  `<span class="badge tone-${tone}"${tipText ? tip(tipText) : ""}>${icon(iconName)}<span>${esc(label)}</span></span>`;
export const avatar = (src: string | null, login: string, ring = "", tipText = login) =>
  `<span class="av ${ring}"${tipText ? tip(tipText) : ""}>${src ? `<img src="${esc(sized(src))}" alt="" loading="lazy">` : `<b>${esc(login.slice(0, 1).toUpperCase())}</b>`}</span>`;
function sized(src: string) {
  try {
    const u = new URL(src);
    if (!u.searchParams.has("size")) u.searchParams.set("s", "48");
    return u.toString();
  } catch {
    return src;
  }
}

const bubble = document.createElement("div");
bubble.className = "tip";
bubble.setAttribute("role", "tooltip");
bubble.hidden = true;
let tipFor: HTMLElement | null = null;
let tipTimer = 0;

function showTip(target: HTMLElement) {
  const text = target.dataset.tip;
  if (!text) return;
  tipFor = target;
  bubble.textContent = text;
  bubble.hidden = false;
  if (!bubble.isConnected) document.body.append(bubble);
  const r = target.getBoundingClientRect();
  const w = bubble.offsetWidth;
  const h = bubble.offsetHeight;
  const left = Math.max(6, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 6));
  const above = r.top - h - 8;
  bubble.style.left = `${left}px`;
  bubble.style.top = `${above < 6 ? r.bottom + 8 : above}px`;
}
export function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  bubble.hidden = true;
}
export function installTooltips() {
  document.addEventListener("pointerover", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (t === tipFor) return;
    hideTip();
    if (t && ev.pointerType !== "touch") tipTimer = window.setTimeout(() => showTip(t), t.hasAttribute("data-help") ? 80 : 350);
  });
  document.addEventListener("pointerout", (ev) => {
    const to = (ev.relatedTarget as HTMLElement | null)?.closest?.("[data-tip]");
    if (to !== tipFor) hideTip();
  });
  document.addEventListener("focusin", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (t && (t as HTMLElement).matches(":focus-visible")) showTip(t);
  });
  document.addEventListener("focusout", hideTip);
  // A "?" also opens on tap or click, where there's no hover.
  document.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-help]");
    if (t) {
      ev.preventDefault();
      tipFor === t ? hideTip() : showTip(t);
    } else hideTip();
  });
  addEventListener("scroll", hideTip, { passive: true, capture: true });
  document.addEventListener("keydown", (ev) => ev.key === "Escape" && hideTip());
}

// ----------------------------------------------------------------- toasts --

let toastTimer = 0;
export function toast(message: string, action?: string, run?: () => void) {
  let t = document.querySelector<HTMLDivElement>(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    document.body.append(t);
  }
  t.classList.remove("copy-box");
  t.innerHTML = `<span>${esc(message)}</span>${action ? `<button class="btn small">${esc(action)}</button>` : ""}`;
  t.querySelector("button")?.addEventListener("click", () => {
    t!.remove();
    run?.();
  });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t?.remove(), 6000);
}

// -------------------------------------------------------------- clipboard --

export async function copy(text: string, label: string) {
  if (await writeClipboard(text)) toast(`Copied ${label}`);
  else manualCopy(text, label);
}

// Where the page may not write the clipboard (an app's embedded browser), it shows the
// text selected so ⌘C / Ctrl+C copies it.
function manualCopy(text: string, label: string) {
  toast("");
  const t = document.querySelector<HTMLDivElement>(".toast")!;
  const key = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘C" : "Ctrl+C";
  t.classList.add("copy-box");
  const multi = text.includes("\n");
  t.innerHTML = `<span>Press <kbd>${key}</kbd> to copy the ${esc(label)}</span>${multi ? `<textarea readonly rows="4" aria-label="${esc(label)}"></textarea>` : `<input readonly aria-label="${esc(label)}">`}<button class="btn small" aria-label="Close">${icon("x")}</button>`;
  const input = t.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
  input.value = text;
  input.focus();
  input.select();
  input.addEventListener("copy", () => setTimeout(() => toast(`Copied ${label}`), 0));
  input.addEventListener("keydown", (e) => (e as KeyboardEvent).key === "Escape" && t.remove());
  t.querySelector("button")!.addEventListener("click", () => t.remove());
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), 20_000);
}

// The async clipboard needs permission some embedded browsers don't give; the old
// copy command works from a click there.
async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:-100px;opacity:0";
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  area.remove();
  return ok;
}

// ---------------------------------------------------------------- dialogs --

// A dialog for anything that removes something: says what goes, waits for a click.
export function confirmAction(o: { title: string; body: string; action: string; iconName?: string }): Promise<boolean> {
  const d = el<HTMLDialogElement>("confirm");
  el("confirm-title").textContent = o.title;
  el("confirm-body").textContent = o.body;
  el("confirm-ok").innerHTML = `${icon(o.iconName ?? "trash")}${esc(o.action)}`;
  d.returnValue = "";
  d.showModal();
  el("confirm-cancel").focus();
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
}

// A general dialog: `body` is HTML; `onOpen` wires it up. Resolves with the button's
// value, or "" when dismissed.
export function modal(o: { title: string; body: string; actions: string; wide?: boolean; onOpen?: (d: HTMLDialogElement) => void }): Promise<string> {
  const d = el<HTMLDialogElement>("modal");
  d.classList.toggle("wide", !!o.wide);
  d.innerHTML = `<form method="dialog" class="modal-form">
    <header class="modal-head"><h2>${esc(o.title)}</h2>
      <button class="btn ghost icon-only" value="" formnovalidate${tip("Close (Esc)", true)}>${icon("x")}</button></header>
    <div class="modal-body">${o.body}</div>
    <footer class="modal-foot">${o.actions}</footer>
  </form>`;
  // Dismissing buttons don't submit, so Enter in a field presses the main button.
  for (const b of d.querySelectorAll<HTMLButtonElement>('button[value=""]')) {
    b.type = "button";
    b.addEventListener("click", () => d.close(""));
  }
  d.returnValue = "";
  d.showModal();
  o.onOpen?.(d);
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue), { once: true }));
}

// ---------------------------------------------------------------- actions --

// Clicks are handled in one place: an element with data-action="name" runs the
// handler registered for that name.
type ActionHandler = (target: HTMLElement, ev: MouseEvent) => void;
export const actions = new Map<string, ActionHandler>();
export const on = (name: string, fn: ActionHandler) => actions.set(name, fn);
