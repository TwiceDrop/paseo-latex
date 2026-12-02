import { useMemo } from "react";
import { useInstalledPlugins } from "../registry";
import { transformTimelineItem, type TimelineItemTransform } from "./model";

export type { InstalledPluginTimelineItem, TimelineItemTransform } from "./model";
export { PluginTimelineItemView } from "./view";

export function useInstalledTimelineTransform(serverId: string): TimelineItemTransform | undefined {
  const installed = useInstalledPlugins();
  return useMemo(() => {
    const plugins = installed.filter(
      (plugin) => plugin.serverId === serverId && plugin.timelineTransformers.length > 0,
    );
    if (plugins.length === 0) return undefined;
    const itemTypes = new Set(
      plugins.flatMap((plugin) => plugin.timelineTransformers.map(({ query }) => query.itemType)),
    );
    const transform: TimelineItemTransform = (input) =>
      transformTimelineItem({ ...input, plugins });
    return Object.assign(transform, { itemTypes });
  }, [installed, serverId]);
}
