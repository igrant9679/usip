/**
 * Tour Builder — admin page for creating and editing guided tours
 *
 * Two authoring modes:
 *  1. Record Mode — click through the app while the recorder captures element selectors
 *  2. Manual Mode — add steps manually with selector/data-tour-id, title, body, treatment
 *
 * Also shows the tour list with publish/unpublish/delete controls.
 */

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, PageHeader, Shell } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import {
  ArrowDown,
  ArrowUp,
  Edit,
  GraduationCap,
  Loader2,
  Plus,
  Radio,
  Save,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { askBeforeLeaving, useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { typedIn } from "@/hooks/useFormFrom";
import { confirmAction } from "@/components/usip/Common";
import {
  clearSteps as clearRecorderSteps,
  getSteps as getRecorderSteps,
  isRecording as recorderIsRecording,
  onRecorderUpdate,
  startRecording,
  stopRecording,
  type RecordedStep,
} from "@/lib/tourRecorder";
import { pressable } from "@/lib/pressable";
import { defaultStep, stepDraftsFrom, tourFormFrom, tourSavePayload, type StepDraft } from "@/lib/tourDraft";

/* ─── Record Mode ────────────────────────────────────────────────────────── */

function RecorderPanel({ onUse }: { onUse: (steps: RecordedStep[]) => void }) {
  const [recording, setRecording] = useState(recorderIsRecording());
  const [steps, setSteps] = useState<RecordedStep[]>(getRecorderSteps());

  useEffect(() => {
    return onRecorderUpdate(() => {
      setRecording(recorderIsRecording());
      setSteps(getRecorderSteps());
    });
  }, []);

  const json = JSON.stringify(steps, null, 2);

  return (
    <div
      data-tour-recorder-ui
      className="mt-8 rounded-xl border border-violet-100 dark:border-violet-900 bg-violet-50 dark:bg-violet-950/30 p-4"
    >
      <div className="flex items-start gap-3">
        <Radio className={`h-5 w-5 flex-shrink-0 mt-0.5 ${recording ? "text-red-500 animate-pulse" : "text-violet-600 dark:text-violet-300"}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-sm font-semibold text-violet-800 dark:text-violet-200">
              Record Mode {recording && <span className="text-red-600 dark:text-red-400">· recording ({steps.length})</span>}
            </p>
            <div className="flex items-center gap-2">
              {!recording ? (
                <Button size="sm" onClick={() => startRecording()} className="gap-1.5">
                  <Radio className="h-3.5 w-3.5" /> Start recording
                </Button>
              ) : (
                <Button size="sm" variant="destructive" onClick={() => stopRecording()} className="gap-1.5">
                  <Square className="h-3.5 w-3.5" /> Stop
                </Button>
              )}
              {steps.length > 0 && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={recording}
                    title={recording ? "Stop recording first" : undefined}
                    onClick={() => onUse(steps)}
                  >
                    <Plus className="h-3.5 w-3.5" /> Make a tour from these
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => clearRecorderSteps()}>
                    Clear
                  </Button>
                </>
              )}
            </div>
          </div>
          <p className="text-xs text-violet-600 dark:text-violet-300 mt-1 leading-relaxed">
            Click <strong>Start recording</strong>, then click through the app — each click captures the
            element&rsquo;s <code className="bg-violet-100 dark:bg-violet-900 px-1 rounded font-mono">data-tour-id</code>{" "}
            (or a CSS selector) and the route. Recording continues across pages; come back here and{" "}
            <strong>Stop</strong>, then <strong>Make a tour from these</strong> to open a new tour with the steps in it.
            Avoid clicking destructive buttons while recording — clicks fire normally.
          </p>
          {steps.length > 0 && (
            <Textarea aria-label="Recorded steps (JSON)"
              readOnly
              value={json}
              className="mt-3 font-mono text-[11px] h-40 bg-card"
              onFocus={(e) => e.currentTarget.select()}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ─── Step Editor ────────────────────────────────────────────────────────── */

function StepCard({
  step,
  index,
  total,
  onChange,
  onDelete,
  onMoveUp,
  onMoveDown,
}: {
  step: StepDraft;
  index: number;
  total: number;
  onChange: (s: StepDraft) => void;
  onDelete: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}) {
  const [expanded, setExpanded] = useState(index === 0);

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      {/* Step header */}
      <div
        className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-muted"
        {...pressable(() => setExpanded(!expanded))}
      >
        <div className="w-6 h-6 rounded-full bg-violet-100 text-violet-700 text-xs font-bold flex items-center justify-center flex-shrink-0">
          {index + 1}
        </div>
        <p className="flex-1 text-sm font-medium text-foreground line-clamp-1">
          {step.title || <span className="text-muted-foreground italic">Untitled step</span>}
        </p>
        <div className="flex gap-1">
          <button aria-label="Move step up"
            onClick={(e) => { e.stopPropagation(); onMoveUp(); }}
            disabled={index === 0}
            className="p-1 text-muted-foreground hover:text-muted-foreground disabled:opacity-30"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button aria-label="Move step down"
            onClick={(e) => { e.stopPropagation(); onMoveDown(); }}
            disabled={index === total - 1}
            className="p-1 text-muted-foreground hover:text-muted-foreground disabled:opacity-30"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button aria-label="Delete step"
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            className="p-1 text-muted-foreground hover:text-red-600 dark:hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Step fields */}
      {expanded && (
        <div className="px-4 pb-4 flex flex-col gap-3 border-t border-border pt-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">data-tour-id (preferred)</Label>
              <Input aria-label="data-tour-id (preferred)"
                value={step.targetDataTourId}
                onChange={(e) => onChange({ ...step, targetDataTourId: e.target.value })}
                placeholder="e.g. new-contact-button"
                className="text-xs h-8"
              />
            </div>
            <div>
              <Label className="text-xs">CSS Selector (fallback)</Label>
              <Input aria-label="CSS Selector (fallback)"
                value={step.targetSelector}
                onChange={(e) => onChange({ ...step, targetSelector: e.target.value })}
                placeholder="e.g. #new-contact-btn"
                className="text-xs h-8"
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">Step Title</Label>
            <Input aria-label="Step Title"
              value={step.title}
              onChange={(e) => onChange({ ...step, title: e.target.value })}
              placeholder="What to tell the user at this step"
              className="text-xs h-8"
            />
          </div>
          <div>
            <Label className="text-xs">Body (Markdown)</Label>
            <Textarea aria-label="Body (Markdown)"
              value={step.bodyMarkdown}
              onChange={(e) => onChange({ ...step, bodyMarkdown: e.target.value })}
              rows={3}
              placeholder="Detailed explanation (supports Markdown)"
              className="text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Visual Treatment</Label>
              <Select
                value={step.visualTreatment}
                onValueChange={(v) => onChange({ ...step, visualTreatment: v })}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="spotlight">Spotlight</SelectItem>
                  <SelectItem value="pulse">Pulse ring</SelectItem>
                  <SelectItem value="arrow">Arrow pointer</SelectItem>
                  <SelectItem value="coach">Coach mark</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Advance Condition</Label>
              <Select
                value={step.advanceCondition}
                onValueChange={(v) => onChange({ ...step, advanceCondition: v })}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="next_button">Next button click</SelectItem>
                  <SelectItem value="element_clicked">Target element clicked</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex gap-4">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={step.skipAllowed}
                onChange={(e) => onChange({ ...step, skipAllowed: e.target.checked })}
                className="rounded"
              />
              Allow skip
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={step.backAllowed}
                onChange={(e) => onChange({ ...step, backAllowed: e.target.checked })}
                className="rounded"
              />
              Allow back
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Tour Form ──────────────────────────────────────────────────────────── */

function TourForm({
  initial,
  onSave,
  onCancel,
}: {
  initial?: any;
  onSave: (data: any) => void;
  onCancel: () => void;
}) {
  // Saved steps keep their id and the page key is `pageKey` (G20; see @/lib/tourDraft).
  const [form, setForm] = useState(() => tourFormFrom(initial));

  const [steps, setSteps] = useState<StepDraft[]>(() => stepDraftsFrom(initial));
  const [opened] = useState({ form, steps });
  useUnsavedChangesGuard(typedIn({ form, steps }, opened).length > 0, "This tour isn't saved yet. Leave without saving it?");

  function addStep() {
    setSteps((prev) => [...prev, defaultStep(prev.length)]);
  }

  function updateStep(i: number, s: StepDraft) {
    setSteps((prev) => prev.map((x, idx) => (idx === i ? s : x)));
  }

  function deleteStep(i: number) {
    setSteps((prev) => prev.filter((_, idx) => idx !== i).map((s, idx) => ({ ...s, sortOrder: idx })));
  }

  function moveUp(i: number) {
    if (i === 0) return;
    setSteps((prev) => {
      const arr = [...prev];
      [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
      return arr.map((s, idx) => ({ ...s, sortOrder: idx }));
    });
  }

  function moveDown(i: number) {
    if (i === steps.length - 1) return;
    setSteps((prev) => {
      const arr = [...prev];
      [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
      return arr.map((s, idx) => ({ ...s, sortOrder: idx }));
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Tour metadata */}
      <div className="rounded-xl border border-border bg-card p-4 flex flex-col gap-4">
        <h3 className="text-sm font-semibold text-foreground">Tour Details</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Tour Name</Label>
            <Input aria-label="Tour Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Getting Started with Sequences" />
          </div>
          <div>
            <Label>Type</Label>
            <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="onboarding">Onboarding</SelectItem>
                <SelectItem value="feature">Feature</SelectItem>
                <SelectItem value="whats_new">What's New</SelectItem>
                <SelectItem value="custom">Custom</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <Label>Description</Label>
          <Input aria-label="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Brief description shown in the tour list" />
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <Label>Trigger Page Key</Label>
            <Input aria-label="Trigger Page Key" value={form.pageKey} onChange={(e) => setForm({ ...form, pageKey: e.target.value })} placeholder="e.g. sequences" />
          </div>
          <div>
            <Label>Est. Minutes</Label>
            <Input aria-label="Est. Minutes" type="number" value={form.estimatedMinutes} onChange={(e) => setForm({ ...form, estimatedMinutes: e.target.value })} placeholder="5" />
          </div>
          <div>
            <Label>Status</Label>
            {/* Draft or published only: the tours table has no archived state, so
                "Archived" was offered and always refused (G20). Unpublish = Draft. */}
            <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v === "published" ? "published" : "draft" })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="published">Published</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {/* The Achievement Badge and "Show proactive nudge" inputs were removed:
            no column holds either, so the server dropped both on every save and
            the badge always came from the tour type (G20, 2026-11-06). */}
      </div>

      {/* Steps */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">Steps ({steps.length})</h3>
          <Button size="sm" variant="outline" onClick={addStep} className="h-7 text-xs">
            <Plus className="h-3 w-3 mr-1" /> Add Step
          </Button>
        </div>
        {steps.map((step, i) => (
          <StepCard
            key={i}
            step={step}
            index={i}
            total={steps.length}
            onChange={(s) => updateStep(i, s)}
            onDelete={() => deleteStep(i)}
            onMoveUp={() => moveUp(i)}
            onMoveDown={() => moveDown(i)}
          />
        ))}
      </div>

      {/* Actions */}
      <div className="flex gap-2 justify-end">
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button
          className="bg-violet-600 hover:bg-violet-700 text-white"
          onClick={() => onSave(tourSavePayload(form, steps))}
        >
          <Save className="h-4 w-4 mr-1" />
          Save Tour
        </Button>
      </div>
    </div>
  );
}

/* ─── Tour Builder Page ──────────────────────────────────────────────────── */

export default function TourBuilderPage() {
  const [editing, setEditing] = useState<any | null>(null);
  const [isNew, setIsNew] = useState(false);
  /** A new tour's steps when it starts from a recording, not from blank. */
  const [recorded, setRecorded] = useState<RecordedStep[] | null>(null);

  const { data: tours, refetch } = trpc.tours.list.useQuery({ type: "all", status: "all" });
  // The list rows carry no steps; editing opens the whole tour (G20: an edit
  // started from the list row showed no steps, and saving kept none).
  const fullTour = trpc.tours.get.useQuery({ id: editing?.id ?? 0 }, { enabled: !!editing });

  const createMut = trpc.tours.create.useMutation({
    onSuccess: () => { toast.success("Tour created"); refetch(); setIsNew(false); },
    onError: (e) => toast.error(e.message),
  });
  const utils = trpc.useUtils();
  const updateMut = trpc.tours.update.useMutation({
    onSuccess: () => { toast.success("Tour updated"); refetch(); utils.tours.get.invalidate(); setEditing(null); },
    onError: (e) => toast.error(e.message),
  });
  const deleteMut = trpc.tours.delete.useMutation({
    onSuccess: () => { toast.success("Tour deleted"); refetch(); },
    onError: (e) => toast.error(e.message),
  });

  if (editing && !fullTour.data) {
    return (
      <Shell title="Tour Builder">
        <div className="flex items-center justify-center py-24 text-sm text-muted-foreground">
          {fullTour.error ? `Couldn’t load the tour: ${fullTour.error.message}` : "Loading tour…"}
        </div>
      </Shell>
    );
  }

  if (isNew || editing) {
    return (
      <Shell title="Tour Builder">
        <PageHeader
          title="Tour Builder"
          description="Create and manage guided tours for your team."
          pageKey="tour-builder"
        />
        <div className="px-6 pb-8">
          <button
            onClick={() => askBeforeLeaving(() => { setEditing(null); setIsNew(false); })}
            className="text-xs text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 mb-4 flex items-center gap-1"
          >
            ← Back to tours
          </button>
          <h2 className="text-base font-semibold text-foreground mb-4">
            {isNew ? "New Tour" : `Edit: ${editing.name}`}
          </h2>
          <TourForm
            key={editing?.id ?? "new"}
            initial={editing ? fullTour.data : recorded ? { steps: recorded } : null}
            onSave={(data) => {
              if (isNew) {
                createMut.mutate(data);
              } else {
                updateMut.mutate({ id: editing.id, ...data });
              }
            }}
            onCancel={() => { setEditing(null); setIsNew(false); }}
          />
        </div>
      </Shell>
    );
  }

  const typeLabel: Record<string, string> = {
    onboarding: "🎓 Onboarding",
    feature: "⭐ Feature",
    whats_new: "🆕 What's New",
    custom: "🏆 Custom",
  };

  return (
    <Shell title="Tour Builder">
      <PageHeader
        title="Tour Builder"
        description="Create and manage guided tours. Tours appear in the Help Center and as proactive nudges when users first visit a page."
        pageKey="tour-builder"
      >
        {/* PageHeader takes its actions as children; an `actions` prop was dropped, so there was no New button (X3.4). */}
        <Button
          className="bg-violet-600 hover:bg-violet-700 text-white"
          onClick={() => { setRecorded(null); setIsNew(true); setEditing(null); }}
        >
          <Plus className="h-4 w-4 mr-1" /> New Tour
        </Button>
      </PageHeader>

      <div className="px-6 pb-8">
        {(!tours || tours.length === 0) && (
          <EmptyState
            icon={GraduationCap}
            title="No tours yet"
            description="Click New Tour to create your first guided tour"
          />
        )}

        <div className="flex flex-col gap-3">
          {tours?.map((tour) => (
            <div
              key={tour.id}
              className="flex items-center gap-4 rounded-xl border border-border bg-card px-4 py-3"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-semibold text-foreground">{tour.name}</p>
                  <span className="text-xs text-violet-700 dark:text-violet-400">{typeLabel[tour.type] ?? tour.type}</span>
                  <span className={`text-xs px-1.5 py-0.5 rounded-full ${
                    tour.status === "published" ? "bg-green-100 text-green-700" :
                    tour.status === "draft" ? "bg-amber-100 text-amber-700" :
                    "bg-muted text-muted-foreground"
                  }`}>
                    {tour.status}
                  </span>
                </div>
                {tour.description && (
                  <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{tour.description}</p>
                )}
                <div className="flex items-center gap-3 mt-1">
                  <span className="text-xs text-muted-foreground">{tour.stepCount} step{tour.stepCount === 1 ? "" : "s"}</span>
                  {tour.estimatedMinutes && (
                    <span className="text-xs text-muted-foreground">~{tour.estimatedMinutes} min</span>
                  )}
                  {tour.pageKey && (
                    <span className="text-xs text-muted-foreground">Triggers on: {tour.pageKey}</span>
                  )}
                </div>
              </div>
              <div className="flex gap-1">
                <Button aria-label="Edit tour"
                  size="sm"
                  variant="ghost"
                  className="h-8 w-8 p-0 text-muted-foreground hover:text-violet-600 dark:hover:text-violet-400"
                  onClick={() => { setEditing(tour); setIsNew(false); }}
                >
                  <Edit className="h-3.5 w-3.5" />
                </Button>
                <Button aria-label="Delete tour"
                  size="sm"
                  variant="ghost"
                  className="h-8 w-8 p-0 text-muted-foreground hover:text-red-600 dark:hover:text-red-400"
                  onClick={() => {
                    confirmAction({ title: `Delete tour "${tour.name}"?`, description: "This product tour will be permanently deleted. This cannot be undone.", confirmLabel: "Delete" }, () => { deleteMut.mutate({ id: tour.id }); });
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>

        {/* Record mode — capture steps by clicking through the app */}
        <RecorderPanel onUse={(s) => { setRecorded(s); setEditing(null); setIsNew(true); }} />
      </div>
    </Shell>
  );
}
