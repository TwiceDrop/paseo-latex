import { useVoiceAudioEngineOptional } from "@/contexts/voice-context";
import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { pluginListQueryKey } from "./plugin-list";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { isLatexBuild } from "@/updates/latex-distribution";
import { pluginRegistry } from "./registry";
import { syncPluginCatalog } from "./catalog-sync-model";
import { useAllowedDevicePlugins, useSyncDevicePluginWindows } from "./device-blocks";
import { createDeviceCatalog } from "./device-catalog";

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
  const queryClient = useQueryClient();
  const device = useMemo(
    () => (isLatexBuild ? createDeviceCatalog(serverId, pluginRegistry) : undefined),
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
      registry,
      onCatalogChanged: () => {
        void queryClient.invalidateQueries({ queryKey: pluginListQueryKey(serverId) });
      },
    });
  }, [audio, client, connected, serverId, supported, registry, enabled, queryClient]);
  useEffect(() => () => registry.removeHost(serverId), [registry, serverId]);
  return null;
}
