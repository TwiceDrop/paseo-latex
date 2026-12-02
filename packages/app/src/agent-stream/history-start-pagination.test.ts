import { nativeHistoryStartGeometry } from "./native-history-start-geometry";
import { describe, expect, it, vi } from "vitest";
import {
  createHistoryStartPagination,
  type HistoryStartPaginationInput,
} from "./history-start-pagination";

const initial: HistoryStartPaginationInput = {
  distanceFromHistoryStart: 0,
  isUnderfilled: true,
  hasOlderHistory: true,
  isLoadingOlderHistory: false,
  isReady: true,
  progressKey: "20",
};

function harness(initiallyVisible = false) {
  let geometry = { ...initial };
  const requests: Array<(value: boolean) => void> = [];
  const triggers: boolean[] = [];
  let pending: (() => void) | undefined;
  let settles = 0;
  const pagination = createHistoryStartPagination({
    initiallyVisible,
    read: () => geometry,
    load: (background) => {
      triggers.push(background);
      return new Promise<boolean>((resolve) => requests.push(resolve));
    },
    changed: () => {},
    scheduleBackgroundLoad: (load) => {
      pending = load;
      return () => {
        pending = undefined;
      };
    },
    scheduleSettle: () => {
      settles++;
    },
  });
  return {
    pagination,
    requests,
    triggers,
    flushBackground: () => {
      const work = pending;
      pending = undefined;
      work?.();
    },
    get settles() {
      return settles;
    },
    set(patch: Partial<HistoryStartPaginationInput>) {
      geometry = { ...geometry, ...patch };
      pagination.update();
    },
  };
}

describe("history start pagination", () => {
  it("waits for a delayed request and its committed page before settling", async () => {
    const h = harness();
    h.pagination.update();
    expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
    expect(h.requests).toHaveLength(0);
    h.flushBackground();
    expect(h.triggers).toEqual([true]);
    h.set({ progressKey: "10" });
    expect(h.settles).toBe(0);
    h.requests[0](true);
    await Promise.resolve();
    expect(h.settles).toBe(1);
    expect(h.pagination.state.visible).toBe(true);
    h.set({ isUnderfilled: false });
    h.pagination.settle();
    expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
    h.pagination.dispose();
  });
  it("waits for the committed page after a request completes", async () => {
    const h = harness();
    h.pagination.update();
    h.flushBackground();
    h.requests[0](true);
    await Promise.resolve();
    expect(h.settles).toBe(0);
    h.set({ progressKey: "10" });
    expect(h.settles).toBe(1);
    h.pagination.dispose();
  });
  it("reveals measured short history immediately when there is no older page", () => {
    const h = harness();
    h.set({ hasOlderHistory: false, distanceFromHistoryStart: 200, isReady: false });
    expect(h.pagination.state.visible).toBe(false);
    h.set({ isReady: true });
    expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
    expect(h.requests).toHaveLength(0);
    expect(h.settles).toBe(0);
    h.pagination.dispose();
  });
  it("loads one short page in the background and waits for user intent", async () => {
    const h = harness();
    h.pagination.update();
    h.flushBackground();
    h.set({ progressKey: "10" });
    h.requests[0](true);
    await Promise.resolve();
    h.pagination.settle();
    h.pagination.update();
    h.flushBackground();
    expect(h.requests).toHaveLength(1);
    expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
    h.pagination.rearm();
    expect(h.triggers).toEqual([true, false]);
    h.set({ hasOlderHistory: false });
    h.requests[1](true);
    await Promise.resolve();
    expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
    h.pagination.dispose();
  });
  it("releases a failed or stalled request and allows retry", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.pagination.update();
    h.flushBackground();
    vi.advanceTimersByTime(15_000);
    expect(h.pagination.state).toEqual({ status: "failed", visible: true });
    h.pagination.rearm();
    expect(h.requests).toHaveLength(2);
    h.requests[1](false);
    await Promise.resolve();
    expect(h.pagination.state.status).toBe("failed");
    h.pagination.dispose();
    vi.useRealTimers();
  });
  it("keeps visible history visible while filling", () => {
    const h = harness(true);
    h.pagination.update();
    expect(h.pagination.state.visible).toBe(true);
    h.pagination.dispose();
  });
  it("keeps the latest reply visible when the background page fails", async () => {
    const h = harness();
    h.pagination.update();
    h.flushBackground();
    h.requests[0](false);
    await Promise.resolve();
    expect(h.pagination.state).toEqual({ status: "failed", visible: true });
    h.pagination.update();
    h.flushBackground();
    expect(h.requests).toHaveLength(1);
    h.pagination.dispose();
  });
  it("waits for staged local rows and rechecks layout before loading", () => {
    const h = harness();
    h.set({ isInitialHistoryWindowPending: true });
    expect(h.pagination.state.visible).toBe(true);
    h.flushBackground();
    expect(h.requests).toHaveLength(0);
    h.set({ isInitialHistoryWindowPending: false });
    h.set({ isUnderfilled: false });
    h.flushBackground();
    expect(h.requests).toHaveLength(0);
    h.pagination.dispose();
  });
  it("does not load a full viewport until user intent and respects inactive views", () => {
    const h = harness();
    h.set({ isUnderfilled: false });
    expect(h.requests).toHaveLength(0);
    h.set({ isReady: false });
    h.pagination.rearm();
    expect(h.requests).toHaveLength(0);
    h.set({ isReady: true });
    expect(h.requests).toHaveLength(1);
    h.pagination.dispose();
  });
  it("preserves the reading position after an anchored page moves away from the start", async () => {
    const h = harness(true);
    h.set({ isUnderfilled: false });
    h.pagination.rearm();
    h.set({ progressKey: "10", distanceFromHistoryStart: 300 });
    h.requests[0](true);
    await Promise.resolve();
    h.pagination.settle();
    expect(h.requests).toHaveLength(1);
    h.set({ distanceFromHistoryStart: 0 });
    expect(h.requests).toHaveLength(2);
    h.pagination.dispose();
  });
});

it("ignores a timed-out response after the reader retries", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.pagination.update();
  h.flushBackground();
  vi.advanceTimersByTime(15_000);
  h.pagination.rearm();
  h.requests[0](true);
  await Promise.resolve();
  expect(h.pagination.state.status).toBe("loading");
  expect(h.settles).toBe(0);
  h.requests[1](false);
  await Promise.resolve();
  expect(h.pagination.state.status).toBe("failed");
  h.pagination.dispose();
  vi.useRealTimers();
});

it("does not repeat a successful page that made no progress", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.pagination.update();
  h.flushBackground();
  h.requests[0](true);
  await Promise.resolve();
  h.pagination.update();
  expect(h.requests).toHaveLength(1);
  vi.advanceTimersByTime(15_000);
  expect(h.pagination.state).toEqual({ status: "failed", visible: true });
  h.pagination.dispose();
  vi.useRealTimers();
});

it("waits until the cursor and active history are available", () => {
  const h = harness();
  h.set({ isReady: false, progressKey: null });
  h.set({ isReady: true, isLoadingOlderHistory: true });
  h.set({ isLoadingOlderHistory: false });
  expect(h.requests).toHaveLength(0);
  h.set({ progressKey: "20" });
  h.flushBackground();
  expect(h.requests).toHaveLength(1);
  h.pagination.dispose();
});

it("reveals immediately on exhausted history without offering retry", () => {
  const h = harness();
  h.set({ hasOlderHistory: false });
  expect(h.requests).toHaveLength(0);
  expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
  h.pagination.dispose();
});

it("keeps a settled page pending while its view is inactive", async () => {
  const h = harness();
  h.pagination.update();
  h.flushBackground();
  h.set({ progressKey: "10" });
  h.requests[0](true);
  await Promise.resolve();
  h.set({ isReady: false });
  h.pagination.settle();
  expect(h.pagination.state.status).toBe("settling");
  expect(h.requests).toHaveLength(1);
  h.set({ isReady: true, isUnderfilled: false });
  h.pagination.settle();
  expect(h.pagination.state).toEqual({ status: "dormant", visible: true });
  h.pagination.dispose();
});

it("keeps cached history visible after synchronization and subsequent pagination", async () => {
  const h = harness();
  h.pagination.reveal();
  h.pagination.update();
  h.flushBackground();
  h.set({ progressKey: "10" });
  h.requests[0](true);
  await Promise.resolve();
  h.pagination.settle();
  expect(h.pagination.state.visible).toBe(true);
  expect(h.requests).toHaveLength(1);
  h.pagination.dispose();
});

it.each([true, false])(
  "handles native padding when short history has older=%s",
  (hasOlderHistory) => {
    const geometry = nativeHistoryStartGeometry({
      contentHeight: 825,
      viewportHeight: 700,
      offsetY: 125,
      topOverlayInset: 123,
    });
    let requests = 0;
    let background: (() => void) | undefined;
    const pagination = createHistoryStartPagination({
      initiallyVisible: false,
      read: () => ({ ...initial, ...geometry, hasOlderHistory }),
      load: () => {
        requests++;
        return new Promise<boolean>(() => {});
      },
      changed: () => {},
      scheduleBackgroundLoad: (load) => {
        background = load;
        return () => {
          background = undefined;
        };
      },
      scheduleSettle: () => {},
    });
    pagination.update();
    expect(requests).toBe(0);
    expect(pagination.state.visible).toBe(true);
    background?.();
    expect(requests).toBe(hasOlderHistory ? 1 : 0);
    pagination.dispose();
  },
);

it("uses the forward native list's top edge to request older history", () => {
  let offsetY = 1300;
  let requests = 0;
  const pagination = createHistoryStartPagination({
    initiallyVisible: true,
    read: () => ({
      ...initial,
      ...nativeHistoryStartGeometry({
        contentHeight: 2000,
        viewportHeight: 700,
        offsetY,
        topOverlayInset: 123,
      }),
    }),
    load: () => {
      requests++;
      return new Promise<boolean>(() => {});
    },
    changed: () => {},
    scheduleBackgroundLoad: () => () => {},
    scheduleSettle: () => {},
  });
  pagination.rearm();
  expect(requests).toBe(0);
  offsetY = 155;
  pagination.update();
  expect(requests).toBe(1);
  pagination.dispose();
});

it.each([null, { ...initial, isReady: false }])(
  "resumes a completed page after its view stays inactive beyond the deadline (%j)",
  async (inactive) => {
    vi.useFakeTimers();
    let geometry: HistoryStartPaginationInput | null = { ...initial };
    let complete!: (applied: boolean) => void;
    let requests = 0;
    const pagination = createHistoryStartPagination({
      initiallyVisible: false,
      read: () => geometry,
      load: () => {
        requests++;
        return new Promise<boolean>((resolve) => {
          complete = resolve;
        });
      },
      changed: () => {},
      scheduleBackgroundLoad: (load) => {
        const timer = setTimeout(load, 0);
        return () => clearTimeout(timer);
      },
      scheduleSettle: () => {},
    });
    try {
      pagination.update();
      vi.advanceTimersByTime(0);
      geometry = inactive;
      pagination.update();
      complete(true);
      await Promise.resolve();
      vi.advanceTimersByTime(30_000);
      expect(pagination.state.status).toBe("loading");
      geometry = { ...initial, progressKey: "10" };
      pagination.update();
      expect(pagination.state.status).toBe("settling");
      geometry = inactive;
      pagination.update();
      pagination.settle();
      vi.advanceTimersByTime(30_000);
      expect(pagination.state.status).toBe("settling");
      geometry = { ...initial, progressKey: "10" };
      pagination.update();
      pagination.settle();
      expect(requests).toBe(1);
      expect(pagination.state.status).toBe("dormant");
      pagination.rearm();
      expect(requests).toBe(2);
      vi.advanceTimersByTime(15_000);
      expect(pagination.state.status).toBe("failed");
    } finally {
      pagination.dispose();
      vi.useRealTimers();
    }
  },
);
