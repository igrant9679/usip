/**
 * A deal stage's display name: the label an admin gave it in Settings,
 * Pipelines, falling back to the key made readable. Home, Pipeline alerts and
 * Analytics showed the raw key (rough-edges review, 2026-12-09).
 */
import { trpc } from "@/lib/trpc";

export function readableStageKey(key: string | null | undefined): string {
  const s = String(key ?? "").replace(/_/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

export function stageLabelFrom(labels: Record<string, string> | undefined, key: string | null | undefined): string {
  if (!key) return "";
  return labels?.[key] ?? readableStageKey(key);
}

export function useStageLabel(): (key: string | null | undefined) => string {
  const { data } = trpc.crmPipelines.stageLabels.useQuery(undefined, { staleTime: 5 * 60_000 });
  return (key) => stageLabelFrom(data, key);
}
