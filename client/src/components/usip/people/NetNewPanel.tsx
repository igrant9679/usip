/**
 * NetNewPanel — the People page's Net new tab (layout step 2, owner
 * 2026-12-06: "go ahead with step 2").
 *
 * People in the prospect sources who are not in the workspace yet. Before
 * this step there were five ways in: Find prospects and Source search (two
 * Data tools tabs), the name panel (a dialog on People, a card on Find
 * prospects), LinkedIn search and web discovery inside Find prospects. They
 * are one place now, in the order a rep reaches for them:
 *
 *   1. By name: one person, or a company and the people who work there.
 *   2. By role, company and place: the prospect databases, in the order set
 *      on Settings → Data sources, previewing before anything is bought.
 *   3. Web discovery and LinkedIn search, with the discovery review queue.
 *
 * Nothing a search does changed: each still asks before it spends, and saving
 * is still a press. The Saved tab is everyone already in the workspace.
 */
import { NameLookupCard } from "@/components/usip/NameLookupCard";
import { SourceSearchPanel } from "@/pages/usip/SourceSearch";
import { FindProspectsPanel } from "@/pages/usip/FindProspects";
import { Database, Radar } from "lucide-react";

function Section({ id, icon: Icon, title, description, children }: {
  id: string;
  icon: typeof Database;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-3" data-net-new-section={id}>
      <div className="flex items-start gap-2.5">
        <Icon className="size-4 mt-0.5 shrink-0 text-violet-500" aria-hidden="true" />
        <div className="flex-1">
          <h2 id={id} className="text-[15px] font-semibold">{title}</h2>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

export function NetNewPanel() {
  return (
    <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6" data-net-new>
      <div className="max-w-7xl mx-auto space-y-8">
        <p className="text-[12.5px] text-muted-foreground" data-net-new-purpose>
          People in your prospect sources who are not in this workspace yet. Looking is free where a source allows it; nothing is bought until you save, and a save that spends asks first. Everyone you already have is on the Saved tab.
        </p>

        <NameLookupCard />

        <Section
          id="net-new-databases"
          icon={Database}
          title="Search by role, company and place"
          description="Your prospect databases, one after another in the order set on Settings → Data sources, until the batch target is met. The results are previews: choose the people to save, and you see what that spends first."
        >
          <SourceSearchPanel />
        </Section>

        <Section
          id="net-new-discovery"
          icon={Radar}
          title="Web discovery and LinkedIn search"
          description="A discovery run asks the web sources at once and scores what they agree on; LinkedIn search uses your own connected account. Finds that need a look wait in Needs Review at the foot of this section."
        >
          <FindProspectsPanel withNameLookup={false} />
        </Section>
      </div>
    </div>
  );
}
