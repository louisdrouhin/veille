import { beforeEach, describe, expect, it } from "vitest";
import { basic, html, loadServiceWorker, ORIGIN, png, SW_SOURCE } from "./helpers/service-worker-env";
import { color, DARK, LIGHT } from "./helpers/tokens";

const TOPIC_BODY =
  '<img src="/api/favicon/3?v=1"><div id="article"><img src="/api/image-proxy?url=https%3A%2F%2Fex.com%2Fa.png&amp;w=1" loading="lazy">' +
  '<img src="/api/image-proxy?url=https%3A%2F%2Fex.com%2Fb.png"></div>';

let sw: ReturnType<typeof loadServiceWorker>;
beforeEach(() => {
  sw = loadServiceWorker();
});

describe("service worker — static assets (cache-first)", () => {
  it("serves /_next/static and icons from the cache after the first download", async () => {
    sw.network.routes.set("/_next/static/chunks/app-1a2b.js", () => basic("console.log(1)"));
    sw.network.routes.set("/icons/icon-192.png", () => png("png"));
    await sw.fetchEvent("/_next/static/chunks/app-1a2b.js");
    await sw.fetchEvent("/icons/icon-192.png");
    sw.network.online = false;
    sw.network.calls.length = 0;
    expect(await (await sw.fetchEvent("/_next/static/chunks/app-1a2b.js"))!.text()).toBe("console.log(1)");
    expect((await sw.fetchEvent("/icons/icon-192.png"))!.status).toBe(200);
    expect(sw.network.calls).toEqual([]);
  });

  it("does not cache a failed download", async () => {
    await sw.fetchEvent("/_next/static/chunks/missing.js");
    expect(sw.caches.paths("veille-static")).toEqual([]);
  });

  it("refuses a redirect (e.g. to /login) and a non-image for an icon: network error, nothing cached", async () => {
    sw.network.routes.set("/icons/icon-192.png", () => png("<html>login</html>", { redirected: true }));
    sw.network.routes.set("/icons/icon-512.png", () => basic("<html>login</html>", { headers: { "content-type": "text/html" } }));
    sw.network.routes.set("/_next/static/chunks/moved.js", () => basic("x", { redirected: true }));
    sw.network.routes.set("/api/image-proxy?url=x", () => basic("<html></html>", { headers: { "content-type": "text/html" } }));
    for (const url of ["/icons/icon-192.png", "/icons/icon-512.png", "/_next/static/chunks/moved.js", "/api/image-proxy?url=x"]) {
      expect((await sw.fetchEvent(url))!.type, url).toBe("error");
    }
    expect([...sw.caches.paths("veille-static"), ...sw.caches.paths("veille-images")]).toEqual([]);
  });

  it("drops a non-image left under an icon's URL by an older version, and downloads it again", async () => {
    const cache = await sw.caches.open("veille-static");
    await cache.put("/icons/icon-192.png", new Response("<html>login</html>", { headers: { "content-type": "text/html" } }));
    sw.network.routes.set("/icons/icon-192.png", () => png("png"));
    const res = (await sw.fetchEvent("/icons/icon-192.png"))!;
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(sw.network.calls).toEqual(["/icons/icon-192.png"]);
    expect(await (await cache.match("/icons/icon-192.png"))!.text()).toBe("png");
  });

  it("scripts and styles are not held to the image check", async () => {
    sw.network.routes.set("/_next/static/chunks/a.css", () => basic("a{}", { headers: { "content-type": "text/css" } }));
    await sw.fetchEvent("/_next/static/chunks/a.css");
    expect(sw.caches.paths("veille-static")).toEqual(["/_next/static/chunks/a.css"]);
  });

  it("leaves the root touch icons to the network (iOS fetches them itself)", async () => {
    for (const url of ["/apple-touch-icon.png", "/apple-touch-icon-180x180-precomposed.png"]) {
      expect(await sw.fetchEvent(url), url).toBeUndefined();
    }
  });
});

describe("service worker — pages (network-first)", () => {
  it("returns the network response and keeps a copy, without the toast parameters", async () => {
    sw.network.routes.set("/f/securite", () => html("Sécurité · Veille"));
    const res = await sw.navigate("/f/securite?toast=ok&title=Fait&page=2#top");
    expect(res!.status).toBe(200);
    expect(sw.caches.paths("veille-pages")).toEqual(["/f/securite?page=2"]);
  });

  it("falls back to the cached copy offline", async () => {
    sw.network.routes.set("/", () => html("Forums · Veille", "en ligne"));
    await sw.navigate("/");
    sw.network.online = false;
    const res = await sw.navigate("/");
    expect(res!.status).toBe(200);
    expect(await res!.text()).toContain("en ligne");
  });

  it("offline with nothing cached: a « Hors ligne » page listing the topics saved for offline reading", async () => {
    sw.network.routes.set("/t/7", () => html("Faille &lt;critique&gt; &amp; correctif · Veille"));
    sw.network.routes.set("/t/8", () => html("Kubernetes 2.0 · Folders"));
    await sw.navigate("/t/7");
    await sw.navigate("/t/8");
    sw.network.online = false;
    const res = await sw.navigate("/f/devops");
    expect(res!.status).toBe(503);
    expect(res!.headers.get("content-security-policy")).toMatch(/^default-src 'none'/);
    const page = await res!.text();
    expect(page).toContain("<h1>Hors ligne</h1>");
    expect(page).toContain('<a class="btn" href="">Réessayer</a>');
    // Most recent first, titles escaped again, no " · Folders" suffix (nor " · Veille", saved before the rename).
    expect(page).toMatch(/href="\/t\/8">Kubernetes 2\.0<\/a>.*href="\/t\/7">Faille &lt;critique&gt; &amp; correctif<\/a>/s);
    expect(page).not.toContain("<script");
    expect(page).toContain("<title>Hors ligne · Folders</title>");
    expect(page).toContain("<span>Folders</span>");
  });

  it("Ma stack (3.0): software, alerts (with their « etat » filter) and one alert are kept; /stack offline answers with a saved page", async () => {
    for (const p of ["/stack/logiciels", "/stack/alertes", "/stack/alertes/12", "/stack/alertes?etat=traitees"]) {
      sw.network.routes.set(p.split("?")[0]!, () => html("Ma stack · Folders", p));
      await sw.navigate(`${p}${p.includes("?") ? "&" : "?"}toast=ok&title=x`);
    }
    await sw.navigate("/stack/alertes?etat=../../admin");
    expect(sw.caches.paths("veille-pages").sort()).toEqual(["/stack/alertes", "/stack/alertes/12", "/stack/alertes?etat=traitees", "/stack/logiciels"]);
    sw.network.online = false;
    const res = await sw.navigate("/stack");
    expect(res!.status).toBe(200);
    expect(await res!.text()).toContain("/stack/alertes");
    // Not Ma stack pages: never kept.
    for (const p of ["/stack/logiciels/3", "/stack/autre", "/stacks"]) expect((await sw.navigate(p))!.status).toBe(503);
  });

  it("Briefing du matin (3.4): /briefing, a strictly valid day and the history (7 / 30 days) are kept; nothing else", async () => {
    for (const p of ["/briefing", "/briefing/2026-11-26", "/briefing/historique"]) sw.network.routes.set(p, () => html("Briefing · Folders", p));
    for (const p of ["/briefing?toast=ok", "/briefing/2026-11-26?x=1", "/briefing/historique?jours=30&evil=1", "/briefing/historique?jours=../x"]) await sw.navigate(p);
    expect(sw.caches.paths("veille-pages").sort()).toEqual(["/briefing", "/briefing/2026-11-26", "/briefing/historique", "/briefing/historique?jours=30"]);
    for (const p of ["/briefing/2026-02-30", "/briefing/2026-13-01", "/briefing/26-11-2026", "/briefing/2026-11-26/x", "/briefing/2019-01-01", "/briefings", "/briefing/autre"]) {
      sw.network.routes.set(p, () => html(p));
      await sw.navigate(p);
      await sw.message({ type: "cache-page", url: p });
    }
    expect(sw.caches.paths("veille-pages")).toHaveLength(4);
  });

  it("never caches a redirect (expired session → /login), an error or a non-HTML response", async () => {
    sw.network.routes.set("/t/1", () => basic("", { status: 200, redirected: true, headers: { "content-type": "text/html" } }));
    sw.network.routes.set("/t/2", () => basic("", { status: 500, headers: { "content-type": "text/html" } }));
    sw.network.routes.set("/t/3", () => basic("{}", { headers: { "content-type": "application/json" } }));
    for (const p of ["/t/1", "/t/2", "/t/3", "/t/404"]) await sw.navigate(p);
    expect(sw.caches.paths("veille-pages")).toEqual([]);
  });
});

describe("service worker — never cached", () => {
  it.each(["/api/auth/get-session", "/setup", "/admin", "/admin/sources", "/login", "/compte", "/parametres", "/parametres/securite", "/parametres/integrations", "/api/health", "/sw.js"])(
    "%s goes straight to the network and is never stored nor served from the cache",
    async (p) => {
      sw.network.routes.set(p, () => html("x"));
      expect(await sw.fetchEvent(p)).toBeUndefined();
      expect((await sw.navigate(p))!.status).toBe(200);
      await sw.message({ type: "cache-page", url: p });
      expect(sw.caches.paths("veille-pages")).toEqual([]);
      // Even if a copy were there, offline it is the « Hors ligne » page, not the copy.
      await (await sw.caches.open("veille-pages")).put(new URL(p, "https://veille.test").href, html("copie"));
      sw.network.online = false;
      const offline = await sw.navigate(p);
      expect(offline!.status).toBe(503);
      expect(await offline!.text()).toContain("<h1>Hors ligne</h1>");
    },
  );

  it("ignores data changes (POST: server actions, forms), Next.js router data and other origins", async () => {
    expect(await sw.fetchEvent("/f/securite", { method: "POST", mode: "navigate" })).toBeUndefined();
    expect(await sw.fetchEvent("/t/1", { headers: { RSC: "1" } })).toBeUndefined();
    expect(await sw.fetchEvent("/t/1?_rsc=abc")).toBeUndefined();
    expect(await sw.fetchEvent("https://cdn.example/_next/static/x.js")).toBeUndefined();
    expect(await sw.fetchEvent("/api/topics")).toBeUndefined();
    expect(sw.network.calls).toEqual([]);
  });

  it("only keeps home, forum lists and topics, under a path rebuilt from validated parts", async () => {
    for (const p of ["/", "/f/admin", "/f/dev-web", "/t/42"]) sw.network.routes.set(p, () => html(p));
    sw.network.routes.set("/f/dev-web?page=3", () => html("p3"));
    for (const p of ["/", "/f/admin", "/f/dev-web?page=3&toast=ok&title=x", "/f/dev-web?page=../../admin", "/t/42?x=1"]) await sw.navigate(p);
    expect(sw.caches.paths("veille-pages")).toEqual(["/", "/f/admin", "/f/dev-web?page=3", "/f/dev-web", "/t/42"]);
  });

  it("keeps the favorite lists and one list (with its page number), with a strictly validated id", async () => {
    for (const p of ["/listes", "/listes/7", "/listes/7?page=2"]) sw.network.routes.set(p, () => html(p));
    for (const p of ["/listes", "/listes/7?toast=ok&title=x", "/listes/7?page=2", "/listes/7?page=../x"]) await sw.navigate(p);
    // Insertion order: « ?page=../x » is rebuilt as /listes/7, stored again last.
    expect(sw.caches.paths("veille-pages")).toEqual(["/listes", "/listes/7?page=2", "/listes/7"]);
    // Rebuilt from validated parts when asked by a message, like the other pages.
    await sw.message({ type: "cache-page", url: "/listes/7?page=2&evil=1" });
    expect(sw.caches.paths("veille-pages")).toEqual(["/listes", "/listes/7?page=2", "/listes/7"]);
  });

  it("refuses any other list path: /listes/0, /listes/07, /listes/abc, /listes/1/2, an 11-digit id, /listesx", async () => {
    for (const p of ["/listes/0", "/listes/07", "/listes/abc", "/listes/1/2", "/listes/12345678901", "/listesx", "/listes/"]) {
      sw.network.routes.set(p, () => html(p));
      expect((await sw.navigate(p))!.status, p).toBe(200);
      await sw.message({ type: "cache-page", url: p });
    }
    expect(sw.caches.paths("veille-pages")).toEqual([]);
  });

  it("anything else is network only: /t/abc, /f/Upper, /f/a/b, /administratif, /_not-found…", async () => {
    for (const p of ["/t/abc", "/t/0", "/f/Upper", "/f/a/b", "/administratif", "/_not-found", "/t/1/edit"]) {
      sw.network.routes.set(p, () => html(p));
      expect((await sw.navigate(p))!.status, p).toBe(200);
      await sw.message({ type: "cache-page", url: p });
    }
    expect(sw.caches.paths("veille-pages")).toEqual([]);
  });
});

describe("service worker — offline reading of opened topics", () => {
  beforeEach(() => {
    sw.network.routes.set("/t/42", () => html("Un article · Veille", TOPIC_BODY));
    sw.network.routes.set("/api/favicon/3?v=1", () => png("ico"));
    sw.network.routes.set("/api/image-proxy?url=https%3A%2F%2Fex.com%2Fa.png&w=1", () => png("a"));
    sw.network.routes.set("/api/image-proxy?url=https%3A%2F%2Fex.com%2Fb.png", () => png("b"));
  });

  it("a topic opened in the app (cache-page message) is saved with its proxied images", async () => {
    await sw.message({ type: "cache-page", url: "/t/42" });
    expect(sw.caches.paths("veille-pages")).toEqual(["/t/42"]);
    expect(sw.caches.paths("veille-images").sort()).toEqual([
      "/api/favicon/3?v=1",
      "/api/image-proxy?url=https%3A%2F%2Fex.com%2Fa.png&w=1",
      "/api/image-proxy?url=https%3A%2F%2Fex.com%2Fb.png",
    ]);

    sw.network.online = false;
    expect(await (await sw.navigate("/t/42"))!.text()).toContain("Un article");
    expect(await (await sw.fetchEvent("/api/image-proxy?url=https%3A%2F%2Fex.com%2Fb.png"))!.text()).toBe("b");
  });

  it("a page saved a moment ago by a full load is not downloaded twice", async () => {
    await sw.navigate("/t/42");
    const calls = sw.network.calls.filter((c) => c === "/t/42").length;
    await sw.message({ type: "cache-page", url: "/t/42" });
    expect(sw.network.calls.filter((c) => c === "/t/42").length).toBe(calls);
    expect(sw.caches.paths("veille-images")).toHaveLength(3);
  });

  it("after a summary or a translation (force), the topic is downloaded again even if saved a moment ago", async () => {
    await sw.navigate("/t/42");
    const calls = () => sw.network.calls.filter((c) => c === "/t/42").length;
    const before = calls();
    await sw.message({ type: "cache-page", url: "/t/42", force: true });
    expect(calls()).toBe(before + 1);
    // Only a real `true` forces it.
    await sw.message({ type: "cache-page", url: "/t/42", force: "yes" });
    expect(calls()).toBe(before + 1);
  });

  it("offline, a cache-page message keeps the copy already saved", async () => {
    await sw.message({ type: "cache-page", url: "/t/42" });
    sw.network.online = false;
    await sw.message({ type: "cache-page", url: "/t/42" });
    expect(sw.caches.paths("veille-pages")).toEqual(["/t/42"]);
  });

  it("refuses URLs of another origin, and messages from another origin", async () => {
    await sw.message({ type: "cache-page", url: "https://evil.example/t/1" });
    await sw.message({ type: "cache-page", url: "//evil.example/t/1" });
    await sw.message({ type: "cache-page", url: "/t/42" }, "https://evil.example");
    await sw.message({ type: "clear" }, "https://evil.example");
    await sw.message({ type: "skip-waiting" }, "https://evil.example");
    expect(sw.network.calls).toEqual([]);
    expect(sw.self.skipWaitingCalls).toBe(0);
  });
});


describe("service worker — logout and lifecycle", () => {
  it("« clear » deletes every cache, and drops writes that were in flight", async () => {
    sw.network.routes.set("/", () => html("Forums · Veille"));
    sw.network.routes.set("/_next/static/a.js", () => png("a"));
    await sw.navigate("/");
    await sw.fetchEvent("/_next/static/a.js");
    expect(await sw.caches.keys()).toEqual(["veille-pages", "veille-static"]);

    // A page download started before the logout must not land after it.
    sw.network.routes.set("/t/5", () => html("Secret · Veille"));
    const download = sw.message({ type: "cache-page", url: "/t/5" }); // waiting for the network…
    const cleared = sw.message({ type: "clear" });
    await Promise.all([download, cleared]);
    expect(sw.caches.paths("veille-pages")).toEqual([]);
    expect(sw.caches.paths("veille-static")).toEqual([]);
  });

  it("activation removes caches it does not know (older versions), keeps its own", async () => {
    await sw.caches.open("veille-pages");
    await sw.caches.open("old-cache-v0");
    await sw.activate();
    expect(await sw.caches.keys()).toEqual(["veille-pages"]);
  });

  it("only activates an update when the page asks (« Recharger »)", async () => {
    expect(sw.self.skipWaitingCalls).toBe(0);
    await sw.message({ type: "skip-waiting" });
    expect(sw.self.skipWaitingCalls).toBe(1);
  });

  it("caps the pages cache, evicting the oldest", async () => {
    for (let i = 1; i <= 152; i++) {
      sw.network.routes.set(`/f/x?page=${i}`, () => html(`p${i}`));
      await sw.navigate(`/f/x?page=${i}`);
    }
    const paths = sw.caches.paths("veille-pages");
    expect(paths).toHaveLength(150);
    expect(paths[0]).toBe("/f/x?page=3");
  });
});

describe("service worker — kept in sync with the app", () => {
  it("uses the colors of the design tokens on its offline page, light and dark", () => {
    const tokens = (t: Record<string, string>) => ({
      bar: color(t, "bar"),
      barText: color(t, "bar-text"),
      barAccent: color(t, "bar-accent"),
      bg: color(t, "bg"),
      surface: color(t, "surface"),
      border: color(t, "border"),
      text: color(t, "text"),
      muted: color(t, "text-muted"),
      accent: color(t, "accent"),
      accentFg: color(t, "accent-fg"),
    });
    const object = (name: string) =>
      JSON.parse(new RegExp(String.raw`const ${name} = (\{[^}]*\})`).exec(SW_SOURCE)![1]!.replace(/(\w+):/g, '"$1":')) as Record<string, string>;
    expect(object("COLORS")).toEqual(tokens(LIGHT));
    expect(object("COLORS_DARK")).toEqual(tokens(DARK));
  });
});

describe("service worker — push notifications (Ma stack)", () => {
  it("shows the notification of the payload (tag, url), sanitized; a broken payload still shows something", async () => {
    await sw.push({ title: "Critique · Produit 7.0.12", body: "CVE-2099-1, exploitée. Corrigé en 7.0.16. Touche pour voir l'alerte.", tag: "alert-3", url: "/stack/alertes/3", badge: 2 });
    expect(sw.self.registration.shown[0]).toMatchObject({ title: "Critique · Produit 7.0.12", options: { tag: "alert-3", data: { url: "/stack/alertes/3" } } });
    await sw.push("not json");
    await sw.push({ title: 42, url: "https://evil.example/" });
    expect(sw.self.registration.shown[1]!.title).toBe("Folders · Ma stack");
    expect(sw.self.registration.shown[2]!.options.data).toEqual({ url: "/stack/alertes" });
  });

  it("a tap opens the alert in an open window of ours, or a new one; never another site", async () => {
    sw.self.clients.windows.push({ url: `${ORIGIN}/`, focused: false });
    const n = await sw.notificationClick({ url: "/stack/alertes/3" });
    expect(n.closed).toBe(true);
    expect(sw.self.clients.windows[0]).toMatchObject({ focused: true, navigatedTo: `${ORIGIN}/stack/alertes/3?src=push` });
    sw.self.clients.windows.length = 0;
    for (const url of ["//evil.example/x", "https://evil.example/", "/admin", "/stack\\..\\admin", "/stack/../admin"]) await sw.notificationClick({ url });
    expect(sw.self.clients.opened).toEqual(Array(5).fill(`${ORIGIN}/stack/alertes?src=push`));
  });

  it("a notification can open a settings page (3.5), rebuilt from its key; the old /compte/notifications still works", async () => {
    for (const url of ["/parametres/notifications", "/parametres/briefing", "/compte/notifications", "/parametres/../admin", "/parametres/notifications?x=//evil", "/parametres/Notif"]) await sw.notificationClick({ url });
    expect(sw.self.clients.opened).toEqual([
      `${ORIGIN}/parametres/notifications?src=push`,
      `${ORIGIN}/parametres/briefing?src=push`,
      `${ORIGIN}/compte/notifications?src=push`,
      `${ORIGIN}/stack/alertes?src=push`,
      `${ORIGIN}/stack/alertes?src=push`,
      `${ORIGIN}/stack/alertes?src=push`,
    ]);
  });

  it("a followed source (3.6) opens its topic, its forum or the home page, rebuilt; nothing else under /t/ or /f/", async () => {
    for (const url of ["/t/42", "/f/dev-web", "/", "/t/0", "/t/42/../../admin", "/t/42?x=//evil", "/f/Dev_Web", "/f/a/b", "/f/../admin", "//evil.example/t/1"])
      await sw.notificationClick({ url });
    expect(sw.self.clients.opened).toEqual([
      `${ORIGIN}/t/42?src=push`,
      `${ORIGIN}/f/dev-web?src=push`,
      `${ORIGIN}/?src=push`,
      ...Array(7).fill(`${ORIGIN}/stack/alertes?src=push`),
    ]);
  });

  it("« src=push » marks every page opened by a tap, kept with the page's own query (3.5.2)", async () => {
    await sw.notificationClick({ url: "/stack/alertes?etat=ouvertes" });
    await sw.notificationClick({ url: "/stack/alertes?src=autre" });
    await sw.notificationClick(undefined);
    expect(sw.self.clients.opened).toEqual([`${ORIGIN}/stack/alertes?etat=ouvertes&src=push`, `${ORIGIN}/stack/alertes?src=push`, `${ORIGIN}/stack/alertes?src=push`]);
  });

  it("the morning briefing's notification opens /briefing/AAAA-MM-JJ, rebuilt from a strictly valid date", async () => {
    await sw.push({ title: "Briefing · 1 faille critique sur ta stack", body: "x", tag: "briefing-2026-11-26", url: "/briefing/2026-11-26", badge: 1 });
    expect(sw.self.registration.shown[0]).toMatchObject({ options: { tag: "briefing-2026-11-26", data: { url: "/briefing/2026-11-26" } } });
    await sw.notificationClick({ url: "/briefing/2026-11-26" });
    for (const url of ["/briefing/2026-02-30", "/briefing/2026-11-26/../../admin", "/briefing/2026-11-26?x=//evil.example", "/briefing\\..\\admin"]) await sw.notificationClick({ url });
    await sw.notificationClick({ url: "/briefing/historique" });
    expect(sw.self.clients.opened).toEqual([
      `${ORIGIN}/briefing/2026-11-26?src=push`,
      `${ORIGIN}/briefing?src=push`,
      `${ORIGIN}/briefing?src=push`,
      `${ORIGIN}/briefing/2026-11-26?src=push`,
      // A backslash is not a briefing path: the default page of the notifications.
      `${ORIGIN}/stack/alertes?src=push`,
      `${ORIGIN}/briefing/historique?src=push`,
    ]);
  });
});
