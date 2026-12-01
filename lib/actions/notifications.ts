"use server";

import { eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getDb } from "@/lib/db";
import { forums, NOTIFY_THRESHOLDS, notificationSettings, pushSubscriptions, sources, type NotifyThreshold } from "@/lib/db/schema";
import { currentVapid } from "@/lib/secrets/effective";
import { areValidKeys, isAllowedEndpoint } from "@/lib/push/endpoint";
import { DEFAULT_SETTINGS } from "@/lib/push/notify";
import { SOURCE_LIMIT_MAX, SOURCE_LIMIT_MIN } from "@/lib/push/source-limits";
import { sendPush } from "@/lib/push/webpush";
import { requireSession } from "@/lib/session";

/*
 * Paramètres › Notifications (docs/design/3.0 § 5). Every action re-checks the session. A
 * subscription is only stored for an HTTPS endpoint of a known push service (lib/push/endpoint.ts).
 */

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export async function subscribePushAction(sub: { endpoint?: unknown; keys?: unknown }): Promise<Result> {
  await requireSession();
  if (!(await currentVapid(getDb()))) return { ok: false, error: "Notifications non configurées sur le serveur." };
  if (!isAllowedEndpoint(sub?.endpoint) || !areValidKeys(sub?.keys)) return { ok: false, error: "Activation impossible : service de notification non reconnu." };
  const ua = ((await headers()).get("user-agent") ?? "").slice(0, 200) || null;
  const keys = { p256dh: sub.keys.p256dh, auth: sub.keys.auth };
  try {
    await getDb()
      .insert(pushSubscriptions)
      .values({ endpoint: sub.endpoint, keys, userAgent: ua })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { keys, userAgent: ua } });
    return { ok: true };
  } catch {
    console.error("[push] abonnement non enregistré");
    return { ok: false, error: "Activation impossible : réessaie." };
  }
}

export async function unsubscribePushAction(endpoint: unknown): Promise<Result> {
  await requireSession();
  if (typeof endpoint !== "string" || endpoint.length > 1000) return { ok: false, error: "Abonnement inconnu." };
  await getDb().delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  return { ok: true };
}

/** « Envoyer une notification de test » to this device only. */
export async function sendTestPushAction(endpoint: unknown): Promise<Result> {
  await requireSession();
  const vapid = await currentVapid(getDb());
  if (!vapid) return { ok: false, error: "Notifications non configurées sur le serveur." };
  if (typeof endpoint !== "string") return { ok: false, error: "Abonnement inconnu." };
  const [sub] = await getDb().select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  if (!sub) return { ok: false, error: "Cet appareil n'est plus abonné : réactive les notifications." };
  const r = await sendPush(
    { endpoint: sub.endpoint, keys: sub.keys },
    { title: "Folders · Notification de test", body: "Les alertes Ma stack arriveront ici.", tag: "test", url: "/parametres/notifications", badge: 0 },
    vapid,
    { urgency: "normal", ttl: 600 },
  );
  if (r === "ok") {
    await getDb().update(pushSubscriptions).set({ lastOkAt: new Date() }).where(eq(pushSubscriptions.id, sub.id));
    return { ok: true };
  }
  if (r === "gone" || r === "refused") {
    await getDb().delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
    return { ok: false, error: "Cet appareil n'est plus abonné : réactive les notifications." };
  }
  return { ok: false, error: "Le service de notification n'a pas répondu : réessaie." };
}

export type SettingsInput = Partial<{
  threshold: NotifyThreshold;
  exploitedAlways: boolean;
  quietEnabled: boolean;
  quietFrom: string;
  quietTo: string;
  discreetHomelab: boolean;
  discreetWork: boolean;
  /** Followed sources (3.6): notifications per sliding hour, 1 to 60. */
  sourceHourlyLimit: number;
}>;


const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function updateNotificationSettingsAction(input: SettingsInput): Promise<Result> {
  await requireSession();
  const set: SettingsInput = {};
  if (input.threshold !== undefined) {
    if (!NOTIFY_THRESHOLDS.includes(input.threshold)) return { ok: false, error: "Seuil invalide." };
    set.threshold = input.threshold;
  }
  for (const k of ["exploitedAlways", "quietEnabled", "discreetHomelab", "discreetWork"] as const) {
    if (input[k] !== undefined) {
      if (typeof input[k] !== "boolean") return { ok: false, error: "Réglage invalide." };
      set[k] = input[k];
    }
  }
  if (input.sourceHourlyLimit !== undefined) {
    const n = input.sourceHourlyLimit;
    if (!Number.isInteger(n) || n < SOURCE_LIMIT_MIN || n > SOURCE_LIMIT_MAX) return { ok: false, error: `Limite invalide (${SOURCE_LIMIT_MIN} à ${SOURCE_LIMIT_MAX} par heure).` };
    set.sourceHourlyLimit = n;
  }
  for (const k of ["quietFrom", "quietTo"] as const) {
    if (input[k] !== undefined) {
      if (typeof input[k] !== "string" || !TIME.test(input[k])) return { ok: false, error: "Heure invalide (HH:MM)." };
      set[k] = input[k];
    }
  }
  await getDb()
    .insert(notificationSettings)
    .values({ ...DEFAULT_SETTINGS, ...set })
    .onConflictDoUpdate({ target: notificationSettings.id, set });
  return { ok: true };
}

/** « Sources suivies » (3.6): switches a followed source or forum off (or back on, to undo). */
export async function setFollowAction(input: { kind: unknown; id: unknown; on: unknown }): Promise<Result> {
  await requireSession();
  const id = input.id;
  if ((input.kind !== "source" && input.kind !== "forum") || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || typeof input.on !== "boolean")
    return { ok: false, error: "Réglage invalide." };
  const db = getDb();
  const rows =
    input.kind === "source"
      ? await db.update(sources).set({ notifyNew: input.on }).where(eq(sources.id, id)).returning({ id: sources.id })
      : await db.update(forums).set({ notifyNew: input.on }).where(eq(forums.id, id)).returning({ id: forums.id });
  // No revalidation: the row stays in the list, switched off, so that it can be switched back (the pages of
  // Paramètres are rendered for each request).
  if (!rows.length) return { ok: false, error: input.kind === "source" ? "Source introuvable." : "Forum introuvable." };
  return { ok: true };
}

/** « Tout couper »: no followed source nor forum any more. Returns what was on, for « Annuler ». */
export async function unfollowAllAction(): Promise<Result<{ sources: number[]; forums: number[] }>> {
  await requireSession();
  const db = getDb();
  const s = await db.update(sources).set({ notifyNew: false }).where(eq(sources.notifyNew, true)).returning({ id: sources.id });
  const f = await db.update(forums).set({ notifyNew: false }).where(eq(forums.notifyNew, true)).returning({ id: forums.id });
  revalidatePath("/parametres/sources");
  revalidatePath("/parametres/forums");
  return { ok: true, sources: s.map((r) => r.id), forums: f.map((r) => r.id) };
}

/** « Annuler » after « Tout couper »: those sources and forums followed again. */
export async function refollowAction(input: { sources: unknown; forums: unknown }): Promise<Result> {
  await requireSession();
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => Number.isSafeInteger(x) && x > 0).slice(0, 1000) : []);
  const s = ids(input.sources);
  const f = ids(input.forums);
  const db = getDb();
  if (s.length) await db.update(sources).set({ notifyNew: true }).where(inArray(sources.id, s));
  if (f.length) await db.update(forums).set({ notifyNew: true }).where(inArray(forums.id, f));
  revalidatePath("/parametres/sources");
  revalidatePath("/parametres/forums");
  return { ok: true };
}
