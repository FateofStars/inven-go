import AsyncStorage from '@react-native-async-storage/async-storage';

import { DEFAULT_UNDO_WINDOW_MS, isUndoWindow } from '@/lib/undo';

/** App 启动时自动进入的页面（与扫码页的 mode 一一对应）。 */
export type QuickStartPage = 'inbound' | 'outbound' | 'query';

export type AppSettings = {
  /** 撤回缓冲时间（毫秒），0 表示关闭撤回。 */
  undoWindowMs: number;
  /** 快捷启动开关；关闭时仍保留 `quickStartPage` 作为下次开启的默认选择。 */
  quickStartEnabled: boolean;
  /** 用户最近一次选中的启动页；从未选择过为 null。 */
  quickStartPage: QuickStartPage | null;
};

export const SETTINGS_KEY = 'inventory.settings.v1';

export const DEFAULT_SETTINGS: AppSettings = {
  undoWindowMs: DEFAULT_UNDO_WINDOW_MS,
  quickStartEnabled: false,
  quickStartPage: null,
};

export function isQuickStartPage(value: unknown): value is QuickStartPage {
  return value === 'inbound' || value === 'outbound' || value === 'query';
}

/** 读取本机设置；任何字段缺失或非法都回落到默认值，保证老版本升级后可用。 */
export async function loadSettings(): Promise<AppSettings> {
  const raw = await AsyncStorage.getItem(SETTINGS_KEY);
  if (!raw) return DEFAULT_SETTINGS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SETTINGS;
    const record = parsed as Record<string, unknown>;
    const undoWindowMs =
      typeof record.undoWindowMs === 'number' && isUndoWindow(record.undoWindowMs)
        ? record.undoWindowMs
        : DEFAULT_SETTINGS.undoWindowMs;
    const quickStartEnabled = record.quickStartEnabled === true;
    const quickStartPage = isQuickStartPage(record.quickStartPage) ? record.quickStartPage : null;
    return {
      undoWindowMs,
      quickStartEnabled,
      // 开启但没记过页面时按首次开启处理：默认入库扫描。
      quickStartPage: quickStartEnabled ? quickStartPage ?? 'inbound' : quickStartPage,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function persistSettings(settings: AppSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
