import { isTurnBoundary } from "./turn-membership";
import type { ChatDisplay } from "@/hooks/use-settings";
import type { TimelineItemTransform } from "@/plugins/timeline/model";
import { projectPluginTimelineItems } from "@/plugins/timeline/projection";
import {
  prepareToolCallHistory,
  projectToolCallDetailLevel,
  type PreparedToolCallHistory,
  type ToolCallDetailLevel,
  type ToolCallDetailProjection,
} from "@/tool-calls/detail-level/projection";
import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import { legacyAgentNotificationToolCall } from "@getpaseo/protocol/paseo-tool-presentation/index";
import {
  isAgentToolCallItem,
  type AgentToolCallItem,
  type StreamItem,
  type UserMessageItem,
} from "@/types/stream";
import { collapseTurns, type TurnCollapse } from "./turn-collapse/model";
import type { ReadingRowReplacements } from "./reading-anchor";
import {
  createNotificationProjection,
  getNotificationGroup,
  isChatWarning,
  type NotificationGroup,
  type NotificationRowIds,
} from "./notification-groups";

interface PresentationInput {
  tail: StreamItem[];
  head: StreamItem[];
  transform: TimelineItemTransform | undefined;
  display: ChatDisplay;
  hideChatWarnings?: boolean;
  autoExpandReasoning?: boolean;
  /** User messages whose collapsed turn the reader opened. */
  expandedTurnHostIds: ReadonlySet<string>;
  isTurnActive: boolean;
  activeTurnId?: string | null;
}

export interface StreamPresentation extends ToolCallDetailProjection {
  turns: Omit<TurnCollapse, "tail">;
  readingRowReplacements: ReadingRowReplacements;
  notificationGroupsByHostId: Pick<ReadonlyMap<string, NotificationGroup>, "get">;
  /** Maps each displayed notification or group member to the row that renders it. */
  notificationRowIds: NotificationRowIds;
}

function groupedRowHosts(
  rows: readonly StreamItem[],
  groups: ToolCallDetailProjection["groupsByHostId"],
): ReadonlyMap<string, string> {
  const hosts = new Map<string, string>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (!group) continue;
    for (const call of group.run.calls) {
      if (call.id !== row.id) hosts.set(call.id, row.id);
    }
  }
  return hosts;
}

const NO_COLLAPSED_TURNS: StreamPresentation["turns"] = collapseTurns({
  tail: [],
  isLatestTurnOpen: false,
  expandedHostIds: new Set(),
  getGroupedCalls: () => undefined,
  previousSummaryRowsByHostId: new Map(),
});

function isLatestRetainedTurnOpen(
  projection: ToolCallDetailProjection,
  input: PresentationInput,
  hasLiveNoticeExtension: boolean,
): boolean {
  const lastRow = projection.tail.at(-1);
  const last = lastRow ? (getNotificationGroup(lastRow)?.items.at(-1) ?? lastRow) : null;
  // A live notice absorbed into the last retained row still provides evidence of an open turn.
  const first = projection.head[0] ?? (hasLiveNoticeExtension ? last : null);
  const activeTurnIsAnother = Boolean(
    input.activeTurnId && last?.turnId && input.activeTurnId !== last.turnId,
  );
  // A run that has not opened yet carries no ID and belongs to the next turn.
  return first
    ? !isTurnBoundary(last, first) && !activeTurnIsAnother
    : input.isTurnActive && (last?.turnId === undefined || input.activeTurnId === last.turnId);
}

const warningFreeRows = new WeakMap<StreamItem[], ReturnType<typeof omitWarningRows>>();

function omitWarningRows(source: StreamItem[]): {
  rows: StreamItem[];
  nextByWarningId: ReadonlyMap<string, string | undefined>;
} {
  const cached = warningFreeRows.get(source);
  if (cached) return cached;
  const nextByWarningId = new Map<string, string | undefined>();
  let nextId: string | undefined;
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const row = source[index]!;
    if (isChatWarning(row)) nextByWarningId.set(row.id, nextId);
    else nextId = row.id;
  }
  const rows = nextByWarningId.size ? source.filter((row) => !isChatWarning(row)) : source;
  const result = { rows, nextByWarningId };
  warningFreeRows.set(source, result);
  return result;
}

function projectWarningVisibility(tail: StreamItem[], head: StreamItem[], hide?: boolean) {
  if (!hide) return { tail, head };
  // Filter after grouping and folding. Hidden warnings still separate notification runs
  // and keep their original turn boundaries when the visible rows are computed.
  const history = omitWarningRows(tail);
  const live = omitWarningRows(head);
  return {
    tail: history.rows,
    head: live.rows,
    hidden: {
      has: (id: string) => history.nextByWarningId.has(id) || live.nextByWarningId.has(id),
      replacement: (id: string) =>
        history.nextByWarningId.has(id)
          ? (history.nextByWarningId.get(id) ?? live.rows[0]?.id ?? history.rows.at(-1)?.id)
          : (live.nextByWarningId.get(id) ?? live.rows.at(-1)?.id ?? history.rows.at(-1)?.id),
    },
  };
}

/** Source messages reach plugins before display projection. */
export function createStreamPresentation() {
  const userMessageCache = new WeakMap<UserMessageItem, UserMessageItem>();
  const legacyNotificationCache = new WeakMap<AgentToolCallItem, AgentToolCallItem>();
  const projectHistoryNotifications = createNotificationProjection();
  const projectLiveNotifications = createNotificationProjection();

  function presentUserMessage(item: UserMessageItem): UserMessageItem {
    const cached = userMessageCache.get(item);
    if (cached) return cached;

    // Recognize the complete voice envelope, including older messages without the
    // instruction suffix. Leave quoted examples and unrelated XML untouched.
    const spokenInput =
      /^\s*<spoken-input>([\s\S]*?)<\/spoken-input>(?:\s*<instruction>This message was spoken by the user\.[\s\S]*?<\/instruction>)?\s*$/.exec(
        item.text,
      );
    const projected = spokenInput ? { ...item, text: spokenInput[1].trim() } : item;
    userMessageCache.set(item, projected);
    return projected;
  }

  // COMPAT(agentNotificationMetadata): added in v0.18.1, remove after 2027-06-01.
  function presentLegacyNotification(item: AgentToolCallItem, message: AgentMessage): StreamItem {
    const cached = legacyNotificationCache.get(item);
    if (cached) return cached;
    const { agentMessage: _legacy, ...data } = item.payload.data;
    const presented: AgentToolCallItem = {
      ...item,
      payload: { source: "agent", data: { ...data, ...legacyAgentNotificationToolCall(message) } },
    };
    legacyNotificationCache.set(item, presented);
    return presented;
  }

  let historySource: StreamItem[] | undefined;
  let historyTransform: TimelineItemTransform | undefined;
  let historyNotifications = projectHistoryNotifications([]);
  let preparedTail: StreamItem[] | undefined;
  let preparedAutoExpandReasoning: boolean | undefined;
  let preparedLevel: ToolCallDetailLevel | undefined;
  let preparedHistory: PreparedToolCallHistory | null = null;
  let historyGroupHosts: ReadonlyMap<string, string> = new Map();
  let collapsedSource: StreamItem[] | undefined;
  let collapsedIsLatestTurnOpen = false;
  let collapsedExpandedHostIds: ReadonlySet<string> | undefined;
  let collapsed: TurnCollapse | undefined;
  let boundaryTail: { source: StreamItem[]; last: StreamItem; rows: StreamItem[] } | undefined;

  function presentRows(item: StreamItem): StreamItem[] {
    if (isAgentToolCallItem(item)) {
      const message = item.payload.data.agentMessage;
      if (message?.event === "message") {
        return [
          {
            kind: "user_message",
            id: item.id,
            turnId: item.turnId,
            timelineCursor: item.timelineCursor,
            timestamp: item.timestamp,
            text: message.text,
            sender: message.sender,
          },
        ];
      }
      if (message) return [presentLegacyNotification(item, message)];
    }
    return [item.kind === "user_message" ? presentUserMessage(item) : item];
  }

  function collapse(
    projection: ToolCallDetailProjection,
    input: PresentationInput,
    hasLiveNoticeExtension: boolean,
  ): ToolCallDetailProjection & Pick<StreamPresentation, "turns"> {
    if (input.display !== "collapseTurns") {
      return { ...projection, turns: NO_COLLAPSED_TURNS };
    }
    // Live text updates reach the head only, so the folded history is reused until the
    // retained rows, the latest turn's liveness, or the reader's expanded turns change.
    const isLatestTurnOpen = isLatestRetainedTurnOpen(projection, input, hasLiveNoticeExtension);
    if (
      !collapsed ||
      collapsedSource !== projection.tail ||
      collapsedIsLatestTurnOpen !== isLatestTurnOpen ||
      collapsedExpandedHostIds !== input.expandedTurnHostIds
    ) {
      collapsed = collapseTurns({
        tail: projection.tail,
        isLatestTurnOpen,
        expandedHostIds: input.expandedTurnHostIds,
        getGroupedCalls: (itemId) => projection.groupsByHostId.get(itemId)?.run.calls,
        previousSummaryRowsByHostId:
          collapsed?.summaryRowsByHostId ?? NO_COLLAPSED_TURNS.summaryRowsByHostId,
      });
      collapsedSource = projection.tail;
      collapsedIsLatestTurnOpen = isLatestTurnOpen;
      collapsedExpandedHostIds = input.expandedTurnHostIds;
    }
    const { tail, ...turns } = collapsed;
    if (turns.nestedItemIds.size === 0) return { ...projection, tail, turns };
    // Opening a turn reveals its raw calls; those rows must not become group hosts again.
    const withoutExpandedRows = (groups: StreamPresentation["groupsByHostId"]) => ({
      size: groups.size - [...turns.nestedItemIds].filter((id) => groups.has(id)).length,
      get: (id: string) => (turns.nestedItemIds.has(id) ? undefined : groups.get(id)),
      has: (id: string) => !turns.nestedItemIds.has(id) && groups.has(id),
    });
    return {
      ...projection,
      tail,
      turns,
      groupsByHostId: withoutExpandedRows(projection.groupsByHostId),
      historyGroupUpdatesByHostId: withoutExpandedRows(projection.historyGroupUpdatesByHostId),
    };
  }

  return (input: PresentationInput): StreamPresentation => {
    const level: ToolCallDetailLevel = input.display === "full" ? "detailed" : "overview";
    // Retained history is not reprojected or regrouped on each live text update.
    if (historySource !== input.tail || historyTransform !== input.transform) {
      historyNotifications = projectHistoryNotifications(
        projectPluginTimelineItems(input.tail, input.transform).flatMap(presentRows),
      );
      historySource = input.tail;
      historyTransform = input.transform;
    }
    const head: StreamItem[] = [];
    for (const item of projectPluginTimelineItems(input.head, input.transform, "streaming")) {
      const blocks = presentRows(item);
      head.push(...blocks);
    }
    const retainedNotifications = historyNotifications;
    const historyRows = retainedNotifications.rows;
    const liveNotifications = projectLiveNotifications(head, historyRows.at(-1));
    if (
      preparedTail !== historyRows ||
      preparedLevel !== level ||
      preparedAutoExpandReasoning !== input.autoExpandReasoning
    ) {
      preparedHistory = prepareToolCallHistory(level, historyRows, input.autoExpandReasoning);
      historyGroupHosts = preparedHistory
        ? groupedRowHosts(preparedHistory.grouped.tail, preparedHistory.grouped.groupsByHostId)
        : new Map();
      preparedTail = historyRows;
      preparedLevel = level;
      preparedAutoExpandReasoning = input.autoExpandReasoning;
    }
    const projection = projectToolCallDetailLevel({
      level,
      tail: historyRows,
      head: liveNotifications.rows,
      preparedHistory,
      isTurnActive: input.isTurnActive,
    });
    const updatedLast = liveNotifications.updatedPrecedingRow;
    const { tail } = projection;
    if (updatedLast && tail.at(-1)?.id === updatedLast.id) {
      if (boundaryTail?.source !== tail || boundaryTail.last !== updatedLast) {
        boundaryTail = {
          source: tail,
          last: updatedLast,
          rows: [...tail.slice(0, -1), updatedLast],
        };
      }
    } else {
      boundaryTail = undefined;
    }
    // Fold after the live notices extend their retained row so their turn boundaries
    // also take effect while the latest turn is streaming.
    const result = collapse(
      boundaryTail ? { ...projection, tail: boundaryTail.rows } : projection,
      input,
      boundaryTail !== undefined,
    );
    // Only the trailing retained group can absorb head rows. Reuse the retained
    // index across streaming updates rather than walking the full history again.
    const last = projection.tail.at(-1);
    const liveGroupHosts = groupedRowHosts(
      last ? [last, ...projection.head] : projection.head,
      projection.groupsByHostId,
    );
    const retainedGroupHosts = historyGroupHosts;
    const {
      tail: visibleTail,
      head: visibleHead,
      hidden,
    } = projectWarningVisibility(result.tail, result.head, input.hideChatWarnings);
    const getNotificationHost = (id: string) =>
      liveNotifications.rowIds.get(id) ?? retainedNotifications.rowIds.get(id);
    const notificationRowIds = {
      get(id: string) {
        const host = getNotificationHost(id);
        return host !== undefined && hidden?.has(host) ? undefined : host;
      },
    };
    return {
      ...result,
      tail: visibleTail,
      head: visibleHead,
      notificationGroupsByHostId: {
        get: (id) =>
          hidden?.has(id)
            ? undefined
            : (liveNotifications.groupsByHostId.get(id) ??
              retainedNotifications.groupsByHostId.get(id)),
      },
      notificationRowIds,
      readingRowReplacements: {
        get(id) {
          const notificationHost = getNotificationHost(id);
          if (notificationHost !== undefined && hidden?.has(notificationHost)) {
            return hidden.replacement(notificationHost);
          }
          if (notificationHost && notificationHost !== id) {
            return result.turns.hostIdByHiddenRowId.get(notificationHost) ?? notificationHost;
          }
          if (result.turns.nestedItemIds.has(id)) return undefined;
          const groupHost = liveGroupHosts.get(id) ?? retainedGroupHosts.get(id) ?? id;
          return (
            result.turns.hostIdByHiddenRowId.get(id) ??
            result.turns.hostIdByHiddenRowId.get(groupHost) ??
            (groupHost === id ? undefined : groupHost)
          );
        },
      },
    };
  };
}
