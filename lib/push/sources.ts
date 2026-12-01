/**
 * « Me notifier » of a source or a forum (3.6). Run by the worker after each cycle, once the fusion of duplicates
 * has looked at the new articles (lib/merge/fusion.ts):
 * - only the articles queued when they arrived (lib/feeds/fetch-source.ts, while the follow was on): no backlog;
 * - one notification per source and per pass: « Numerama » + the title, or « Numerama · 3 nouveaux articles » + the
 *   first title; a tap opens the topic (the forum of the source when several topics, or when it is gone);
 * - an article merged into a topic already notified is not notified again (nor two articles of one topic);
 * - at most `sourceHourlyLimit` notifications per sliding hour; beyond it, one summary (at most one per hour);
 * - quiet hours hold them (sent grouped at the end), like the alerts of Ma stack.
 * Content: the source's name and the article's public title, nothing else (no AI call, no note, no Ma stack).
 * « Notifications discrètes » belong to the contexts of Ma stack: a source has none, it is not concerned.
 * Logs: counts only.
 */
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { forums, pushSubscriptions, replies, sourcePushQueue, sources, topics } from "@/lib/db/schema";
import { getNotificationSettings, inQuietHours, openAlertCount, sendToAll, type DispatchDeps, type PushPayload } from "./notify";

/** Without the merge check (no vector yet: indexing late or paused), an article waits this long at most. */
export const MERGE_WAIT_MS = 30 * 60_000;
export const HOUR_MS = 3_600_000;
export const QUEUE_KEEP_MS = 30 * 24 * HOUR_MS;

export type QueuedArticle = {
  id: number;
  sourceId: number;
  sourceName: string;
  /** The forum of the source: the link of a group of several topics, or of an article whose topic is gone. */
  forumSlug: string;
  title: string;
  /** Where the article is now (its own topic, or the topic it was merged into); null when deleted. */
  topicId: number | null;
  createdAt: Date;
};

export type SourcePlan = { groups: QueuedArticle[][]; overflow: QueuedArticle[]; summary: boolean };

/**
 * Groups by source (in order of arrival), then the hourly limit: the first groups each make one notification, the
 * others go into a summary, unless a summary already went out in the last hour (then they are dropped silently).
 */
export function planSourcePush(items: readonly QueuedArticle[], o: { limit: number; sentLastHour: number; summaryLastHour: boolean }): SourcePlan {
  const bySource = new Map<number, QueuedArticle[]>();
  for (const a of [...items].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.id - y.id)) {
    const g = bySource.get(a.sourceId);
    if (g) g.push(a);
    else bySource.set(a.sourceId, [a]);
  }
  const all = [...bySource.values()];
  const room = Math.max(0, o.limit - o.sentLastHour);
  const overflow = all.slice(room).flat();
  return { groups: all.slice(0, room), overflow, summary: overflow.length > 0 && !o.summaryLastHour };
}

const cut = (s: string, max = 120) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** Tag of the push service (32 characters at most): one per source and per pass, so they never replace each other. */
const tagFor = (key: string, now: Date) => `src-${key}-${Math.floor(now.getTime() / 60_000).toString(36)}`;

/** « Numerama » + title, or « Numerama · 3 nouveaux articles » + the first title. */
export function sourcePayload(group: readonly QueuedArticle[], badge: number, now: Date): PushPayload {
  const first = group[0]!;
  const topicsOf = new Set(group.map((a) => a.topicId));
  const only = topicsOf.size === 1 ? first.topicId : null;
  return {
    title: group.length === 1 ? cut(first.sourceName, 60) : `${cut(first.sourceName, 40)} · ${group.length} nouveaux articles`,
    body: cut(first.title) || "Nouvel article",
    tag: tagFor(String(first.sourceId), now),
    url: only ? `/t/${only}` : `/f/${first.forumSlug}`,
    badge,
  };
}

/** Beyond the hourly limit: « Folders · 14 nouveaux articles », the sources by name, a tap opens the home page. */
export function summaryPayload(items: readonly QueuedArticle[], badge: number, now: Date): PushPayload {
  const names = [...new Set(items.map((a) => cut(a.sourceName, 40)))];
  const shown = names.slice(0, 3).join(", ");
  const rest = names.length - 3;
  return {
    title: `Folders · ${items.length} nouveaux articles`,
    body: `Sources suivies : ${shown}${rest > 0 ? ` et ${rest} autre${rest > 1 ? "s" : ""}` : ""}`,
    tag: tagFor("all", now),
    url: "/",
    badge,
  };
}

export type SourceDispatch = { sent: number; grouped: number; skipped: number; held: number; waiting: number; notifications: number };

/**
 * One pass. `merging`: the fusion of duplicates can run (embeddings configured); an article not yet checked waits for
 * it, MERGE_WAIT_MS at most. Without it, nothing waits.
 */
export async function dispatchSourceNotifications(db: Db, deps: DispatchDeps & { merging: boolean }): Promise<SourceDispatch> {
  const now = deps.now ?? new Date();
  const result: SourceDispatch = { sent: 0, grouped: 0, skipped: 0, held: 0, waiting: 0, notifications: 0 };
  await db.delete(sourcePushQueue).where(and(isNotNull(sourcePushQueue.handledAt), lt(sourcePushQueue.handledAt, new Date(now.getTime() - QUEUE_KEEP_MS))));

  const pending = await db
    .select({ q: sourcePushQueue, sourceName: sources.name, sourceOn: sources.notifyNew, forumOn: forums.notifyNew, forumSlug: forums.slug })
    .from(sourcePushQueue)
    .innerJoin(sources, eq(sources.id, sourcePushQueue.sourceId))
    .innerJoin(forums, eq(forums.id, sources.forumId))
    .where(eq(sourcePushQueue.state, "pending"));
  if (!pending.length) return result;

  const mark = async (ids: number[], state: "sent" | "grouped" | "skipped", topicOf: Map<number, number | null> = new Map()) => {
    for (const id of ids) await db.update(sourcePushQueue).set({ state, handledAt: now, topicId: topicOf.get(id) ?? null }).where(eq(sourcePushQueue.id, id));
  };

  // No longer followed (switched off since): dropped.
  const unfollowed = pending.filter((p) => !p.sourceOn && !p.forumOn).map((p) => p.q.id);
  if (unfollowed.length) await mark(unfollowed, "skipped");
  const followed = pending.filter((p) => p.sourceOn || p.forumOn);
  result.skipped += unfollowed.length;
  if (!followed.length) return result;

  // Where each article is now: its own topic, or a reprise of another one (merged).
  const urls = followed.map((p) => p.q.normalizedUrl);
  const [own, merged] = await Promise.all([
    db.select({ id: topics.id, url: topics.normalizedUrl, checked: topics.mergeCheckedAt }).from(topics).where(inArray(topics.normalizedUrl, urls)),
    db.select({ topicId: replies.topicId, url: replies.normalizedUrl }).from(replies).where(and(eq(replies.type, "source"), inArray(replies.normalizedUrl, urls))),
  ]);
  const ownBy = new Map(own.map((t) => [t.url, t]));
  const mergedBy = new Map(merged.map((r) => [r.url!, r.topicId]));

  const due: QueuedArticle[] = [];
  for (const p of followed) {
    const t = ownBy.get(p.q.normalizedUrl);
    const waitMerge = deps.merging && t && !t.checked && now.getTime() - p.q.createdAt.getTime() < MERGE_WAIT_MS;
    if (waitMerge) {
      result.waiting++;
      continue;
    }
    due.push({
      id: p.q.id,
      sourceId: p.q.sourceId,
      sourceName: p.sourceName,
      forumSlug: p.forumSlug,
      title: p.q.title,
      topicId: t?.id ?? mergedBy.get(p.q.normalizedUrl) ?? null,
      createdAt: p.q.createdAt,
    });
  }
  if (!due.length) return result;

  // A topic already notified (sent or in a summary) is not notified again; nor twice in this pass.
  const topicIds = [...new Set(due.map((a) => a.topicId).filter((x): x is number => x !== null))];
  const done = topicIds.length
    ? new Set(
        (
          await db
            .select({ topicId: sourcePushQueue.topicId })
            .from(sourcePushQueue)
            .where(and(inArray(sourcePushQueue.topicId, topicIds), inArray(sourcePushQueue.state, ["sent", "grouped"])))
        ).map((r) => r.topicId),
      )
    : new Set<number | null>();
  const fresh: QueuedArticle[] = [];
  const dup: QueuedArticle[] = [];
  for (const a of [...due].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.id - y.id)) {
    if (a.topicId !== null && done.has(a.topicId)) dup.push(a);
    else {
      fresh.push(a);
      if (a.topicId !== null) done.add(a.topicId);
    }
  }
  const topicOf = new Map(due.map((a) => [a.id, a.topicId]));
  if (dup.length) await mark(dup.map((a) => a.id), "skipped", topicOf);
  result.skipped += dup.length;
  if (!fresh.length) return result;

  const s = await getNotificationSettings(db);
  if (inQuietHours(s, now)) {
    result.held = fresh.length;
    return result;
  }
  // Without keys or devices nothing is sent, and nothing piles up for later either (as for Ma stack).
  const devices = deps.vapid ? (await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)).length : 0;
  if (!devices) {
    await mark(fresh.map((a) => a.id), "skipped", topicOf);
    result.skipped += fresh.length;
    return result;
  }

  const since = new Date(now.getTime() - HOUR_MS);
  const [counts] = await db
    .select({
      sent: sql<number>`count(distinct (${sourcePushQueue.sourceId}, ${sourcePushQueue.handledAt})) filter (where ${sourcePushQueue.state} = 'sent')`.mapWith(Number),
      grouped: sql<number>`count(*) filter (where ${sourcePushQueue.state} = 'grouped')`.mapWith(Number),
    })
    .from(sourcePushQueue)
    .where(gte(sourcePushQueue.handledAt, since));
  const plan = planSourcePush(fresh, { limit: s.sourceHourlyLimit, sentLastHour: counts?.sent ?? 0, summaryLastHour: (counts?.grouped ?? 0) > 0 });
  const badge = await openAlertCount(db);

  let ok = 0;
  let removed = 0;
  for (const g of plan.groups) {
    const r = await sendToAll(db, sourcePayload(g, badge, now), deps);
    ok = Math.max(ok, r.ok);
    removed += r.removed;
    await mark(g.map((a) => a.id), "sent", topicOf);
    result.sent += g.length;
    result.notifications++;
  }
  if (plan.overflow.length) {
    if (plan.summary) {
      const r = await sendToAll(db, summaryPayload(plan.overflow, badge, now), deps);
      ok = Math.max(ok, r.ok);
      removed += r.removed;
      result.notifications++;
    }
    await mark(plan.overflow.map((a) => a.id), "grouped", topicOf);
    result.grouped = plan.overflow.length;
  }
  deps.log?.(
    `[push] sources suivies : ${result.notifications} notification(s) pour ${result.sent + result.grouped} article(s) sur ${ok}/${devices} appareil(s)` +
      `${result.grouped ? `, ${result.grouped} au-delà de la limite horaire` : ""}${removed ? `, ${removed} abonnement(s) supprimé(s)` : ""}`,
  );
  return result;
}
