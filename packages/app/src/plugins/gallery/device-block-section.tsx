import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useAllowedDevicePlugins, useSetDevicePluginAllowed } from "../device-blocks";

export function DeviceBlockSection({ serverId, pluginId }: { serverId: string; pluginId: string }) {
  const { t } = useTranslation();
  const allowed = useAllowedDevicePlugins(serverId);
  const save = useSetDevicePluginAllowed(serverId, pluginId);
  const { refetch } = allowed;
  const retry = useCallback(() => void refetch(), [refetch]);
  const label = t("settings.plugins.gallery.device.allow");
  const hint = t("settings.plugins.gallery.device.hint");
  return (
    <SettingsSection title={t("settings.about.thisDevice")}>
      <SettingsCard>
        {allowed.isError ? (
          <SettingsRow label={label} error={allowed.error.message}>
            <Button variant="outline" onPress={retry}>
              {t("common.actions.retry")}
            </Button>
          </SettingsRow>
        ) : (
          <SettingsSwitch
            label={label}
            hint={hint}
            value={allowed.data?.includes(pluginId) ?? false}
            disabled={!allowed.data || save.isPending}
            onValueChange={save.mutate}
            error={save.error?.message}
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
