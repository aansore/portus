export const HOST_GROUPS_DESKTOP_KEY = "portus_host_groups_collapsed_desktop";
export const HOST_GROUPS_MOBILE_KEY = "portus_host_groups_collapsed_mobile";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface HostGroupLike {
  id: string;
  name: string;
  parentId?: string | null;
  color?: string | null;
}

export interface HostLike {
  groupId?: string | null;
}

export interface ActiveGroupSummary {
  kind: "all" | "ungrouped" | "group";
  name?: string;
  color: string;
  count: number;
}

export function readHostGroupsCollapsed(
  storage: StorageLike | null | undefined,
  isDesktop: boolean
): boolean {
  const defaultCollapsed = !isDesktop;
  if (!storage) return defaultCollapsed;
  const key = isDesktop ? HOST_GROUPS_DESKTOP_KEY : HOST_GROUPS_MOBILE_KEY;
  try {
    const raw = storage.getItem(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // Ignore storage read errors in restricted environments
  }
  return defaultCollapsed;
}

export function writeHostGroupsCollapsed(
  storage: StorageLike | null | undefined,
  isDesktop: boolean,
  collapsed: boolean
): void {
  if (!storage) return;
  const key = isDesktop ? HOST_GROUPS_DESKTOP_KEY : HOST_GROUPS_MOBILE_KEY;
  try {
    storage.setItem(key, collapsed ? "1" : "0");
  } catch {
    // Ignore storage write errors in restricted environments
  }
}

export function collectDescendantGroupIds(
  groups: HostGroupLike[],
  rootId: string
): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of groups) {
      if (g.parentId && result.has(g.parentId) && !result.has(g.id)) {
        result.add(g.id);
        changed = true;
      }
    }
  }
  return result;
}

export function getActiveGroupSummary(
  selectedGroupFilter: string,
  groups: HostGroupLike[],
  hosts: HostLike[]
): ActiveGroupSummary {
  if (selectedGroupFilter === "ALL") {
    return {
      kind: "all",
      color: "#38bdf8",
      count: hosts.length,
    };
  }
  if (selectedGroupFilter === "UNGROUPED") {
    return {
      kind: "ungrouped",
      color: "#94a3b8",
      count: hosts.filter((h) => !h.groupId).length,
    };
  }
  const group = groups.find((g) => g.id === selectedGroupFilter);
  if (!group) {
    return {
      kind: "all",
      color: "#38bdf8",
      count: hosts.length,
    };
  }
  const descendantIds = collectDescendantGroupIds(groups, group.id);
  const count = hosts.filter(
    (h) => h.groupId && descendantIds.has(h.groupId)
  ).length;
  return {
    kind: "group",
    name: group.name,
    color: group.color || "#38bdf8",
    count,
  };
}
