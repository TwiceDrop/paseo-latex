import { useEffect, useRef, useState } from "react";
import { useStableEvent } from "@/hooks/use-stable-event";
import {
  createHistoryStartPagination,
  type HistoryStartPaginationInput,
  type HistoryStartPaginationState,
} from "./history-start-pagination";

function scheduleAfterPaint(work: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(work);
  });
  return () => cancelAnimationFrame(frame);
}

export function useHistoryStartPagination(input: {
  initiallyVisible: boolean;
  read: () => HistoryStartPaginationInput | null;
  load: (background: boolean) => Promise<boolean>;
  scheduleSettle: () => void;
  expandInitialHistory?: () => void;
}) {
  const read = useStableEvent(input.read);
  const load = useStableEvent(input.load);
  const scheduleSettle = useStableEvent(input.scheduleSettle);
  const [state, setState] = useState<HistoryStartPaginationState>(() => ({
    status: "dormant",
    visible: input.initiallyVisible,
  }));
  const controller = useRef<ReturnType<typeof createHistoryStartPagination> | null>(null);
  if (!controller.current) {
    controller.current = createHistoryStartPagination({
      initiallyVisible: input.initiallyVisible,
      read,
      load,
      scheduleSettle,
      changed: setState,
      scheduleBackgroundLoad: scheduleAfterPaint,
    });
  }
  const { expandInitialHistory } = input;
  useEffect(() => {
    if (!state.visible || !expandInitialHistory) return;
    return scheduleAfterPaint(expandInitialHistory);
  }, [state.visible, expandInitialHistory]);
  return { state, controller: controller.current };
}
