/**
 * Keyboard shortcuts (docs/design/3.5 § 6), the pure part: which key does what, when they are ignored, the list a
 * topic was opened from (sessionStorage). No server import.
 */
export const G_TARGETS: Record<string, { href: string; label: string }> = {
  h: { href: "/", label: "accueil" },
  f: { href: "/#forums-title", label: "forums" },
  b: { href: "/briefing", label: "briefing" },
  l: { href: "/listes", label: "listes" },
  s: { href: "/stack", label: "Ma stack" },
  p: { href: "/parametres", label: "paramètres" },
};
export const G_TIMEOUT_MS = 1_500;

/** The interrupter of Paramètres › Raccourcis clavier (per device: a keyboard is a device's). */
export const SHORTCUTS_KEY = "folders-shortcuts";

type KeyLike = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };
type TargetLike = { tagName?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;

/** Typing in a field: every shortcut is ignored (WCAG 2.1.4). */
export function isTyping(target: TargetLike): boolean {
  if (!target) return false;
  const tag = (target.tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  return !!target.closest?.("[contenteditable=''], [contenteditable='true']");
}

export type ShortcutAction =
  | { kind: "help" }
  | { kind: "g" }
  | { kind: "move"; step: 1 | -1 }
  | { kind: "page"; rel: "next" | "prev" }
  | { kind: "row"; key: "Enter" | "newTab" | "o" | "m" | "s" | "C" };

/**
 * The global meaning of a key (rows, pages, help, « g »), or null: modifiers other than Maj are left alone (Ctrl+K,
 * the browser), except Ctrl / ⌘ + Entrée; « / », « u » and Échap belong to the search and the back button.
 */
export function globalAction(e: KeyLike): ShortcutAction | null {
  if (e.altKey) return null;
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return { kind: "row", key: "newTab" };
  if (e.ctrlKey || e.metaKey) return null;
  switch (e.key) {
    case "?":
      return { kind: "help" };
    case "g":
      return { kind: "g" };
    case "j":
      return { kind: "move", step: 1 };
    case "k":
      return { kind: "move", step: -1 };
    case "n":
      return { kind: "page", rel: "next" };
    case "p":
      return { kind: "page", rel: "prev" };
    case "Enter":
      return { kind: "row", key: "Enter" };
    case "o":
    case "m":
    case "s":
      return { kind: "row", key: e.key };
    case "C":
      return e.shiftKey ? { kind: "row", key: "C" } : null;
    default:
      return null;
  }
}

/**
 * The page a topic was opened from (sessionStorage): where « ← Retour », « u » / Échap and the breadcrumb lead
 * (« ← Briefing », Accueil › Briefing › topic), the scroll position to give back, the last topic seen (selected again
 * there). `ids` is the list of rows for j / k and the position bar (« Depuis Accueil · Derniers non lus 3 / 21 »),
 * empty when the link was not in a list of rows (À la une, Demande à ta veille, an alert). `visited`: the topics
 * reached from that page (the link, then j / k, Précédent / Suivant); any other topic (notification, favori, link
 * pasted, a related topic) goes back to its forum.
 */
export type Origin = {
  path: string;
  label: string;
  back: string;
  ids: number[];
  lastId: number;
  visited: number[];
  scrollY: number;
  /** Asks the page of origin to put `scrollY` back (reached by a link, not by the browser's back). */
  restore?: boolean;
  /** When `lastId` was opened from the app (ms): tells a full page load from that click from a direct entry. */
  openedAt?: number;
};
export const ORIGIN_KEY = "folders-origin-list";

/** An in-app path only (never « //host » nor « /\host », read by the browser as another site). */
export function isAppPath(path: unknown): path is string {
  return typeof path === "string" && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");
}

const ids = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => Number.isSafeInteger(x) && x > 0).slice(0, 500) : []);

export function parseOrigin(raw: string | null): Origin | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<Origin>;
    if (!isAppPath(o.path) || typeof o.label !== "string" || !Array.isArray(o.ids) || typeof o.lastId !== "number") return null;
    // Saved by 3.5.1 (no `back` / `visited`): the last topic seen only.
    const visited = o.visited === undefined ? [o.lastId] : ids(o.visited);
    return {
      path: o.path.slice(0, 300),
      label: o.label.slice(0, 120),
      back: (typeof o.back === "string" && o.back.trim() ? o.back : o.label).slice(0, 60),
      ids: ids(o.ids),
      lastId: o.lastId,
      visited,
      scrollY: typeof o.scrollY === "number" && Number.isFinite(o.scrollY) && o.scrollY > 0 ? Math.round(o.scrollY) : 0,
      ...(o.restore === true ? { restore: true } : {}),
      ...(typeof o.openedAt === "number" && Number.isFinite(o.openedAt) ? { openedAt: o.openedAt } : {}),
    };
  } catch {
    return null;
  }
}

/** The origin of this topic, or null (opened directly: back to its forum). */
export function originOf(origin: Origin | null, topicId: number): Origin | null {
  return origin && origin.visited.includes(topicId) ? origin : null;
}

/** Marker of a page opened by a notification (added by the service worker on a tap: lib/pwa/service-worker.js). */
export const PUSH_PARAM = "src";
export const PUSH_VALUE = "push";

export function openedByPush(search: string): boolean {
  return new URLSearchParams(search).get(PUSH_PARAM) === PUSH_VALUE;
}

/** The URL without the notification marker (kept out of the address bar, the history and the origins). */
export function withoutPushMarker(pathname: string, search: string, hash = ""): string | null {
  const q = new URLSearchParams(search);
  if (q.get(PUSH_PARAM) !== PUSH_VALUE) return null;
  q.delete(PUSH_PARAM);
  const rest = q.toString();
  return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}

/**
 * Only for a full page load reached by a click in the app (a new version deployed: Next.js then loads the whole
 * page): it starts within this delay after the click.
 */
export const OPENED_WITHIN_MS = 5_000;

/**
 * A topic page loaded as a new document (not a soft navigation) is a direct entry — back to its forum — when:
 * - it was opened by a notification (`src=push`), whatever the rest;
 * - it was loaded by « navigate » (link pasted, favori, an older notification without the marker), unless that
 *   topic was opened from the app just before (`openedAt`, less than OPENED_WITHIN_MS before `loadStart`).
 * A reload or the browser's back / forward keep the origin.
 */
export function isDirectEntry(navType: string | undefined, origin: Origin | null, topicId: number, loadStart: number, fromPush = false): boolean {
  if (fromPush) return true;
  if (navType !== "navigate") return false;
  return !(origin && origin.lastId === topicId && origin.openedAt !== undefined && loadStart - origin.openedAt >= 0 && loadStart - origin.openedAt < OPENED_WITHIN_MS);
}

/** Without `topicId` (a direct entry): it goes back to its forum, the rest of the origin is kept. */
export function forget(origin: Origin, topicId: number): Origin {
  return { ...origin, visited: origin.visited.filter((id) => id !== topicId) };
}

/** The same origin, one more topic reached from it (j / k, Précédent / Suivant), which becomes the last one seen. */
export function visit(origin: Origin, topicId: number, now = Date.now()): Origin {
  const visited = origin.visited.includes(topicId) ? origin.visited : [...origin.visited, topicId].slice(-500);
  return { ...origin, visited, lastId: topicId, openedAt: now };
}

/**
 * Name of a page for « ← … » and the breadcrumb: fixed for the app's sections, the page's h1 for a forum or a list
 * (its name), else `fallback` (h1 or title).
 */
export function pageName(pathname: string, h1: string | null | undefined, fallback = "Retour"): string {
  const first = pathname.split("/")[1] ?? "";
  if (pathname === "/") return "Accueil";
  if (first === "briefing") return "Briefing";
  if (first === "recherche") return "Recherche";
  if (first === "demander") return "Demande à ta veille";
  if (first === "stack") return pathname.startsWith("/stack/alertes") ? "Alertes" : "Ma stack";
  if (pathname === "/listes") return "Listes";
  return h1?.trim() || fallback;
}

/** Breadcrumb of a topic opened from `origin`: Accueil › <page> › topic (Accueil › topic from the home page). */
export function topicCrumbs(origin: Pick<Origin, "path" | "back">, title: string): { label: string; href?: string }[] {
  const path = origin.path.split(/[?#]/)[0];
  return path === "/" ? [{ label: title }] : [{ label: origin.back, href: origin.path }, { label: title }];
}

/** Position of a topic in its origin list, and its neighbours. */
export function positionIn(origin: Origin, topicId: number): { index: number; total: number; prev: number | null; next: number | null } | null {
  const i = origin.ids.indexOf(topicId);
  if (i < 0) return null;
  return { index: i + 1, total: origin.ids.length, prev: origin.ids[i - 1] ?? null, next: origin.ids[i + 1] ?? null };
}
