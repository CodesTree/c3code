import type { WorkshopAgentColor } from "@t3tools/contracts";

export const AGENT_COLORS: readonly WorkshopAgentColor[] = [
  "indigo",
  "emerald",
  "amber",
  "rose",
  "sky",
  "violet",
  "teal",
  "slate",
];

export const AGENT_COLOR_DOT_CLASS: Record<WorkshopAgentColor, string> = {
  indigo: "bg-indigo-500 text-white",
  emerald: "bg-emerald-500 text-white",
  amber: "bg-amber-500 text-white",
  rose: "bg-rose-500 text-white",
  sky: "bg-sky-500 text-white",
  violet: "bg-violet-500 text-white",
  teal: "bg-teal-500 text-white",
  slate: "bg-slate-500 text-white",
};
