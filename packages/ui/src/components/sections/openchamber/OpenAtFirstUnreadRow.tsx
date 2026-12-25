import { SettingsCheckboxRow } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { updateDesktopSettings } from '@/lib/persistence';
import { useUIStore } from '@/stores/useUIStore';

export function OpenAtFirstUnreadRow() {
  const { t } = useI18n();
  const checked = useUIStore((state) => state.openAtFirstUnreadReply);
  const setChecked = useUIStore((state) => state.setOpenAtFirstUnreadReply);
  return (
    <SettingsCheckboxRow
      checked={checked}
      onChange={(enabled) => {
        setChecked(enabled);
        void updateDesktopSettings({ openAtFirstUnreadReply: enabled });
      }}
      label={t('settings.openchamber.visual.field.openAtFirstUnreadReply')}
      ariaLabel={t('settings.openchamber.visual.field.openAtFirstUnreadReply')}
      info={t('settings.openchamber.visual.field.openAtFirstUnreadReplyInfo')}
      settingsItem="chat.open-at-first-unread"
    />
  );
}
