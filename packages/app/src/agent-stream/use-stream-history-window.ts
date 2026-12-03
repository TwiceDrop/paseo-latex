import { useCallback, useEffect, useMemo, useState } from "react";
import { getStreamItemMessageId, type StreamItem } from "@/types/stream";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { ReadingRowReplacements } from "./reading-anchor";
import {
  findInitialMountedWindowStart,
  findMountedWindowStart,
  getMountedRecentStreamItems,
} from "./history-window";

// Callers reveal a message, not a row: an assistant message is several block rows and
// the window has to open at the first of them.
function findMessageRowIndex(items: StreamItem[], messageId: string): number {
  return items.findIndex((item) => getStreamItemMessageId(item) === messageId);
}

function findEarlierHistoryWindowStart(input: {
  items: StreamItem[];
  start: number;
  itemId: string | undefined;
}): number {
  const targetIndex = input.itemId ? findMessageRowIndex(input.items, input.itemId) : -1;
  const targetStart = targetIndex >= 0 && targetIndex < input.start ? targetIndex : input.start;
  if (!input.itemId) {
    return findMountedWindowStart({
      items: input.items.slice(0, targetStart),
      minMountedCount: getMountedRecentStreamItems(),
    });
  }
  return findMountedWindowStart({
    items: input.items.slice(0, targetStart + 1),
    minMountedCount: 1,
  });
}

interface HistoryWindowBoundary {
  boundaryItemId: string | null;
  initialized: boolean;
}

function reconcileHistoryWindow(input: {
  current: HistoryWindowBoundary;
  boundaryIndex: number;
  initialBoundaryItemId: string | null;
  hasItems: boolean;
}): HistoryWindowBoundary {
  const { current, boundaryIndex, initialBoundaryItemId, hasItems } = input;
  if (!current.initialized && hasItems) {
    return { ...current, boundaryItemId: initialBoundaryItemId, initialized: true };
  }
  if (current.boundaryItemId !== null && boundaryIndex < 0) {
    return { ...current, boundaryItemId: initialBoundaryItemId };
  }
  return current;
}

export function useStreamHistoryWindow(input: {
  items: StreamItem[];
  loadRemoteOlder: (background: boolean) => boolean | Promise<boolean>;
  limitInitialMount?: boolean;
  readingRowReplacements?: ReadingRowReplacements;
}) {
  const { items, loadRemoteOlder } = input;
  const [initialMount, setInitialMount] = useState(input.limitInitialMount === true);
  const recentStart = useMemo(
    () => findMountedWindowStart({ items, minMountedCount: getMountedRecentStreamItems() }),
    [items],
  );
  const initialStart = useMemo(
    () => (initialMount ? findInitialMountedWindowStart(items) : recentStart),
    [initialMount, items, recentStart],
  );
  const initialBoundaryItemId = initialStart === 0 ? null : (items[initialStart]?.id ?? null);
  const [window, setWindow] = useState(() => ({
    boundaryItemId: initialBoundaryItemId,
    initialized: items.length > 0,
  }));
  const boundaryItemId = window.boundaryItemId;
  const originalBoundaryIndex = useMemo(
    () => (boundaryItemId === null ? -1 : items.findIndex((item) => item.id === boundaryItemId)),
    [boundaryItemId, items],
  );
  // A hidden boundary can still stand at its replacement. Keep its ID so showing
  // warnings again brings the original row back into the same history window.
  const replacementId =
    originalBoundaryIndex < 0 && boundaryItemId !== null
      ? input.readingRowReplacements?.get(boundaryItemId)
      : undefined;
  const boundaryIndex = useMemo(
    () =>
      replacementId === undefined
        ? originalBoundaryIndex
        : items.findIndex((item) => item.id === replacementId),
    [items, originalBoundaryIndex, replacementId],
  );
  let start = initialStart;
  if (window.initialized) {
    if (window.boundaryItemId === null) {
      start = 0;
    } else if (boundaryIndex >= 0) {
      start = boundaryIndex;
    }
  }

  useEffect(() => {
    setWindow((current) =>
      reconcileHistoryWindow({
        current,
        boundaryIndex,
        initialBoundaryItemId,
        hasItems: items.length > 0,
      }),
    );
  }, [boundaryIndex, initialBoundaryItemId, items.length]);

  const expandInitialHistory = useStableEvent(() => {
    if (!initialMount) return;
    setInitialMount(false);
    if (recentStart < start) {
      setWindow({
        boundaryItemId: recentStart === 0 ? null : (items[recentStart]?.id ?? null),
        initialized: true,
      });
    }
  });

  const revealLoadedHistory = useCallback(
    (itemId?: string): boolean => {
      const targetIndex = itemId ? findMessageRowIndex(items, itemId) : -1;
      if (start === 0 || (itemId !== undefined && (targetIndex < 0 || targetIndex >= start))) {
        return false;
      }
      const nextStart = findEarlierHistoryWindowStart({ items, start, itemId });
      if (nextStart === start) {
        return false;
      }
      setInitialMount(false);
      setWindow({
        // A fully revealed window must include the next remote prepend.
        boundaryItemId: nextStart === 0 ? null : (items[nextStart]?.id ?? null),
        initialized: true,
      });
      return true;
    },
    [items, start],
  );
  const loadOlder = useCallback(
    async (background = false): Promise<boolean> => {
      return revealLoadedHistory() || (await loadRemoteOlder(background));
    },
    [loadRemoteOlder, revealLoadedHistory],
  );

  return {
    start,
    hasLocalHistory: start > 0,
    revealLoadedHistory,
    loadOlder,
    expandInitialHistory: initialMount && recentStart < start ? expandInitialHistory : undefined,
  };
}
