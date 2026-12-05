/** @vitest-environment jsdom */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import React, { type PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import appPackage from "../../package.json";
import { PluginCatalogSync } from "./catalog-sync";
import { useSetDevicePluginAllowed } from "./device-blocks";
import { pluginExecutionApprovals } from "./execution-approval";
import { pluginRegistry } from "./registry";
import * as evaluation from "./uncaught-errors";

vi.mock("@/updates/latex-distribution", () => ({ isLatexBuild: true }));
vi.mock("@/contexts/voice-context", () => {
  const audio = { play: async () => 0 };
  return { useVoiceAudioEngineOptional: () => audio };
});
vi.mock("@/runtime/host-features", () => ({
  useHostFeatureAvailability: () => true,
  useHostFeature: () => false,
}));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("./client-runtime", () => ({ createPluginClientRuntime: () => ({}) }));

afterEach(async () => {
  cleanup();
  pluginExecutionApprovals.clearHost("personal-host");
  await AsyncStorage.clear();
  vi.restoreAllMocks();
});

it("opens the catalog only on local opt-in and ignores a response delivered after revocation", async () => {
  const serverId = "personal-host";
  const client = new DaemonClient({ url: "ws://unused.test", clientId: "device-permissions" });
  const release = vi.fn(async () => {});
  const snapshot = { requestId: "catalog", subscriptionId: "catalog" };
  const observe = vi.spyOn(client, "observeEvents").mockImplementation(() => ({
    ...snapshot,
    ready: Promise.resolve(snapshot),
    subscribe(observer) {
      observer.snapshot(snapshot);
      return () => {};
    },
    release,
  }));
  const bundle = "(function() { return { default: () => () => {} }; })";
  const otherBundle = "(function() { throw new Error('unapproved plugin'); })";
  const requirements = { paseo: `>=${appPackage.version}` };
  const catalog = [
    { id: "reports", clientBundle: bundle, requirements },
    { id: "other", clientBundle: otherBundle, requirements },
  ];
  const fetch = vi.spyOn(client, "getPluginCatalog").mockResolvedValue(catalog);
  const evaluate = vi.spyOn(evaluation, "evaluatePluginSource");
  const remove = vi.spyOn(pluginRegistry, "removeHost");
  const queryClient = new QueryClient();
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={queryClient}>
        <PluginCatalogSync serverId={serverId} client={client} />
        {children}
      </QueryClientProvider>
    );
  }

  // A legacy blocked ID and a grant for a different Host do not authorize this one.
  await AsyncStorage.setItem("@paseo-latex:blocked-plugin:personal-host/other", "1");
  await AsyncStorage.setItem("@paseo-latex:allowed-plugin:another-host/reports", "1");
  const settings = renderHook(() => useSetDevicePluginAllowed(serverId, "reports"), {
    wrapper: Wrapper,
  });
  await waitFor(() => expect(pluginRegistry.getCatalogStatus(serverId)).toBe("ready"));
  expect(observe).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(evaluate).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith(serverId);

  // The official approval store cannot bypass this device's opt-in policy.
  pluginExecutionApprovals.setDecision(serverId, "reports", "approved");
  pluginRegistry.installCatalog(serverId, catalog, { client, audio: { play: async () => 0 } });
  expect(pluginRegistry.getSnapshot()).toEqual([]);
  expect(evaluate).not.toHaveBeenCalled();

  await act(() => settings.result.current.mutateAsync(true));
  await waitFor(() => expect(pluginRegistry.getSnapshot().map((p) => p.id)).toEqual(["reports"]));
  expect(observe).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  expect(evaluate).toHaveBeenCalledExactlyOnceWith(bundle, expect.any(Object));
  const [installed] = pluginRegistry.getSnapshot();
  remove.mockClear();
  await act(() => settings.result.current.mutateAsync(false));
  await waitFor(() => expect(release).toHaveBeenCalledOnce());
  expect(remove).toHaveBeenCalledWith(serverId);
  expect(installed!.lifetime.signal.aborted).toBe(true);
  expect(pluginRegistry.getSnapshot()).toEqual([]);

  const pending = Promise.withResolvers<typeof catalog>();
  fetch.mockReturnValueOnce(pending.promise);
  await act(() => settings.result.current.mutateAsync(true));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await act(() => settings.result.current.mutateAsync(false));
  await waitFor(() => expect(release).toHaveBeenCalledTimes(2));
  evaluate.mockClear();
  await act(async () => {
    pending.resolve(catalog);
    await pending.promise;
  });
  expect(pluginRegistry.getSnapshot()).toEqual([]);
  expect(evaluate).not.toHaveBeenCalled();
  expect(pluginRegistry.getCatalogStatus(serverId)).toBe("ready");
});
