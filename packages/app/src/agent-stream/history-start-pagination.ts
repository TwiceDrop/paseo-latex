export const HISTORY_START_THRESHOLD_PX = 96;

export interface HistoryStartPaginationInput {
  distanceFromHistoryStart: number;
  isUnderfilled: boolean;
  hasOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isReady: boolean;
  /** Let the first local render window expand before testing room for a remote page. */
  isInitialHistoryWindowPending?: boolean;
  progressKey: string | null;
}

export interface HistoryStartPaginationState {
  status: "dormant" | "ready" | "loading" | "settling" | "failed";
  visible: boolean;
}

export function isHistoryStartLoadingOperation(state: HistoryStartPaginationState): boolean {
  return state.status === "loading" || state.status === "settling";
}

/** Owns one pagination operation, including the initial viewport reveal. */
export function createHistoryStartPagination(input: {
  initiallyVisible: boolean;
  read: () => HistoryStartPaginationInput | null;
  load: (background: boolean) => Promise<boolean>;
  changed: (state: HistoryStartPaginationState) => void;
  scheduleBackgroundLoad: (load: () => void) => () => void;
  scheduleSettle: () => void;
}) {
  let state: HistoryStartPaginationState = { status: "dormant", visible: input.initiallyVisible };
  let requestedKey: string | null = null;
  let completed = false;
  let backgroundPageUsed = false;
  let background = false;
  let cancelBackgroundLoad: (() => void) | undefined;
  let generation = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const publish = (status: HistoryStartPaginationState["status"], visible = state.visible) => {
    if (status === state.status && visible === state.visible) return;
    state = { status, visible };
    input.changed(state);
  };
  const clear = () => {
    generation++;
    cancelBackgroundLoad?.();
    cancelBackgroundLoad = undefined;
    clearTimeout(timeout);
    timeout = undefined;
  };
  const finish = (status: HistoryStartPaginationState["status"]) => {
    clear();
    publish(status, true);
  };
  const fail = () => finish("failed");

  const watchProgress = (geometry: HistoryStartPaginationInput | null) => {
    if (completed && !geometry?.isReady) {
      clearTimeout(timeout);
      timeout = undefined;
    } else if (timeout === undefined) {
      const request = generation;
      timeout = setTimeout(() => {
        timeout = undefined;
        // A completed request waits for its retained view to become measurable again.
        // Unfinished requests still time out even while the view is inactive.
        if (request === generation && (!completed || input.read()?.isReady)) fail();
      }, 15_000);
    }
  };

  const canLoad = (geometry: HistoryStartPaginationInput) =>
    geometry.isReady &&
    geometry.hasOlderHistory &&
    !geometry.isLoadingOlderHistory &&
    geometry.progressKey !== null &&
    geometry.distanceFromHistoryStart <= HISTORY_START_THRESHOLD_PX;

  const canLoadInBackground = (geometry: HistoryStartPaginationInput) =>
    !backgroundPageUsed &&
    !geometry.isInitialHistoryWindowPending &&
    geometry.isUnderfilled &&
    canLoad(geometry);

  const update = () => {
    const geometry = input.read();
    if (isHistoryStartLoadingOperation(state)) watchProgress(geometry);
    if (!geometry) return;
    if (state.status === "loading") {
      if (!completed) return;
      if (geometry.progressKey !== null && geometry.progressKey !== requestedKey) {
        publish("settling");
        input.scheduleSettle();
      } else if (!geometry.hasOlderHistory) {
        finish("dormant");
      }
      return;
    }
    if (state.status === "settling" || state.status === "failed" || !geometry.isReady) return;
    publish(state.status, true);
    if (state.status === "ready" && canLoad(geometry)) {
      startLoad(geometry, false);
    } else if (state.status === "dormant" && canLoadInBackground(geometry)) {
      cancelBackgroundLoad ??= input.scheduleBackgroundLoad(() => {
        cancelBackgroundLoad = undefined;
        const measured = input.read();
        if (state.status === "dormant" && measured && canLoadInBackground(measured)) {
          startLoad(measured, true);
        }
      });
    }
  };

  const startLoad = (geometry: HistoryStartPaginationInput, automatic: boolean) => {
    backgroundPageUsed = true;
    background = automatic;
    requestedKey = geometry.progressKey;
    completed = false;
    publish("loading");
    const request = ++generation;
    watchProgress(geometry);
    void input.load(automatic).then(
      (applied) => {
        if (request !== generation) return undefined;
        if (!applied) {
          fail();
          return undefined;
        }
        completed = true;
        update();
        return undefined;
      },
      () => {
        if (request === generation) fail();
      },
    );
  };
  return {
    get state() {
      return state;
    },
    update,
    settle() {
      if (state.status !== "settling") return;
      const geometry = input.read();
      if (!geometry?.isReady) return;
      finish(
        !background &&
          geometry.hasOlderHistory &&
          geometry.distanceFromHistoryStart > HISTORY_START_THRESHOLD_PX
          ? "ready"
          : "dormant",
      );
    },
    rearm() {
      cancelBackgroundLoad?.();
      cancelBackgroundLoad = undefined;
      if (state.status === "dormant" || state.status === "failed") publish("ready", true);
      update();
    },
    reveal() {
      publish(state.status, true);
    },
    reset(visible: boolean) {
      clear();
      backgroundPageUsed = false;
      publish("dormant", visible);
    },
    dispose: clear,
  };
}
