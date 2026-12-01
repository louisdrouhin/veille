"use client";

import { BackButton } from "@/components/layout/back-button";
import { Breadcrumb } from "@/components/layout/breadcrumb";
import { originOf, topicCrumbs } from "@/lib/shortcuts";
import { saveOrigin, useOrigin } from "./origin";

/**
 * Top of a topic page: « ← <page d'origine> » and the breadcrumb follow the page it was opened from (Briefing,
 * Recherche, a list…), as « u » does (docs/design/3.5 § 6). router.back() only when the previous entry is that very
 * page (its scroll and selection come back as they were); else a link to it, which asks for the scroll position kept
 * at the click. Opened directly (notification, favori, link pasted): its forum, as before 3.5.2.
 */
export function TopicNav({ topicId, title, forum }: { topicId: number; title: string; forum: { name: string; slug: string } }) {
  const origin = originOf(useOrigin(), topicId);
  if (!origin) {
    const href = `/f/${forum.slug}`;
    return (
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <BackButton href={href} mode="parent" label={forum.name} />
        <Breadcrumb items={[{ label: forum.name, href }, { label: title }]} className="min-w-0 flex-1" />
      </div>
    );
  }
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <BackButton href={origin.path} mode="exact" label={origin.back} onLink={() => saveOrigin({ ...origin, lastId: topicId, restore: true })} />
      <Breadcrumb items={topicCrumbs(origin, title)} className="min-w-0 flex-1" />
    </div>
  );
}
