/**
 * The call debrief and meeting minutes (MissionForge review section 4, step
 * 5). Say, type, paste or upload what happened; the AI reads it into minutes,
 * decisions, actions and the stage move it heard. Nothing is kept until it is
 * ticked and saved. Then a follow-up email can be drafted from the minutes.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { useKeptDraft } from "@/lib/keptDrafts";
import { invalidateDealReads, invalidateTaskReads } from "@/lib/entityCache";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { FileUp, Mail, Mic, MicOff, Sparkles } from "lucide-react";
import { toast } from "sonner";

type Minutes = {
  summary: string; minutes: string[]; decisions: string[];
  actions: Array<{ title: string; owner: string | null; dueInDays: number | null }>;
  stageMove: { toStage: string; label: string; quote: string } | null;
};

/** The browser's own speech recognition, where it has one. */
function speechRecognition(): any {
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function Tick({ checked, onChange, label, children }: { checked: boolean; onChange: (v: boolean) => void; label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" aria-label={label} className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

export function DebriefPanel({ opportunityId, meetingId, onSaved }: { opportunityId?: number; meetingId?: number; onSaved?: () => void }) {
  const utils = trpc.useUtils();
  const [text, setText] = useKeptDraft(meetingId ? `debrief:meeting:${meetingId}` : `debrief:deal:${opportunityId ?? ""}`);
  const [read, setRead] = useState<Minutes | null>(null);
  const [summary, setSummary] = useState("");
  const [keep, setKeep] = useState<{ minutes: boolean[]; decisions: boolean[]; actions: boolean[]; stage: boolean }>({ minutes: [], decisions: [], actions: [], stage: false });
  const [titles, setTitles] = useState<string[]>([]);
  const [saved, setSaved] = useState<{ summary: string; decisions: string[]; actions: string[] } | null>(null);
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const [listening, setListening] = useState(false);
  const rec = useRef<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => rec.current?.stop?.(), []);

  const extract = trpc.debrief.extract.useMutation({
    onSuccess: (m) => {
      const r = m as Minutes;
      setRead(r);
      setSummary(r.summary);
      setTitles(r.actions.map((a) => a.title));
      // Points and decisions start ticked; actions too (each becomes a task); a stage move never does.
      setKeep({ minutes: r.minutes.map(() => true), decisions: r.decisions.map(() => true), actions: r.actions.map(() => true), stage: false });
    },
    onError: (e) => toast.error(e.message),
  });
  const file = trpc.debrief.readTranscriptFile.useMutation({ onSuccess: (r) => setText(r.text), onError: (e) => toast.error(e.message) });
  const save = trpc.debrief.save.useMutation({
    onSuccess: (r, v) => {
      toast.success(`Saved${r.taskIds.length ? `, with ${r.taskIds.length} ${r.taskIds.length === 1 ? "task" : "tasks"}` : ""}${r.stageChanged ? ", and the deal moved" : ""}`);
      invalidateDealReads(utils);
      // Each action became a task.
      if (r.taskIds.length) invalidateTaskReads(utils);
      void utils.activities.invalidate();
      void utils.debrief.invalidate();
      setSaved({ summary: v.summary, decisions: v.decisions, actions: v.actions.map((a) => a.title) });
      setRead(null);
      setText("");
      onSaved?.();
    },
    onError: (e) => toast.error(e.message),
  });
  const follow = trpc.debrief.draftFollowUp.useMutation({ onSuccess: (d) => setDraft(d as ReplyDraft), onError: (e) => toast.error(e.message) });

  function dictate() {
    const SR = speechRecognition();
    if (!SR) { toast.error("This browser can't take dictation. Type or paste instead."); return; }
    if (listening) { rec.current?.stop(); return; }
    const r = new SR();
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e: any) => {
      const said = Array.from(e.results as ArrayLike<any>).slice(e.resultIndex).map((x: any) => x[0]?.transcript ?? "").join(" ");
      setText((t) => (t ? `${t} ${said}` : said).trim());
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    r.start();
    setListening(true);
  }

  function upload(f: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = String(reader.result ?? "").split(",")[1] ?? "";
      file.mutate({ fileName: f.name, mimeType: f.type || undefined, base64: b64 });
    };
    reader.readAsDataURL(f);
  }

  const ref = { opportunityId: opportunityId ?? null, meetingId: meetingId ?? null };
  const picked = read ? {
    minutes: read.minutes.filter((_, i) => keep.minutes[i]),
    decisions: read.decisions.filter((_, i) => keep.decisions[i]),
    actions: read.actions.map((a, i) => ({ title: (titles[i] ?? a.title).trim(), dueInDays: a.dueInDays })).filter((a, i) => keep.actions[i] && a.title),
  } : null;

  if (saved) {
    return (
      <div className="space-y-2" data-debrief-saved="">
        <p className="text-sm text-foreground">Saved. Want to send them a follow-up?</p>
        {draft ? (
          <ReplyComposer draft={draft} onCancel={() => setDraft(null)} onSent={() => { setDraft(null); setSaved(null); }} />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={follow.isPending} onClick={() => follow.mutate({ ...ref, ...saved })}>
              <Mail className="size-3.5" /> {follow.isPending ? "Drafting…" : "Draft a follow-up email"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setSaved(null); setText(""); }}>Done</Button>
          </div>
        )}
      </div>
    );
  }

  if (read && picked) {
    return (
      <div className="space-y-3" data-debrief-review="">
        <p className="text-xs text-muted-foreground">Nothing is kept until you save. Untick anything that's wrong.</p>
        <div>
          <p className="text-xs font-medium text-foreground mb-1">Summary</p>
          <Textarea aria-label="Summary" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} className="text-sm" />
        </div>
        {read.minutes.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">Minutes</p>
            {read.minutes.map((m, i) => (
              <Tick key={i} label={`Keep point ${i + 1}`} checked={!!keep.minutes[i]} onChange={(v) => setKeep((k) => ({ ...k, minutes: k.minutes.map((x, j) => (j === i ? v : x)) }))}>{m}</Tick>
            ))}
          </div>
        )}
        {read.decisions.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">Decisions</p>
            {read.decisions.map((d, i) => (
              <Tick key={i} label={`Keep decision ${i + 1}`} checked={!!keep.decisions[i]} onChange={(v) => setKeep((k) => ({ ...k, decisions: k.decisions.map((x, j) => (j === i ? v : x)) }))}>{d}</Tick>
            ))}
          </div>
        )}
        {read.actions.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">Actions (each ticked one becomes a task for you)</p>
            {read.actions.map((a, i) => (
              <Tick key={i} label={`Make a task of action ${i + 1}`} checked={!!keep.actions[i]} onChange={(v) => setKeep((k) => ({ ...k, actions: k.actions.map((x, j) => (j === i ? v : x)) }))}>
                <Input aria-label={`Action ${i + 1}`} value={titles[i] ?? a.title} onChange={(e) => setTitles((t) => t.map((x, j) => (j === i ? e.target.value : x)))} className="h-7 text-xs" />
                <span className="text-[11px] text-muted-foreground">{[a.owner, a.dueInDays != null ? `due in ${a.dueInDays} ${a.dueInDays === 1 ? "day" : "days"}` : null].filter(Boolean).join(" · ")}</span>
              </Tick>
            ))}
          </div>
        )}
        {read.stageMove && (
          <div className="rounded-xl border bg-card p-3" data-debrief-stage="">
            <Tick label="Move the deal" checked={keep.stage} onChange={(v) => setKeep((k) => ({ ...k, stage: v }))}>
              Move the deal to <span className="font-medium">{read.stageMove.label}</span>
              <span className="block text-[11px] text-muted-foreground">Heard: "{read.stageMove.quote}"</span>
            </Tick>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={save.isPending || !summary.trim()} onClick={() => save.mutate({
            ...ref, transcript: meetingId ? text : null, summary: summary.trim(),
            minutes: picked.minutes, decisions: picked.decisions, actions: picked.actions,
            stageMove: keep.stage && read.stageMove ? { toStage: read.stageMove.toStage } : null,
          })}>
            {save.isPending ? "Saving…" : "Save what's ticked"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRead(null)}>Back</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2" data-debrief="">
      <Textarea data-kept aria-label={meetingId ? "Transcript or notes" : "What happened on the call"} rows={6} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={meetingId ? "Paste the transcript or your notes, or upload a transcript file." : "Say or type what happened: who said what, what was agreed, what happens next."} className="text-sm" />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={extract.isPending || text.trim().length < 20} onClick={() => extract.mutate({ text, ...ref })}>
          <Sparkles className="size-3.5" /> {extract.isPending ? "Reading…" : "Read it"}
        </Button>
        <Button size="sm" variant="outline" onClick={dictate} aria-pressed={listening}>
          {listening ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />} {listening ? "Stop" : "Dictate"}
        </Button>
        <Button size="sm" variant="outline" disabled={file.isPending} onClick={() => fileRef.current?.click()}>
          <FileUp className="size-3.5" /> {file.isPending ? "Reading file…" : "Upload transcript"}
        </Button>
        <input ref={fileRef} type="file" hidden accept=".txt,.vtt,.srt,.docx,.pdf,.md" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
      </div>
    </div>
  );
}
