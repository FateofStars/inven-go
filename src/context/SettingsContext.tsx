import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

import {
  DEFAULT_SETTINGS,
  loadSettings,
  persistSettings,
  type AppSettings,
  type QuickStartPage,
} from '@/lib/settings';

type SettingsContextValue = {
  ready: boolean;
  settings: AppSettings;
  setUndoWindow: (ms: number) => void;
  /** 只切换开关；已记住的启动页会保留，供下次开启时回填。 */
  setQuickStartEnabled: (enabled: boolean) => void;
  /** 选中启动页；功能关闭时直接点选选项会同时开启功能。 */
  selectQuickStartPage: (page: QuickStartPage) => void;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const loaded = await loadSettings();
        if (active) setSettings(loaded);
      } finally {
        if (active) setReady(true);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  // 首帧加载完成后再落盘，避免把默认值覆盖到已存储的设置上。
  useEffect(() => {
    if (!ready) return;
    void persistSettings(settings).catch(() => undefined);
  }, [settings, ready]);

  const setUndoWindow = useCallback((undoWindowMs: number) => {
    setSettings((current) => ({ ...current, undoWindowMs }));
  }, []);

  const setQuickStartEnabled = useCallback((enabled: boolean) => {
    setSettings((current) =>
      enabled
        ? { ...current, quickStartEnabled: true, quickStartPage: current.quickStartPage ?? 'inbound' }
        : { ...current, quickStartEnabled: false },
    );
  }, []);

  const selectQuickStartPage = useCallback((page: QuickStartPage) => {
    setSettings((current) => ({ ...current, quickStartEnabled: true, quickStartPage: page }));
  }, []);

  const value: SettingsContextValue = {
    ready,
    settings,
    setUndoWindow,
    setQuickStartEnabled,
    selectQuickStartPage,
  };

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings 必须在 SettingsProvider 内使用');
  return value;
}
