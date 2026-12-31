/**
 * BrandingSection — the one-stop per-workspace Branding settings subpage
 * (/v2/settings/branding). Consolidates what was previously scattered or
 * dead-wired into a single place:
 *   - Logo            → workspaces.logoUrl (workspace.updateBranding)
 *   - Brand colour    → workspace_settings.brandPrimary (settings.save). There is a
 *     brandAccent column too; nothing reads it, so it is not offered here.
 *   - Company profile → workspace_settings.company* (settings.save, migration 0125)
 *   - Brand voice     → brand_voice_profiles (brandVoice.save)
 *   - Personas        → link-out to the full /personas editor
 *   - Social accounts → real card linking to its own section (the "coming soon"
 *     placeholder this once described is long gone; see SocialAccountsSection)
 *
 * The brand colour now actually drives the app (Shell applies brandPrimary as
 * the default palette), the logo now renders (Shell), and the company profile +
 * brand voice now feed AI outreach (buildBrandContext). One header Save fans out
 * to whichever of the three backends changed. All writes are admin-gated
 * server-side; inputs disable + a hint shows for non-admins.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { typedIn, useFormFrom } from "@/hooks/useFormFrom";
import { addWords } from "@/lib/brandWords";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Loader2, Users, Share2, X, ExternalLink } from "lucide-react";
import { isAdminRole } from "@shared/roleRank";
import { FollowsNote } from "./FollowsNote";

const TONES = ["professional", "conversational", "direct", "empathetic", "authoritative"] as const;
type Tone = (typeof TONES)[number];
const HEX = /^#([0-9A-Fa-f]{6})$/;

type BrandingForm = {
  logoUrl: string; brandPrimary: string; description: string; valueProp: string; industry: string; website: string;
  keywords: string[]; topics: string[]; tone: Tone; vocabulary: string[]; avoidWords: string[]; applyToAI: boolean;
};
/** Which boxes each of the three backends keeps: only the ones with a change are saved. */
const IN_SETTINGS = ["brandPrimary", "description", "valueProp", "industry", "website", "keywords", "topics"] as const;
const IN_VOICE = ["tone", "vocabulary", "avoidWords", "applyToAI"] as const;
const IN_LOGO = ["logoUrl"] as const;
const list = (v: unknown): string[] => (Array.isArray(v) ? v : []);

/** The three answers as one form. A workspace with no brand voice yet has none (null). */
export function brandingForm(s: any, v: any, b: any): BrandingForm {
  return {
    logoUrl: b?.logoUrl ?? "",
    brandPrimary: s?.brandPrimary ?? "#14B89A",
    description: s?.companyDescription ?? "",
    valueProp: s?.valueProposition ?? "",
    industry: s?.companyIndustry ?? "",
    website: s?.companyWebsite ?? "",
    keywords: list(s?.companyKeywords),
    topics: list(s?.companyTopics),
    tone: TONES.includes(v?.tone) ? v.tone : "professional",
    vocabulary: list(v?.vocabulary),
    avoidWords: list(v?.avoidWords),
    applyToAI: v?.applyToAI !== false,
  };
}
const BLANK = brandingForm(null, null, null);

function Card({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border/70 bg-card p-5 sm:p-6 space-y-4 shadow-sm">
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** Chip input: type + Enter/comma to add, click × to remove. */
function TagInput({
  label,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const commit = () => {
    if (!draft.trim()) return;
    onChange(addWords(value, draft));
    setDraft("");
  };
  return (
    <div
      className={cn(
        "flex flex-wrap gap-1.5 rounded-md border px-2 py-1.5 min-h-9",
        disabled ? "border-border/60 bg-muted/50" : "border-border bg-background",
      )}
    >
      {value.map((tag) => (
        <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-xs text-foreground">
          {tag}
          {!disabled && (
            <button type="button" onClick={() => onChange(value.filter((x) => x !== tag))} className="text-muted-foreground hover:text-foreground" aria-label={`Remove ${tag}`}>
              <X className="size-3" />
            </button>
          )}
        </span>
      ))}
      <input aria-label={label}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(); }
          else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={commit}
        placeholder={value.length === 0 ? placeholder : ""}
        className="min-w-[120px] flex-1 bg-transparent text-[13px] outline-none disabled:cursor-not-allowed"
      />
    </div>
  );
}

function ColorField({ label, value, onChange, disabled, hint }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={HEX.test(value) ? value : "#14B89A"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-border bg-background disabled:cursor-not-allowed"
          aria-label={label}
        />
        <Input aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} placeholder="#14B89A" className="font-mono" />
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function BrandingSection() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();

  const me = trpc.profile.getMe.useQuery();
  const isAdmin = isAdminRole(me.data?.role);
  const settings = trpc.settings.get.useQuery();
  const voice = trpc.brandVoice.get.useQuery();
  const branding = trpc.workspace.getBranding.useQuery();

  // Filled once all three loads resolve; what is typed while a save is on its way stays (hooks/useFormFrom).
  const { form, known, set, dirty: changed, fill, saved } = useFormFrom<BrandingForm>(BLANK);
  const { logoUrl, brandPrimary, description, valueProp, industry, website, keywords, topics, tone, vocabulary, avoidWords, applyToAI } = form;

  useEffect(() => {
    if (!settings.data || !branding.data || voice.data === undefined) return;
    fill(brandingForm(settings.data, voice.data, branding.data));
  }, [settings.data, branding.data, voice.data, fill]);

  const saveSettings = trpc.settings.save.useMutation();
  const saveVoice = trpc.brandVoice.save.useMutation();
  const saveLogo = trpc.workspace.updateBranding.useMutation();
  const [saving, setSaving] = useState(false);

  const touches = (keys: ReadonlyArray<keyof BrandingForm>) => typedIn(form, known).some((k) => keys.includes(k));
  const dirty = isAdmin && changed;
  useUnsavedChangesGuard(dirty);

  const save = async () => {
    if (brandPrimary && !HEX.test(brandPrimary)) { toast.error("Brand colour must be a 6-digit hex like #14B89A"); return; }
    const logo = logoUrl.trim();
    if (logo && !/^https?:\/\/.+/i.test(logo)) { toast.error("Logo must be a full https:// image URL"); return; }
    setSaving(true);
    try {
      if (touches(IN_SETTINGS)) {
        await saveSettings.mutateAsync({
          brandPrimary,
          companyDescription: description.trim() || null,
          valueProposition: valueProp.trim() || null,
          companyIndustry: industry.trim() || null,
          companyWebsite: website.trim() || null,
          companyKeywords: keywords,
          companyTopics: topics,
        } as any);
      }
      if (touches(IN_VOICE)) {
        await saveVoice.mutateAsync({ tone, vocabulary, avoidWords, applyToAI });
      }
      if (touches(IN_LOGO)) {
        await saveLogo.mutateAsync({ logoUrl: logo || null });
      }
      saved(form);
      await Promise.all([
        utils.settings.get.invalidate(),
        utils.brandVoice.get.invalidate(),
        utils.workspace.getBranding.invalidate(),
      ]);
      toast.success("Branding saved");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not save branding");
    } finally {
      setSaving(false);
    }
  };

  const loading = settings.isLoading || branding.isLoading || voice.isLoading;

  return (
    <>
      <div className="shrink-0 px-4 sm:px-6 pt-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Branding</h1>
          <p className="text-xs text-muted-foreground">Your workspace's colour, logo, company profile, and brand voice.</p>
        </div>
        <Button size="sm" disabled={!dirty || saving} onClick={save} className="gap-1.5">
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : null} Save
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto bg-muted/40">
        <div className="mx-auto w-full max-w-[820px] px-4 sm:px-6 py-6 space-y-5">
          <FollowsNote groups={["company", "brand"]} />
          {!isAdmin && (
            <div className="rounded-lg border border-amber-300/60 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-200">
              Only workspace admins can change branding. You can view the current settings below.
            </div>
          )}

          {loading ? (
            <div className="space-y-4">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-40 rounded-xl bg-card/70 animate-pulse" />)}</div>
          ) : (
            <>
              {/* Logo */}
              <Card title="Logo" description="Shown in the sidebar and workspace switcher. Paste a hosted image URL (PNG/SVG on a transparent background works best).">
                <div className="flex items-center gap-4">
                  <div className="flex h-14 w-40 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background px-2">
                    {logoUrl.trim() ? (
                      <img src={logoUrl.trim()} alt="Logo preview" className="max-h-10 max-w-full object-contain" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
                    ) : (
                      <span className="text-xs text-muted-foreground">No logo</span>
                    )}
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <Label>Logo URL</Label>
                    <Input aria-label="Logo URL" value={logoUrl} disabled={!isAdmin} onChange={(e) => set("logoUrl", e.target.value)} placeholder="https://…/logo.png" />
                  </div>
                </div>
              </Card>

              {/* Brand colour */}
              <Card title="Brand colour" description="This becomes your workspace's default app accent. Each teammate can still pick a personal palette that overrides it for them. New buttons and headers in the Email builder start in it too.">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <ColorField label="Primary" value={brandPrimary} onChange={(v) => set("brandPrimary", v)} disabled={!isAdmin} hint="Buttons, links, active nav." />
                </div>
              </Card>

              {/* Company profile */}
              <Card title="Company profile" description="Who you are and what you offer. This feeds the AI outreach writers so emails describe your company accurately — no invented claims.">
                <div className="space-y-1.5">
                  <Label>What your company does</Label>
                  <textarea aria-label="What your company does"
                    rows={3}
                    value={description}
                    disabled={!isAdmin}
                    onChange={(e) => set("description", e.target.value)}
                    placeholder="e.g. LSI Media builds AI marketing systems for nonprofits — automated donor outreach, grant discovery, and campaign analytics."
                    className={cn("w-full rounded-md border px-3 py-2 text-[13px] outline-none", isAdmin ? "border-border bg-background focus:ring-2 focus:ring-ring" : "border-border/60 bg-muted/50 text-muted-foreground/80")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Value proposition</Label>
                  <textarea aria-label="Value proposition"
                    rows={2}
                    value={valueProp}
                    disabled={!isAdmin}
                    onChange={(e) => set("valueProp", e.target.value)}
                    placeholder="The core promise you lead with — e.g. 'Book 3× more donor meetings without adding headcount.'"
                    className={cn("w-full rounded-md border px-3 py-2 text-[13px] outline-none", isAdmin ? "border-border bg-background focus:ring-2 focus:ring-ring" : "border-border/60 bg-muted/50 text-muted-foreground/80")}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Industry</Label>
                    <Input aria-label="Industry" value={industry} disabled={!isAdmin} onChange={(e) => set("industry", e.target.value)} placeholder="e.g. Marketing technology" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Website</Label>
                    <Input aria-label="Website" value={website} disabled={!isAdmin} onChange={(e) => set("website", e.target.value)} placeholder="lsi-media.com" />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>Keywords <span className="text-muted-foreground font-normal">— words that describe your company</span></Label>
                  <TagInput label="Keywords" value={keywords} onChange={(v) => set("keywords", v)} disabled={!isAdmin} placeholder="Type a keyword and press Enter" />
                </div>
                <div className="space-y-1.5">
                  <Label>Topics <span className="text-muted-foreground font-normal">— themes to emphasise in outreach</span></Label>
                  <TagInput label="Topics" value={topics} onChange={(v) => set("topics", v)} disabled={!isAdmin} placeholder="Type a topic and press Enter" />
                </div>
              </Card>

              {/* Brand voice */}
              <Card title="Brand voice" description="How your outreach sounds. Applied to AI-generated emails and sequences when the toggle below is on.">
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
                  <div>
                    <div className="text-[13px] font-medium">Apply brand voice to AI</div>
                    <div className="text-xs text-muted-foreground">When off, AI writers ignore the voice + company profile above.</div>
                  </div>
                  <Switch aria-label="Apply brand voice to AI" checked={applyToAI} disabled={!isAdmin} onCheckedChange={(v) => set("applyToAI", v)} />
                </div>
                <div className="space-y-1.5 max-w-xs">
                  <Label>Tone</Label>
                  <select aria-label="Tone"
                    value={tone}
                    disabled={!isAdmin}
                    onChange={(e) => set("tone", e.target.value as Tone)}
                    className={cn("w-full rounded-md border px-3 py-2 text-[13px] outline-none capitalize", isAdmin ? "border-border bg-background focus:ring-2 focus:ring-ring" : "border-border/60 bg-muted/50 text-muted-foreground/80")}
                  >
                    {TONES.map((t) => <option key={t} value={t} className="capitalize">{t}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>Preferred words / phrases</Label>
                  <TagInput label="Preferred words or phrases" value={vocabulary} onChange={(v) => set("vocabulary", v)} disabled={!isAdmin} placeholder="Words the AI should favour" />
                </div>
                <div className="space-y-1.5">
                  <Label>Words to avoid</Label>
                  <TagInput label="Words to avoid" value={avoidWords} onChange={(v) => set("avoidWords", v)} disabled={!isAdmin} placeholder="Words the AI should never use" />
                </div>
              </Card>

              {/* Personas — link-out to the full editor */}
              <Card title="Personas" description="Reusable target-audience profiles (titles, industries, size, geo, keywords) applied to campaigns and searches.">
                <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate("/personas")}>
                  <Users className="size-3.5" /> Manage personas <ExternalLink className="size-3.5 opacity-60" />
                </Button>
              </Card>

              {/* Social accounts — lead-gen identity, managed in its own section */}
              <Card title="Social accounts" description="The LinkedIn and messaging accounts used to find prospects and send direct messages.">
                <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate("/v2/settings/social-accounts")}>
                  <Share2 className="size-3.5" /> Manage social accounts <ExternalLink className="size-3.5 opacity-60" />
                </Button>
              </Card>
            </>
          )}
        </div>
      </div>
    </>
  );
}
