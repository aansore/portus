export type HostIconId =
  | "default"
  | "ubuntu"
  | "debian"
  | "archlinux"
  | "raspberrypi"
  | "centos"
  | "fedora"
  | "alpine"
  | "kali"
  | "linux"
  | "macos"
  | "windows"
  | "freebsd"
  | "docker"
  | "kubernetes"
  | "cloud"
  | "database"
  | "router";

export interface HostIconPreset {
  id: HostIconId;
  label: string;
  color: string;
  category: "system" | "linux" | "infra";
}

export const HOST_ICON_PRESETS: readonly HostIconPreset[] = [
  { id: "default", label: "Server", color: "#3b82f6", category: "system" },
  { id: "ubuntu", label: "Ubuntu", color: "#E95420", category: "linux" },
  { id: "debian", label: "Debian", color: "#D70A53", category: "linux" },
  { id: "archlinux", label: "Arch", color: "#1793D1", category: "linux" },
  { id: "raspberrypi", label: "Raspberry Pi", color: "#C51A4A", category: "linux" },
  { id: "centos", label: "CentOS", color: "#932279", category: "linux" },
  { id: "fedora", label: "Fedora", color: "#3C6EB4", category: "linux" },
  { id: "alpine", label: "Alpine", color: "#1D8AC8", category: "linux" },
  { id: "kali", label: "Kali", color: "#367BF0", category: "linux" },
  { id: "linux", label: "Linux", color: "#F59E0B", category: "linux" },
  { id: "macos", label: "macOS", color: "#64748B", category: "system" },
  { id: "windows", label: "Windows", color: "#0078D4", category: "system" },
  { id: "freebsd", label: "FreeBSD", color: "#C5221F", category: "system" },
  { id: "docker", label: "Docker", color: "#2496ED", category: "infra" },
  { id: "kubernetes", label: "K8s", color: "#326CE5", category: "infra" },
  { id: "cloud", label: "Cloud", color: "#0EA5E9", category: "infra" },
  { id: "database", label: "Database", color: "#10B981", category: "infra" },
  { id: "router", label: "Router", color: "#8B5CF6", category: "infra" },
] as const;

const HOST_ICON_MAP: ReadonlyMap<HostIconId, HostIconPreset> = new Map(
  HOST_ICON_PRESETS.map((preset) => [preset.id, preset])
);

export function normalizeHostIcon(raw: unknown): HostIconId {
  if (typeof raw !== "string") return "default";
  const key = raw.trim().toLowerCase() as HostIconId;
  return HOST_ICON_MAP.has(key) ? key : "default";
}

export function getHostIconPreset(raw: unknown): HostIconPreset {
  const id = normalizeHostIcon(raw);
  return HOST_ICON_MAP.get(id) ?? HOST_ICON_PRESETS[0];
}
