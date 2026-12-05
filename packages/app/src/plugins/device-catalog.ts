import type { PluginRegistry } from "./registry";

type Registry = Pick<
  PluginRegistry,
  "installCatalog" | "removeHost" | "getSnapshot" | "setCatalogStatus"
>;
type Install = Parameters<Registry["installCatalog"]>;

const allowedByHost = new Map<string, ReadonlySet<string>>();

export function setAllowedDevicePlugins(serverId: string, ids: readonly string[]) {
  if (ids.length) allowedByHost.set(serverId, new Set(ids));
  else allowedByHost.delete(serverId);
}

export function isDevicePluginAllowed(serverId: string, pluginId: string): boolean {
  return allowedByHost.get(serverId)?.has(pluginId) ?? false;
}

/** Retain the last Host catalog so a device preference takes effect even while disconnected. */
export function createDeviceCatalog(
  serverId: string,
  registry: Registry,
  onAllowedChanged?: (ids: readonly string[]) => void,
) {
  let allowed = new Set<string>();
  let latest: { catalog: Install[1]; options: Omit<Install[2], "replacePluginId"> } | undefined;
  function install(catalog: Install[1], options: Install[2]) {
    return registry.installCatalog(
      serverId,
      catalog.filter((plugin) => allowed.has(plugin.id)),
      options,
    );
  }
  const filtered: Registry = {
    getSnapshot: () => registry.getSnapshot(),
    setCatalogStatus: (host, status) => registry.setCatalogStatus(host, status),
    removeHost(host) {
      latest = undefined;
      registry.removeHost(host);
    },
    installCatalog(_host, catalog, options) {
      latest = { catalog, options: { client: options.client, audio: options.audio } };
      return install(catalog, options);
    },
  };
  return {
    registry: filtered,
    setAllowed(ids: readonly string[]) {
      if (ids.length === 0) {
        allowed.clear();
        onAllowedChanged?.(ids);
        filtered.removeHost(serverId);
        return;
      }
      if (ids.length === allowed.size && ids.every((id) => allowed.has(id))) return;
      allowed = new Set(ids);
      onAllowedChanged?.(ids);
      if (latest) install(latest.catalog, latest.options);
    },
  };
}
