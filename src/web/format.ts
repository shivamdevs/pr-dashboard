// Times, numbers and tones: no DOM, so the server (MCP tools) shares them with the page.

export type Tone = "good" | "warning" | "serious" | "critical" | "neutral" | "merged";

export function ago(iso: string | null): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
// "5d", "3w": how long something has waited, without "ago".
export function age(iso: string | null): string {
  if (!iso) return "";
  const d = (Date.now() - new Date(iso).getTime()) / 86400_000;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))}h`;
  if (d < 14) return `${Math.round(d)}d`;
  if (d < 60) return `${Math.round(d / 7)}w`;
  return `${Math.round(d / 30)}mo`;
}
export const days = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 86400_000 : 0);
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");
export const n = (v: number) => v.toLocaleString();
export const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
