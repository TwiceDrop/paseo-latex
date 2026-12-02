import { describe, expect, it } from "vitest";
import type { AgentScreenMissingState } from "@/hooks/use-agent-screen-state-machine";
import {
  clearHistorySyncErrorAfterSuccessfulSync,
  reconcileMissingAgentStateWithPresentAgent,
  sameAgentProjectPlacement,
} from "./agent-panel-load-state";

describe("reconcileMissingAgentStateWithPresentAgent", () => {
  it("clears lookup-only states once the agent record is present", () => {
    expect(reconcileMissingAgentStateWithPresentAgent({ kind: "resolving" })).toEqual({
      kind: "idle",
    });
    expect(
      reconcileMissingAgentStateWithPresentAgent({
        kind: "not_found",
        message: "Agent not found: agent-1",
      }),
    ).toEqual({ kind: "idle" });
  });

  it("preserves history sync errors while the agent record is present", () => {
    const state: AgentScreenMissingState = {
      kind: "error",
      message: "Failed to get logs: session is archived",
    };

    expect(reconcileMissingAgentStateWithPresentAgent(state)).toBe(state);
  });
});

describe("clearHistorySyncErrorAfterSuccessfulSync", () => {
  it("clears a sync error after a later successful refresh", () => {
    expect(
      clearHistorySyncErrorAfterSuccessfulSync({
        kind: "error",
        message: "Failed to get logs: session is archived",
      }),
    ).toEqual({ kind: "idle" });
  });

  it("leaves non-error states alone", () => {
    const state: AgentScreenMissingState = { kind: "resolving" };

    expect(clearHistorySyncErrorAfterSuccessfulSync(state)).toBe(state);
  });
});

describe("sameAgentProjectPlacement", () => {
  const placement = {
    projectKey: "project",
    projectName: "Paseo",
    workspaceName: "main",
    checkout: {
      cwd: "/repo",
      isGit: true,
      currentBranch: "main",
      remoteUrl: null,
      worktreeRoot: "/repo",
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    },
  } as const;

  it("keeps a selection stable across equivalent agent snapshots", () => {
    expect(
      sameAgentProjectPlacement(placement, { ...placement, checkout: { ...placement.checkout } }),
    ).toBe(true);
  });

  it("reports changes to placement and checkout independently", () => {
    expect(sameAgentProjectPlacement(placement, null)).toBe(false);
    expect(sameAgentProjectPlacement(placement, { ...placement, workspaceName: "work" })).toBe(
      false,
    );
    expect(
      sameAgentProjectPlacement(placement, {
        ...placement,
        checkout: { ...placement.checkout, currentBranch: "release" },
      }),
    ).toBe(false);
  });
});
