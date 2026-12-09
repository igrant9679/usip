/**
 * Read a client's brief, RFP or request email (proposals step 2, P3): upload
 * a PDF, Word or text file, or paste the text. The server pulls out the
 * facts, the requirements word for word and a suggested outline; nothing is
 * applied until the caller does it.
 */
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { invalidateProposalReads } from "@/lib/entityCache";
import { FileUp } from "lucide-react";
import { toast } from "sonner";

export type BriefResult = {
  facts: { title: string | null; clientName: string | null; summary: string | null; deadline: string | null; budget: number | null };
  requirements: string[];
  sections: Array<{ key: string; label: string; instruction: string; targetWords: number }> | null;
  briefText: string;
  truncated: boolean;
};

const ACCEPT = ".pdf,.docx,.txt,.md,.eml,.html,.htm,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain";

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function BriefReader({ proposalId, onResult }: { proposalId?: number; onResult: (r: BriefResult) => void }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const utils = trpc.useUtils();
  const read = trpc.proposals.readBrief.useMutation({
    onSuccess: (r) => {
      // With a proposal, the brief's text is now saved on it.
      if (proposalId) void invalidateProposalReads(utils);
      onResult(r as BriefResult);
      toast.success(`Read the brief: ${r.requirements.length} ${r.requirements.length === 1 ? "requirement" : "requirements"}${r.truncated ? " (the first 120,000 characters)" : ""}`);
      setText(""); setFile(null);
    },
    onError: (e) => toast.error(e.message),
  });
  async function go() {
    if (file) {
      if (file.size > 15 * 1024 * 1024) { toast.error("That file is over 15 MB. Paste the text instead."); return; }
      read.mutate({ proposalId, fileName: file.name, mimeType: file.type, base64: await toBase64(file) });
    } else if (text.trim()) {
      read.mutate({ proposalId, text });
    }
  }
  return (
    <div className="space-y-2" data-brief-reader="">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept={ACCEPT} className="hidden" aria-label="Brief file"
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setText(""); }} />
        <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()} disabled={read.isPending}>
          <FileUp className="size-3.5" /> {file ? "Choose another file" : "Upload a PDF or Word file"}
        </Button>
        {file && <span className="text-xs text-muted-foreground truncate max-w-[16rem]">{file.name}</span>}
      </div>
      {!file && (
        <Textarea aria-label="Paste the brief" rows={4} value={text} maxLength={240000} onChange={(e) => setText(e.target.value)}
          placeholder="…or paste the brief, RFP or the client's email here" className="text-sm" />
      )}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" onClick={go} disabled={read.isPending || (!file && text.trim().length < 40)}>
          {read.isPending ? "Reading… (up to a minute)" : "Read the brief"}
        </Button>
        <span className="text-xs text-muted-foreground">Facts it can't find stay blank. Requirements are copied word for word.</span>
      </div>
    </div>
  );
}
