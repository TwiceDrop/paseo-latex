import type { NotificationItem, StreamItem } from "@/types/stream";
import { isTurnBoundary } from "./turn-membership";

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

function matches(
  previous: NotificationItem,
  current: StreamItem | undefined,
): current is NotificationItem {
  return (
    current?.kind === "notification" &&
    current.level === previous.level &&
    current.message.trim() === previous.message.trim() &&
    !isTurnBoundary(previous, current)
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
    function appendMatches(run: NotificationItem[], previous: NotificationItem, hostId: string) {
      while (true) {
        const next = items[index];
        if (!matches(previous, next)) break;
        rowIds.set(next.id, hostId);
        run.push(next);
        previous = next;
        index += 1;
      }
    }

    let updatedPrecedingRow: GroupedNotificationRow | undefined;
    if (precedingRow?.kind === "notification") {
      const last = getNotificationGroup(precedingRow)?.items.at(-1) ?? precedingRow;
      if (matches(last, items[0])) {
        const run: NotificationItem[] = [];
        appendMatches(run, last, precedingRow.id);
        updatedPrecedingRow = group(run, precedingRow);
      }
    }

    while (index < items.length) {
      const item = items[index++]!;
      if (item.kind === "notification") rowIds.set(item.id, item.id);
      if (item.kind === "notification" && matches(item, items[index])) {
        const run = [item];
        appendMatches(run, item, item.id);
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
