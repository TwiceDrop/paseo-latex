/**
 * @vitest-environment jsdom
 */
import React from "react";
import { usePathname } from "expo-router";
import * as layout from "@/stores/workspace-layout-store";
import * as sessions from "@/stores/session-store";
import { PluginCommandCenterActions } from "./command-center/registration";
import { render, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("./evaluate", () => ({
  runPluginClientBundle: vi.fn(),
}));
vi.mock("./client-runtime", () => ({
  createPluginClientRuntime: vi.fn(),
}));

import { usePluginInstallations } from "./registry";

it("keeps plugin installation selections stable while the registry is unchanged", () => {
  const { result, rerender } = renderHook(() => usePluginInstallations("missing-plugin"));
  const initialInstallations = result.current;

  rerender();

  expect(result.current).toBe(initialInstallations);
});

it("does not subscribe the command center to navigation, layout or sessions with an empty registry", () => {
  const pathname = vi.mocked(usePathname);
  pathname.mockClear();
  const layoutHook = vi.spyOn(layout, "useWorkspaceLayoutStore");
  const sessionHook = vi.spyOn(sessions, "useSessionStore");
  try {
    const view = render(<PluginCommandCenterActions />);
    expect(pathname).not.toHaveBeenCalled();
    expect(layoutHook).not.toHaveBeenCalled();
    expect(sessionHook).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    layoutHook.mockRestore();
    sessionHook.mockRestore();
  }
});
