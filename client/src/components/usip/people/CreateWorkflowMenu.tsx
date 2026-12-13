/**
 * CreateWorkflowMenu — the People toolbar's way to the two places that act on
 * people by rule: auto-enroll rules and the workflow editor.
 *
 * It offered four kinds of workflow, each with its own dialog, and all four
 * opened the same page; "Auto-add to lists" was not a thing a workflow can do.
 * Its twin in the selection bar always said there were none (sweep 2026-12-12).
 */
import { useLocation } from "wouter";
import { ChevronDown, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const OPTIONS = [
  { label: "Auto-enroll people in a sequence", hint: "A rule that enrolls everyone in a segment.", href: "/v2/lists/auto-enroll" },
  { label: "Build a workflow", hint: "Act when a record is created or changes.", href: "/v2/workflows" },
];

export function CreateWorkflowMenu() {
  const [, setLocation] = useLocation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5">
          <Zap className="size-4" /> Create workflow <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {OPTIONS.map((o) => (
          <DropdownMenuItem key={o.href} onClick={() => setLocation(o.href)} className="flex-col items-start gap-0.5">
            <span>{o.label}</span>
            <span className="text-[11px] text-muted-foreground">{o.hint}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
