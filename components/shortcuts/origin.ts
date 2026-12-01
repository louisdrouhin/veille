"use client";

import { useSyncExternalStore } from "react";
import { forget, isDirectEntry, openedByPush, ORIGIN_KEY, pageName, parseOrigin, type Origin } from "@/lib/shortcuts";

/**
 * The page a topic was opened from (lib/shortcuts.ts › Origin), in sessionStorage: this tab only, kept across a
 * reload. A change is announced to the components reading it (the topic's « ← Retour », its breadcrumb, the position
 * bar).
 */
const CHANGE_EVENT = "folders-origin-change";

/** The page this document was loaded on, read before anything (the « src=push » marker is then removed). */
const landing = typeof window === "undefined" ? null : { pathname: window.location.pathname, search: window.location.search };

let checked = false;
/**
 * Once per document: a topic page loaded directly (notification, link pasted, favori) forgets its origin, even if it
 * was opened from a page earlier in this tab — it goes back to its forum (lib/shortcuts.ts › isDirectEntry).
 */
function dropDirectEntry() {
  checked = true;
  const m = landing ? /^\/t\/(\d+)$/.exec(landing.pathname) : null;
  if (!m || window.location.pathname !== landing!.pathname) return;
  const id = Number(m[1]);
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  try {
    const origin = parseOrigin(window.sessionStorage.getItem(ORIGIN_KEY));
    if (origin && origin.visited.includes(id) && isDirectEntry(nav?.type, origin, id, Math.round(performance.timeOrigin), openedByPush(landing!.search)))
      window.sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(forget(origin, id)));
  } catch {
    /* no origin then */
  }
}

export function readOriginRaw(): string | null {
  if (!checked) dropDirectEntry();
  try {
    return window.sessionStorage.getItem(ORIGIN_KEY);
  } catch {
    return null;
  }
}

export const readOrigin = (): Origin | null => parseOrigin(readOriginRaw());

export function saveOrigin(origin: Origin) {
  try {
    window.sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(origin));
  } catch {
    /* private mode: back to the forum then */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

const subscribe = (l: () => void) => {
  window.addEventListener(CHANGE_EVENT, l);
  return () => window.removeEventListener(CHANGE_EVENT, l);
};

/** The stored origin (raw, so the snapshot is stable); null on the server and during hydration. */
export function useOrigin(): Origin | null {
  const raw = useSyncExternalStore(subscribe, readOriginRaw, () => null);
  return parseOrigin(raw);
}

const rowsOnPage = () => [...document.querySelectorAll<HTMLElement>("[data-topic-row]")].filter((r) => r.getClientRects().length > 0);
const TOPIC_PATH = /^\/t\/(\d+)$/;

/** The topic a link leads to, if it is one of ours (/t/42, /t/42#p3). */
export function topicIdOf(link: HTMLAnchorElement): number | null {
  try {
    const u = new URL(link.href, window.location.href);
    if (u.origin !== window.location.origin) return null;
    const m = TOPIC_PATH.exec(u.pathname);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * A topic opened from this page (link clicked, Entrée, the context menu): the page is remembered with its scroll
 * position and, for a list of rows, the rows (j / k on the topic page). Not from a topic page: a related topic or a
 * link in a note keeps the origin of the list (and goes back to its forum).
 */
export function rememberOrigin(topicId: number, from: Element | null) {
  if (window.location.pathname.startsWith("/t/")) return;
  const row = from?.closest<HTMLElement>("[data-topic-row]");
  const ids = row ? rowsOnPage().map((r) => Number(r.dataset.topicRow)).filter((n) => n > 0) : [];
  const h1 = document.querySelector("main h1")?.textContent?.trim();
  const fallback = h1 || document.title.replace(/ · Folders$/, "");
  const page = pageName(window.location.pathname, h1, fallback);
  const section = from?.closest("section")?.querySelector("h2")?.textContent?.trim();
  saveOrigin({
    path: window.location.pathname + window.location.search,
    label: section && section !== page ? `${page} · ${section}` : page,
    back: page,
    ids,
    lastId: topicId,
    visited: [topicId],
    scrollY: Math.round(window.scrollY),
    openedAt: Date.now(),
  });
}
