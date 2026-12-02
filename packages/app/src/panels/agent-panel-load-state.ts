import type { ProjectPlacementPayload } from "@getpaseo/protocol/messages";
import { shallow } from "zustand/shallow";
import type { AgentScreenMissingState } from "@/hooks/use-agent-screen-state-machine";

export function reconcileMissingAgentStateWithPresentAgent(
  state: AgentScreenMissingState,
): AgentScreenMissingState {
  if (state.kind === "resolving" || state.kind === "not_found") {
    return { kind: "idle" };
  }
  return state;
}

export function clearHistorySyncErrorAfterSuccessfulSync(
  state: AgentScreenMissingState,
): AgentScreenMissingState {
  if (state.kind === "error") {
    return { kind: "idle" };
  }
  return state;
}

export function sameAgentProjectPlacement(
  left: ProjectPlacementPayload | null,
  right: ProjectPlacementPayload | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.projectKey === right.projectKey &&
      left.projectName === right.projectName &&
      left.workspaceName === right.workspaceName &&
      shallow(left.checkout, right.checkout))
  );
}
