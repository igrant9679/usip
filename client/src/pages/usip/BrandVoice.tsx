/**
 * Brand Voice — the tone and the words every AI writer is given.
 *
 * It also asked for a sender name, a sender address, a signature "appended to
 * all outbound emails" and two colours "used in email templates". Nothing read
 * any of them (2026-12-31): a mailbox has its own name and address, signatures
 * have a page, and the colour is Branding's. The page now says where those are.
 * What was typed here before is kept in the database.
 */
import { useState, useEffect } from "react";
import { Link } from "wouter";
import { Shell, PageHeader } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { useFormFrom } from "@/hooks/useFormFrom";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { AtSign, ChevronRight, Mic2, Palette, PenLine, Plus, Save } from "lucide-react";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { addWords, MAX_BRAND_WORDS } from "@/lib/brandWords";
import { FollowsNote } from "@/components/usip/settings/FollowsNote";

type BrandTone = "professional" | "conversational" | "direct" | "empathetic" | "authoritative";
const TONE_OPTIONS: BrandTone[] = ["professional", "conversational", "direct", "empathetic", "authoritative"];

interface BrandVoiceForm {
  tone: BrandTone;
  vocabulary: string[];
  avoidWords: string[];
  applyToAI: boolean;
}

const DEFAULT_FORM: BrandVoiceForm = {
  tone: "professional",
  vocabulary: [],
  avoidWords: [],
  applyToAI: true,
};

function WordChips({
  label,
  words,
  onChange,
  placeholder,
  colorClass,
  disabled,
}: {
  label: string;
  words: string[];
  onChange: (words: string[]) => void;
  placeholder: string;
  colorClass: string;
  disabled?: boolean;
}) {
  const [input, setInput] = useState("");

  const full = words.length >= MAX_BRAND_WORDS;
  const add = () => {
    if (!input.trim()) return;
    onChange(addWords(words, input));
    setInput("");
  };

  return (
    <div className="space-y-2">
      <Label className={colorClass.includes("green") ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}>
        {label}
      </Label>
      <div className="flex flex-wrap gap-1.5 min-h-[32px]">
        {words.map((w) => (
          <Badge key={w} variant="secondary" className={`${colorClass} text-xs gap-1`}>
            {w}
            {!disabled && <button type="button" aria-label={`Remove ${w}`} onClick={() => onChange(words.filter((x) => x !== w))} className="ml-0.5 hover:opacity-70">×</button>}
          </Badge>
        ))}
        {words.length === 0 && <span className="text-xs text-muted-foreground italic">None added yet</span>}
      </div>
      {!disabled && <div className="flex gap-2">
        {/* A word still in the box is added on leaving it, so Save has it. */}
        <Input
          aria-label={label}
          value={input}
          disabled={full}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }}
          onBlur={add}
          placeholder={full ? `${MAX_BRAND_WORDS} is the most` : placeholder}
          className="h-8 text-sm flex-1"
        />
        <Button aria-label={`Add to ${label}`} size="sm" variant="outline" className="h-8 px-2" onClick={add} disabled={!input.trim()}>
          <Plus size={12} />
        </Button>
      </div>}
    </div>
  );
}

const countWords = (w: string[]) => (w.length ? `${w.length} ${w.length === 1 ? "word" : "words"}` : "none");

/** What this page used to ask for and never used, and the page that does. */
const ELSEWHERE = [
  { href: "/v2/settings/sending-accounts", label: "Sender name and address", hint: "Each mailbox has its own.", icon: AtSign },
  { href: "/v2/settings/signature", label: "Email signature", hint: "Yours, the workspace's, and each mailbox's.", icon: PenLine },
  { href: "/v2/settings/branding", label: "Brand colour", hint: "Colours the app, and new buttons and headers in the Email builder.", icon: Palette },
];

export default function BrandVoicePage() {
  const { isAdmin } = useWorkspaceRole();
  const { data: profile, isLoading } = trpc.brandVoice.get.useQuery();
  const { form, set: setField, dirty: isDirty, fill, saved } = useFormFrom<BrandVoiceForm>(DEFAULT_FORM);
  useUnsavedChangesGuard(isDirty);

  const utils = trpc.useUtils();

  const saveMutation = trpc.brandVoice.save.useMutation({
    onSuccess: () => {
      utils.brandVoice.get.invalidate();
      toast.success("Brand voice saved");
    },
    onError: (e: any) => toast.error(e.message),
  });

  // Filled when the page opens and after each save.
  useEffect(() => {
    if (profile === null) fill(DEFAULT_FORM);
    if (profile) {
      fill({
        tone: (profile.tone as BrandTone) ?? "professional",
        vocabulary: (profile.vocabulary as string[]) ?? [],
        avoidWords: (profile.avoidWords as string[]) ?? [],
        applyToAI: profile.applyToAI ?? true,
      });
    }
  }, [profile, fill]);

  const handleSave = () => {
    saveMutation.mutate({
      tone: form.tone,
      vocabulary: form.vocabulary,
      avoidWords: form.avoidWords,
      applyToAI: form.applyToAI,
    }, { onSuccess: () => saved(form) });
  };

  if (isLoading) {
    return (
      <Shell title="Brand Voice">
        <div className="flex items-center justify-center py-20">
          <div className="animate-spin rounded-full h-8 w-8 border-2 border-primary border-t-transparent" />
        </div>
      </Shell>
    );
  }

  return (
    <Shell title="Brand Voice">
      <PageHeader
        title="Brand Voice" pageKey="brand-voice"
        description="Define your brand voice guidelines so every piece of AI-generated content stays on-message. Set tone, vocabulary preferences, and words to avoid across all outreach and campaigns."

        icon={<Mic2 className="size-5" />}
      >
        <Button size="sm" onClick={handleSave} disabled={!isAdmin || !isDirty || saveMutation.isPending}>
          <Save size={14} className="mr-1.5" /> {saveMutation.isPending ? "Saving…" : "Save Changes"}
        </Button>
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <div className="px-4 md:px-6 pt-3 empty:hidden"><FollowsNote groups={["brand"]} /></div>
      {!isAdmin && <p className="px-4 md:px-6 pt-3 text-[13px] text-muted-foreground">Only workspace admins can change the brand voice. This is what the AI is told.</p>}
      <div className="grid grid-cols-1 @3xl/page:grid-cols-3 gap-4 md:gap-6 p-4 md:p-6">
        {/* Left: config */}
        <div className="@3xl/page:col-span-2 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Writing Tone</CardTitle>
              <CardDescription>How the AI will sound in generated emails</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label>Tone</Label>
                <div className="flex flex-wrap gap-2">
                  {TONE_OPTIONS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      disabled={!isAdmin}
                      aria-pressed={form.tone === t}
                      onClick={() => setField("tone", t)}
                      className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors capitalize ${
                        form.tone === t
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted hover:bg-muted/80"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="applyToAI"
                  disabled={!isAdmin}
                  checked={form.applyToAI}
                  onChange={(e) => setField("applyToAI", e.target.checked)}
                  className="rounded"
                />
                <Label htmlFor="applyToAI" className="cursor-pointer">Apply this brand voice to all AI-generated emails</Label>
              </div>
              <p className="text-xs text-muted-foreground">When this is off, the AI isn't told about your company either (the profile in Settings, Branding).</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Vocabulary Control</CardTitle>
              <CardDescription>Guide the AI to use or avoid specific words and phrases</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <WordChips
                label="Preferred Words / Phrases"
                disabled={!isAdmin}
                words={form.vocabulary}
                onChange={(w) => setField("vocabulary", w)}
                placeholder="Add preferred word…"
                colorClass="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
              />
              <Separator />
              <WordChips
                label="Words / Phrases to Avoid"
                disabled={!isAdmin}
                words={form.avoidWords}
                onChange={(w) => setField("avoidWords", w)}
                placeholder="Add word to avoid…"
                colorClass="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300"
              />
            </CardContent>
          </Card>
        </div>

        {/* Right: what is set, and what is set elsewhere */}
        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Current Settings</p>
                <div className="space-y-1">
                  {[
                    { label: "Tone", value: form.tone },
                    { label: "Apply to AI", value: form.applyToAI ? "Yes" : "No" },
                    { label: "Preferred", value: countWords(form.vocabulary) },
                    { label: "Avoid", value: countWords(form.avoidWords) },
                  ].map(({ label, value }) => (
                    <div key={label} className="flex justify-between gap-3 text-xs">
                      <span className="text-muted-foreground">{label}</span>
                      <span className="text-right font-medium first-letter:uppercase">{value}</span>
                    </div>
                  ))}
                </div>
              </div>
              <Separator />

              <div className="space-y-1">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Set on their own pages</p>
                {ELSEWHERE.map(({ href, label, hint, icon: Icon }) => (
                  <Link key={href} href={href} className="-mx-2 flex items-center gap-2.5 rounded-md px-2 py-2 hover:bg-muted">
                    <Icon size={15} className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium">{label}</span>
                      <span className="block text-xs text-muted-foreground">{hint}</span>
                    </span>
                    <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
                  </Link>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </Shell>
  );
}
