/**
 * The page header: one pattern for every page (owner, 2026-12-08).
 *
 *   ┌ accent rule ─────────────────────────────────────────────────────┐
 *   │ [icon] Title  one line on what the page is for…        [actions] │
 *   │ [tab] [tab] [tab]                       (only when there are any) │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * Until now there were three: PageHeader (a taller block, description under
 * the title, actions wrapping onto a row of their own), the list kit's
 * compact row, and thirteen hand-copied versions of that row. A long
 * description pushed the actions down (Campaigns' New Campaign sat alone on
 * a second row; People's Import wrapped), and a module hub put its tabs above
 * the title. PageHeader (Shell) and ListPageHeader (ListKit) both draw this.
 *
 * From lg up the description gives way (truncating, the full text on hover)
 * and takes no part in whether the row fits, so it never pushes the actions
 * down. The actions move to a line of their own, kept to the right, only when
 * the title and they don't fit on one: until 2026-12-30 they ran off the edge
 * instead, and Connect Account could not be seen on a laptop. Below lg the
 * description is hidden, so nothing runs off a phone (O58, R78). The tabs are the `tabs` prop, or a module hub's tab row
 * (HeaderTabs).
 *
 * With a pageKey the line is the description an admin saved for the page,
 * when there is one, an admin can edit it in place, and the header is the
 * page's tour anchor (page-<key>).
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check as CheckIcon, Pencil, X as XIcon } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { useHeaderTabs } from "@/components/usip/HeaderTabs";

/** The row's own classes, pinned by the phone tests. */
export const PAGE_TITLE_ROW = "flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 min-h-11 py-1.5";

export function PageTitleRow({ icon, title, description, pageKey, accent, descriptionTestId, tabs, children, className, style }: {
  /** An icon element; drawn at 16px in the accent. */
  icon?: ReactNode;
  title: string;
  /** One line on what the page is for. A saved description replaces it. */
  description?: ReactNode;
  pageKey?: string;
  accent: string;
  descriptionTestId?: string;
  /** A tab row of the page's own. A hub's tab row is used when this is absent. */
  tabs?: ReactNode;
  /** The page's actions, on the right. The main one goes last. */
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const { user } = useAuth();
  // users.role is the global "user" | "admin" enum, as PageHeader always used.
  const isAdmin = user?.role === "admin";
  const hubTabs = useHeaderTabs();

  const { data: saved } = trpc.pageDescriptions.get.useQuery({ pageKey: pageKey ?? "" }, { enabled: !!pageKey });
  const updateDesc = trpc.pageDescriptions.update.useMutation({ onError: (e) => toast.error(e.message) });
  const line: ReactNode = saved?.description || description;
  const lineText = typeof line === "string" ? line : undefined;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(lineText ?? "");
    setTimeout(() => inputRef.current?.focus(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const save = async () => {
    if (!pageKey) return;
    await updateDesc.mutateAsync({ pageKey, description: draft.trim() });
    setEditing(false);
  };

  const tabRow = tabs ?? hubTabs;

  return (
    <div
      data-tour-id={pageKey ? `page-${pageKey}` : undefined}
      data-page-header={title}
      className={cn("relative shrink-0 border-b border-border bg-card/40", className)}
      style={{
        // Subtle section-accent wash: colourful wayfinding without shouting.
        backgroundImage: `linear-gradient(105deg, ${accent}14 0%, ${accent}05 38%, transparent 65%)`,
        ...style,
      }}
    >
      <span aria-hidden className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: accent }} />
      <div className={PAGE_TITLE_ROW}>
        {icon && <span className="shrink-0 flex items-center [&_svg]:size-4" style={{ color: accent }}>{icon}</span>}
        <h1 className="text-[15px] font-semibold tracking-tight truncate max-w-[60vw] lg:max-w-[40%] lg:shrink-0" title={title}>{title}</h1>
        {/* Grows to fill the row, so it is also what pushes the actions right. It
            starts from no width (flex-1), so a long line never makes the row wrap. */}
        <div className="flex-1 min-w-0 flex items-center gap-1.5 group/desc">
          {editing ? (
            <>
              <input
                aria-label="Page description"
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
                maxLength={500}
                className="flex-1 text-xs bg-transparent border-b border-muted-foreground/40 focus:border-foreground outline-none text-muted-foreground py-0.5 min-w-0"
                placeholder="Add a page description…"
              />
              <button type="button" onClick={save} className="shrink-0 p-0.5 rounded-md hover:bg-secondary text-emerald-700 dark:text-emerald-400" title="Save">
                <CheckIcon className="size-3.5" />
              </button>
              <button type="button" onClick={() => setEditing(false)} className="shrink-0 p-0.5 rounded hover:bg-secondary text-muted-foreground" title="Cancel">
                <XIcon className="size-3.5" />
              </button>
            </>
          ) : (
            <>
              {line && (
                <p className="hidden lg:block min-w-0 truncate text-xs text-muted-foreground" data-testid={descriptionTestId} title={lineText}>
                  {line}
                </p>
              )}
              {isAdmin && pageKey && (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="hidden lg:block shrink-0 p-0.5 rounded opacity-0 group-hover/desc:opacity-100 focus:opacity-100 hover:bg-secondary text-muted-foreground transition-opacity"
                  title="Edit description"
                  aria-label="Edit page description"
                >
                  <Pencil className="size-3" />
                </button>
              )}
            </>
          )}
        </div>
        {children && <div className="flex flex-wrap items-center gap-2 min-w-0 lg:ml-auto lg:justify-end" data-page-actions>{children}</div>}
      </div>
      {tabRow}
    </div>
  );
}
