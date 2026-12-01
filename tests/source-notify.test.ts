/**
 * « Me notifier » of a source or a forum (3.6): lib/feeds/fetch-source.ts queues, lib/push/sources.ts notifies.
 * No backlog, one notification per source and per pass, the topic (or the forum) on a tap, the hourly limit and its
 * summary, a merged duplicate not notified twice, quiet hours, content limited to the source's name and the public
 * title. Fictional sources and titles only.
 */
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => ({ db: null as unknown as Db }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => ({ user: { id: "u1", name: "Moi" } })) }));
vi.mock("@/lib/db", () => ({ getDb: () => state.db }));

const { fetchSource } = await import("@/lib/feeds/fetch-source");
const { dispatchSourceNotifications, planSourcePush, sourcePayload, summaryPayload, MERGE_WAIT_MS } = await import("@/lib/push/sources");
const { mergeArticle } = await import("@/lib/merge/fusion");
const { generateVapidKeys } = await import("@/lib/push/webpush");
const actions = await import("@/lib/actions/notifications");

const { forums, notificationSettings, pushSubscriptions, sourcePushQueue, sources, topics } = schema;
const KEYS = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
const vapid = { ...generateVapidKeys(), subject: "https://folders.example" };
/** 14:00 and 23:30, Paris time. */
const DAY = new Date("2026-12-02T13:00:00Z");
const NIGHT = new Date("2026-12-02T22:30:00Z");

const feed = (items: string[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><link>https://x.example/</link>${items
    .map((t) => `<item><title>${t}</title><link>https://x.example/${encodeURIComponent(t)}</link><pubDate>Wed, 02 Dec 2026 12:00:00 GMT</pubDate></item>`)
    .join("")}</channel></rss>`;
const serve = (body: string) => (async () => new Response(body)) as unknown as typeof fetch;

function pushNet() {
  const sent: string[] = [];
  const fetchImpl = (async (u: string | URL) => {
    sent.push(String(u));
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  return { fetchImpl, sent, resolve: async () => [{ address: "17.188.1.1", family: 4 }] };
}

async function setup() {
  const db = state.db;
  const [f1, f2] = await db
    .insert(forums)
    .values([
      { name: "Sécurité", slug: "securite" },
      { name: "Dev web", slug: "dev-web", position: 1 },
    ])
    .returning();
  const made = await db
    .insert(sources)
    .values([
      { forumId: f1!.id, name: "Le Veilleur", url: "https://veilleur.example/rss" },
      { forumId: f1!.id, name: "Bulletin Sécu", url: "https://bulletin.example/rss" },
      { forumId: f2!.id, name: "Web Hebdo", url: "https://hebdo.example/rss" },
    ])
    .returning();
  await db.insert(pushSubscriptions).values({ endpoint: "https://web.push.apple.com/device-1", keys: KEYS });
  return { forum: f1!, other: f2!, s: made };
}

const reload = async (id: number) => (await state.db.select().from(sources).where(eq(sources.id, id)))[0]!;
const queue = () => state.db.select().from(sourcePushQueue).orderBy(sourcePushQueue.id);
/** First import (backlog, read), then the given titles arrive. */
async function arrive(sourceId: number, titles: string[], prefix = "") {
  const src = await reload(sourceId);
  if (!src.lastFetchedAt) await fetchSource(state.db, src, { fetchImpl: serve(feed([`${prefix}ancien`])) });
  await fetchSource(state.db, await reload(sourceId), { fetchImpl: serve(feed([`${prefix}ancien`, ...titles])) });
}
const dispatch = (net: ReturnType<typeof pushNet>, now = DAY, merging = false) =>
  dispatchSourceNotifications(state.db, { vapid, now, merging, fetchImpl: net.fetchImpl, resolve: net.resolve });

beforeEach(async () => {
  const pg = drizzle(new PGlite(), { schema });
  await migrate(pg, { migrationsFolder: path.join(import.meta.dirname, "..", "drizzle") });
  state.db = pg as unknown as Db;
});

describe("queue: only what arrives while « Me notifier » is on", () => {
  it("off by default; a first import never; after the bell, only the new articles", async () => {
    const { s } = await setup();
    await arrive(s[0]!.id, ["avant la cloche"]);
    expect(await queue()).toEqual([]);
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[0]!.id));
    // A source followed before its first import: its backlog does not count either.
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[1]!.id));
    await fetchSource(state.db, await reload(s[1]!.id), { fetchImpl: serve(feed(["b1", "b2", "b3"])) });
    await arrive(s[0]!.id, ["avant la cloche", "après la cloche"]);
    expect((await queue()).map((q) => [q.sourceId, q.title, q.state])).toEqual([[s[0]!.id, "après la cloche", "pending"]]);
  });

  it("the bell of a forum covers all its sources, not the others", async () => {
    const { forum, s } = await setup();
    await state.db.update(forums).set({ notifyNew: true }).where(eq(forums.id, forum.id));
    await arrive(s[0]!.id, ["a"], "v-");
    await arrive(s[1]!.id, ["b"], "b-");
    await arrive(s[2]!.id, ["c"], "h-");
    expect((await queue()).map((q) => q.title).sort()).toEqual(["a", "b"]);
  });
});

describe("notifications", () => {
  it("one article: « source » + title, a tap opens its topic; several: one notification for the source", async () => {
    const { s } = await setup();
    await state.db.update(sources).set({ notifyNew: true });
    await arrive(s[0]!.id, ["Un seul article"], "v-");
    await arrive(s[2]!.id, ["Premier", "Deuxième", "Troisième"], "h-");
    const net = pushNet();
    const r = await dispatch(net);
    expect(r).toMatchObject({ notifications: 2, sent: 4, grouped: 0 });
    expect(net.sent).toHaveLength(2);
    const rows = await queue();
    expect(rows.every((q) => q.state === "sent" && q.topicId !== null)).toBe(true);
    // Nothing twice.
    expect((await dispatch(pushNet())).notifications).toBe(0);
  });

  it("payloads: the source's name and the public title, nothing else; the topic, or the forum for several topics", () => {
    const now = DAY;
    const a = { id: 1, sourceId: 4, sourceName: "Le Veilleur", forumSlug: "securite", title: "Faille dans un routeur fictif", topicId: 12, createdAt: now };
    expect(sourcePayload([a], 3, now)).toEqual({ title: "Le Veilleur", body: "Faille dans un routeur fictif", tag: expect.stringMatching(/^src-4-/), url: "/t/12", badge: 3 });
    const many = [a, { ...a, id: 2, title: "Deuxième", topicId: 13 }, { ...a, id: 3, title: "Troisième", topicId: 14 }];
    expect(sourcePayload(many, 0, now)).toMatchObject({ title: "Le Veilleur · 3 nouveaux articles", body: "Faille dans un routeur fictif", url: "/f/securite" });
    // Its topic gone: the forum.
    expect(sourcePayload([{ ...a, topicId: null }], 0, now).url).toBe("/f/securite");
    expect(sourcePayload([a], 0, now).tag.length).toBeLessThanOrEqual(32);
    const sum = summaryPayload([a, { ...a, sourceId: 5, sourceName: "Web Hebdo" }, { ...a, sourceId: 6, sourceName: "B" }, { ...a, sourceId: 7, sourceName: "C" }], 0, now);
    expect(sum).toMatchObject({ title: "Folders · 4 nouveaux articles", body: "Sources suivies : Le Veilleur, Web Hebdo, B et 1 autre", url: "/" });
  });

  it("an article waits for the merge check (30 min at most), unless merging is off", async () => {
    const { s } = await setup();
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[0]!.id));
    await arrive(s[0]!.id, ["pas encore vérifié"]);
    const [q] = await queue();
    const created = q!.createdAt.getTime();
    expect(await dispatch(pushNet(), new Date(created + 60_000), true)).toMatchObject({ waiting: 1, notifications: 0 });
    expect(await dispatch(pushNet(), new Date(created + MERGE_WAIT_MS + 1_000), true)).toMatchObject({ waiting: 0, notifications: 1 });
  });

  it("an article merged into a topic already notified is not notified a second time", async () => {
    const { s } = await setup();
    await state.db.update(sources).set({ notifyNew: true });
    await arrive(s[0]!.id, ["Même histoire"], "v-");
    expect((await dispatch(pushNet())).notifications).toBe(1);
    const [first] = await state.db.select().from(topics).where(eq(topics.title, "Même histoire"));
    await arrive(s[2]!.id, ["Même histoire, autre source"], "h-");
    const [dup] = await state.db.select().from(topics).where(eq(topics.title, "Même histoire, autre source"));
    await mergeArticle(state.db, dup!.id, first!.id);
    const r = await dispatch(pushNet());
    expect(r).toMatchObject({ notifications: 0, skipped: 1 });
    expect((await queue()).find((q) => q.title === "Même histoire, autre source")).toMatchObject({ state: "skipped", topicId: first!.id });
  });

  it("merged into a topic never notified: notified once, with that topic", async () => {
    const { s } = await setup();
    await arrive(s[1]!.id, ["Origine non suivie"], "b-");
    const [into] = await state.db.select().from(topics).where(eq(topics.title, "Origine non suivie"));
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[0]!.id));
    await arrive(s[0]!.id, ["Reprise suivie"], "v-");
    const [rep] = await state.db.select().from(topics).where(eq(topics.title, "Reprise suivie"));
    await mergeArticle(state.db, rep!.id, into!.id);
    expect((await dispatch(pushNet())).notifications).toBe(1);
    expect((await queue())[0]).toMatchObject({ state: "sent", topicId: into!.id });
  });

  it("switched off before the pass: dropped", async () => {
    const { s } = await setup();
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[0]!.id));
    await arrive(s[0]!.id, ["x"]);
    await state.db.update(sources).set({ notifyNew: false }).where(eq(sources.id, s[0]!.id));
    expect(await dispatch(pushNet())).toMatchObject({ notifications: 0, skipped: 1 });
  });

  it("quiet hours hold them; they go out grouped at the end", async () => {
    const { s } = await setup();
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[0]!.id));
    await arrive(s[0]!.id, ["la nuit", "toujours la nuit"]);
    expect(await dispatch(pushNet(), NIGHT)).toMatchObject({ held: 2, notifications: 0 });
    const net = pushNet();
    expect(await dispatch(net, new Date("2026-12-03T07:00:00Z"))).toMatchObject({ notifications: 1, sent: 2 });
  });

  it("without keys or devices: nothing sent, nothing piled up", async () => {
    const { s } = await setup();
    await state.db.delete(pushSubscriptions);
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[0]!.id));
    await arrive(s[0]!.id, ["personne"]);
    expect(await dispatch(pushNet())).toMatchObject({ notifications: 0, skipped: 1 });
  });
});

describe("hourly limit (10 by default) and summary", () => {
  const item = (id: number, sourceId: number, t: number) => ({ id, sourceId, sourceName: `S${sourceId}`, forumSlug: "f", title: `T${id}`, topicId: id, createdAt: new Date(t) });

  it("plan: groups by source in order of arrival, the room left, the rest in one summary (one per hour)", () => {
    const items = [item(1, 1, 3), item(2, 2, 1), item(3, 2, 2), item(4, 3, 4), item(5, 4, 5)];
    const p = planSourcePush(items, { limit: 3, sentLastHour: 1, summaryLastHour: false });
    expect(p.groups.map((g) => g.map((a) => a.id))).toEqual([[2, 3], [1]]);
    expect(p.overflow.map((a) => a.id)).toEqual([4, 5]);
    expect(p.summary).toBe(true);
    expect(planSourcePush(items, { limit: 3, sentLastHour: 5, summaryLastHour: true })).toMatchObject({ groups: [], summary: false });
  });

  it("beyond the limit: one summary, then nothing more that hour", async () => {
    const { s } = await setup();
    await state.db.insert(notificationSettings).values({ id: 1, sourceHourlyLimit: 1 });
    await state.db.update(sources).set({ notifyNew: true });
    await arrive(s[0]!.id, ["a"], "v-");
    await arrive(s[1]!.id, ["b"], "b-");
    await arrive(s[2]!.id, ["c"], "h-");
    const net = pushNet();
    expect(await dispatch(net)).toMatchObject({ notifications: 2, sent: 1, grouped: 2 });
    await arrive(s[2]!.id, ["c", "d"], "h-");
    expect(await dispatch(pushNet(), new Date(DAY.getTime() + 15 * 60_000))).toMatchObject({ notifications: 0, grouped: 1 });
    // An hour later: room again.
    await arrive(s[2]!.id, ["c", "d", "e"], "h-");
    expect(await dispatch(pushNet(), new Date(DAY.getTime() + 61 * 60_000))).toMatchObject({ notifications: 1, sent: 1 });
  });
});

describe("Paramètres › Notifications actions", () => {
  it("limit: 1 to 60 per hour", async () => {
    expect(await actions.updateNotificationSettingsAction({ sourceHourlyLimit: 25 })).toEqual({ ok: true });
    expect((await state.db.select().from(notificationSettings))[0]!.sourceHourlyLimit).toBe(25);
    for (const n of [0, 61, 2.5, Number.NaN]) expect((await actions.updateNotificationSettingsAction({ sourceHourlyLimit: n })).ok, String(n)).toBe(false);
  });

  it("a followed source or forum switched off, « Tout couper » and « Annuler »", async () => {
    const { forum, s } = await setup();
    await state.db.update(sources).set({ notifyNew: true }).where(eq(sources.id, s[2]!.id));
    await state.db.update(forums).set({ notifyNew: true }).where(eq(forums.id, forum.id));
    expect(await actions.setFollowAction({ kind: "source", id: s[2]!.id, on: false })).toEqual({ ok: true });
    expect((await reload(s[2]!.id)).notifyNew).toBe(false);
    for (const bad of [{ kind: "x", id: 1, on: false }, { kind: "source", id: "1", on: false }, { kind: "forum", id: 99, on: true }]) expect((await actions.setFollowAction(bad)).ok).toBe(false);
    await actions.setFollowAction({ kind: "source", id: s[2]!.id, on: true });
    const cut = await actions.unfollowAllAction();
    expect(cut).toEqual({ ok: true, sources: [s[2]!.id], forums: [forum.id] });
    expect((await state.db.select().from(sources).where(eq(sources.notifyNew, true))).length).toBe(0);
    await actions.refollowAction({ sources: [s[2]!.id], forums: [forum.id] });
    expect((await reload(s[2]!.id)).notifyNew).toBe(true);
    expect((await state.db.select().from(forums).where(eq(forums.id, forum.id)))[0]!.notifyNew).toBe(true);
  });
});
