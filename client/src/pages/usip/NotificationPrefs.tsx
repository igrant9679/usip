import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Field, Section } from "@/components/usip/Common";
import { PageHeader, Shell } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { useFormFrom } from "@/hooks/useFormFrom";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { Bell, BellRing, Mail } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { NOTIFY_EVENTS } from "@shared/notifyPolicy";
import { FailedLoadsBanner } from "@/components/usip/QueryState";

/**
 * The SAME events the workspace policy uses (@shared/notifyPolicy).
 *
 * This page used to list eight events of its own invention — newLead, taskDue,
 * dealStageChange, emailReply, sequenceComplete, workflowFired, npsSubmitted,
 * teamInvite — none of which matched the four keys the server accepted, which
 * in turn matched none of the five the product notifies on. Zod strips unknown
 * keys, so every save wrote `{}` and the page reported success.
 *
 * Two switches per event since 2026-08-12: bell (in-app) and email are
 * separate channels, so "in-app but no email" finally exists. The server
 * fans a legacy single-switch value out to both columns on read.
 *
 * A member's switch can only MUTE an event the workspace has enabled; it cannot
 * enable one the admin turned off. See the header in @shared/notifyPolicy.
 */
const PREF_ITEMS = NOTIFY_EVENTS;

type PrefKey = string;
type ChannelPref = { inApp: boolean; email: boolean };

const NO_PREFS: { email: string; prefs: Record<PrefKey, ChannelPref> } = { email: "", prefs: {} };

export default function NotificationPrefs() {
  const me = trpc.team.getNotifPrefs.useQuery();
  const update = trpc.team.updateNotifPrefs.useMutation({
    onSuccess: () => { me.refetch(); toast.success("Preferences saved"); },
    onError: (e) => toast.error(e.message),
  });

  const { form, setForm, set, dirty, fill, saved } = useFormFrom<{ email: string; prefs: Record<PrefKey, ChannelPref> }>(NO_PREFS);
  const { email, prefs } = form;
  useUnsavedChangesGuard(dirty);

  useEffect(() => {
    if (me.data) {
      const loaded = (me.data.notifPrefs ?? {}) as Record<string, ChannelPref>;
      const merged: Record<PrefKey, ChannelPref> = {} as any;
      PREF_ITEMS.forEach(({ key }) => {
        merged[key] = {
          inApp: loaded[key]?.inApp !== false,
          email: loaded[key]?.email !== false,
        };
      });
      fill({ email: me.data.notifEmail ?? "", prefs: merged });
    }
  }, [me.data, fill]);

  const allowed = (key: PrefKey, channel: keyof ChannelPref) => me.data?.allowed?.[key]?.[channel] ?? true;

  const toggle = (key: PrefKey, channel: keyof ChannelPref) => {
    setForm((f) => ({ ...f, prefs: { ...f.prefs, [key]: { ...f.prefs[key], [channel]: !f.prefs[key]?.[channel] } } }));
  };

  const handleSave = () => {
    // null clears the address. A blank box used to be sent as "unchanged", so
    // it said saved and alerts kept going to the old one (sweep 2026-12-12).
    update.mutate({ notifEmail: email.trim() || null, notifPrefs: prefs as any }, { onSuccess: () => saved(form) });
  };

  return (
    <Shell title="Notification Preferences">
      <PageHeader title="Notification Preferences" description="Mute any event per channel — bell is the in-app notification, email is its emailed copy. These switches narrow what your workspace has enabled in Settings → Notification policy; a greyed-out switch is off for the whole workspace, and an admin can turn it on there." pageKey="notification-prefs"
        icon={<BellRing className="size-5" />}
      >
        <Button onClick={handleSave} disabled={!dirty || update.isPending}>
          {update.isPending ? "Saving…" : "Save preferences"}
        </Button>
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>

      <div className="p-4 md:p-5 max-w-2xl space-y-6">
        <Section title="Notification email">
          <div className="p-4">
            <p className="text-sm text-muted-foreground mb-3">
              Override the email address where notifications are sent. Leave blank to use your account email.
            </p>
            <Field
              name="notifEmail"
              label="Notification email (optional)"
              type="email"
              value={email}
              onChange={(e: any) => set("email", e.target.value)}
              placeholder="you@company.com"
            />
          </div>
        </Section>

        <Section title="Event notifications">
          <div className="divide-y">
            <div className="flex items-center justify-between px-4 py-3">
              <p className="text-xs text-muted-foreground">
                Each event has two channels — mute either one independently.
              </p>
              <div className="flex items-center gap-6 pr-1 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1"><Bell className="size-3.5" /> In-app</span>
                <span className="flex items-center gap-1"><Mail className="size-3.5" /> Email</span>
              </div>
            </div>
            {PREF_ITEMS.map(({ key, label, noEmail }) => (
              <div key={key} className="flex items-center justify-between px-4 py-3">
                <span className="text-sm">{label}</span>
                <div className="flex items-center gap-8">
                  <Switch
                    aria-label={`${label} — in-app`}
                    checked={(prefs[key]?.inApp ?? true) && allowed(key, "inApp")}
                    disabled={!allowed(key, "inApp")}
                    onCheckedChange={() => toggle(key, "inApp")}
                  />
                  {noEmail ? <span className="w-8 text-center text-xs text-muted-foreground" title="It is already in your mailbox">–</span> : (
                    <Switch
                      aria-label={`${label} — email`}
                      checked={(prefs[key]?.email ?? true) && allowed(key, "email")}
                      disabled={!allowed(key, "email")}
                      onCheckedChange={() => toggle(key, "email")}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        </Section>

        <div className="flex justify-end">
          <Button onClick={handleSave} disabled={!dirty || update.isPending}>
            {update.isPending ? "Saving…" : "Save preferences"}
          </Button>
        </div>
      </div>
    </Shell>
  );
}
