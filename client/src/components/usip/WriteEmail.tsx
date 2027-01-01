/**
 * WriteEmail.tsx — an address somebody can write to without leaving Velocity
 * (2027-01-01).
 *
 * On a person's page and in the People list an address was a `mailto:` link:
 * it opened the computer's own mail program, or nothing where there is none,
 * and Velocity never heard of the email. It opens the Mailbox's email box now,
 * addressed to them. Still a real link, so it can be copied, and opened in the
 * mail program with Ctrl or Cmd held down.
 *
 * One box for the whole app, mounted in App: a box inside a list's row would go
 * with the row, and its clicks would open the record behind it.
 */
import { Suspense, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useHasKeptEmail } from "@/lib/keptDrafts";
import { lazyChunk } from "@/lib/lazyChunk";
import { emailKey } from "@shared/mailCompose";

const WriteEmailBox = lazyChunk(() => import("./WriteEmailBox"));

export type WriteToPerson = { email: string; name?: string };

let openBox: ((person: WriteToPerson) => void) | null = null;

export function writeTo(person: WriteToPerson) {
  if (openBox) openBox(person);
  else window.location.href = `mailto:${person.email}`;
}

export function WriteEmailHost() {
  const [person, setPerson] = useState<WriteToPerson | null>(null);
  useEffect(() => {
    openBox = setPerson;
    return () => { openBox = null; };
  }, []);
  return person ? <Suspense fallback={null}><WriteEmailBox key={person.email} person={person} onClose={() => setPerson(null)} /></Suspense> : null;
}

/** The address, or what is written in its place, as a link that opens the box. */
export function EmailAddress({ email, name, className, title, children }: WriteToPerson & { className?: string; title?: string; children?: ReactNode }) {
  const press = (e: MouseEvent) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    writeTo({ email, name });
  };
  return <a href={`mailto:${email}`} title={title ?? `Write to ${name || email}`} className={className} onClick={press}>{children ?? email}</a>;
}

/** "Send email" among a record's actions. It says so when one to them was begun and not sent. */
export function SendEmailButton(person: WriteToPerson) {
  const waits = useHasKeptEmail(emailKey({ mode: "new", person }));
  return (
    <Button variant="outline" size="sm" className="gap-1.5" onClick={() => writeTo(person)}>
      <Mail className="size-3.5" /> {waits ? "Continue email" : "Send email"}
    </Button>
  );
}
