import type { AgentTimelineSearchPayload } from "@getpaseo/client/internal/daemon-client";
import type { NotificationItem, StreamItem } from "@/types/stream";
import { notificationMessageRuns, type NotificationRowIds } from "../notification-groups";
import { findPattern } from "./pattern";

/**
 * A message the host says contains the query. `count` is the host's estimate of its
 * occurrences until a reveal replaces it with the rendered count, so the whole-chat
 * position the widget shows is exact for every message that has been on screen. The
 * wire field is optional; the search boundary fills it in, so the interior trusts it.
 */
type HostLocation = Omit<AgentTimelineSearchPayload["locations"][number], "count"> & {
  count: number;
};
interface NotificationLocation {
  role: "notification";
  itemId: string;
  seq: number;
  hasCursor: boolean;
  count: number;
}
type Location = HostLocation | NotificationLocation;
interface Target {
  id: string;
  seq: number;
  before: number;
}
/**
 * Why a search stopped, so the widget can say something true. `connection` is the
 * host call itself failing, `historyChanged` is the timeline moving under a result
 * set, and `reveal` is a located match that never made it onto the screen.
 */
export type ChatFindFailure = "connection" | "historyChanged" | "reveal";

class ChatFindFailureError extends Error {
  constructor(
    readonly failure: ChatFindFailure,
    options?: { cause: unknown },
  ) {
    super(`Chat find failed: ${failure}`, options);
  }
}

function tagged<T>(failure: ChatFindFailure, operation: Promise<T>): Promise<T> {
  return operation.catch((cause: unknown) => {
    throw cause instanceof ChatFindFailureError
      ? cause
      : new ChatFindFailureError(failure, { cause });
  });
}

interface Snapshot {
  open: boolean;
  query: string;
  phase: "idle" | "searching" | "loading" | "ready" | "error";
  selectedItemId: string | null;
  /** Position across the whole chat: the search scope, not the selected message. */
  occurrence: number;
  count: number;
  failure: ChatFindFailure | null;
}
export interface ChatFindOperations {
  search(query: string, cursor?: number): Promise<AgentTimelineSearchPayload>;
  load(epoch: string, seq: number): Promise<unknown>;
  reveal(
    messageId: string,
    query: string,
    occurrence: number,
    signal: AbortSignal,
  ): Promise<{ occurrence: number; count: number }>;
  clear(): void;
}

export class ChatFindModel {
  private state: Snapshot = {
    open: false,
    query: "",
    phase: "idle",
    selectedItemId: null,
    occurrence: 0,
    count: 0,
    failure: null,
  };
  private listeners = new Set<() => void>();
  private historyListeners = new Set<() => void>();
  private items: StreamItem[] = [];
  private notificationRowIds: NotificationRowIds | undefined;
  private hideChatWarnings = false;
  private epoch: string | null = null;
  private resultEpoch: string | null = null;
  /** The latest rewind applied to the history. A rewind keeps the epoch and retires messages. */
  private rewindSeq: number | null = null;
  /** The latest rewind when the current result set's search started; undefined until a search starts. */
  private searchedRewindSeq: number | null | undefined = undefined;
  private locations: Location[] = [];
  private resolved = new Map<Location, Target>();
  private current = -1;
  private inMessage = { occurrence: 0, count: 0 };
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private operations: ChatFindOperations) {}
  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(change: Partial<Snapshot>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  private cancel() {
    this.abort.abort();
    this.abort = new AbortController();
    clearTimeout(this.timer);
    this.operations.clear();
  }
  readonly open = () => {
    if (this.state.open) return;
    this.publish({ open: true });
    if (this.state.query) this.setQuery(this.state.query);
  };
  readonly close = () => {
    this.cancel();
    this.publish({ open: false, phase: "idle", selectedItemId: null, count: 0, failure: null });
  };
  readonly setQuery = (query: string) => {
    this.cancel();
    this.locations = [];
    this.resultEpoch = null;
    this.searchedRewindSeq = undefined;
    this.resolved.clear();
    this.current = -1;
    this.inMessage = { occurrence: 0, count: 0 };
    this.publish({
      query,
      phase: query.trim() ? "searching" : "idle",
      selectedItemId: null,
      occurrence: 0,
      count: 0,
      failure: null,
    });
    if (!query.trim()) return;
    const signal = this.abort.signal;
    this.timer = setTimeout(() => {
      void this.search(signal);
    }, 120);
  };
  readonly retry = () => this.setQuery(this.state.query);
  private fail(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    this.cancel();
    this.publish({
      phase: "error",
      selectedItemId: null,
      // Every operation call site is tagged, so an untagged failure is a bug here
      // rather than a known outcome; `connection` is the least misleading thing to
      // say about one, and its copy already asks the reader to check and retry.
      failure: error instanceof ChatFindFailureError ? error.failure : "connection",
    });
  }
  private async search(signal: AbortSignal) {
    this.searchedRewindSeq = this.rewindSeq;
    try {
      let cursor: number | undefined;
      do {
        const result = await tagged("connection", this.operations.search(this.state.query, cursor));
        if (signal.aborted) return;
        const historyChanged = this.epoch !== null && result.epoch !== this.epoch;
        const searchChanged = this.resultEpoch !== null && result.epoch !== this.resultEpoch;
        if (historyChanged || searchChanged) throw new ChatFindFailureError("historyChanged");
        this.resultEpoch = result.epoch;
        this.locations.push(
          ...result.locations.map((location) => ({
            seq: location.seq,
            role: location.role,
            // COMPAT(timelineSearchCount): hosts before v0.9.0 send no count; remove after 2027-09-22.
            count: location.count ?? 1,
          })),
        );
        cursor = result.nextCursor ?? undefined;
      } while (cursor !== undefined);
      this.addLoadedNotifications();
      await this.navigate(0, 1, signal);
    } catch (error) {
      this.fail(error, signal);
    }
  }
  /** `rewindSeq` is the sequence number of the latest rewind applied to this history. */
  updateHistory(
    epoch: string | null,
    items: StreamItem[],
    rewindSeq: number | null,
    notificationRowIds?: NotificationRowIds,
    hideChatWarnings = false,
  ) {
    const replaced = this.resultEpoch !== null && epoch !== null && epoch !== this.resultEpoch;
    const rewound = this.searchedRewindSeq !== undefined && rewindSeq !== this.searchedRewindSeq;
    if ((replaced || rewound) && this.state.open) {
      this.fail(new ChatFindFailureError("historyChanged"), this.abort.signal);
    }
    this.rewindSeq = rewindSeq;
    this.epoch = epoch;
    this.items = items;
    this.notificationRowIds = notificationRowIds;
    const visibilityChanged = this.hideChatWarnings !== hideChatWarnings;
    this.hideChatWarnings = hideChatWarnings;
    if (
      visibilityChanged &&
      this.state.open &&
      this.state.query.trim() &&
      this.state.phase !== "error"
    ) {
      this.retry();
    }
    this.historyListeners.forEach((listener) => listener());
  }
  private displayedNotificationId(id: string): string | undefined {
    return this.notificationRowIds ? this.notificationRowIds.get(id) : id;
  }
  private addLoadedNotifications() {
    // Host search covers prompts and responses. Count across all displayed warning
    // bodies in one card so the viewport can navigate its occurrences in order.
    const pattern = findPattern(this.state.query);
    let seq = 0;
    const groups = new Map<
      string,
      { items: NotificationItem[]; seq: number; hasCursor: boolean }
    >();
    const locations: NotificationLocation[] = [];
    for (const item of this.items) {
      const cursor = item.timelineCursor;
      if (cursor && cursor.epoch !== this.resultEpoch) continue;
      if (cursor) seq = cursor.seq;
      if (item.kind !== "notification") continue;
      const host = this.displayedNotificationId(item.id);
      if (host === undefined) continue;
      const group = groups.get(host);
      if (group) group.items.push(item);
      else groups.set(host, { items: [item], seq, hasCursor: !!cursor });
    }
    for (const [itemId, group] of groups) {
      const count = notificationMessageRuns(group.items).reduce(
        (total, { item }) => total + [...item.message.matchAll(pattern)].length,
        0,
      );
      if (count > 0) {
        locations.push({
          role: "notification",
          itemId,
          seq: group.seq,
          hasCursor: group.hasCursor,
          count,
        });
      }
    }
    if (locations.length) {
      this.locations.push(...locations);
      this.locations.sort((a, b) => a.seq - b.seq);
    }
  }
  private target(location: Location, exact: boolean): Target | null {
    if (location.role === "notification") {
      const notice =
        this.items.find((item) => item.id === location.itemId) ??
        (location.hasCursor
          ? this.items.find(
              (item) =>
                item.kind === "notification" &&
                item.timelineCursor?.epoch === this.resultEpoch &&
                item.timelineCursor?.seq === location.seq,
            )
          : undefined);
      if (!notice) return null;
      const id = this.displayedNotificationId(notice.id);
      return id ? { id, seq: location.seq, before: location.seq } : null;
    }
    let before = 0;
    for (const item of this.items) {
      if (item.timelineCursor?.epoch !== this.resultEpoch) continue;
      const seq = item.timelineCursor.seq;
      if (seq < location.seq) {
        before = Math.max(before, seq);
        continue;
      }
      const sameRole = item.kind === `${location.role}_message`;
      if (sameRole && (!exact || seq === location.seq)) return { id: item.id, seq, before };
      // A prompt is a hard boundary; never resolve an assistant hit in a later response.
      if (item.kind === "user_message") return null;
    }
    return null;
  }
  private waitForTarget(location: Location, signal: AbortSignal): Promise<Target> {
    return new Promise((resolve, reject) => {
      const finish = (target?: Target) => {
        clearTimeout(timeout);
        this.historyListeners.delete(check);
        signal.removeEventListener("abort", cancelled);
        if (target) resolve(target);
        else reject(new ChatFindFailureError("reveal"));
      };
      const check = () => {
        const target = this.target(location, false);
        if (target) finish(target);
      };
      const cancelled = () => finish();
      const timeout = setTimeout(() => finish(), 5000);
      this.historyListeners.add(check);
      signal.addEventListener("abort", cancelled, { once: true });
      if (signal.aborted) cancelled();
      else check();
    });
  }
  private async navigate(index: number, direction: 1 | -1, signal: AbortSignal) {
    const epoch = this.resultEpoch;
    if (epoch === null) return;
    this.publish({ phase: "loading", failure: null });
    let remaining = this.locations.length;
    while (remaining-- > 0 && this.locations.length) {
      index = (index + this.locations.length) % this.locations.length;
      const location = this.locations[index]!;
      const cached = this.resolved.get(location);
      const stillLoaded =
        location.role !== "notification" &&
        cached &&
        this.items.some((item) => item.id === cached.id && item.timelineCursor?.seq === cached.seq);
      let target = stillLoaded ? cached : this.target(location, true);
      if (!target && (location.role !== "notification" || location.hasCursor)) {
        await tagged("connection", this.operations.load(epoch, location.seq));
        if (signal.aborted) return;
        target = await this.waitForTarget(location, signal);
      }
      if (signal.aborted) return;
      if (target) {
        if (location.role !== "notification") {
          this.resolved.set(location, target);
          // Multiple source hits may belong to the same displayed message.
          const { before, seq } = target;
          this.locations = this.locations.filter(
            (candidate) =>
              candidate === location ||
              candidate.role !== location.role ||
              candidate.seq <= before ||
              candidate.seq > seq,
          );
          index = this.locations.indexOf(location);
        }
        this.publish({ selectedItemId: target.id });
        const result = await tagged(
          "reveal",
          this.operations.reveal(target.id, this.state.query, direction === 1 ? 0 : -1, signal),
        );
        if (signal.aborted) return;
        if (result.count) {
          this.current = index;
          this.publish({ phase: "ready", ...this.position(location, result) });
          return;
        }
      }
      this.locations.splice(index, 1);
      if (direction === -1) index--;
    }
    this.operations.clear();
    this.publish({ phase: "ready", selectedItemId: null, count: 0, occurrence: 0 });
  }
  private position(location: Location, revealed: { occurrence: number; count: number }) {
    this.inMessage = revealed;
    location.count = revealed.count;
    let before = 0;
    let total = 0;
    for (const candidate of this.locations) {
      if (candidate === location) before = total;
      total += candidate.count;
    }
    return { occurrence: before + revealed.occurrence, count: total };
  }
  private async move(direction: 1 | -1) {
    if (this.state.phase !== "ready" || !this.state.count) return;
    this.cancel();
    const signal = this.abort.signal;
    try {
      const occurrence = this.inMessage.occurrence + direction;
      const location = this.locations[this.current];
      const selectedItemId =
        location?.role === "notification"
          ? this.target(location, true)?.id
          : this.state.selectedItemId;
      if (occurrence >= 0 && occurrence < this.inMessage.count && selectedItemId) {
        this.publish({ phase: "loading", selectedItemId });
        const result = await tagged(
          "reveal",
          this.operations.reveal(selectedItemId, this.state.query, occurrence, signal),
        );
        if (signal.aborted) return;
        if (result.count) {
          this.publish({ phase: "ready", ...this.position(this.locations[this.current]!, result) });
          return;
        }
      }
      await this.navigate(this.current + direction, direction, signal);
    } catch (error) {
      this.fail(error, signal);
    }
  }
  readonly next = () => {
    void this.move(1);
  };
  readonly previous = () => {
    void this.move(-1);
  };
}
