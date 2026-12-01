/**
 * Keyboard shortcuts (docs/design/3.5 § 6), the rules: which key does what, ignored while typing or with modifiers
 * (Ctrl+K and the browser keep theirs, Ctrl+Entrée opens in a new tab), « g » + letter, the list a topic was opened
 * from (sessionStorage, validated), the position in it; « S » replaces « E » in the context menu.
 */
import { describe, expect, it, vi } from "vitest";
import { forget, G_TARGETS, globalAction, isAppPath, isDirectEntry, isTyping, OPENED_WITHIN_MS, openedByPush, originOf, withoutPushMarker, pageName, parseOrigin, positionIn, topicCrumbs, visit } from "@/lib/shortcuts";

vi.mock("server-only", () => ({}));
const { rowAccelerator } = await import("@/components/topic/topic-menu");

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

describe("keys", () => {
  it("lists, pages, help and « g »", () => {
    expect(globalAction(key("j"))).toEqual({ kind: "move", step: 1 });
    expect(globalAction(key("k"))).toEqual({ kind: "move", step: -1 });
    expect(globalAction(key("n"))).toEqual({ kind: "page", rel: "next" });
    expect(globalAction(key("p"))).toEqual({ kind: "page", rel: "prev" });
    expect(globalAction(key("Enter"))).toEqual({ kind: "row", key: "Enter" });
    expect(globalAction(key("Enter", { ctrlKey: true }))).toEqual({ kind: "row", key: "newTab" });
    expect(globalAction(key("Enter", { metaKey: true }))).toEqual({ kind: "row", key: "newTab" });
    for (const k of ["o", "m", "s"]) expect(globalAction(key(k))).toEqual({ kind: "row", key: k });
    expect(globalAction(key("C", { shiftKey: true }))).toEqual({ kind: "row", key: "C" });
    expect(globalAction(key("?", { shiftKey: true }))).toEqual({ kind: "help" });
    expect(globalAction(key("g"))).toEqual({ kind: "g" });
  });

  it("never steals « / », Ctrl+K, « u », Échap, Espace, nor a key with Ctrl / ⌘ / Alt", () => {
    for (const k of ["/", "u", "Escape", " ", "c", "e", "x"]) expect(globalAction(key(k)), k).toBeNull();
    expect(globalAction(key("k", { ctrlKey: true }))).toBeNull();
    expect(globalAction(key("j", { metaKey: true }))).toBeNull();
    expect(globalAction(key("m", { altKey: true }))).toBeNull();
  });

  it("ignored while typing in a field", () => {
    const el = (tagName: string, extra: object = {}) => ({ tagName, closest: () => null, ...extra });
    expect(isTyping(el("INPUT"))).toBe(true);
    expect(isTyping(el("TEXTAREA"))).toBe(true);
    expect(isTyping(el("SELECT"))).toBe(true);
    expect(isTyping(el("DIV", { isContentEditable: true }))).toBe(true);
    expect(isTyping(el("A"))).toBe(false);
    expect(isTyping(null)).toBe(false);
  });

  it("g + h f b l s p", () => {
    expect(Object.fromEntries(Object.entries(G_TARGETS).map(([k, v]) => [k, v.href]))).toEqual({
      h: "/",
      f: "/#forums-title",
      b: "/briefing",
      l: "/listes",
      s: "/stack",
      p: "/parametres",
    });
  });

  it("« S » opens the lists submenu of the context menu (it was « E »)", () => {
    expect(rowAccelerator(key("s"), "forum")).toBe("lists");
    expect(rowAccelerator(key("e"), "forum")).toBeNull();
  });
});

describe("origin list of a topic", () => {
  const origin = { path: "/", label: "Accueil · Derniers non lus", back: "Accueil", ids: [5, 8, 13], lastId: 8, visited: [5, 8], scrollY: 640 };

  it("position and neighbours, or nothing for a topic outside the list", () => {
    expect(positionIn(origin, 8)).toEqual({ index: 2, total: 3, prev: 5, next: 13 });
    expect(positionIn(origin, 13)).toEqual({ index: 3, total: 3, prev: 8, next: null });
    expect(positionIn(origin, 99)).toBeNull();
  });

  it("validated when read back (another tab, an old format, a forged value)", () => {
    expect(parseOrigin(JSON.stringify(origin))).toEqual(origin);
    expect(parseOrigin(JSON.stringify({ ...origin, ids: [1, "2", -3, 4.5, 6] }))?.ids).toEqual([1, 6]);
    expect(parseOrigin(JSON.stringify({ ...origin, scrollY: "big" }))?.scrollY).toBe(0);
    expect(parseOrigin(JSON.stringify({ ...origin, restore: true }))?.restore).toBe(true);
    for (const bad of [
      null,
      "",
      "{",
      JSON.stringify({ ...origin, path: "https://evil.example" }),
      JSON.stringify({ ...origin, path: "//evil.example" }),
      JSON.stringify({ ...origin, path: "/\\evil.example" }),
      JSON.stringify({ ...origin, ids: "1,2" }),
    ])
      expect(parseOrigin(bad)).toBeNull();
  });

  it("saved by 3.5.1 (no back label, no visited): the last topic seen only, labelled as before", () => {
    const old = parseOrigin(JSON.stringify({ path: "/f/securite", label: "Sécurité", ids: [5, 8], lastId: 8 }));
    expect(old).toMatchObject({ back: "Sécurité", visited: [8], scrollY: 0 });
  });

  it("in-app paths only", () => {
    expect(isAppPath("/recherche?q=rust")).toBe(true);
    for (const p of ["//evil.example", "/\\evil.example", "https://evil.example", "recherche", 42, null]) expect(isAppPath(p), String(p)).toBe(false);
  });
});

describe("page of origin of a topic (« ← Briefing »)", () => {
  const briefing = { path: "/briefing", label: "Briefing · À la une", back: "Briefing", ids: [], lastId: 7, visited: [7], scrollY: 300 };

  it("the topics reached from it only: any other one (notification, favori, link pasted) goes back to its forum", () => {
    expect(originOf(briefing, 7)).toBe(briefing);
    expect(originOf(briefing, 9)).toBeNull();
    expect(originOf(null, 7)).toBeNull();
  });

  it("j / k, Précédent / Suivant: the next topic keeps the origin and becomes the last one seen", () => {
    const list = { ...briefing, path: "/f/securite", ids: [7, 9, 11] };
    const next = visit(list, 9);
    expect(next).toMatchObject({ visited: [7, 9], lastId: 9, path: "/f/securite", scrollY: 300 });
    expect(originOf(next, 9)).toBe(next);
    expect(visit(next, 7).visited).toEqual([7, 9]);
  });

  it("a topic page loaded directly (link pasted, favori, notification) is a direct entry, even if visited before", () => {
    const now = 1_000_000;
    const clicked = { ...briefing, openedAt: now - 1_000 };
    // A click in the app that ended in a full page load (a new version deployed): not direct.
    expect(isDirectEntry("navigate", clicked, 7, now)).toBe(false);
    // Same topic, but long after the click, another topic, or no time (saved by 3.5.1): direct.
    expect(isDirectEntry("navigate", { ...briefing, openedAt: now - OPENED_WITHIN_MS }, 7, now)).toBe(true);
    expect(isDirectEntry("navigate", clicked, 9, now)).toBe(true);
    expect(isDirectEntry("navigate", briefing, 7, now)).toBe(true);
    expect(isDirectEntry("navigate", null, 7, now)).toBe(true);
    // A reload or the browser's back / forward keep the origin.
    for (const type of ["reload", "back_forward"]) expect(isDirectEntry(type, briefing, 7, now)).toBe(false);
    // Forgotten: back to its forum; the origin itself stays for the others.
    const left = forget({ ...briefing, visited: [7, 9] }, 7);
    expect(originOf(left, 7)).toBeNull();
    expect(originOf(left, 9)).toBe(left);
  });

  it("opened by a notification (« src=push »): always a direct entry, even just after a click or as a reload", () => {
    const now = 1_000_000;
    const clicked = { ...briefing, openedAt: now - 1_000 };
    for (const type of ["navigate", "reload", "back_forward", undefined]) expect(isDirectEntry(type, clicked, 7, now, true), String(type)).toBe(true);
    expect(openedByPush("?src=push")).toBe(true);
    expect(openedByPush("?etat=ouvertes&src=push")).toBe(true);
    // An older notification (no marker) or another value: the other rules.
    for (const q of ["", "?src=autre", "?q=src%3Dpush"]) expect(openedByPush(q), q).toBe(false);
  });

  it("the marker leaves the URL, the rest of it stays", () => {
    expect(withoutPushMarker("/t/7", "?src=push")).toBe("/t/7");
    expect(withoutPushMarker("/stack/alertes", "?etat=ouvertes&src=push", "#a")).toBe("/stack/alertes?etat=ouvertes#a");
    expect(withoutPushMarker("/t/7", "?src=autre")).toBeNull();
    expect(withoutPushMarker("/t/7", "")).toBeNull();
  });

  it("j / k mark the time of the opening", () => {
    expect(visit(briefing, 9, 42).openedAt).toBe(42);
  });

  it("names: the app's sections, a forum or a list by its h1", () => {
    expect(pageName("/", "Accueil")).toBe("Accueil");
    expect(pageName("/briefing", "Briefing du lundi 30 novembre")).toBe("Briefing");
    expect(pageName("/briefing/2026-11-30", null)).toBe("Briefing");
    expect(pageName("/recherche", "Recherche : rust")).toBe("Recherche");
    expect(pageName("/demander", "Demander à ta veille")).toBe("Demande à ta veille");
    expect(pageName("/stack", null)).toBe("Ma stack");
    expect(pageName("/stack/alertes/12", "CVE-2099-0001")).toBe("Alertes");
    expect(pageName("/listes", null)).toBe("Listes");
    expect(pageName("/listes/3", "À lire ce week-end")).toBe("À lire ce week-end");
    expect(pageName("/f/securite", " Sécurité ")).toBe("Sécurité");
    expect(pageName("/ailleurs", "", "Titre")).toBe("Titre");
  });

  it("breadcrumb: Accueil › <page> › topic, Accueil › topic from the home page", () => {
    expect(topicCrumbs(briefing, "Un titre")).toEqual([{ label: "Briefing", href: "/briefing" }, { label: "Un titre" }]);
    expect(topicCrumbs({ path: "/recherche?q=rust", back: "Recherche" }, "T")).toEqual([{ label: "Recherche", href: "/recherche?q=rust" }, { label: "T" }]);
    expect(topicCrumbs({ path: "/?page=2", back: "Accueil" }, "T")).toEqual([{ label: "T" }]);
  });
});
