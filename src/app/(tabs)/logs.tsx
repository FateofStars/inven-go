import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import EmptyState from '@/components/EmptyState';
import { ToastBar, type ToastTone } from '@/components/ToastBar';
import { UndoButton } from '@/components/UndoButton';
import { useInventory } from '@/context/InventoryContext';
import { useSettings } from '@/context/SettingsContext';
import { formatBarcodeInText } from '@/lib/barcodeFormat';
import { formatTimestamp } from '@/lib/format';
import { formatLogDetail, type LogEntry, type LogType } from '@/lib/types';
import { formatUndoCountdown, undoRemaining } from '@/lib/undo';
import { colors, elevation, press, radius, size, space, textScale, type, weight } from '@/theme';

/**
 * 日志类型配色：`color` 给图标，`text` 给浅底上的标签文字（深档保证 4.5:1），`soft` 给图标底块。
 */
const tone: Record<
  LogType,
  { color: string; text: string; soft: string; icon: keyof typeof MaterialCommunityIcons.glyphMap }
> = {
  inbound: { color: colors.teal, text: colors.tealStrong, soft: colors.tealSoft, icon: 'tray-arrow-down' },
  outbound: { color: colors.clay, text: colors.clayStrong, soft: colors.claySoft, icon: 'tray-arrow-up' },
  create: { color: colors.navy, text: colors.navyStrong, soft: colors.navySoft, icon: 'plus-box-outline' },
  delete: { color: colors.danger, text: colors.dangerStrong, soft: colors.dangerSoft, icon: 'trash-can-outline' },
  import: { color: colors.navy, text: colors.navyStrong, soft: colors.navySoft, icon: 'database-import-outline' },
  export: { color: colors.warning, text: colors.warningStrong, soft: colors.warningSoft, icon: 'database-export-outline' },
  barcode: { color: colors.green, text: colors.greenStrong, soft: colors.greenSoft, icon: 'barcode' },
};

type TimeRange = 'all' | 'today' | 'week' | 'month';

const typeOptions: { key: LogType | 'all'; label: string }[] = [
  { key: 'all', label: '全部类型' },
  { key: 'inbound', label: '入库' },
  { key: 'outbound', label: '出库' },
  { key: 'create', label: '新增' },
  { key: 'delete', label: '删除' },
  { key: 'barcode', label: '条码更新' },
  { key: 'export', label: '导出' },
  { key: 'import', label: '导入' },
];

const timeOptions: { key: TimeRange; label: string }[] = [
  { key: 'all', label: '全部时间' },
  { key: 'today', label: '今天' },
  { key: 'week', label: '近 7 天' },
  { key: 'month', label: '近 30 天' },
];

const DAY = 24 * 60 * 60 * 1000;

function rangeStart(range: TimeRange): number {
  if (range === 'all') return 0;
  if (range === 'week') return Date.now() - 7 * DAY;
  if (range === 'month') return Date.now() - 30 * DAY;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today.getTime();
}

export default function LogsScreen() {
  const { logs, undoLog } = useInventory();
  const { settings } = useSettings();
  /** 撤回缓冲时间由设置页控制，0 表示已关闭撤回。 */
  const undoWindowMs = settings.undoWindowMs;
  const insets = useSafeAreaInsets();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<LogType | 'all'>('all');
  const [timeRange, setTimeRange] = useState<TimeRange>('all');
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  /** 当前时刻：驱动撤销倒计时刷新，到期后对应日志的撤销区自动收起。 */
  const [now, setNow] = useState(() => Date.now());
  const listRef = useRef<FlatList<LogEntry>>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  // 只存在可撤销日志时才逐秒心跳；全部到期后立刻停表，列表不再无谓重渲染。
  const hasUndoable = useMemo(
    () => logs.some((entry) => undoRemaining(entry, now, undoWindowMs) > 0),
    [logs, now, undoWindowMs],
  );

  useEffect(() => {
    if (!hasUndoable) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasUndoable]);

  const handleUndo = async (logId: string) => {
    const result = await undoLog(logId);
    setToast({ message: result.ok ? '撤销操作成功' : result.message, tone: result.ok ? 'success' : 'warning' });
  };

  // 离开本 Tab 时收起筛选面板并清空全部筛选条件，切回时直接是完整日志流水。
  useFocusEffect(
    useCallback(() => {
      // 回到本页先对齐一次时钟，避免展示早已过期的撤销入口。
      setNow(Date.now());
      return () => {
        setSearchOpen(false);
        setQuery('');
        setTypeFilter('all');
        setTimeRange('all');
      };
    }, []),
  );

  const filtering = query.trim() !== '' || typeFilter !== 'all' || timeRange !== 'all';

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const from = rangeStart(timeRange);
    return [...logs]
      .sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id))
      .filter(
        (entry) =>
          (typeFilter === 'all' || entry.type === typeFilter) &&
          entry.timestamp >= from &&
          (keyword === '' || formatLogDetail(entry).toLowerCase().includes(keyword)),
      );
  }, [logs, query, typeFilter, timeRange]);

  const reset = () => {
    setQuery('');
    setTypeFilter('all');
    setTimeRange('all');
  };

  const closeSearch = () => {
    reset();
    setSearchOpen(false);
  };

  /** 点标题平滑回到列表顶部。 */
  const scrollToTop = () => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  };

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        {searchOpen ? (
          <>
            <View style={styles.searchBox}>
              <MaterialCommunityIcons name="magnify" size={20} color={colors.muted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="输入商品名称搜索"
                placeholderTextColor={colors.muted}
                style={styles.searchInput}
                maxFontSizeMultiplier={textScale.body}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
              />
              {query.length > 0 ? (
                <Pressable
                  style={({ pressed }) => [styles.searchClear, pressed && styles.pressed]}
                  onPress={() => setQuery('')}
                  accessibilityLabel="清空搜索"
                >
                  <MaterialCommunityIcons name="close-circle" size={18} color={colors.muted} />
                </Pressable>
              ) : null}
            </View>
            <Pressable
              style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
              onPress={closeSearch}
              hitSlop={space.md}
            >
              <Text maxFontSizeMultiplier={textScale.body} style={styles.cancelText}>取消</Text>
            </Pressable>
          </>
        ) : (
          <>
            <View style={styles.titleWrap}>
              {/* 热区只包住左边的标题文字，右侧筛选按钮保持独立可点。 */}
              <Pressable
                style={({ pressed }) => [styles.titleTap, pressed && styles.pressed]}
                onPress={scrollToTop}
                accessibilityLabel="回到顶部"
              >
                <Text style={styles.title} maxFontSizeMultiplier={textScale.title}>
                  日志
                </Text>
                <Text maxFontSizeMultiplier={textScale.body} style={styles.subtitle}>
                  {filtering ? `筛选出 ${visible.length} / ${logs.length} 条` : `共 ${logs.length} 条记录`}
                </Text>
              </Pressable>
            </View>
            <Pressable
              style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]}
              onPress={() => setSearchOpen(true)}
              accessibilityLabel="搜索与筛选日志"
            >
              <MaterialCommunityIcons name="filter-variant" size={22} color={colors.ink} />
            </Pressable>
          </>
        )}
      </View>

      {searchOpen ? (
        <View style={styles.panel}>
          <View style={styles.panelHead}>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.panelTitle}>操作类型</Text>
            {filtering ? (
              <Pressable
                hitSlop={space.lg}
                style={({ pressed }) => (pressed ? styles.pressed : undefined)}
                onPress={reset}
              >
                <Text maxFontSizeMultiplier={textScale.body} style={styles.reset}>重置筛选</Text>
              </Pressable>
            ) : null}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={styles.chipRow}>
              {typeOptions.map((option) => (
                <FilterChip
                  key={option.key}
                  label={option.label}
                  active={typeFilter === option.key}
                  onPress={() => setTypeFilter(option.key)}
                />
              ))}
            </View>
          </ScrollView>

          <Text maxFontSizeMultiplier={textScale.body} style={[styles.panelTitle, styles.panelTitleSpaced]}>操作时间</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={styles.chipRow}>
              {timeOptions.map((option) => (
                <FilterChip
                  key={option.key}
                  label={option.label}
                  active={timeRange === option.key}
                  onPress={() => setTimeRange(option.key)}
                />
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}

      <FlatList
        ref={listRef}
        style={styles.list}
        contentContainerStyle={styles.content}
        data={visible}
        extraData={now}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          filtering ? (
            <EmptyState
              icon="filter-remove-outline"
              title="无符合筛选条件的日志"
              description="当前搜索词、时间段或操作类型下暂无变动记录。"
              action={{ label: '重置筛选条件', onPress: closeSearch }}
            />
          ) : (
            <EmptyState
              icon="file-document-outline"
              title="暂无出入库流水"
              description="当您执行扫码出入库、增删商品或数据备份时，详细操作记录会自动沉淀在此。"
              action={{ label: '前往扫码出入库', onPress: () => router.navigate('/') }}
            />
          )
        }
        renderItem={({ item }) => (
          <LogRow entry={item} now={now} undoWindowMs={undoWindowMs} onUndo={handleUndo} />
        )}
      />

      {toast ? <ToastBar message={toast.message} tone={toast.tone} bottom={space.xl} /> : null}
    </View>
  );
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && styles.pressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
    >
      <Text maxFontSizeMultiplier={textScale.body} style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

function LogRow({
  entry,
  now,
  undoWindowMs,
  onUndo,
}: {
  entry: LogEntry;
  now: number;
  undoWindowMs: number;
  onUndo: (logId: string) => void;
}) {
  const palette = tone[entry.type];
  const remaining = undoRemaining(entry, now, undoWindowMs);
  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <View style={[styles.iconWrap, { backgroundColor: palette.soft }]}>
          <MaterialCommunityIcons name={palette.icon} size={22} color={palette.color} />
        </View>
        <View style={styles.body}>
          <View style={styles.rowHead}>
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.badge, { color: palette.text }]}>{typeLabel(entry.type)}</Text>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.time}>{formatTimestamp(entry.timestamp)}</Text>
          </View>
          <Text maxFontSizeMultiplier={textScale.body} style={styles.detail}>{formatBarcodeInText(formatLogDetail(entry))}</Text>
        </View>
      </View>
      {/* 可撤销时卡片向下延伸一块：左侧倒计时、右下角撤销按钮，到期后整块收起。 */}
      {remaining > 0 ? (
        <View style={styles.undoBar}>
          <Text maxFontSizeMultiplier={textScale.body} style={styles.countdown}>
            {`可在 ${formatUndoCountdown(remaining)} 内撤销操作`}
          </Text>
          <UndoButton onPress={() => void onUndo(entry.id)} />
        </View>
      ) : null}
    </View>
  );
}

function typeLabel(type: LogType): string {
  const option = typeOptions.find((item) => item.key === type);
  return option ? option.label : type;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
  },
  titleWrap: {
    flex: 1,
  },
  /** 点击热区贴合标题文本宽度，不向右侧筛选按钮方向延展。 */
  titleTap: {
    alignSelf: 'flex-start',
  },
  title: {
    ...type.display,
    color: colors.ink,
    fontWeight: weight.bold,
  },
  subtitle: {
    marginTop: space.xs,
    ...type.caption,
    color: colors.muted,
    fontWeight: weight.regular,
  },
  searchButton: {
    width: size.touch,
    height: size.touch,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
    ...elevation.card,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    height: size.touch,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    // 输入框读作「内凹」而不是凸起按钮：细描边定位边界，不再叠卡片阴影。
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  searchInput: {
    flex: 1,
    padding: 0,
    color: colors.ink,
    ...type.body,
  },
  /** 清空键做成 44×44 热区，视觉上仍贴着输入框右侧内边距。 */
  searchClear: {
    width: size.touch,
    height: size.touch,
    marginRight: -space.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancel: {
    paddingHorizontal: space.xs,
  },
  cancelText: {
    color: colors.tealStrong,
    ...type.body,
    fontWeight: weight.bold,
  },
  pressed: {
    opacity: press.opacity,
  },
  panel: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    marginHorizontal: space.lg,
    marginBottom: space.md,
    ...elevation.card,
  },
  panelHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  panelTitle: {
    color: colors.ink,
    ...type.caption,
    fontWeight: weight.bold,
  },
  panelTitleSpaced: {
    marginTop: space.lg,
  },
  reset: {
    color: colors.tealStrong,
    ...type.caption,
    fontWeight: weight.bold,
  },
  chipRow: {
    flexDirection: 'row',
    gap: space.sm,
    paddingTop: space.md,
    paddingRight: space.xs,
  },
  chip: {
    height: size.touch,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipActive: {
    backgroundColor: colors.tealSoft,
  },
  chipText: {
    color: colors.muted,
    ...type.body,
    fontWeight: weight.regular,
  },
  chipTextActive: {
    color: colors.tealStrong,
    fontWeight: weight.bold,
  },
  list: {
    flex: 1,
  },
  content: {
    // 页边距交给内容区：列表本身铺满全宽，滚动条才会贴屏幕右缘，与库存管理页一致。
    paddingHorizontal: space.lg,
    gap: space.sm,
    flexGrow: 1,
    paddingBottom: space.xl,
  },
  row: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: space.lg,
    ...elevation.card,
  },
  rowMain: {
    flexDirection: 'row',
    gap: space.md,
  },
  /** 撤销区：细分割线之上，左倒计时、右按钮，让卡片在可撤销期间自然向下延伸。 */
  undoBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    marginTop: space.md,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  countdown: {
    flexShrink: 1,
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
    fontVariant: ['tabular-nums'],
  },
  iconWrap: {
    width: size.iconTile,
    height: size.iconTile,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    gap: space.xs,
  },
  rowHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
  },
  badge: {
    ...type.caption,
    fontWeight: weight.bold,
  },
  time: {
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
    fontVariant: ['tabular-nums'],
  },
  detail: {
    color: colors.ink,
    ...type.body,
    fontWeight: weight.regular,
  },
});
