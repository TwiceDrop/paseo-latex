import type { NotificationItem, StreamItem } from "@/types/stream";

export interface NotificationGroup {
  count: number;
  items: readonly NotificationItem[];
}

export type NotificationRowIds = Pick<ReadonlyMap<string, string>, "get">;

interface GroupedNotificationRow extends NotificationItem {
  notificationGroup: NotificationGroup;
}

export function getNotificationGroup(
  item: StreamItem & { notificationGroup?: NotificationGroup },
): NotificationGroup | undefined {
  return item.kind === "notification" ? item.notificationGroup : undefined;
}

export function isChatWarning(item: StreamItem): boolean {
  return item.kind === "notification" && item.level === "warning";
}

/** Expanded cards and Find in Chat count the same consecutive repetitions once. */
export function notificationMessageRuns(items: readonly NotificationItem[]) {
  const runs: { item: NotificationItem; count: number }[] = [];
  for (const item of items) {
    const previous = runs.at(-1);
    if (previous && previous.item.message.trim() === item.message.trim()) {
      previous.count += 1;
    } else {
      runs.push({ item, count: 1 });
    }
  }
  return runs;
}

function matches(
  host: NotificationItem,
  current: StreamItem | undefined,
): current is NotificationItem {
  return (
    current?.kind === "notification" &&
    current.level === host.level &&
    (host.level === "warning" || current.message.trim() === host.message.trim())
  );
}

/** Keep the first notification's identity and cache only the display copies. */
export function createNotificationProjection() {
  const previousRows = new WeakMap<
    NotificationItem,
    { row: GroupedNotificationRow; prefix: NotificationItem | undefined }
  >();

  return (items: StreamItem[], precedingRow?: StreamItem) => {
    const rows: StreamItem[] = [];
    const groupsByHostId = new Map<string, NotificationGroup>();
    const rowIds = new Map<string, string>();

    function group(
      notifications: NotificationItem[],
      prefix?: NotificationItem,
    ): GroupedNotificationRow {
      const prefixItems = prefix ? getNotificationGroup(prefix)?.items : undefined;
      const prefixCount = prefixItems?.length ?? (prefix ? 1 : 0);
      const host = prefixItems?.[0] ?? prefix ?? notifications[0]!;
      const previous = previousRows.get(host);
      const previousItems = previous?.row.notificationGroup.items;
      const count = prefixCount + notifications.length;
      const row =
        previous &&
        previous.prefix === prefix &&
        previousItems?.length === count &&
        notifications.every((item, index) => item === previousItems[prefixCount + index])
          ? previous.row
          : {
              ...host,
              notificationGroup: {
                count,
                items: prefix ? [...(prefixItems ?? [prefix]), ...notifications] : notifications,
              },
            };
      previousRows.set(host, { row, prefix });
      groupsByHostId.set(host.id, row.notificationGroup);
      return row;
    }

    let index = 0;
    function appendMatches(run: NotificationItem[], host: NotificationItem) {
      while (true) {
        const next = items[index];
        if (!matches(host, next)) break;
        rowIds.set(next.id, host.id);
        run.push(next);
        index += 1;
      }
    }

    let updatedPrecedingRow: GroupedNotificationRow | undefined;
    if (precedingRow?.kind === "notification" && matches(precedingRow, items[0])) {
      const run: NotificationItem[] = [];
      appendMatches(run, precedingRow);
      updatedPrecedingRow = group(run, precedingRow);
    }

    while (index < items.length) {
      const item = items[index++]!;
      if (item.kind === "notification") rowIds.set(item.id, item.id);
      if (item.kind === "notification" && matches(item, items[index])) {
        const run = [item];
        appendMatches(run, item);
        rows.push(group(run));
      } else {
        rows.push(item);
      }
    }

    return {
      rows: rows.length === items.length ? items : rows,
      groupsByHostId,
      rowIds,
      updatedPrecedingRow,
    };
  };
}
