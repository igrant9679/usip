/**
 * The public page an agreement is signed on (MissionForge review section 4,
 * step 6): the text, a typed name and a tick. No account needed. The time,
 * the name, the email given and the address the request came from are kept.
 */
import { useState } from "react";
import { useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageTitle } from "@/lib/usePageTitle";
import { PublicLoadFailed } from "@/components/usip/PublicLoadFailed";
import { isPassingFault } from "@/lib/queryRetry";
import { CheckCircle2, ExternalLink, FileSignature, Printer } from "lucide-react";
import { toast } from "sonner";

export default function AgreementSign() {
  const { token = "" } = useParams<{ token: string }>();
  const utils = trpc.useUtils();
  const view = trpc.agreementSign.view.useQuery({ token });
  const { data, isLoading, error } = view;
  usePageTitle(data?.title ?? "Sign");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [agree, setAgree] = useState(false);
  const sign = trpc.agreementSign.sign.useMutation({
    onSuccess: () => { toast.success("Signed. Thank you."); utils.agreementSign.view.invalidate({ token }); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="min-h-screen bg-muted/30 px-4 py-10">
      <div className="mx-auto max-w-2xl rounded-xl border bg-card p-6 shadow-sm">
        {isLoading ? <Skeleton className="h-64 w-full" /> : !data && isPassingFault(error) ? (
          <PublicLoadFailed what="this agreement" query={view} />
        ) : !data ? (
          // A link cut short in copying is refused before it is looked up, in the checker's own words ("at least 16 characters").
          <p className="text-sm text-muted-foreground">
            {error?.data?.code === "BAD_REQUEST"
              ? "This signing link isn't complete. Part of it may have been lost when it was copied: open it from the message you were sent, or ask the sender for a new one."
              : error?.message ?? "This signing link isn't available."}
          </p>
        ) : (
          <>
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">{data.from}</p>
            <h1 className="mt-1 flex items-center gap-2 text-xl font-semibold text-foreground"><FileSignature className="size-5 shrink-0" /> {data.title}</h1>
            {data.documentUrl && (
              <a href={data.documentUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm text-primary underline">
                Read the document <ExternalLink className="size-3.5" />
              </a>
            )}
            {data.body && <div className="mt-4 max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border print:max-h-none print:overflow-visible bg-background p-4 text-sm text-foreground">{data.body}</div>}
            {data.signed ? (
              <div className="mt-5 space-y-3 text-sm" data-agreement-signed="">
                <p className="flex items-start gap-2 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
                  <span>Signed by {data.signed.name}{data.signed.at ? ` on ${new Date(data.signed.at).toLocaleDateString(undefined, { dateStyle: "long" })}` : ""}.{data.ended ? ` It ended on ${new Date(data.ended).toLocaleDateString(undefined, { dateStyle: "long" })}.` : ""}</span>
                </p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 print:hidden">
                  <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => window.print()}><Printer className="size-4" /> Print or save a copy</Button>
                  <p className="text-xs text-muted-foreground">This link keeps showing your copy.</p>
                </div>
              </div>
            ) : (
              <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); if (agree) sign.mutate({ token, signedName: name.trim(), signedEmail: email.trim(), agree: true }); }}>
                <div className="space-y-1">
                  <Label htmlFor="signedName">Your full name</Label>
                  <Input id="signedName" value={name} onChange={(e) => setName(e.target.value)} placeholder={data.signerName ?? ""} required minLength={2} maxLength={200} autoComplete="name" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="signedEmail">Your email (optional)</Label>
                  <Input id="signedEmail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={data.signerEmail ?? ""} maxLength={320} autoComplete="email" />
                </div>
                <label className="flex items-start gap-2 text-sm text-foreground">
                  <input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
                  I have read this and agree to it. Typing my name is my signature.
                </label>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Button type="submit" disabled={!agree || name.trim().length < 2 || sign.isPending}>{sign.isPending ? "Signing…" : "Sign"}</Button>
                  {(!agree || name.trim().length < 2) && <p className="text-xs text-muted-foreground">Type your full name and tick the box to sign.</p>}
                </div>
                <p className="text-[11px] text-muted-foreground">The time, your name, the email you give and your network address are kept as the record of signing.</p>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
