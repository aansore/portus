import type { Host, HostGroup } from "../types";

export interface SftpHostGroupBucket {
  groupId: string | null;
  groupName: string | null;
  hosts: Host[];
}

export function filterSftpHosts(
  hosts: Host[],
  groups: HostGroup[],
  query: string
): Host[] {
  const groupNameMap = new Map<string, string>();
  for (const g of groups) {
    groupNameMap.set(g.id, g.name);
  }
  const q = query.trim().toLowerCase();
  const matched = q
    ? hosts.filter((h) => {
        const gName = h.groupId ? groupNameMap.get(h.groupId) ?? "" : "";
        const tags = Array.isArray(h.tags) ? h.tags.join(" ") : "";
        const hay = `${h.name} ${h.hostname} ${h.username} ${h.port} ${h.protocol} ${tags} ${gName}`.toLowerCase();
        return hay.includes(q);
      })
    : hosts.slice();

  return matched.sort((a, b) => {
    const aPin = a.pinned ? 1 : 0;
    const bPin = b.pinned ? 1 : 0;
    return bPin - aPin;
  });
}

export function groupSftpHosts(
  hosts: Host[],
  groups: HostGroup[]
): SftpHostGroupBucket[] {
  const bucketsByGroupId = new Map<string, Host[]>();
  const ungrouped: Host[] = [];

  const validGroupIds = new Set(groups.map((g) => g.id));
  for (const h of hosts) {
    if (h.groupId && validGroupIds.has(h.groupId)) {
      const list = bucketsByGroupId.get(h.groupId);
      if (list) {
        list.push(h);
      } else {
        bucketsByGroupId.set(h.groupId, [h]);
      }
    } else {
      ungrouped.push(h);
    }
  }

  const result: SftpHostGroupBucket[] = [];
  for (const g of groups) {
    const list = bucketsByGroupId.get(g.id);
    if (list && list.length > 0) {
      result.push({
        groupId: g.id,
        groupName: g.name,
        hosts: list,
      });
    }
  }
  if (ungrouped.length > 0) {
    result.push({
      groupId: null,
      groupName: null,
      hosts: ungrouped,
    });
  }
  return result;
}

export function resolveSftpHostSelection(params: {
  nextHostId: string;
  currentConnectedHostId: string | null;
  hasActiveSession: boolean;
}): "noop" | "connect" | "clear" {
  const next = params.nextHostId.trim();
  if (!next) return "clear";
  if (params.hasActiveSession && params.currentConnectedHostId === next) {
    return "noop";
  }
  return "connect";
}
