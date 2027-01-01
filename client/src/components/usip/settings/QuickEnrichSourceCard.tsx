/**
 * QuickEnrichSourceCard — QuickEnrich BYOK key entry.
 *
 * Sits beside ApolloSourceCard and ReoonVerifierCard and mirrors their shape.
 * QuickEnrich is a LinkedIn-URL-keyed contact database being evaluated as a
 * prospect SOURCE — its free contact-finder reports has_email before anything
 * is spent, and email delivery is pay-on-success.
 *
 * THE COPY BELOW SAYS EXACTLY WHAT THE KEY POWERS TODAY (the connection test
 * and the sourcing trial) and does NOT imply campaigns consume it — they don't
 * yet. A settings surface that overclaims is this product's documented defect
 * class; when the ARE source pass lands, this card grows the cap alongside it.
 */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Radar, Loader2, ShieldCheck } from "lucide-react";
import { confirmAction } from "@/components/usip/Common";
import { isAdminRole } from "@shared/roleRank";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { useSettingsForm } from "@/hooks/useSettingsForm";

export function QuickEnrichSourceCard({
  variant = "standalone",
}: {
  /** "standalone" draws its own card chrome; "bare" assumes a host Section. */
  variant?: "standalone" | "bare";
}) {
  const utils = trpc.useUtils();
  const me = trpc.profile.getMe.useQuery();
  const isAdmin = isAdminRole(me.data?.role);

  const status = trpc.quickenrich.get.useQuery();
  const configured = !!status.data?.configured;
  const masked = status.data?.masked ?? "";
  const source = status.data?.source ?? "none";

  const [key, setKey] = useState("");
  const dailyPullCap = (status.data as any)?.dailyPullCap;
  const pulledToday = (status.data as any)?.pulledToday;
  const { form, set, dirty, saved } = useSettingsForm({ cap: "50" }, typeof dailyPullCap === "number" ? { cap: String(dailyPullCap) } : null, isAdmin);
  const { cap } = form;
  useUnsavedChangesGuard(!!key.trim());

  const save = trpc.quickenrich.upsert.useMutation({
    onSuccess: () => {
      utils.quickenrich.get.invalidate();
      setKey("");
      toast.success("Saved");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save"),
  });

  const test = trpc.quickenrich.test.useMutation({
    onSuccess: (r: any) =>
      toast.success(
        r?.sampleRows != null
          ? `Key verified — their API answered with ${r.sampleRows} sample record${r.sampleRows === 1 ? "" : "s"}`
          : "Key verified — QuickEnrich accepted the connection",
      ),
    onError: (e: any) => toast.error(e?.message ?? "Key test failed"),
  });

  const body = (
    <>
      <div className="flex items-center gap-2 text-[13px]">
        <ShieldCheck className={cn("size-4", configured ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")} />
        {source === "workspace" ? (
          <span>
            Connected <span className="text-muted-foreground">· key {masked}</span>
          </span>
        ) : source === "linked" ? (
          <span>
            Connected <span className="text-muted-foreground">· using {status.data?.sharedFrom ?? "another workspace"}'s key</span>
          </span>
        ) : source === "env" ? (
          <span>
            Connected <span className="text-muted-foreground">· using the server-wide key ({masked})</span>
          </span>
        ) : (
          <span className="text-muted-foreground">Not connected.</span>
        )}
      </div>

      <div className="space-y-1.5">
        <Label>QuickEnrich API key</Label>
        <Input aria-label="QuickEnrich API key"
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={configured ? "Enter a new key to replace the saved one" : "Paste your QuickEnrich API key"}
          disabled={!isAdmin}
          autoComplete="off"
        />
      </div>

      {status.data?.sharedKeyNote && (
        <p className="text-xs text-muted-foreground">
          The platform's shared key is not available here: {status.data.sharedKeyNote}. Paste this
          workspace's own key, or ask the platform owner to allow the shared one.
        </p>
      )}

      {source === "env" && (
        <p className="text-xs text-muted-foreground">
          This workspace is running on the key set in the server environment. Saving a key
          here overrides it for this workspace only.
        </p>
      )}

      <div className="space-y-1.5">
        <Label>Daily pull cap</Label>
        <Input aria-label="Daily pull cap"
          type="number"
          min={1}
          max={10000}
          value={cap}
          onChange={(e) => set("cap", e.target.value)}
          disabled={!isAdmin}
        />
        <p className="text-xs text-muted-foreground">
          Max new prospects campaigns pull from QuickEnrich per day
          {typeof pulledToday === "number" ? <> · {pulledToday} pulled today</> : null}.
          Discovery is free — this bounds queue growth, not spend.
        </p>
      </div>

      <div className="rounded-lg border border-border/70 bg-muted/40 p-3 text-xs text-muted-foreground space-y-1">
        <p>
          <span className="font-medium text-foreground">Campaigns source new prospects from QuickEnrich</span>{" "}
          when the source is ticked in their targeting — discovery uses the free contact-finder
          (names, titles, LinkedIn profiles and a has-email flag; never addresses), prioritising
          people their database says have an email.
        </p>
        <p>
          The <span className="font-medium text-foreground">enrichment sweep then spends the credits</span>:
          one per address delivered, each hit Reoon-verified before it goes anywhere. An address
          that fails verification is dropped, not stored.
        </p>
      </div>

      {isAdmin ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={save.isPending || !(key.trim() || dirty)}
            onClick={() => {
              const capNum = Math.max(1, Math.min(10000, Math.floor(Number(cap) || 50)));
              save.mutate({
                ...(key.trim() ? { apiKey: key.trim() } : {}),
                dailyPullCap: capNum,
              }, { onSuccess: () => saved(form, { cap: String(capNum) }) });
            }}
            className="gap-1.5"
          >
            {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null} Save
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!configured || test.isPending}
            onClick={() => test.mutate()}
            className="gap-1.5"
          >
            {test.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null} Test connection
          </Button>
          {source === "workspace" && (
            <Button
              variant="outline"
              size="sm"
              disabled={save.isPending}
              onClick={() => {
                confirmAction(
                  {
                    title: "Remove this workspace's QuickEnrich key?",
                    description:
                      "Falls back to the server-wide key if one is set; otherwise the connection test and trial stop working.",
                    confirmLabel: "Remove",
                  },
                  () => {
                    save.mutate({ apiKey: "" });
                  },
                );
              }}
              className="text-rose-600 dark:text-rose-400 hover:text-rose-800 dark:hover:text-rose-300"
            >
              Remove key
            </Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Only workspace admins can change the QuickEnrich connection.</p>
      )}
    </>
  );

  if (variant === "bare") return <div className="space-y-4">{body}</div>;

  return (
    <section data-tour-id="quickenrich-key-card" className="rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-4">
      <div className="flex items-start gap-2.5">
        <Radar className="size-4 mt-0.5 shrink-0 text-violet-500" />
        <div>
          <h2 className="text-[15px] font-semibold">QuickEnrich</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Contact database for prospect sourcing, keyed on LinkedIn profiles. Stored
            encrypted; find your key in the QuickEnrich dashboard under API.
          </p>
        </div>
      </div>
      {body}
    </section>
  );
}

export default QuickEnrichSourceCard;
