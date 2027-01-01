import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A settings form's Save: on only while there is something to save, so an "on" Save means it isn't saved yet. */
export function SaveButton({ dirty, pending = false, disabled = false, onClick, label = "Save" }: {
  dirty: boolean;
  pending?: boolean;
  /** What is in the form can't be saved as it is. */
  disabled?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button size="sm" disabled={disabled || pending || !dirty} title={dirty ? undefined : "Nothing has changed since the last save"} onClick={onClick}>
      {pending ? <Loader2 className="size-3.5 animate-spin mr-1" /> : null}{label}
    </Button>
  );
}
