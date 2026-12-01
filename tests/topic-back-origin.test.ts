/**
 * « ← Retour » of a topic (3.5.2): it follows the page the topic was opened from (components/shortcuts/topic-nav.tsx),
 * not always its forum. The rules are tested in shortcuts.test.ts and nav-history.test.ts; here, the wiring: the page
 * uses TopicNav, every link that can lead to a page of origin (/briefing, an alert: opening them marks them read or
 * seen) is never prefetched, and any link to a topic is remembered, not only the rows of a list.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(path.join(import.meta.dirname, "..", f), "utf8");

describe("back to the page of origin", () => {
  it("the topic page uses TopicNav (no fixed « ← forum »)", () => {
    const page = read("app/(protected)/t/[id]/page.tsx");
    expect(page).toContain("<TopicNav ");
    expect(page).not.toContain("<PageNav");
  });

  it("back button and breadcrumb links are never prefetched", () => {
    expect(read("components/layout/back-button.tsx")).toMatch(/<Link href=\{href\} prefetch=\{false\}/);
    expect(read("components/layout/breadcrumb.tsx")).toMatch(/<Link href=\{item\.href!\} prefetch=\{false\}>/);
  });

  it("every link to a topic is remembered (À la une, Demande à ta veille, an alert), and « Ouvrir » of the menu", () => {
    const provider = read("components/shortcuts/shortcuts.tsx");
    expect(provider).toContain('closest?.<HTMLAnchorElement>("a[href]")');
    expect(provider).toContain("rememberOrigin(id, link)");
    expect(read("components/topic/topic-menu.tsx")).toContain("rememberOrigin(r.topic.id, r.row)");
  });

  it("history.back() only when the previous entry is exactly the page of origin", () => {
    expect(read("components/shortcuts/topic-nav.tsx")).toContain('mode="exact"');
  });

  it("back on Demande à ta veille: the last answer comes back without asking Gemini again (never with go=1)", () => {
    const ask = read("components/ask/ask-view.tsx");
    expect(ask).toContain('const LAST_ANSWER_KEY = "folders-ask-last"');
    expect(ask).toMatch(/if \(go\) return;\s+const saved = readLastAnswer\(askKey\)/);
  });
});
