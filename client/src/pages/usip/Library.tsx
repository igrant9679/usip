/**
 * All Tools — every page in the product, one card each, grouped as the sidebar
 * is: the daily links, the five modules, then Settings and help.
 *
 * This page is the other half of the slim-rail bargain: the sidebar shows the
 * pages you work in, and EVERYTHING lives here with a one-line answer to "when
 * do I come here?". A page's tabs, saved filters and strip links are listed on
 * its card (layout step 1, owner 2026-12-06): ten cards used to open a page
 * another card already opened. Renders from lib/toolRegistry — the same single
 * source the rail and the Ctrl+K palette use, so the three can never disagree
 * about what exists. The route stays /v2/library so old links keep working.
 */
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { Shell, PageHeader, QueryError } from "@/components/usip/Shell";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { Search, Command } from "lucide-react";
import { CARD_TOOLS, TOOL_GROUPS, searchTools, tabsOf } from "@/lib/toolRegistry";
import { isAdminRole } from "@shared/roleRank";

export default function Library() {
  const [query, setQuery] = useState("");
  const me = trpc.profile.getMe.useQuery();
  const isAdmin = isAdminRole(me.data?.role);

  // A card shows when it, or one of its tabs, matches the search; a matching
  // tab is found on its page's card.
  const matched = useMemo(() => new Set(searchTools(query, { isAdmin }).map((t) => t.href)), [query, isAdmin]);
  const cards = useMemo(
    () => CARD_TOOLS.filter((t) => (!t.adminOnly || isAdmin) && (matched.has(t.href) || tabsOf(t.href).some((c) => matched.has(c.href)))),
    [matched, isAdmin],
  );

  return (
    <Shell title="All tools">
      <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-6">
        <PageHeader
          title="All tools"
          description="Every page in the product, grouped as the sidebar is. A page's tabs are listed on its card."
        />
        {/* Admin tools are listed from the profile's role; a failed load hid them without a word (audit X1.6). */}
        {me.error && !me.data && (
          <QueryError compact what="your role" message="Admin tools are hidden until it loads." onRetry={() => { void me.refetch(); }} />
        )}

        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input aria-label="Search tools"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools… (or press Ctrl+K anywhere)"
            className="pl-9"
          />
        </div>

        {cards.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nothing matches “{query}”. Configuration lives in{" "}
            <Link href="/v2/settings/profile" className="underline">Settings</Link>.
          </p>
        )}

        {TOOL_GROUPS.map((group) => {
          const items = cards.filter((t) => t.group === group);
          if (items.length === 0) return null;
          return (
            <section key={group}>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                {group}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {items.map((t) => {
                  const tabs = tabsOf(t.href).filter((c) => !c.adminOnly || isAdmin);
                  return (
                    <div key={t.href} className="flex flex-col rounded-lg border bg-card hover:border-primary/40 transition-colors">
                      <Link
                        href={t.href}
                        className="flex items-start gap-3 rounded-lg p-3 hover:bg-muted/40 transition-colors"
                      >
                        <t.icon className="size-4 mt-0.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0">
                          <span className="block text-sm font-medium text-foreground">{t.label}</span>
                          <span className="block text-xs text-muted-foreground leading-snug">{t.description}</span>
                        </span>
                      </Link>
                      {tabs.length > 0 && (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 px-3 pb-3 pl-10 text-xs" aria-label={`${t.label}: tabs and related pages`}>
                          {tabs.map((c) => (
                            <Link key={c.href} href={c.href} title={c.description} className="text-primary hover:underline">
                              {c.label}
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}

        <p className="text-xs text-muted-foreground pt-2">
          <Command className="mr-1.5 inline size-3.5 align-text-bottom" />Tip: press <kbd className="px-1 py-0.5 rounded border bg-muted text-[10px]">Ctrl</kbd>+<kbd className="px-1 py-0.5 rounded border bg-muted text-[10px]">K</kbd> anywhere to jump to any of these, tabs included.
        </p>
      </div>
    </Shell>
  );
}
