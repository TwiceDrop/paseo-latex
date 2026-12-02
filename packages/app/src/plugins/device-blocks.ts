import AsyncStorage from "@react-native-async-storage/async-storage";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { isWeb } from "@/constants/platform";
import { useFetchQuery } from "@/data/query";
import { isLatexBuild } from "@/updates/latex-distribution";

const queryKey = (serverId: string) => ["latex-device-allowed-plugins", serverId] as const;
// Old block-list entries never grant permission to run a plugin.
const storagePrefix = (serverId: string) =>
  `@paseo-latex:allowed-plugin:${encodeURIComponent(serverId)}/`;

export function useAllowedDevicePlugins(serverId: string) {
  const prefix = storagePrefix(serverId);
  return useFetchQuery({
    queryKey: queryKey(serverId),
    queryFn: async () =>
      (await AsyncStorage.getAllKeys())
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
    enabled: isLatexBuild,
    networkMode: "always",
    dataShape: "value",
    immutableWhen: () => true,
  });
}

/** Electron windows share storage, but each has its own query cache. */
export function useSyncDevicePluginWindows(serverId: string) {
  const client = useQueryClient();
  useEffect(() => {
    if (!isLatexBuild || !isWeb || typeof window === "undefined") return;
    const prefix = storagePrefix(serverId);
    function changed(event: StorageEvent) {
      if (
        event.storageArea === window.localStorage &&
        (event.key === null || event.key.startsWith(prefix))
      ) {
        void client.invalidateQueries({ queryKey: queryKey(serverId) });
      }
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [client, serverId]);
}

export function useSetDevicePluginAllowed(serverId: string, pluginId: string) {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    scope: { id: storagePrefix(serverId) + pluginId },
    mutationFn: async (allowed: boolean) => {
      const key = storagePrefix(serverId) + pluginId;
      if (allowed) await AsyncStorage.setItem(key, "1");
      else await AsyncStorage.removeItem(key);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: queryKey(serverId) }),
  });
}
