/**
 * A new member's own first steps, on Home (2027-01-01). An admin was shown
 * what the workspace needs; a colleague who had just accepted an invitation
 * opened on a page of zeros, with nothing saying what was theirs to do.
 *
 * For the first month in a workspace, until all are done or it is put away.
 * Each step is in the person's own settings, whatever their role.
 */
import { useState } from "react";
import { UserRound } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { MY_STEPS, myStepsHiddenKey } from "@/lib/setupState";
import { SetupList } from "@/components/usip/SetupList";

const readHidden = (key: string) => { try { return localStorage.getItem(key) === "1"; } catch { return false; } };

export function MyFirstSteps() {
  const { current } = useWorkspace();
  const key = myStepsHiddenKey(current?.id);
  const [hidden, setHidden] = useState("");
  const away = hidden === key || readHidden(key);
  // Asked again on each visit: the way back from a step is this page.
  const { data } = trpc.setup.mine.useQuery(undefined, { enabled: !!current && !away, staleTime: 0 });
  if (away || !data?.isNew || MY_STEPS.every((s) => data.steps[s.key])) return null;
  return (
    <SetupList
      name="mine" title="Your first steps" icon={UserRound} steps={MY_STEPS}
      isDone={(k) => data.steps[k as keyof typeof data.steps]}
      onHide={() => { try { localStorage.setItem(key, "1"); } catch { /* hidden below all the same */ } setHidden(key); }}
    />
  );
}
