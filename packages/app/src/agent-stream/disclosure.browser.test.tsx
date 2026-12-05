import React, { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { ExpandableBadge, Notification } from "@/components/message";
import { page, userEvent } from "vitest/browser";
import { PlanCard } from "@/components/plan-card";
import { MessagePreview } from "@/components/user-message";
import { createMessageExpansion } from "@/agent-stream/message-expansion";
import { MessageExpansionContext } from "@/agent-stream/message-expansion-context";
import { DisclosureRow } from "./disclosure";
import type { DisclosureTriggerEdge, StreamViewportHandle } from "./strategy";
import type { NotificationItem } from "@/types/stream";
import { findRenderedMatches } from "./chat-find/ranges.web";

// Load translations so the toggles expose their real accessible names.
void testI18n;

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

let root: Root;
let container: HTMLDivElement;
// The plan body renders through the app's Markdown renderer, which reads through React Query.
let queryClient: QueryClient;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient();
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
});

interface Hold {
  rowId: string;
  triggerEdge: DisclosureTriggerEdge;
  /** Whether the expanded content was already on screen when the strategy received the hold. */
  appliedBefore: boolean;
}

/**
 * A timeline row whose viewport records each hold. Like the strategies, it runs `apply` itself, so
 * a toggle that skips the hold still changes state but leaves no record.
 */
function mountRow(rowId: string, isApplied: () => boolean, children: ReactNode) {
  const holds: Hold[] = [];
  const viewport: StreamViewportHandle = {
    scrollToBottom: vi.fn(),
    prepareForViewportChange: vi.fn(),
    holdRow: (heldRowId, apply, triggerEdge) => {
      holds.push({ rowId: heldRowId, triggerEdge, appliedBefore: isApplied() });
      apply();
    },
  };
  const viewportRef = createRef<StreamViewportHandle>();
  viewportRef.current = viewport;
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <DisclosureRow rowId={rowId} viewportRef={viewportRef}>
          {children}
        </DisclosureRow>
      </QueryClientProvider>,
    ),
  );
  return holds;
}

const view = () => within(container);

const preLine = { whiteSpace: "pre-line" } as const;

const notificationText =
  "Retry this operation after the connection comes back. Check the agent status first.";
const firstNotice: NotificationItem = {
  kind: "notification",
  sourceType: "notification",
  id: "notice-1",
  level: "warning",
  message: notificationText,
  timestamp: new Date(0),
};
const repeatedNotices = {
  count: 2,
  items: [firstNotice, { ...firstNotice, id: "notice-2", timestamp: new Date(60_000) }],
};

const secondWarningBody = "Connection closed\nCheck the network logs";
const mixedWarningGroup = {
  count: 3,
  items: [...repeatedNotices.items, { ...firstNotice, id: "notice-3", message: secondWarningBody }],
};
const singleNotice = { count: 1, items: [firstNotice] };

describe("notification cards", () => {
  it("leaves a single notification selectable and unclamped", () => {
    act(() =>
      root.render(
        <Notification
          itemId={firstNotice.id}
          level="warning"
          message={notificationText}
          group={singleNotice}
        />,
      ),
    );
    expect(view().queryByRole("button")).toBeNull();
    expect(view().queryByText("×1")).toBeNull();
    const text = view().getByText(notificationText);
    expect(getComputedStyle(text).userSelect).toBe("text");
    expect(getComputedStyle(text).textOverflow).not.toBe("ellipsis");
  });

  it("shows a compact count and keeps the row anchored during expand and collapse", () => {
    container.style.width = "320px";
    const expansion = createMessageExpansion();
    const expand = () => view().getByRole("button", { name: "Expand warnings (2)" });
    const collapse = () => view().getByRole("button", { name: "Collapse warnings (2)" });
    const notification = (
      <MessageExpansionContext.Provider value={expansion}>
        <Notification
          itemId={firstNotice.id}
          level="warning"
          message={notificationText}
          group={repeatedNotices}
        />
      </MessageExpansionContext.Provider>
    );
    const holds = mountRow(
      firstNotice.id,
      () => expansion.isExpanded(firstNotice.id),
      notification,
    );
    const text = view().getByText(notificationText);
    expect(view().getByText("×2")).toBeTruthy();
    expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
    expect(expand().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(expand().getAttribute("aria-expanded")).toBe("false");

    act(() => expand().click());
    expect(collapse().getAttribute("aria-expanded")).toBe("true");
    expect(getComputedStyle(text).userSelect).toBe("text");
    expect(getComputedStyle(text).textOverflow).not.toBe("ellipsis");
    expect(view().getByText(/^Occurrences \(2\) · /)).toBeTruthy();

    act(() => root.render(null));
    const remountedHolds = mountRow(
      firstNotice.id,
      () => expansion.isExpanded(firstNotice.id),
      notification,
    );
    expect(collapse().getAttribute("aria-expanded")).toBe("true");
    expect(holds).toEqual([{ rowId: firstNotice.id, triggerEdge: "top", appliedBefore: false }]);
    act(() => collapse().click());
    expect(expand().getAttribute("aria-expanded")).toBe("false");
    expect(view().queryByText(/^Occurrences \(2\) · /)).toBeNull();
    expect(remountedHolds).toEqual([
      { rowId: firstNotice.id, triggerEdge: "top", appliedBefore: true },
    ]);
  });

  it("renders searchable full text while a collapsed group is a Find in Chat match", () => {
    const expansion = createMessageExpansion();
    act(() =>
      root.render(
        <MessageExpansionContext.Provider value={expansion}>
          <Notification
            itemId={firstNotice.id}
            level="warning"
            message={notificationText}
            group={repeatedNotices}
            renderFullContent
          />
        </MessageExpansionContext.Provider>,
      ),
    );
    expect(expansion.isExpanded(firstNotice.id)).toBe(false);
    expect(getComputedStyle(view().getByText(notificationText)).textOverflow).not.toBe("ellipsis");
    expect(findRenderedMatches(container, "agent status").map(String)).toEqual(["agent status"]);
    expect(findRenderedMatches(container, "×2")).toEqual([]);
  });

  it.each([
    "First warning line\nSecond warning line\nCheck hidden diagnostics",
    "Check hidden diagnostics before proceeding. ".repeat(5),
  ])("shows two lines for a long single warning until expanded", (message) => {
    container.style.width = "320px";
    const expansion = createMessageExpansion();
    const holds = mountRow(
      firstNotice.id,
      () => expansion.isExpanded(firstNotice.id),
      <MessageExpansionContext.Provider value={expansion}>
        <Notification itemId={firstNotice.id} level="warning" message={message} />
      </MessageExpansionContext.Provider>,
    );
    const text = container.querySelector<HTMLElement>('[data-message-text="true"]')!;
    expect(getComputedStyle(text).webkitLineClamp).toBe("2");
    expect(text.textContent).toBe(message.trim());
    expect(view().queryByText("×1")).toBeNull();
    act(() => view().getByRole("button", { name: "Expand warning" }).click());
    expect(
      view().getByRole("button", { name: "Collapse warning" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(getComputedStyle(text).webkitLineClamp).toBe("none");
    expect(getComputedStyle(text).userSelect).toBe("text");
    act(() => view().getByRole("button", { name: "Collapse warning" }).click());
    expect(getComputedStyle(text).webkitLineClamp).toBe("2");
    expect(holds).toHaveLength(2);
  });

  it("reveals all warning bodies and counts consecutive identical bodies only once", () => {
    const expansion = createMessageExpansion();
    const secondText = "Connection closed Check the network logs";
    const renderCard = (renderFullContent: boolean) => (
      <MessageExpansionContext.Provider value={expansion}>
        <Notification
          itemId={firstNotice.id}
          level="warning"
          message={notificationText}
          group={mixedWarningGroup}
          renderFullContent={renderFullContent}
        />
      </MessageExpansionContext.Provider>
    );
    act(() => root.render(renderCard(false)));
    expect(view().getByText("×3")).toBeTruthy();
    expect(view().queryByText(secondText)).toBeNull();
    act(() => view().getByRole("button", { name: "Expand warnings (3)" }).click());
    expect(view().getAllByText(notificationText)).toHaveLength(1);
    expect(view().getByText("×2")).toBeTruthy();
    expect(getComputedStyle(view().getByText(secondText)).userSelect).toBe("text");
    act(() => view().getByRole("button", { name: "Collapse warnings (3)" }).click());
    expect(view().queryByText(secondText)).toBeNull();

    act(() => root.render(renderCard(true)));
    expect(findRenderedMatches(container, "network logs").map(String)).toEqual(["network logs"]);
    expect(findRenderedMatches(container, "agent status").map(String)).toEqual(["agent status"]);
    expect(expansion.isExpanded(firstNotice.id)).toBe(false);
    act(() => root.render(renderCard(false)));
    expect(view().queryByText(secondText)).toBeNull();
  });

  it("shows and highlights a match past the preview of a long single warning", () => {
    const message = "First line\nSecond line\nHidden diagnostics";
    const expansion = createMessageExpansion();
    act(() =>
      root.render(
        <MessageExpansionContext.Provider value={expansion}>
          <Notification
            itemId={firstNotice.id}
            level="warning"
            message={message}
            renderFullContent
          />
        </MessageExpansionContext.Provider>,
      ),
    );
    const text = container.querySelector<HTMLElement>('[data-message-text="true"]')!;
    expect(getComputedStyle(text).webkitLineClamp).toBe("none");
    expect(findRenderedMatches(container, "Hidden diagnostics").map(String)).toEqual([
      "Hidden diagnostics",
    ]);
    expect(expansion.isExpanded(firstNotice.id)).toBe(false);
  });
});

describe("timeline disclosures hold their row", () => {
  it("routes user message show more and show less through the row's hold", () => {
    const longText = Array.from({ length: 60 }, (_, line) => `Line ${line + 1}`).join("\n");
    const expansion = createMessageExpansion();
    const holds = mountRow(
      "message-1",
      () => view().queryByRole("button", { name: "Show less" }) !== null,
      <MessageExpansionContext.Provider value={expansion}>
        <MessagePreview itemId="message-1">
          <span style={preLine}>{longText}</span>
        </MessagePreview>
      </MessageExpansionContext.Provider>,
    );

    act(() => view().getByRole("button", { name: "Show more" }).click());
    expect(view().getByRole("button", { name: "Show less" })).toBeTruthy();

    act(() => view().getByRole("button", { name: "Show less" }).click());
    expect(view().getByRole("button", { name: "Show more" })).toBeTruthy();

    expect(holds).toEqual([
      // Show more sits under the text it opens.
      { rowId: "message-1", triggerEdge: "bottom", appliedBefore: false },
      { rowId: "message-1", triggerEdge: "bottom", appliedBefore: true },
    ]);
  });

  it("routes plan card collapse and expand through the row's hold", () => {
    const header = () => view().getByRole("button", { name: "Approved plan" });
    const isExpanded = () => header().getAttribute("aria-expanded") === "true";
    const holds = mountRow(
      "plan-1",
      isExpanded,
      <PlanCard title="Plan" text="Step one" outcome="approved" />,
    );

    act(() => header().click());
    expect(isExpanded()).toBe(false);

    act(() => header().click());
    expect(isExpanded()).toBe(true);

    expect(holds).toEqual([
      { rowId: "plan-1", triggerEdge: "top", appliedBefore: true },
      { rowId: "plan-1", triggerEdge: "top", appliedBefore: false },
    ]);
  });

  it("toggles a plan card outside a timeline row, as the pending permission card renders", () => {
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <PlanCard title="Plan" text="Step one" outcome="pending" />
        </QueryClientProvider>,
      ),
    );
    const header = () => view().getByRole("button", { name: "Plan" });
    const isExpanded = () => header().getAttribute("aria-expanded") === "true";

    act(() => header().click());
    expect(isExpanded()).toBe(false);

    act(() => header().click());
    expect(isExpanded()).toBe(true);
  });
});

function renderFileDetails() {
  return <div>File contents</div>;
}

describe("tool badge file action", () => {
  it("keeps file opening separate from the accessible disclosure button", async () => {
    let opened = 0;
    function Badge({ hasFile }: { hasFile: boolean }) {
      const [expanded, setExpanded] = React.useState(false);
      const toggle = React.useCallback(() => setExpanded(!expanded), [expanded]);
      const openFile = React.useCallback(() => {
        opened += 1;
      }, []);
      return (
        <ExpandableBadge
          label="Read"
          secondaryLabel="src/index.ts"
          isExpanded={expanded}
          onToggle={toggle}
          onOpenFile={hasFile ? openFile : undefined}
          renderDetails={renderFileDetails}
        />
      );
    }
    container.style.width = "300px";
    container.style.marginLeft = "20px";
    act(() => root.render(<Badge hasFile={false} />));
    const header = page.getByRole("button", { name: "Read src/index.ts", exact: true });
    const headerElement = view().getByRole("button", { name: /^Read src\/index\.ts$/ });
    expect(headerElement.getBoundingClientRect().width).toBeGreaterThan(260);
    await header.click({ position: { x: 220, y: 10 } });
    await expect.element(page.getByText("File contents")).toBeVisible();
    await header.click({ position: { x: 2, y: 2 } });
    await expect.element(page.getByText("File contents")).not.toBeInTheDocument();
    await header.click({ position: { x: 2, y: 2 } });
    await expect.element(page.getByText("File contents")).toBeVisible();
    await header.click({ position: { x: 220, y: 10 } });
    await expect.element(page.getByText("File contents")).not.toBeInTheDocument();
    act(() => root.render(<Badge hasFile />));
    await page.getByRole("button", { name: "Read src/index.ts", exact: true }).hover();
    const file = view().getByRole("button", { name: /^Open file$/ });
    expect(file.parentElement?.closest("button")).toBeNull();
    await page.getByRole("button", { name: "Open file", exact: true }).click();
    expect(opened).toBe(1);
    const disclosure = view().getByRole("button", { name: /^Read src\/index\.ts$/ });
    expect(view().queryByText("File contents")).toBeNull();
    await header.click({ position: { x: 220, y: 10 } });

    await expect.element(page.getByText("File contents")).toBeVisible();
    expect(opened).toBe(1);
    act(() => file.focus());
    await userEvent.keyboard("{Enter}");
    expect(opened).toBe(2);
    expect(view().getByText("File contents")).toBeTruthy();
    act(() => disclosure.focus());
    await userEvent.keyboard("{Enter}");
    expect(view().queryByText("File contents")).toBeNull();
  });
});

const longDetail = {
  type: "unknown" as const,
  input: { text: "input\n".repeat(80) },
  output: { text: "output\n".repeat(80) },
};

describe("inline tool detail height", () => {
  it("caps the complete detail, including input, output and error, to its allowance", () => {
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <ToolCallDetailsContent
            detail={longDetail}
            errorText={"error\n".repeat(80)}
            maxHeight={200}
          />
        </QueryClientProvider>,
      ),
    );
    expect(container.getBoundingClientRect().height).toBeLessThanOrEqual(200);
    expect(container.textContent).toContain("output");
    expect(container.textContent).toContain("error");
  });
});

const longShellDetail = {
  type: "shell" as const,
  command: "echo command\n".repeat(80),
  output: "output\n".repeat(80),
};

const longEditDetail = {
  type: "edit" as const,
  filePath: "example.txt",
  oldString: "old line\n".repeat(80),
  newString: "new line\n".repeat(80),
};

describe("tool detail empty state", () => {
  it("insets the empty-state text from the disclosure edge", () => {
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <ToolCallDetailsContent maxHeight={200} />
        </QueryClientProvider>,
      ),
    );
    const text = view().getByText("No additional details available");
    const style = getComputedStyle(text);
    expect(style.paddingTop).toBe("12px");
    expect(style.paddingRight).toBe("12px");
    expect(style.paddingBottom).toBe("12px");
    expect(style.paddingLeft).toBe("12px");
    const textBox = text.getBoundingClientRect();
    const containerBox = container.getBoundingClientRect();
    expect(textBox.left).toBeGreaterThanOrEqual(containerBox.left);
    expect(textBox.right).toBeLessThanOrEqual(containerBox.right);
  });
});

describe("capped tool scrolling", () => {
  it.each([longShellDetail, longEditDetail])(
    "gives a capped $type detail one vertical scroll owner",
    (detail) => {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <ToolCallDetailsContent detail={detail} maxHeight={200} />
          </QueryClientProvider>,
        ),
      );
      const verticalScrollers = Array.from(container.querySelectorAll("*")).filter((node) =>
        ["auto", "scroll"].includes(getComputedStyle(node).overflowY),
      );
      expect(verticalScrollers).toHaveLength(1);
      expect(container.getBoundingClientRect().height).toBeLessThanOrEqual(200);
    },
  );
});

function renderCopyOutput() {
  return <button type="button">Copy output</button>;
}

const searchQuery = "IANA example domains";
const queryOnlySearch = { type: "search", query: searchQuery, toolName: "web_search" } as const;

function renderSearchDetails() {
  return <ToolCallDetailsContent detail={queryOnlySearch} />;
}

function SearchBadge() {
  const [expanded, setExpanded] = React.useState(false);
  const toggle = React.useCallback(() => setExpanded((current) => !current), []);
  return (
    <ExpandableBadge
      label="Search"
      isExpanded={expanded}
      onToggle={toggle}
      renderDetails={renderSearchDetails}
    />
  );
}

describe("tool detail interaction", () => {
  it("shows the query when an expanded search has no results", async () => {
    act(() => root.render(<SearchBadge />));
    await page.getByRole("button", { name: "Search" }).click();
    await expect.element(page.getByText(searchQuery, { exact: true })).toBeVisible();
  });

  it("keeps detail controls in the tab order", async () => {
    function Badge() {
      const [expanded, setExpanded] = React.useState(true);
      const toggle = React.useCallback(() => setExpanded(!expanded), [expanded]);
      return (
        <ExpandableBadge
          label="Probe"
          isExpanded={expanded}
          onToggle={toggle}
          renderDetails={renderCopyOutput}
        />
      );
    }
    act(() => root.render(<Badge />));
    const header = view().getByRole("button", { name: "Probe" });
    act(() => header.focus());
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(view().getByRole("button", { name: "Copy output" }));
  });
});
