"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { SaveError, SavedHint, useSave } from "@/components/settings/saved";
import { FORUM_BADGE } from "@/components/topic/topic-grid";
import { Button } from "@/components/ui/button";
import { IconBell } from "@/components/ui/icons";
import { Panel } from "@/components/ui/panel";
import { Switch } from "@/components/ui/switch";
import { refollowAction, setFollowAction, unfollowAllAction, updateNotificationSettingsAction } from "@/lib/actions/notifications";
import { plural } from "@/lib/format-date";
import { SOURCE_LIMIT_MAX, SOURCE_LIMIT_MIN } from "@/lib/push/source-limits";
import { showToast } from "@/lib/toast-client";

export type Followed = { kind: "source" | "forum"; id: number; name: string; detail: string };

function FollowRow({ item }: { item: Followed }) {
  const [on, setOn] = useState(true);
  const labelId = useId();
  const { state, save } = useSave();
  const toggle = (next: boolean) => {
    setOn(next);
    void save(() => setFollowAction({ kind: item.kind, id: item.id, on: next }), () => setOn(!next));
  };
  return (
    <li className="flex items-center gap-3 border-t border-line px-3.5 py-1.5 first:border-t-0" data-followed={`${item.kind}-${item.id}`}>
      <p className="min-w-0 flex-1">
        <span id={labelId} className={`block truncate text-base font-semibold ${on ? "" : "text-fg-read"}`}>
          {item.kind === "forum" ? `Forum ${item.name}` : item.name}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-sm text-fg-muted">
          {item.kind === "source" ? <span className={FORUM_BADGE}>{item.detail}</span> : item.detail}
          <SavedHint state={state} />
        </span>
        <SaveError state={state} />
      </p>
      <Switch checked={on} onChange={toggle} labelledBy={labelId} busy={state.status === "saving"} />
    </li>
  );
}

/**
 * Paramètres › Notifications › « Sources suivies » (3.6): the hourly limit, and the sources and forums whose bell is
 * on, each with its switch, « Tout couper » for all of them (with « Annuler »).
 */
export function FollowedSources({ limit: initialLimit, items }: { limit: number; items: Followed[] }) {
  const router = useRouter();
  const [limit, setLimit] = useState(String(initialLimit));
  const [savedLimit, setSavedLimit] = useState(initialLimit);
  const [busy, start] = useTransition();
  const limitId = useId();
  const helpId = useId();
  const { state, save } = useSave();

  const saveLimit = () => {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < SOURCE_LIMIT_MIN || n > SOURCE_LIMIT_MAX) {
      setLimit(String(savedLimit));
      showToast({ kind: "error", title: "Limite :", msg: `entre ${SOURCE_LIMIT_MIN} et ${SOURCE_LIMIT_MAX} notifications par heure.` });
      return;
    }
    if (n === savedLimit) return;
    const before = savedLimit;
    setSavedLimit(n);
    void save(
      () => updateNotificationSettingsAction({ sourceHourlyLimit: n }),
      () => {
        setSavedLimit(before);
        setLimit(String(before));
      },
    );
  };

  const cutAll = () =>
    start(async () => {
      const r = await unfollowAllAction();
      if (!r.ok) return showToast({ kind: "error", title: "Tout couper :", msg: r.error });
      router.refresh();
      showToast({
        kind: "ok",
        title: "Notifications des sources coupées",
        action: {
          label: "Annuler",
          onClick: () =>
            void refollowAction({ sources: r.sources, forums: r.forums }).then((u) => {
              if (!u.ok) showToast({ kind: "error", title: "Annulation impossible :", msg: u.error });
              router.refresh();
            }),
        },
      });
    });

  return (
    <Panel
      id="sources-suivies"
      title="Sources suivies"
      action={
        items.length > 1 ? (
          <Button variant="secondary" size="sm" onClick={cutAll} disabled={busy}>
            Tout couper
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-3 p-3.5">
        <p className="text-sm text-fg-muted">
          Une notification quand une source suivie publie : son nom et le titre de l&apos;article. Seuls les articles arrivés après
          l&apos;activation comptent. Active la cloche d&apos;une source dans{" "}
          <Link href="/parametres/sources" prefetch={false}>
            Sources
          </Link>{" "}
          ou d&apos;un forum entier dans{" "}
          <Link href="/parametres/forums" prefetch={false}>
            Forums
          </Link>
          .
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={limitId} className="text-base">
            Au plus
          </label>
          <input
            id={limitId}
            type="number"
            inputMode="numeric"
            min={SOURCE_LIMIT_MIN}
            max={SOURCE_LIMIT_MAX}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            onBlur={saveLimit}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
            aria-describedby={helpId}
            className="h-11 w-20 rounded-sm border border-line-strong bg-surface px-2 font-mono text-base md:h-9"
          />
          <span className="text-base">notifications par heure</span>
          <SavedHint state={state} />
        </div>
        <p id={helpId} className="-mt-2 text-sm text-fg-muted">
          Au-delà, une seule notification de synthèse. Les heures calmes s&apos;appliquent aussi.
        </p>
        <SaveError state={state} />
      </div>
      {items.length === 0 ? (
        <p className="flex items-center gap-2 border-t border-line px-3.5 py-3 text-sm text-fg-muted">
          <IconBell size={15} className="shrink-0" /> Aucune source suivie pour l&apos;instant.
        </p>
      ) : (
        <>
          <p className="border-t border-line px-3.5 pt-2.5 text-sm font-semibold text-fg-muted">{plural(items.length, "suivi", "suivis")}</p>
          <ul>
            {items.map((i) => (
              <FollowRow key={`${i.kind}-${i.id}`} item={i} />
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}
