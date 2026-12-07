import type { LogEntry } from '@/lib/types';

export type UndoWindowKey = 'off' | '3m' | '15m';

/**
 * 撤回缓冲时间的三档：0 表示关闭撤回。
 * 关掉撤回后，日志页与商品详情页的提示条都不再提供撤销入口。
 */
export const UNDO_WINDOW_OPTIONS: { key: UndoWindowKey; ms: number; label: string }[] = [
  { key: 'off', ms: 0, label: '关闭' },
  { key: '3m', ms: 3 * 60 * 1000, label: '3分钟' },
  { key: '15m', ms: 15 * 60 * 1000, label: '15分钟' },
];

export const DEFAULT_UNDO_WINDOW_MS = 3 * 60 * 1000;

export function isUndoWindow(ms: number): boolean {
  return UNDO_WINDOW_OPTIONS.some((option) => option.ms === ms);
}

/** 该条日志当前剩余的可撤销时长；不可撤销、已过期或功能关闭时为 0。 */
export function undoRemaining(entry: LogEntry, now: number, windowMs: number): number {
  if (!entry.undo || windowMs <= 0) return 0;
  return Math.max(0, entry.timestamp + windowMs - now);
}

/** 倒计时展示为 mm:ss，向上取整避免最后一秒提前消失。 */
export function formatUndoCountdown(remaining: number): string {
  const total = Math.max(0, Math.ceil(remaining / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
