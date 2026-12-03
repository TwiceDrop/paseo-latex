import { TriangleAlert } from "lucide-react-native";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  controlSizingForLayout,
  toolbarGlyphsFor,
  toolbarSlot,
} from "@/components/ui/control-geometry";
import { foregroundIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useAppSettings } from "@/hooks/use-settings";
import { usePendingRun } from "./composer-control";

const WarningGlyph = withUnistyles(TriangleAlert);

export function ChatWarningsToggle() {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const glyph = toolbarGlyphsFor(controlSizingForLayout(compact)).icon;
  const { settings, isLoading, updateSettings } = useAppSettings();
  const { pending, run } = usePendingRun();
  const hidden = settings.hideChatWarnings;
  const toggle = useCallback(() => {
    run(() => updateSettings(({ hideChatWarnings }) => ({ hideChatWarnings: !hideChatWarnings })));
  }, [run, updateSettings]);

  return (
    <ToolbarButton
      testID="composer-chat-warnings"
      label={t(hidden ? "composer.warningVisibility.show" : "composer.warningVisibility.hide")}
      tooltipSide="top"
      selected={hidden}
      compact={compact}
      round
      style={styles.button}
      disabled={isLoading || pending}
      onPress={toggle}
    >
      <WarningGlyph
        size={glyph.size}
        strokeWidth={glyph.strokeWidth}
        uniProps={
          hidden || glyph.tone === "muted" ? mutedIconColorMapping : foregroundIconColorMapping
        }
      />
    </ToolbarButton>
  );
}

const styles = StyleSheet.create({
  button: toolbarSlot(),
});
