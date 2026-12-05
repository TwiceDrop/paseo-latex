import { useVoiceAudioEngineOptional } from "@/contexts/voice-context";
import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { pluginListQueryKey } from "./plugin-list";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useHostFeature, useHostFeatureAvailability } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { pluginExecutionApprovals } from "./execution-approval";
import { isLatexBuild } from "@/updates/latex-distribution";
import { pluginRegistry } from "./registry";
import { syncPluginCatalog } from "./catalog-sync-model";
import { useAllowedDevicePlugins, useSyncDevicePluginWindows } from "./device-blocks";
import { createDeviceCatalog, setAllowedDevicePlugins } from "./device-catalog";

export function PluginCatalogSync({
  serverId,
  client,
}: {
  serverId: string;
  client: DaemonClient;
}) {
  const audio = useVoiceAudioEngineOptional();
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeatureAvailability(serverId, "plugins");
  const supportsProviderSnapshots = useHostFeature(serverId, "providersSnapshot");
  const pluginManagementSupported = useHostFeature(serverId, "pluginManagement");
  const queryClient = useQueryClient();
  const device = useMemo(
    () =>
      isLatexBuild
        ? createDeviceCatalog(serverId, pluginRegistry, (ids) =>
            setAllowedDevicePlugins(serverId, ids),
          )
        : undefined,
    [serverId],
  );
  useSyncDevicePluginWindows(serverId);
  const permissions = useAllowedDevicePlugins(serverId);
  const allowed = permissions.isSuccess ? permissions.data : undefined;
  const registry = device?.registry ?? pluginRegistry;
  const enabled = !device || Boolean(allowed?.length);
  useEffect(() => {
    if (!device) return;
    device.setAllowed(allowed ?? []);
    if (!enabled && !permissions.isPending) {
      registry.setCatalogStatus(serverId, permissions.isError ? "error" : "ready");
    }
  }, [allowed, device, enabled, permissions.isError, permissions.isPending, registry, serverId]);
  useEffect(() => {
    if (!enabled) return;
    return syncPluginCatalog({
      serverId,
      client,
      audio,
      connected,
      supported,
      supportsProviderSnapshots,
      pluginManagementSupported,
      registry,
      approvals: device ? undefined : pluginExecutionApprovals,
      onCatalogChanged: () => {
        void queryClient.invalidateQueries({ queryKey: pluginListQueryKey(serverId) });
      },
    });
  }, [
    audio,
    client,
    connected,
    device,
    enabled,
    pluginManagementSupported,
    queryClient,
    registry,
    serverId,
    supported,
    supportsProviderSnapshots,
  ]);
  useEffect(
    () => () => {
      if (device) device.setAllowed([]);
      else {
        pluginExecutionApprovals.clearHostPending(serverId);
        registry.removeHost(serverId);
      }
    },
    [device, registry, serverId],
  );
  return null;
}
