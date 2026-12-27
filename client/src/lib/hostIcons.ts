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

export type HostIconCategory = "system" | "linux" | "infra";

export const HOST_ICON_CATEGORIES: readonly HostIconCategory[] = [
  "system",
  "linux",
  "infra",
] as const;

export interface HostIconPreset {
  id: HostIconId;
  label: string;
  color: string;
  category: HostIconCategory;
  keywords: readonly string[];
}

export const HOST_ICON_PRESETS: readonly HostIconPreset[] = [
  {
    id: "default",
    label: "Server",
    color: "#3b82f6",
    category: "system",
    keywords: ["default", "host", "vps", "machine", "generic"],
  },
  {
    id: "ubuntu",
    label: "Ubuntu",
    color: "#E95420",
    category: "linux",
    keywords: ["canonical", "apt", "deb", "lts"],
  },
  {
    id: "debian",
    label: "Debian",
    color: "#D70A53",
    category: "linux",
    keywords: ["deb", "apt", "stable"],
  },
  {
    id: "archlinux",
    label: "Arch",
    color: "#1793D1",
    category: "linux",
    keywords: ["arch", "pacman", "aur", "rolling"],
  },
  {
    id: "raspberrypi",
    label: "Raspberry Pi",
    color: "#C51A4A",
    category: "linux",
    keywords: ["rpi", "pi", "arm", "sbc", "raspbian", "iot"],
  },
  {
    id: "centos",
    label: "CentOS",
    color: "#932279",
    category: "linux",
    keywords: ["rhel", "rocky", "alma", "rpm", "yum", "dnf"],
  },
  {
    id: "fedora",
    label: "Fedora",
    color: "#3C6EB4",
    category: "linux",
    keywords: ["rpm", "dnf", "redhat"],
  },
  {
    id: "alpine",
    label: "Alpine",
    color: "#1D8AC8",
    category: "linux",
    keywords: ["musl", "apk", "lightweight", "container"],
  },
  {
    id: "kali",
    label: "Kali",
    color: "#367BF0",
    category: "linux",
    keywords: ["security", "pentest", "sec"],
  },
  {
    id: "linux",
    label: "Linux",
    color: "#F59E0B",
    category: "linux",
    keywords: ["tux", "gnu", "unix", "shell"],
  },
  {
    id: "macos",
    label: "macOS",
    color: "#64748B",
    category: "system",
    keywords: ["apple", "mac", "darwin", "osx"],
  },
  {
    id: "windows",
    label: "Windows",
    color: "#0078D4",
    category: "system",
    keywords: ["win", "microsoft", "powershell", "server"],
  },
  {
    id: "freebsd",
    label: "FreeBSD",
    color: "#C5221F",
    category: "system",
    keywords: ["bsd", "unix", "pfsense", "truenas"],
  },
  {
    id: "docker",
    label: "Docker",
    color: "#2496ED",
    category: "infra",
    keywords: ["container", "compose", "podman"],
  },
  {
    id: "kubernetes",
    label: "K8s",
    color: "#326CE5",
    category: "infra",
    keywords: ["kubernetes", "k8s", "cluster", "kube", "node"],
  },
  {
    id: "cloud",
    label: "Cloud",
    color: "#0EA5E9",
    category: "infra",
    keywords: ["aws", "gcp", "azure", "vps", "edge"],
  },
  {
    id: "database",
    label: "Database",
    color: "#10B981",
    category: "infra",
    keywords: ["db", "sql", "postgres", "mysql", "redis", "mongo"],
  },
  {
    id: "router",
    label: "Router",
    color: "#8B5CF6",
    category: "infra",
    keywords: ["network", "switch", "gateway", "openwrt", "mikrotik"],
  },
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

export function filterHostIconPresets(query: string): HostIconPreset[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...HOST_ICON_PRESETS];
  return HOST_ICON_PRESETS.filter((preset) => {
    if (preset.id.toLowerCase().includes(q)) return true;
    if (preset.label.toLowerCase().includes(q)) return true;
    if (preset.category.toLowerCase().includes(q)) return true;
    return preset.keywords.some((kw) => kw.toLowerCase().includes(q));
  });
}
