import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { PillRow } from '@/components/PillRow';
import { ToastBar } from '@/components/ToastBar';
import { getAppVersion } from '@/constants/appInfo';
import { useInventory } from '@/context/InventoryContext';
import { useSettings } from '@/context/SettingsContext';
import type { QuickStartPage } from '@/lib/settings';
import { UNDO_WINDOW_OPTIONS, type UndoWindowKey } from '@/lib/undo';
import { colors, elevation, press, radius, size, space, textScale, type, weight } from '@/theme';

const quickStartOptions: { key: QuickStartPage; label: string }[] = [
  { key: 'inbound', label: '入库扫描' },
  { key: 'outbound', label: '出库扫描' },
  { key: 'query', label: '库存查询' },
];

export default function SettingsScreen() {
  const { products, logs, databases, activeDatabaseId } = useInventory();
  const { settings, setUndoWindow, setQuickStartEnabled, selectQuickStartPage } = useSettings();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  const activeName = databases.find((item) => item.id === activeDatabaseId)?.name ?? '';

  const undoKey =
    UNDO_WINDOW_OPTIONS.find((option) => option.ms === settings.undoWindowMs)?.key ?? '3m';
  const rememberedPage = settings.quickStartPage ?? 'inbound';
  const rememberedLabel =
    quickStartOptions.find((option) => option.key === rememberedPage)?.label ?? '入库扫描';

  const handleUndoWindow = (key: UndoWindowKey) => {
    const option = UNDO_WINDOW_OPTIONS.find((item) => item.key === key);
    if (!option || option.ms === settings.undoWindowMs) return;
    setUndoWindow(option.ms);
    setToast(`撤回时间已成功设置为${option.label}`);
  };

  const handleQuickStartToggle = (next: boolean) => {
    setQuickStartEnabled(next);
    setToast(next ? `将在下次开启App时进入“${rememberedLabel}”` : '快捷启动已关闭');
  };

  const handleQuickStartPage = (page: QuickStartPage) => {
    // 关闭状态下直接点选选项＝开启功能并选中该页，省去先开开关的一步。
    selectQuickStartPage(page);
    const label = quickStartOptions.find((option) => option.key === page)?.label ?? '';
    setToast(`将在下次开启App时进入“${label}”`);
  };

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <View style={styles.titleWrap}>
          <Text style={styles.title} maxFontSizeMultiplier={textScale.title}>
            设置
          </Text>
          <Text maxFontSizeMultiplier={textScale.body} style={styles.subtitle}>软件数据管理</Text>
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
        <View style={styles.summary}>
          <Text maxFontSizeMultiplier={textScale.body} style={styles.summaryLabel}>{`当前数据库：${activeName}`}</Text>
          <Text style={styles.summaryValue} maxFontSizeMultiplier={textScale.title}>
            {products.length} 个商品 · {logs.length} 条日志
          </Text>
          <Text maxFontSizeMultiplier={textScale.body} style={styles.summaryHint}>库存、条码关系和全部日志都保存在这台设备上。</Text>
        </View>

        <View style={styles.actions}>
          <PillRow
            icon="database-outline"
            color={colors.green}
            titleColor={colors.greenStrong}
            soft={colors.greenSoft}
            title="数据库管理"
            text="查看、管理及切换数据库"
            onPress={() => router.push('/database')}
          />

          <View style={styles.card}>
            <View style={styles.cardHead}>
              <View style={styles.iconTile}>
                <MaterialCommunityIcons name="undo" size={22} color={colors.green} />
              </View>
              <View style={styles.cardText}>
                <Text maxFontSizeMultiplier={textScale.title} style={styles.cardTitle}>撤回时间设置</Text>
                <Text maxFontSizeMultiplier={textScale.body} style={styles.cardSubtitle}>
                  设置每次操作可以撤销的缓冲时间
                </Text>
              </View>
            </View>
            <View style={styles.divider} />
            <OptionRow options={UNDO_WINDOW_OPTIONS} selectedKey={undoKey} onSelect={handleUndoWindow} />
          </View>

          <View style={styles.card}>
            <View style={styles.cardHead}>
              <View style={styles.iconTile}>
                <QuickStartIcon />
              </View>
              <View style={styles.cardText}>
                <Text maxFontSizeMultiplier={textScale.title} style={styles.cardTitle}>快捷启动</Text>
                <Text maxFontSizeMultiplier={textScale.body} style={styles.cardSubtitle}>
                  设置每次启动App时自动进入的页面
                </Text>
              </View>
              {/* 热区只包住开关本身（外加 8dp），不与下方选项按钮的点击区域重叠。 */}
              <Pressable
                style={styles.switchTap}
                onPress={() => handleQuickStartToggle(!settings.quickStartEnabled)}
                hitSlop={space.sm}
                accessibilityRole="switch"
                accessibilityLabel="快捷启动"
                accessibilityState={{ checked: settings.quickStartEnabled }}
              >
                <View pointerEvents="none">
                  <Switch
                    value={settings.quickStartEnabled}
                    pointerEvents="none"
                    trackColor={{ false: colors.line, true: colors.green }}
                    thumbColor={colors.white}
                    ios_backgroundColor={colors.line}
                  />
                </View>
              </Pressable>
            </View>
            <View style={styles.divider} />
            <OptionRow
              options={quickStartOptions}
              selectedKey={settings.quickStartEnabled ? rememberedPage : null}
              onSelect={handleQuickStartPage}
              checkPlacement="gap"
            />
          </View>

          <PillRow
            icon="information-outline"
            color={colors.warning}
            titleColor={colors.warningStrong}
            soft={colors.warningSoft}
            title="关于"
            text={`版本号：${getAppVersion()}`}
            onPress={() => router.push('/about')}
          />
        </View>
      </ScrollView>

      {toast ? <ToastBar message={toast} tone="success" bottom={space.xl} /> : null}
    </View>
  );
}

/**
 * 三档等宽选项：未选中为灰底灰字，选中为浅绿底深绿字。
 * 勾选图标绝对定位在文字左侧，不占布局宽度，文字始终精确居中。
 */
function OptionRow<K extends string>({
  options,
  selectedKey,
  onSelect,
  checkPlacement = 'text',
}: {
  options: readonly { key: K; label: string }[];
  selectedKey: K | null;
  onSelect: (key: K) => void;
  /** 勾选图标位置：贴着文字（默认），或居中于「按钮左缘 → 文字左缘」的空白区。 */
  checkPlacement?: 'text' | 'gap';
}) {
  const inGap = checkPlacement === 'gap';
  return (
    <View style={styles.options}>
      {options.map((option) => {
        const active = option.key === selectedKey;
        return (
          <Pressable
            key={option.key}
            style={({ pressed }) => [styles.option, active && styles.optionActive, pressed && styles.pressed]}
            onPress={() => onSelect(option.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <View style={[styles.optionLabel, inGap && styles.optionLabelWide]}>
              {inGap ? (
                <View style={styles.gapSlot} pointerEvents="none">
                  {active ? (
                    <MaterialCommunityIcons name="check" size={14} color={colors.greenStrong} />
                  ) : null}
                </View>
              ) : active ? (
                <View style={styles.checkAnchor} pointerEvents="none">
                  <MaterialCommunityIcons name="check" size={14} color={colors.greenStrong} />
                </View>
              ) : null}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={textScale.body}
                style={[styles.optionText, active && styles.optionTextActive]}
              >
                {option.label}
              </Text>
              {inGap ? <View style={styles.gapSlot} /> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 快捷启动图标：绿色空心圆 + 三个依次向上排列的 ^ 箭头。 */
function QuickStartIcon() {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24">
      <Circle cx={12} cy={12} r={9.4} stroke={colors.green} strokeWidth={1.6} fill="none" />
      <Path
        d="M8.6 9.6 L12 6.2 L15.4 9.6"
        stroke={colors.green}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Path
        d="M8.6 13.6 L12 10.2 L15.4 13.6"
        stroke={colors.green}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Path
        d="M8.6 17.6 L12 14.2 L15.4 17.6"
        stroke={colors.green}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  );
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
  scroll: {
    flex: 1,
  },
  body: {
    paddingHorizontal: space.lg,
    paddingBottom: space.xl,
    // 摘要与操作列表属于两套功能：模块间距（24）明显大于列表内部间距（12）。
    gap: space.xl,
  },
  /** 摘要只读信息不再是页面最重的一块：浅底 + 细线，让下方的操作列表先被看到。 */
  summary: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.xl,
    gap: space.sm,
  },
  summaryLabel: {
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
  },
  summaryValue: {
    color: colors.ink,
    ...type.title,
    fontWeight: weight.bold,
    fontVariant: ['tabular-nums'],
  },
  summaryHint: {
    color: colors.muted,
    ...type.body,
    fontWeight: weight.regular,
  },
  actions: {
    gap: space.md,
  },
  /** 设置卡片：上半部分功能介绍与 PillRow 同构，下半部分为三档等宽选项。 */
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: space.lg,
    ...elevation.card,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  iconTile: {
    width: size.iconTile,
    height: size.iconTile,
    borderRadius: radius.md,
    backgroundColor: colors.greenSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardText: {
    flex: 1,
    gap: space.xs,
  },
  cardTitle: {
    ...type.title,
    color: colors.greenStrong,
    fontWeight: weight.bold,
  },
  cardSubtitle: {
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginVertical: space.md,
  },
  options: {
    flexDirection: 'row',
    gap: space.sm,
  },
  option: {
    flex: 1,
    minHeight: size.touch,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionActive: {
    backgroundColor: colors.greenSoft,
  },
  optionLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  /** 撑满按钮：左右两块等分空白，中间的选项文字自然保持居中。 */
  optionLabelWide: {
    alignSelf: 'stretch',
  },
  /** 右侧是同样宽度的空白占位，保证文字不被勾选图标挤偏。 */
  gapSlot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionText: {
    color: colors.muted,
    ...type.body,
    fontWeight: weight.regular,
  },
  optionTextActive: {
    color: colors.greenStrong,
    fontWeight: weight.bold,
  },
  /**
   * 勾选图标的锚点：宽 18、左外边距 -18，净占宽为 0。
   * 因此文字仍以按钮中心为基准精确居中，图标则贴在文字左缘外侧（间隔 4）。
   */
  checkAnchor: {
    width: 18,
    marginLeft: -18,
    alignItems: 'flex-end',
    paddingRight: space.xs,
  },
  switchTap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: press.opacity,
  },
});
