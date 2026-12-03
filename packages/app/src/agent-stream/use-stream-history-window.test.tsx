// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { ReadingRowReplacements } from "./reading-anchor";
import { useStreamHistoryWindow } from "./use-stream-history-window";

function message(id: string, kind: "user_message" | "assistant_message"): StreamItem {
  return { id, kind, text: id, timestamp: new Date() };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS");
});

describe("useStreamHistoryWindow", () => {
  it("mounts a short suffix of a long first turn and reveals the rest locally after paint", () => {
    const turn = [
      message("prompt", "user_message"),
      ...Array.from({ length: 35 }, (_, index) => message(`reply-${index}`, "assistant_message")),
      message("latest-complete-reply", "assistant_message"),
    ];
    const loadRemoteOlder = vi.fn();
    const emptyHistory: StreamItem[] = [];
    const { result, rerender } = renderHook(
      ({ items }: { items: StreamItem[] }) =>
        useStreamHistoryWindow({ items, loadRemoteOlder, limitInitialMount: true }),
      { initialProps: { items: emptyHistory } },
    );
    rerender({ items: turn });
    expect(turn.slice(result.current.start)).toHaveLength(10);
    expect(turn.at(-1)?.id).toBe("latest-complete-reply");
    expect(result.current.hasLocalHistory).toBe(true);
    act(() => result.current.expandInitialHistory?.());
    expect(result.current.start).toBe(0);
    expect(result.current.expandInitialHistory).toBeUndefined();
    expect(loadRemoteOlder).not.toHaveBeenCalled();
  });

  it("mounts only the most recent 20 items by default", () => {
    const items = Array.from({ length: 11 }, (_, turn) => [
      message(`u${turn}`, "user_message"),
      message(`a${turn}`, "assistant_message"),
    ]).flat();

    const { result } = renderHook(() =>
      useStreamHistoryWindow({ items, loadRemoteOlder: vi.fn() }),
    );

    expect(result.current.start).toBe(2);
  });

  it("reveals loaded history before requesting an older daemon page", async () => {
    Object.defineProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS", {
      value: 2,
      configurable: true,
    });
    const loadRemoteOlder = vi.fn(async () => true);
    const items = [
      message("u1", "user_message"),
      message("a1", "assistant_message"),
      message("u2", "user_message"),
      message("a2", "assistant_message"),
    ];
    const { result, rerender } = renderHook(
      ({ history }) => useStreamHistoryWindow({ items: history, loadRemoteOlder }),
      { initialProps: { history: items } },
    );

    expect(result.current.start).toBe(2);
    await act(async () => result.current.loadOlder());
    expect(result.current.start).toBe(0);
    expect(loadRemoteOlder).not.toHaveBeenCalled();

    await act(async () => result.current.loadOlder());
    expect(loadRemoteOlder).toHaveBeenCalledOnce();
    rerender({
      history: [message("u0", "user_message"), message("a0", "assistant_message"), ...items],
    });
    expect(result.current.start).toBe(0);
  });

  it("keeps its boundary at the same item when loaded history is prepended", () => {
    Object.defineProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS", {
      value: 2,
      configurable: true,
    });
    const items = [
      message("u1", "user_message"),
      message("a1", "assistant_message"),
      message("u2", "user_message"),
      message("a2", "assistant_message"),
    ];
    const { result, rerender } = renderHook(
      ({ history }) => useStreamHistoryWindow({ items: history, loadRemoteOlder: vi.fn() }),
      { initialProps: { history: items } },
    );

    expect(result.current.start).toBe(2);
    rerender({
      history: [message("u0", "user_message"), message("a0", "assistant_message"), ...items],
    });
    expect(result.current.start).toBe(4);
  });

  it("keeps live appends inside the rendered window", () => {
    Object.defineProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS", {
      value: 2,
      configurable: true,
    });
    const items = [
      message("u1", "user_message"),
      message("a1", "assistant_message"),
      message("u2", "user_message"),
      message("a2", "assistant_message"),
    ];
    const { result, rerender } = renderHook(
      ({ history }) => useStreamHistoryWindow({ items: history, loadRemoteOlder: vi.fn() }),
      { initialProps: { history: items } },
    );

    rerender({
      history: [...items, message("u3", "user_message"), message("a3", "assistant_message")],
    });
    expect(result.current.start).toBe(2);
  });

  it("keeps an opened history window on the neighbor of a hidden warning and restores it", () => {
    Object.defineProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS", {
      value: 2,
      configurable: true,
    });
    const warning: StreamItem = {
      kind: "notification",
      sourceType: "notification",
      id: "warning",
      level: "warning",
      message: "Warning",
      turnId: "warning-turn",
      timestamp: new Date(),
    };
    const items = [
      { ...message("older", "assistant_message"), turnId: "older-turn" },
      warning,
      { ...message("neighbor", "assistant_message"), turnId: "neighbor-turn" },
      message("latest", "user_message"),
      message("latest-reply", "assistant_message"),
    ];
    const hidden = items.filter((item) => item !== warning);
    const loadRemoteOlder = vi.fn();
    const initialProps: { items: StreamItem[]; readingRowReplacements?: ReadingRowReplacements } = {
      items,
    };
    const { result, rerender } = renderHook(
      (props) => useStreamHistoryWindow({ ...props, loadRemoteOlder }),
      { initialProps },
    );
    expect(result.current.start).toBe(3);
    act(() => result.current.revealLoadedHistory(warning.id));
    expect(items[result.current.start]?.id).toBe(warning.id);

    rerender({ items: hidden, readingRowReplacements: new Map([[warning.id, "neighbor"]]) });
    expect(hidden[result.current.start]?.id).toBe("neighbor");
    rerender({ items });
    expect(items[result.current.start]?.id).toBe(warning.id);
  });

  it("restarts at a recent window when an item replacement removes the boundary", () => {
    Object.defineProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS", {
      value: 2,
      configurable: true,
    });
    const { result, rerender } = renderHook(
      ({ history }) => useStreamHistoryWindow({ items: history, loadRemoteOlder: vi.fn() }),
      {
        initialProps: {
          history: [
            message("u1", "user_message"),
            message("a1", "assistant_message"),
            message("u2", "user_message"),
            message("a2", "assistant_message"),
          ],
        },
      },
    );

    rerender({
      history: [
        message("new-u1", "user_message"),
        message("new-a1", "assistant_message"),
        message("new-u2", "user_message"),
        message("new-a2", "assistant_message"),
        message("new-u3", "user_message"),
        message("new-a3", "assistant_message"),
      ],
    });
    expect(result.current.start).toBe(4);
  });

  it("does not claim to reveal a missing or already-visible item", () => {
    Object.defineProperty(globalThis, "__PASEO_E2E_WEB_MOUNTED_RECENT_STREAM_ITEMS", {
      value: 2,
      configurable: true,
    });
    const { result } = renderHook(() =>
      useStreamHistoryWindow({
        items: [
          message("u1", "user_message"),
          message("a1", "assistant_message"),
          message("u2", "user_message"),
          message("a2", "assistant_message"),
        ],
        loadRemoteOlder: vi.fn(),
      }),
    );

    expect(result.current.revealLoadedHistory("missing")).toBe(false);
    expect(result.current.revealLoadedHistory("u2")).toBe(false);
  });
});
