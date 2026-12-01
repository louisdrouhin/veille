import { IconBell } from "@/components/ui/icons";
import { SubmitButton } from "@/components/ui/submit-button";
import { setForumNotify, setSourceNotify } from "@/lib/actions/admin";

/**
 * « Me notifier » (3.6): the bell of a source or a forum, off by default, filled in accent when on. A toggle button
 * (aria-pressed) of the action icons already there (44 px on mobile, 32 px in the table).
 */
export function NotifyBell({
  kind,
  id,
  name,
  on,
  viaForum,
  className = "",
}: {
  kind: "source" | "forum";
  id: number;
  name: string;
  on: boolean;
  /** A source whose forum is followed: it notifies already (accent outline), its own bell stays available. */
  viaForum?: string | null;
  className?: string;
}) {
  const what = kind === "forum" ? `des sources de « ${name} »` : `de « ${name} »`;
  const via = !on && viaForum ? ` (déjà suivie avec le forum « ${viaForum} »)` : "";
  return (
    <form action={kind === "forum" ? setForumNotify : setSourceNotify}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="on" value={on ? "false" : "true"} />
      <SubmitButton
        variant="ghost-icon"
        className={`${on ? "text-accent [&_path:first-child]:fill-current" : via ? "text-accent" : ""} ${className}`}
        aria-label={`Me notifier des nouveaux articles ${what}${via}`}
        aria-pressed={on}
        title={on ? "Notifications activées (couper)" : via ? `Suivie avec le forum « ${viaForum} »` : "Me notifier des nouveaux articles"}
        data-notify-bell={kind}
      >
        <IconBell size={kind === "forum" ? 14 : 15} />
      </SubmitButton>
    </form>
  );
}
