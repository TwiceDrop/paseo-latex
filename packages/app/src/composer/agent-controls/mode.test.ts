import { describe, expect, it } from "vitest";
import type { AgentMode } from "@getpaseo/protocol/agent-types";
import { compareAvailableModes, resolveAgentControlsMode, resolveNextAgentModeId } from "./mode";

const PLAN_MODE = { id: "plan", label: "Plan" } satisfies AgentMode;

const MODES = [
  PLAN_MODE,
  { id: "build", label: "Build" },
  { id: "full-access", label: "Full Access" },
] satisfies AgentMode[];

describe("compareAvailableModes", () => {
  const mode = { ...PLAN_MODE, description: "Planning", icon: "plan", colorTier: "green" };

  it("accepts fresh objects, regardless of field order and absent optional fields", () => {
    expect(compareAvailableModes([mode, MODES[1]], [{ ...mode }, { ...MODES[1] }])).toBe(true);
    expect(
      compareAvailableModes([PLAN_MODE], [{ label: "Plan", id: "plan", icon: undefined }]),
    ).toBe(true);
  });

  it("detects a changed list length or mode order", () => {
    expect(compareAvailableModes(MODES, MODES.slice(0, 2))).toBe(false);
    expect(compareAvailableModes(MODES, MODES.toReversed())).toBe(false);
  });

  it.each(["id", "label", "description", "icon", "colorTier"] as const)(
    "detects a changed mode %s",
    (field) => {
      expect(compareAvailableModes([mode], [{ ...mode, [field]: "changed" }])).toBe(false);
    },
  );
});

describe("resolveAgentControlsMode", () => {
  it("uses ready mode when no controlled agent controls are provided", () => {
    expect(resolveAgentControlsMode(undefined)).toBe("ready");
  });

  it("uses draft mode when controlled agent controls are provided", () => {
    expect(
      resolveAgentControlsMode({
        providerDefinitions: [],
        selectedProvider: "codex",
        modeOptions: [],
        selectedMode: "",
        onSelectMode: () => undefined,
        models: [],
        selectedModel: "",
        effectiveModelId: "",
        onSelectModel: () => true,
        isModelLoading: false,
        modelSelectorProviders: [],
        isAllModelsLoading: false,
        onSelectProviderAndModel: () => true,
        options: {},
        onSetOption: () => undefined,
        thinkingOptions: [],
        selectedThinkingOptionId: "",
        onSelectThinkingOption: () => undefined,
        onApplyAgentProfile: () => undefined,
        metadata: {},
        onSetMetadata: () => undefined,
      }),
    ).toBe("draft");
  });
});

describe("resolveNextAgentModeId", () => {
  it("cycles from the selected mode to the next mode", () => {
    expect(resolveNextAgentModeId({ modeOptions: MODES, selectedMode: "build" })).toBe(
      "full-access",
    );
  });

  it("wraps from the last mode to the first mode", () => {
    expect(resolveNextAgentModeId({ modeOptions: MODES, selectedMode: "full-access" })).toBe(
      "plan",
    );
  });

  it("treats an empty selection as the visible first mode", () => {
    expect(resolveNextAgentModeId({ modeOptions: MODES, selectedMode: "" })).toBe("build");
  });

  it("treats a stale selection as the visible first mode", () => {
    expect(resolveNextAgentModeId({ modeOptions: MODES, selectedMode: "deleted-mode" })).toBe(
      "build",
    );
  });

  it("returns null when there are fewer than two modes", () => {
    expect(resolveNextAgentModeId({ modeOptions: [], selectedMode: "" })).toBeNull();
    expect(resolveNextAgentModeId({ modeOptions: [PLAN_MODE], selectedMode: "plan" })).toBeNull();
  });
});
