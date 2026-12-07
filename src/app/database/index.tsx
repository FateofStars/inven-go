import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import ReanimatedSwipeable, {
  type SwipeableMethods,
  type SwipeableProps,
} from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CenterCard } from '@/components/CenterCard';
import EmptyState from '@/components/EmptyState';
import { PillRow } from '@/components/PillRow';
import { ToastBar, type ToastTone } from '@/components/ToastBar';
import { UpdatingModal, type UpgradeStatus } from '@/components/UpdatingModal';
import { useInventory } from '@/context/InventoryContext';
import {
  exportFileName,
  gzipBackupText,
  listSnapshots,
  readBackupText,
  readSnapshotText,
  saveSnapshot,
  type Snapshot,
} from '@/lib/backup';
import { DATABASE_SCHEMA_VERSION, NEWER_BACKUP_MESSAGE, inspectDatabase } from '@/lib/database';
import { latestActivity, validateDatabaseName, type DatabaseSummary } from '@/lib/databases';
import { formatTimestamp } from '@/lib/format';
import { migrateLegacyLogs } from '@/lib/logMigration';
import type { ImportMode, InventoryDatabase, LogEntry } from '@/lib/types';
import { colors, elevation, press, radius, size, space, state, textScale, type, weight } from '@/theme';

/** 重置全部数据库必须精准输入的确认词（区分大小写）。 */
const CLEAR_CONFIRM_WORD = 'Yes';

type BusyState =
  | 'switch'
  | 'export'
  | 'clipboard'
  | 'import'
  | 'name'
  | 'delete'
  | 'reset'
  | 'upgrade'
  | 'upgradeShare'
  | 'upgradeCopy'
  | null;

/** 新建 / 修改名称两种用途共用同一个表单弹窗。 */
type NameDialog = { mode: 'create' } | { mode: 'rename'; entry: DatabaseSummary };

/** 已经读取并通过校验、等待用户确认的待导入数据。 */
type PendingImport = {
  source: string;
  raw: string;
  productCount: number;
  logCount: number;
};

/** 新建数据库时预导入的备份数据：只暂存在弹窗里，点「确认创建」时才随新库一起落盘。 */
type PreImport = {
  data: InventoryDatabase;
  /** 备份里最后一条商品/日志的时间，用于展示统计。 */
  updatedAt: number;
};

/**
 * 「数据库更新」的升级产物：
 * - active：当前激活库，只需把清洗后的日志写回本机；
 * - archive：外部备份，不落库，确认后走导出流程把升级后的数据包交还给用户。
 */
type UpgradeResult =
  | { kind: 'active'; logs: LogEntry[] }
  | { kind: 'archive'; data: InventoryDatabase; source: string };

/** 从来源文件名推导导出文件名主体：去掉扩展名与旧的 backup 时间戳后缀。 */
function archiveDisplayName(source: string): string {
  return (
    source
      .replace(/\.json\.gz$/i, '')
      .replace(/\.(json|gz)$/i, '')
      .replace(/_backup_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/i, '')
      .trim() || '数据库备份'
  );
}

type ToastState = {
  message: string;
  tone: ToastTone;
  /** 副标题，用于承载导入统计等补充信息。 */
  actionHint?: string;
};

/**
 * ReanimatedSwipeable 的左右动作层均为 absoluteFill 同层叠放且默认不隐藏未激活的一侧；
 * 这里根据卡片实时横向位移（dragX）仅显示当前滑出方向的动作组，避免左右按钮互相重叠与透出。
 */
function SwipeActions({
  side,
  dragX,
  style,
  children,
}: {
  side: 'left' | 'right';
  dragX: SharedValue<number>;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const animatedStyle = useAnimatedStyle(() => {
    const visible = side === 'left' ? dragX.value > 0 : dragX.value < 0;
    return {
      opacity: visible ? 1 : 0,
      pointerEvents: visible ? 'auto' : 'none',
    };
  }, [dragX, side]);

  return <Animated.View style={[style, animatedStyle]}>{children}</Animated.View>;
}

function SwipeableRow({
  onRowWillOpen,
  onRowClose,
  ...props
}: SwipeableProps & {
  onRowWillOpen?: (swipeable: SwipeableMethods) => void;
  onRowClose?: (swipeable: SwipeableMethods) => void;
}) {
  const rowRef = useRef<SwipeableMethods | null>(null);
  return (
    <ReanimatedSwipeable
      {...props}
      ref={rowRef}
      onSwipeableWillOpen={(direction) => {
        if (rowRef.current) onRowWillOpen?.(rowRef.current);
        props.onSwipeableWillOpen?.(direction);
      }}
      onSwipeableClose={(direction) => {
        if (rowRef.current) onRowClose?.(rowRef.current);
        props.onSwipeableClose?.(direction);
      }}
    />
  );
}

export default function DatabaseScreen() {
  const {
    databases,
    activeDatabaseId,
    refreshDatabases,
    switchDatabase,
    createDatabase,
    renameDatabase,
    deleteDatabase,
    resetDatabases,
    exportDatabase,
    importDatabase,
    snapshotActiveDatabase,
    applyMigratedLogs,
  } = useInventory();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  /** 同一时刻只保留一行处于滑开状态。 */
  const openRow = useRef<SwipeableMethods | null>(null);

  /** 当前操作的数据库：导入、导出、删除严格只作用于它，避免误操作到别的库。 */
  const [target, setTarget] = useState<DatabaseSummary | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
  const [nameValue, setNameValue] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  /** 导出时是否携带历史日志，关闭后只导出商品库存。每次打开弹窗都会重置为开启。 */
  const [includeLogs, setIncludeLogs] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [textValue, setTextValue] = useState('');
  const [textError, setTextError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>('merge');
  const [askDelete, setAskDelete] = useState(false);
  const [askReset, setAskReset] = useState(false);
  const [resetInput, setResetInput] = useState('');

  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  /** 新建弹窗里的预导入数据：非空即代表已导入成功。 */
  const [preImport, setPreImport] = useState<PreImport | null>(null);
  /** 导入通道当前服务于哪条流程：给已有库导入，还是给新建库预导入。 */
  const [importPurpose, setImportPurpose] = useState<'database' | 'preload'>('database');
  /**
   * 卡片实测高度。Swipeable 容器会把溢出内容裁掉（阴影因此需要留白），
   * 所以滑动按钮改用这个实测高度，保证与卡片上下边缘严丝合缝。
   */
  const [cardHeight, setCardHeight] = useState(0);
  const [busy, setBusy] = useState<BusyState>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  /** 「数据库更新」：目标选择 → 处理中 / 已完成 → （外部备份）导出，都用独立弹窗承载。 */
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeImportOpen, setUpgradeImportOpen] = useState(false);
  const [upgradeTextOpen, setUpgradeTextOpen] = useState(false);
  const [upgradeTextValue, setUpgradeTextValue] = useState('');
  const [upgradeTextError, setUpgradeTextError] = useState<string | null>(null);
  const [upgradeStatus, setUpgradeStatus] = useState<UpgradeStatus | null>(null);
  const [upgradeResult, setUpgradeResult] = useState<UpgradeResult | null>(null);
  const [upgradeExportOpen, setUpgradeExportOpen] = useState(false);
  /** 每次处理自增；用户取消后 token 失配，迟到的异步结果会被直接丢弃。 */
  const upgradeToken = useRef(0);

  useEffect(() => {
    if (!toast) return;
    // 成功提示短暂停留即可；失败/提示类信息停留更久以确保能看清。
    const timer = setTimeout(() => setToast(null), toast.tone === 'success' ? 2400 : 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  useFocusEffect(
    useCallback(() => {
      void refreshDatabases();
    }, [refreshDatabases]),
  );

  /** 名称实时校验：空输入只让确认按钮不可点，非法字符与重名才展示错误行。 */
  const nameCheck = useMemo(
    () =>
      validateDatabaseName(
        nameValue,
        databases,
        nameDialog?.mode === 'rename' ? nameDialog.entry.id : undefined,
      ),
    [nameValue, databases, nameDialog],
  );
  const nameError = !nameCheck.ok && nameCheck.reason !== 'empty' ? `错误：${nameCheck.message}` : null;

  const showToast = (message: string, tone: ToastTone, actionHint?: string) => {
    setToast({ message, tone, actionHint });
  };

  const showResult = (result: { ok: boolean; message: string }) => {
    showToast(result.message, result.ok ? 'success' : 'warning');
  };

  const refreshSnapshots = useCallback(async (databaseId: string) => {
    setSnapshotsLoading(true);
    try {
      setSnapshots(await listSnapshots(databaseId));
    } catch {
      setSnapshots([]);
    } finally {
      setSnapshotsLoading(false);
    }
  }, []);

  /** 关闭某个库的操作弹窗并解除目标绑定。 */
  const closeTarget = () => {
    setExportOpen(false);
    setImportOpen(false);
    setTextOpen(false);
    setPending(null);
    setAskDelete(false);
    setTarget(null);
  };

  const handleSwitch = async (entry: DatabaseSummary) => {
    if (busy) return;
    if (entry.id === activeDatabaseId) {
      showToast('当前正在使用该数据库', 'info');
      return;
    }
    setBusy('switch');
    setToast(null);
    try {
      const result = await switchDatabase(entry.id);
      showResult(result);
      if (result.ok) await refreshDatabases();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '切换失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const openCreate = () => {
    setToast(null);
    setNameValue('');
    // 每次打开都从「未预导入」开始，避免上一轮的备份被默默沿用。
    setPreImport(null);
    setNameDialog({ mode: 'create' });
  };

  const openRename = (entry: DatabaseSummary) => {
    setToast(null);
    setNameValue(entry.name);
    setNameDialog({ mode: 'rename', entry });
  };

  const handleConfirmName = async () => {
    const dialog = nameDialog;
    if (!dialog || !nameCheck.ok || busy) return;
    setNameDialog(null);
    setBusy('name');
    setToast(null);
    try {
      const result =
        dialog.mode === 'create'
          ? // 有预导入就把它作为新库的初始数据，否则建空库。
            await createDatabase(nameCheck.name, preImport?.data)
          : await renameDatabase(dialog.entry.id, nameCheck.name);
      showResult(result);
      if (result.ok) await refreshDatabases();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '操作失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const openExport = (entry: DatabaseSummary) => {
    setToast(null);
    // 每次打开都回到默认的「包含日志」，避免上次的选择被默默沿用。
    setIncludeLogs(true);
    setTarget(entry);
    setExportOpen(true);
    void refreshSnapshots(entry.id);
  };

  /** 导出前的统一时序：先提交「导出」日志并落盘，拿到持久化后的完整快照，再静默留存本机快照。 */
  const buildExportText = useCallback(
    async (entry: DatabaseSummary) => {
      const snapshot = await exportDatabase(includeLogs, entry.id);
      const text = JSON.stringify(snapshot, null, 2);
      try {
        saveSnapshot(entry.id, snapshot);
        setSnapshots(await listSnapshots(entry.id));
      } catch {
        showToast('数据库已生成，但本机快照保存失败。', 'warning');
      }
      return text;
    },
    [exportDatabase, includeLogs],
  );

  const handleShareExport = async () => {
    const entry = target;
    if (!entry || busy) return;
    setBusy('export');
    setToast(null);
    try {
      const text = await buildExportText(entry);
      // 分享通道走 gzip 二进制：商品与日志字段高度重复，压缩比通常能达到 80%~90%。
      const file = new File(Paths.cache, exportFileName(entry.name));
      file.write(gzipBackupText(text));
      if (!(await Sharing.isAvailableAsync())) {
        showToast('本机不支持系统分享，可改用「复制 JSON 到剪贴板」。', 'info');
        return;
      }
      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/gzip',
        dialogTitle: `导出数据库：${entry.name}`,
        UTI: 'org.gnu.gnu-zip-archive',
      });
      closeTarget();
      showToast(`已导出数据库：${entry.name}`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导出失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const handleCopyExport = async () => {
    const entry = target;
    if (!entry || busy) return;
    setBusy('clipboard');
    setToast(null);
    try {
      await Clipboard.setStringAsync(await buildExportText(entry));
      closeTarget();
      showToast(`已复制「${entry.name}」的备份数据到剪贴板`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复制失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const openImport = (entry: DatabaseSummary) => {
    setToast(null);
    setImportPurpose('database');
    setTarget(entry);
    setImportOpen(true);
    void refreshSnapshots(entry.id);
  };

  /** 新建数据库弹窗里的预导入入口：只读取备份，不写入任何数据库。 */
  const openPreload = () => {
    setToast(null);
    setImportPurpose('preload');
    setImportOpen(true);
  };

  /**
   * 备份解析成功后按流程分流：
   * - 预导入（新建库）：只暂存到弹窗状态里，等「确认创建」时一起落盘；
   * - 正式导入：进入合并/覆盖的确认弹窗。
   */
  const acceptParsed = (source: string, raw: string, data: InventoryDatabase) => {
    if (importPurpose === 'preload') {
      setPreImport({ data, updatedAt: latestActivity(data, Date.now()) });
      setImportOpen(false);
      setTextOpen(false);
      return;
    }
    // 先关掉来源弹窗再进确认弹窗：否则「粘贴备份数据」会一直留在确认弹窗下面，
    // 确认导入后只关掉确认弹窗，源弹窗仍会停在屏幕上。
    setImportOpen(false);
    setTextOpen(false);
    setPending({ source, raw, productCount: data.products.length, logCount: data.logs.length });
  };

  /** 入口 A：读取剪贴板并填入多行文本框，用户可直接导入或手动粘贴修改。 */
  const handlePasteEntry = async () => {
    setImportOpen(false);
    setTextError(null);
    setTextValue('');
    setTextOpen(true);
    try {
      const clip = await Clipboard.getStringAsync();
      setTextValue(clip);
      setTextError(clip.trim() ? null : '剪贴板里没有文本，请在下方粘贴备份 JSON。');
    } catch {
      setTextError('读取剪贴板失败，请在下方手动粘贴备份 JSON。');
    }
  };

  const handleValidateText = () => {
    const raw = textValue.trim();
    if (!raw) {
      setTextError('请先粘贴备份 JSON 文本。');
      return;
    }
    const inspected = inspectDatabase(raw);
    if (!inspected.ok) {
      if (inspected.reason === 'newer-version') {
        // 高版本数据无法降级读取：关掉弹窗后用黄色警告明确拦住，避免用户反复尝试。
        closeTarget();
        showToast(NEWER_BACKUP_MESSAGE, 'warning');
        return;
      }
      setTextError('内容不是可识别的库存数据库，请检查 JSON 是否完整。');
      return;
    }
    acceptParsed('剪贴板文本', raw, inspected.database);
  };

  /** 入口 B：系统文件选择器。 */
  const handlePickFile = async () => {
    if (busy) return;
    setImportOpen(false);
    setBusy('import');
    setToast(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        // 放开类型限制，避免部分 ROM 因 MIME 过滤给出不可读的虚拟 URI。
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) {
        showToast('已取消选择文件。', 'info');
        return;
      }
      let text: string;
      try {
        // 自动识别 .json / .json.gz：gzip 二进制会先解压成 JSON 明文再解析。
        text = await readBackupText(picked.assets[0].uri, picked.assets[0].name);
      } catch {
        showToast('无法读取所选文件。可改用「从剪贴板文本导入」或本机快照。', 'warning');
        return;
      }
      const inspected = inspectDatabase(text);
      if (!inspected.ok) {
        showToast(
          inspected.reason === 'newer-version' ? NEWER_BACKUP_MESSAGE : '所选文件不是可识别的库存数据库。',
          'warning',
        );
        return;
      }
      acceptParsed(picked.assets[0].name ?? '本地文件', text, inspected.database);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导入失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  /** 通道 C：本机快照，只展示当前这座数据库名下的快照。 */
  const handlePickSnapshot = async (snapshot: Snapshot) => {
    if (busy) return;
    setBusy('import');
    setToast(null);
    try {
      const text = await readSnapshotText(snapshot.uri, snapshot.name);
      // 先关掉选择弹窗：成功时切换到确认弹窗，失败时让 Toast 不被 Modal 遮住。
      setImportOpen(false);
      const inspected = inspectDatabase(text);
      if (!inspected.ok) {
        showToast(
          inspected.reason === 'newer-version' ? NEWER_BACKUP_MESSAGE : '该快照已损坏，无法读取。',
          'warning',
        );
        return;
      }
      setPending({
        source: `本机快照 ${snapshot.name}`,
        raw: text,
        productCount: inspected.database.products.length,
        logCount: inspected.database.logs.length,
      });
    } catch {
      showToast('读取快照失败。', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmImport = async () => {
    const current = pending;
    const entry = target;
    if (!current || !entry || busy) return;
    setPending(null);
    setBusy('import');
    setToast(null);
    try {
      const result = await importDatabase(current.raw, importMode, entry.id);
      if (result.ok) {
        // 成功只保留一条悬浮提示，统计信息作为副标题合并展示。
        showToast(
          `已导入数据库：${entry.name}`,
          'success',
          result.includeLogs
            ? `商品 ${result.productCount} 个 · 历史日志 ${result.logCount} 条`
            : `商品 ${result.productCount} 个 · 不含日志`,
        );
        void refreshDatabases();
        return;
      }
      showToast(result.message, 'warning');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导入失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmDelete = async () => {
    const entry = target;
    if (!entry || busy) return;
    setAskDelete(false);
    setBusy('delete');
    setToast(null);
    try {
      const result = await deleteDatabase(entry.id);
      setTarget(null);
      // 被删掉的那一行会整行卸载，顺手清掉滑开状态引用。
      openRow.current = null;
      showResult(result);
      if (result.ok) await refreshDatabases();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const closeReset = () => {
    setResetInput('');
    setAskReset(false);
  };

  const handleConfirmReset = async () => {
    if (resetInput !== CLEAR_CONFIRM_WORD || busy) return;
    closeReset();
    setBusy('reset');
    setToast(null);
    try {
      await resetDatabases();
      openRow.current = null;
      showToast('已重置全部数据库', 'success');
      await refreshDatabases();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重置失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const onlyOne = databases.length <= 1;

  /** 当前激活库名称，用于「数据库更新」里的目标说明。 */
  const activeName = databases.find((item) => item.id === activeDatabaseId)?.name ?? '默认数据库';

  /** 统一的「处理中 → 已完成」状态流转；token 失配说明用户已取消，结果直接丢弃。 */
  const runUpgrade = async (produce: () => UpgradeResult) => {
    const token = upgradeToken.current + 1;
    upgradeToken.current = token;
    setUpgradeResult(null);
    setUpgradeStatus('processing');
    // 先让处理中弹窗完成一帧渲染，再执行同步清洗，避免大库在无反馈时卡住界面。
    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = produce();
    // 清洗本身很快，保留短暂的处理态，让状态流转可被感知。
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (upgradeToken.current !== token) return;
    setUpgradeResult(result);
    setUpgradeStatus('completed');
  };

  /** 取消：处理中即终止流程；完成态即放弃本次更新。 */
  const cancelUpgrade = () => {
    upgradeToken.current += 1;
    setUpgradeStatus(null);
    setUpgradeResult(null);
  };

  const closeUpgradeExport = () => {
    setUpgradeExportOpen(false);
    setUpgradeResult(null);
    setUpgradeStatus(null);
  };

  /** 路径一：升级当前激活库。处理前先在本机留一份快照，异常时可秒级还原。 */
  const handleUpgradeActive = () => {
    setUpgradeOpen(false);
    setToast(null);
    try {
      const snapshot = snapshotActiveDatabase();
      saveSnapshot(activeDatabaseId, snapshot);
      void runUpgrade(() => ({ kind: 'active', logs: migrateLegacyLogs(snapshot.logs) }));
    } catch {
      showToast('前置快照保存失败，已取消本次更新。', 'warning');
    }
  };

  /** 路径二：把外部备份整包升级，不写入本机任何数据库。 */
  const startArchiveUpgrade = (data: InventoryDatabase, source: string) => {
    setUpgradeImportOpen(false);
    setUpgradeTextOpen(false);
    void runUpgrade(() => ({
      kind: 'archive',
      data: {
        version: DATABASE_SCHEMA_VERSION,
        products: data.products,
        logs: migrateLegacyLogs(data.logs),
      },
      source,
    }));
  };

  /** 打开裁剪版导入弹窗：只保留文件与剪贴板两个通道。 */
  const handleUpgradeArchive = () => {
    setUpgradeOpen(false);
    setToast(null);
    setUpgradeImportOpen(true);
  };

  const handleUpgradePickFile = async () => {
    if (busy) return;
    setUpgradeImportOpen(false);
    setBusy('import');
    setToast(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        // 与正式导入一致：放开类型限制，避免部分 ROM 因 MIME 过滤给出不可读的虚拟 URI。
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) {
        showToast('已取消选择文件。', 'info');
        return;
      }
      let text: string;
      try {
        text = await readBackupText(picked.assets[0].uri, picked.assets[0].name);
      } catch {
        showToast('无法读取所选文件。可改用「从剪贴板粘贴文本」。', 'warning');
        return;
      }
      const inspected = inspectDatabase(text);
      if (!inspected.ok) {
        showToast(
          inspected.reason === 'newer-version' ? NEWER_BACKUP_MESSAGE : '所选文件不是可识别的库存数据库。',
          'warning',
        );
        return;
      }
      startArchiveUpgrade(inspected.database, picked.assets[0].name ?? '本地文件');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  /** 入口：读取剪贴板并填入裁剪版粘贴弹窗。 */
  const handleUpgradePasteEntry = async () => {
    setUpgradeImportOpen(false);
    setUpgradeTextError(null);
    setUpgradeTextValue('');
    setUpgradeTextOpen(true);
    try {
      const clip = await Clipboard.getStringAsync();
      setUpgradeTextValue(clip);
      if (!clip.trim()) setUpgradeTextError('剪贴板里没有文本，请在下方粘贴备份 JSON。');
    } catch {
      setUpgradeTextError('读取剪贴板失败，请在下方手动粘贴备份 JSON。');
    }
  };

  const handleUpgradeValidateText = () => {
    const raw = upgradeTextValue.trim();
    if (!raw) {
      setUpgradeTextError('请先粘贴备份 JSON 文本。');
      return;
    }
    const inspected = inspectDatabase(raw);
    if (!inspected.ok) {
      if (inspected.reason === 'newer-version') {
        setUpgradeTextOpen(false);
        showToast(NEWER_BACKUP_MESSAGE, 'warning');
        return;
      }
      setUpgradeTextError('内容不是可识别的库存数据库，请检查 JSON 是否完整。');
      return;
    }
    startArchiveUpgrade(inspected.database, '剪贴板文本');
  };

  /** 完成态的主操作：活跃库写回本机；外部备份进入裁剪版导出弹窗。 */
  const handleApplyUpgrade = async () => {
    const result = upgradeResult;
    if (!result || busy) return;
    if (result.kind === 'archive') {
      setUpgradeStatus(null);
      setUpgradeExportOpen(true);
      return;
    }
    setBusy('upgrade');
    setToast(null);
    try {
      await applyMigratedLogs(result.logs);
      setUpgradeStatus(null);
      setUpgradeResult(null);
      await refreshDatabases();
      showToast('当前数据库已成功升级为最新格式', 'success');
    } catch (error) {
      // 保留完成态弹窗，用户可重试或取消，避免在半途状态里丢掉明确入口。
      showToast(error instanceof Error ? error.message : '写入数据库失败，请重试', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const handleUpgradeShare = async () => {
    const result = upgradeResult;
    if (!result || result.kind !== 'archive' || busy) return;
    setBusy('upgradeShare');
    setToast(null);
    try {
      const text = JSON.stringify(result.data, null, 2);
      const file = new File(Paths.cache, exportFileName(archiveDisplayName(result.source)));
      file.write(gzipBackupText(text));
      if (!(await Sharing.isAvailableAsync())) {
        showToast('本机不支持系统分享，可改用「复制 JSON 到剪贴板」。', 'info');
        return;
      }
      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/gzip',
        dialogTitle: '导出升级后的数据库',
        UTI: 'org.gnu.gnu-zip-archive',
      });
      closeUpgradeExport();
      showToast('已导出升级后的数据库', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导出失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const handleUpgradeCopy = async () => {
    const result = upgradeResult;
    if (!result || result.kind !== 'archive' || busy) return;
    setBusy('upgradeCopy');
    setToast(null);
    try {
      await Clipboard.setStringAsync(JSON.stringify(result.data, null, 2));
      closeUpgradeExport();
      showToast('已复制升级后的数据库到剪贴板', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复制失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen
        options={{
          // 标题保持导航栏样式，同时做成可点区域：点标题平滑回到列表顶部。
          headerTitle: () => (
            <Pressable
              style={({ pressed }) => [styles.titleTap, pressed && styles.pressed]}
              onPress={() => scrollRef.current?.scrollTo({ y: 0, animated: true })}
              accessibilityLabel="回到顶部"
            >
              <Text style={styles.headerTitle} maxFontSizeMultiplier={textScale.title}>
                数据库管理
              </Text>
            </Pressable>
          ),
          headerRight: () => (
            <Pressable
              style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
              onPress={openCreate}
              accessibilityLabel="新建数据库"
              hitSlop={space.sm}
            >
              <MaterialCommunityIcons name="plus" size={16} color={colors.white} />
            </Pressable>
          ),
        }}
      />

      <ScrollView ref={scrollRef} style={styles.screen} contentContainerStyle={styles.content}>
        <Text maxFontSizeMultiplier={textScale.body} style={styles.sectionTitle}>本机数据库</Text>

        {databases.map((item) => {
          const active = item.id === activeDatabaseId;
          // 选中的库用墨绿标题，其余下沉到深灰：同一列表里只有一个彩色标题，视线自然被它吸住。
          const titleColor = active ? colors.greenStrong : colors.muted;
          const iconColor = active ? colors.green : colors.muted;
          const soft = active ? colors.greenSoft : colors.bg;
          return (
            <SwipeableRow
              key={item.id}
              // 容器会裁掉溢出内容，留出上下内边距给卡片阴影，避免阴影被削掉。
              containerStyle={styles.swipeRow}
              onRowWillOpen={(swipeable) => {
                if (openRow.current && openRow.current !== swipeable) openRow.current.close();
                openRow.current = swipeable;
              }}
              onRowClose={(swipeable) => {
                if (openRow.current === swipeable) openRow.current = null;
              }}
              // 向右滑动：左侧滑出「导入 / 导出」，只作用于这一座数据库。
              renderLeftActions={(_progress, dragX, swipeable) => (
                <SwipeActions side="left" dragX={dragX} style={styles.swipeActions}>
                  <SwipeAction
                    icon="database-import-outline"
                    label="导入数据库"
                    color={colors.green}
                    textColor={colors.greenStrong}
                    background={colors.greenSoft}
                    height={cardHeight}
                    onPress={() => {
                      swipeable.close();
                      openImport(item);
                    }}
                  />
                  <SwipeAction
                    icon="database-export-outline"
                    label="导出数据库"
                    color={colors.navy}
                    textColor={colors.navyStrong}
                    background={colors.navySoft}
                    height={cardHeight}
                    onPress={() => {
                      swipeable.close();
                      openExport(item);
                    }}
                  />
                </SwipeActions>
              )}
              // 向左滑动：右侧滑出「修改名称 / 删除数据库」。
              renderRightActions={(_progress, dragX, swipeable) => (
                <SwipeActions side="right" dragX={dragX} style={styles.swipeActions}>
                  <SwipeAction
                    icon="pencil-outline"
                    label="修改名称"
                    color={colors.navy}
                    textColor={colors.navyStrong}
                    background={colors.navySoft}
                    height={cardHeight}
                    onPress={() => {
                      swipeable.close();
                      openRename(item);
                    }}
                  />
                  <SwipeAction
                    icon="trash-can-outline"
                    label="删除数据库"
                    color={colors.danger}
                    textColor={colors.dangerStrong}
                    background={colors.dangerSoft}
                    height={cardHeight}
                    disabled={onlyOne}
                    onPress={() => {
                      swipeable.close();
                      if (onlyOne) {
                        showToast('至少需要保留一个数据库', 'warning');
                        return;
                      }
                      setTarget(item);
                      setAskDelete(true);
                    }}
                  />
                </SwipeActions>
              )}
            >
              <Pressable
                style={({ pressed }) => [styles.card, active && styles.cardActive, pressed && styles.cardPressed]}
                onPress={() => void handleSwitch(item)}
                onLayout={(event) => setCardHeight(event.nativeEvent.layout.height)}
                accessibilityLabel={`切换到数据库 ${item.name}`}
                accessibilityState={{ selected: active }}
              >
                <View style={[styles.cardIcon, { backgroundColor: soft }]}>
                  <MaterialCommunityIcons name="database" size={22} color={iconColor} />
                </View>
                <View style={styles.cardBody}>
                  <View style={styles.cardHead}>
                    <Text maxFontSizeMultiplier={textScale.body} numberOfLines={1} style={[styles.cardTitle, { color: titleColor }]}>
                      {item.name}
                    </Text>
                    {active ? (
                      <View style={styles.activeBadge}>
                        <MaterialCommunityIcons name="check-circle" size={13} color={colors.greenStrong} />
                        <Text maxFontSizeMultiplier={textScale.body} style={styles.activeText}>使用中</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text maxFontSizeMultiplier={textScale.body} style={styles.cardText}>
                    {`${item.productCount} 个商品 · ${item.logCount} 条日志 · 最后更新 ${formatTimestamp(item.updatedAt)}`}
                  </Text>
                </View>
              </Pressable>
            </SwipeableRow>
          );
        })}

        <Text maxFontSizeMultiplier={textScale.body} style={styles.hint}>右滑卡片可导入或导出该库的备份，左滑可改名或删除。</Text>

        <Text maxFontSizeMultiplier={textScale.body} style={[styles.sectionTitle, styles.sectionTitleSpaced]}>数据维护</Text>
        <Pressable
          style={({ pressed }) => [styles.card, styles.cardOffset, pressed && styles.cardPressed]}
          onPress={() => {
            setToast(null);
            setUpgradeOpen(true);
          }}
          accessibilityLabel="数据库更新"
        >
          <View style={[styles.cardIcon, { backgroundColor: colors.navySoft }]}>
            <MaterialCommunityIcons name="sync-circle" size={22} color={colors.navy} />
          </View>
          <View style={styles.cardBody}>
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.cardTitle, { color: colors.navyStrong }]}>
              数据库更新
            </Text>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.cardText}>
              将数据库旧的日志存储格式升级为新标准，优化存储体积
            </Text>
          </View>
        </Pressable>

        <Text maxFontSizeMultiplier={textScale.body} style={[styles.sectionTitle, styles.sectionTitleSpaced]}>危险操作</Text>
        <Pressable
          style={({ pressed }) => [styles.card, styles.cardOffset, pressed && styles.cardPressed]}
          onPress={() => {
            setResetInput('');
            setAskReset(true);
          }}
          accessibilityLabel="重置所有数据库"
        >
          <View style={[styles.cardIcon, { backgroundColor: colors.dangerSoft }]}>
            <MaterialCommunityIcons name="database-remove-outline" size={22} color={colors.danger} />
          </View>
          <View style={styles.cardBody}>
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.cardTitle, { color: colors.dangerStrong }]}>重置所有数据库</Text>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.cardText}>清空本机保存的所有数据库，不可恢复。</Text>
          </View>
        </Pressable>
      </ScrollView>

      <CenterCard
        visible={nameDialog !== null}
        title={nameDialog?.mode === 'create' ? '新建数据库' : '修改数据库名称'}
        description="仅支持中文、英文、数字及符号 . - _（英文不区分大小写）"
        confirmLabel={nameDialog?.mode === 'create' ? '确认创建' : '确认修改'}
        confirmTone={nameDialog?.mode === 'rename' ? 'navy' : 'teal'}
        confirmDisabled={!nameCheck.ok}
        cardMaxHeight="88%"
        // 新建弹窗里「输入框 → 按钮 → 导入入口」三层间距统一为 12。
        actionsSpacing={nameDialog?.mode === 'create' ? 12 : undefined}
        header={nameDialog?.mode === 'rename' ? <DatabaseBanner name={nameDialog.entry.name} /> : null}
        // 可选能力：不导入也能直接建空库，流程完全非阻塞。
        footer={
          nameDialog?.mode === 'create' ? (
            <PreloadCard preload={preImport} disabled={busy !== null} onPress={openPreload} />
          ) : null
        }
        onCancel={() => setNameDialog(null)}
        onConfirm={() => void handleConfirmName()}
      >
        <View style={[styles.inputRow, nameError ? styles.inputRowError : null]}>
          <TextInput
            value={nameValue}
            onChangeText={setNameValue}
            placeholder="输入数据库名称"
            placeholderTextColor={colors.muted}
            style={styles.nameInput}
            maxFontSizeMultiplier={textScale.body}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            spellCheck={false}
          />
          {nameValue.length > 0 ? (
            <Pressable
              style={({ pressed }) => [styles.inputClear, pressed && styles.pressed]}
              onPress={() => setNameValue('')}
              accessibilityLabel="清空输入"
            >
              <MaterialCommunityIcons name="close-circle" size={18} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
        {nameError ? (
          <View style={styles.errorRow}>
            {/* 红色圆形底块 + 与弹窗同色的微型 × 图标 */}
            <View style={styles.errorDot}>
              <MaterialCommunityIcons name="close" size={12} color={colors.card} />
            </View>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.errorText}>{nameError}</Text>
          </View>
        ) : null}
      </CenterCard>

      <CenterCard
        visible={upgradeOpen}
        title="数据库更新"
        description="选择需要升级为新存储格式的数据库目标"
        cancelLabel="关闭"
        showConfirm={false}
        cardMaxHeight="88%"
        onCancel={() => setUpgradeOpen(false)}
        onConfirm={() => setUpgradeOpen(false)}
      >
        <View style={styles.rows}>
          <UpgradeOption
            icon="database"
            title="更新正在使用的数据库"
            text={`当前激活库：${activeName}`}
            badge="当前生效"
            onPress={handleUpgradeActive}
          />
          <UpgradeOption
            icon="file-sync-outline"
            title="更新已导出的数据库"
            text="从 .json 或 .json.gz 备份文件、剪贴板读取"
            onPress={handleUpgradeArchive}
          />
        </View>
      </CenterCard>

      <CenterCard
        visible={upgradeImportOpen}
        title="更新已导出的数据库"
        description="请选择或粘贴需要升级的历史数据库备份文件"
        cancelLabel="关闭"
        showConfirm={false}
        cardMaxHeight="88%"
        onCancel={() => setUpgradeImportOpen(false)}
        onConfirm={() => setUpgradeImportOpen(false)}
      >
        <View style={styles.rows}>
          <PillRow
            compact
            icon="file-document-outline"
            color={colors.teal}
            titleColor={colors.tealStrong}
            soft={colors.tealSoft}
            title="从手机文件选择"
            text="支持 .json 和 .json.gz"
            busy={busy === 'import'}
            disabled={busy !== null}
            onPress={() => void handleUpgradePickFile()}
          />
          <PillRow
            compact
            icon="content-paste"
            color={colors.navy}
            titleColor={colors.navyStrong}
            soft={colors.navySoft}
            title="从剪贴板粘贴文本"
            text="自动读取剪贴板，也可手动粘贴 JSON"
            disabled={busy !== null}
            onPress={() => void handleUpgradePasteEntry()}
          />
        </View>
      </CenterCard>

      <CenterCard
        visible={upgradeTextOpen}
        title="粘贴备份数据"
        description="已尝试读取剪贴板。确认无误后开始升级。"
        confirmLabel="开始更新"
        confirmDisabled={upgradeTextValue.trim().length === 0}
        onCancel={() => setUpgradeTextOpen(false)}
        onConfirm={handleUpgradeValidateText}
      >
        <Pressable
          style={({ pressed }) => [styles.clipboardButton, pressed && styles.pressed]}
          onPress={() => void handleUpgradePasteEntry()}
        >
          <MaterialCommunityIcons name="content-paste" size={18} color={colors.navy} />
          <Text maxFontSizeMultiplier={textScale.body} style={styles.clipboardButtonText}>重新读取剪贴板</Text>
        </Pressable>
        <TextInput
          value={upgradeTextValue}
          onChangeText={(value) => {
            setUpgradeTextValue(value);
            setUpgradeTextError(null);
          }}
          placeholder='在此粘贴 {"version":1,"products":[...],"logs":[...]}'
          placeholderTextColor={colors.muted}
          style={styles.textArea}
          maxFontSizeMultiplier={textScale.body}
          multiline
          textAlignVertical="top"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {upgradeTextError ? <Text maxFontSizeMultiplier={textScale.body} style={styles.fieldError}>{upgradeTextError}</Text> : null}
      </CenterCard>

      <CenterCard
        visible={upgradeExportOpen}
        title="导出数据库"
        description="数据库已成功升级为最新格式，请选择导出方式保存到本地"
        cancelLabel="关闭"
        showConfirm={false}
        showScrollIndicator
        cardMaxHeight="88%"
        onCancel={closeUpgradeExport}
        onConfirm={closeUpgradeExport}
      >
        <View style={styles.rows}>
          <PillRow
            compact
            icon="share-variant-outline"
            color={colors.teal}
            titleColor={colors.tealStrong}
            soft={colors.tealSoft}
            title="通过系统分享导出"
            text="自动输出 .json.gz 压缩包"
            busy={busy === 'upgradeShare'}
            disabled={busy !== null}
            onPress={() => void handleUpgradeShare()}
          />
          <PillRow
            compact
            icon="content-copy"
            color={colors.navy}
            titleColor={colors.navyStrong}
            soft={colors.navySoft}
            title="复制 JSON 到剪贴板"
            text="粘贴到任意聊天或备忘录即可备份"
            busy={busy === 'upgradeCopy'}
            disabled={busy !== null}
            onPress={() => void handleUpgradeCopy()}
          />
        </View>
      </CenterCard>

      <CenterCard
        visible={exportOpen}
        title="导出数据库"
        description="导出数据库，并在该数据库下保留一份快照（最多 5 份）。"
        cancelLabel="关闭"
        showConfirm={false}
        showScrollIndicator
        cardMaxHeight="88%"
        header={target ? <DatabaseBanner name={target.name} /> : null}
        onCancel={closeTarget}
        onConfirm={closeTarget}
      >
        <View style={styles.rows}>
          <PillRow
            compact
            icon="file-document-outline"
            color={colors.warning}
            titleColor={colors.warningStrong}
            soft={colors.warningSoft}
            title="包含历史日志"
            text="开启备份全部流水；关闭仅备份当前库存"
            switchValue={includeLogs}
            disabled={busy !== null}
            onPress={() => setIncludeLogs((value) => !value)}
          />
          <PillRow
            compact
            icon="share-variant-outline"
            color={colors.teal}
            titleColor={colors.tealStrong}
            soft={colors.tealSoft}
            title="通过系统分享导出"
            text="生成 .json.gz 压缩包并交给系统分享"
            busy={busy === 'export'}
            disabled={busy !== null}
            onPress={() => void handleShareExport()}
          />
          <PillRow
            compact
            icon="content-copy"
            color={colors.navy}
            titleColor={colors.navyStrong}
            soft={colors.navySoft}
            title="复制 JSON 到剪贴板"
            text="粘贴到任意聊天或备忘录即可备份"
            busy={busy === 'clipboard'}
            disabled={busy !== null}
            onPress={() => void handleCopyExport()}
          />
        </View>
        <Text maxFontSizeMultiplier={textScale.body} style={styles.hint}>
          {`该库有 ${snapshots.length} 份快照，可在导入页面一键还原。`}
        </Text>
      </CenterCard>

      <CenterCard
        visible={importOpen}
        title={importPurpose === 'preload' ? '导入备份数据' : '导入数据库'}
        description={
          importPurpose === 'preload'
            ? '选择一个通道读取备份，解析成功后填充到新建库。'
            : '选择恢复方式来恢复数据库。'
        }
        cancelLabel="关闭"
        showConfirm={false}
        showScrollIndicator
        cardMaxHeight="88%"
        // 内容区还要容纳快照空态：按钮行收紧一档，给滚动区多留出一行文字的高度。
        actionsSpacing={space.md}
        header={target ? <DatabaseBanner name={target.name} /> : null}
        onCancel={closeTarget}
        onConfirm={closeTarget}
      >
        <View style={styles.rows}>
          <PillRow
            compact
            icon="content-paste"
            color={colors.navy}
            titleColor={colors.navyStrong}
            soft={colors.navySoft}
            title="从剪贴板文本导入"
            text="自动读取剪贴板，也可手动粘贴 JSON"
            disabled={busy !== null}
            onPress={() => void handlePasteEntry()}
          />
          <PillRow
            compact
            icon="file-document-outline"
            color={colors.teal}
            titleColor={colors.tealStrong}
            soft={colors.tealSoft}
            title="从手机文件导入"
            text="选择 .json 或 .json.gz 备份文件"
            busy={busy === 'import'}
            disabled={busy !== null}
            onPress={() => void handlePickFile()}
          />
        </View>

        {/* 预导入是为尚未创建的新库准备的，没有本机快照可言，这里不展示快照区。 */}
        {importPurpose === 'preload' ? null : snapshotsLoading ? (
          <>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.sectionTitle}>历史备份快照</Text>
            <View style={styles.snapshotLoading}>
              <ActivityIndicator color={colors.navy} />
            </View>
          </>
        ) : snapshots.length === 0 ? (
          // 一份快照都没有时不再重复「历史备份快照」标题，由空态标题承担。
          <EmptyState
            compact
            icon="cloud-clock-outline"
            title="暂无本地历史快照"
            description="在导出数据库时，系统会自动在此为您留存一份快照备份。"
          />
        ) : (
          <>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.sectionTitle}>历史备份快照</Text>
            <View style={styles.rows}>
              {snapshots.map((snapshot) => (
                <PillRow
                  key={snapshot.name}
                  compact
                  icon="history"
                  color={colors.clay}
                  titleColor={colors.clayStrong}
                  soft={colors.claySoft}
                  title={formatTimestamp(snapshot.createdAt)}
                  text={
                    snapshot.includeLogs
                      ? `${snapshot.productCount} 个商品 · ${snapshot.logCount} 条日志`
                      : `${snapshot.productCount} 个商品 · 不含日志`
                  }
                  disabled={busy !== null}
                  onPress={() => void handlePickSnapshot(snapshot)}
                />
              ))}
            </View>
          </>
        )}
      </CenterCard>

      <CenterCard
        visible={textOpen}
        title="粘贴备份数据"
        description="已尝试读取剪贴板。确认无误后校验并导入。"
        confirmLabel="校验并导入"
        confirmDisabled={textValue.trim().length === 0}
        header={target ? <DatabaseBanner name={target.name} /> : null}
        onCancel={closeTarget}
        onConfirm={handleValidateText}
      >
        <Pressable
          style={({ pressed }) => [styles.clipboardButton, pressed && styles.pressed]}
          onPress={() => void handlePasteEntry()}
        >
          <MaterialCommunityIcons name="content-paste" size={18} color={colors.navy} />
          <Text maxFontSizeMultiplier={textScale.body} style={styles.clipboardButtonText}>重新读取剪贴板</Text>
        </Pressable>
        <TextInput
          value={textValue}
          onChangeText={(value) => {
            setTextValue(value);
            setTextError(null);
          }}
          placeholder='在此粘贴 {"version":2,"products":[...],"logs":[...]}'
          placeholderTextColor={colors.muted}
          style={styles.textArea}
          maxFontSizeMultiplier={textScale.body}
          multiline
          textAlignVertical="top"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {textError ? <Text maxFontSizeMultiplier={textScale.body} style={styles.fieldError}>{textError}</Text> : null}
      </CenterCard>

      <CenterCard
        visible={pending !== null}
        title="确认导入数据库？"
        description={
          pending
            ? `来源：${pending.source}\n包含 ${pending.productCount} 个商品、${pending.logCount} 条日志。`
            : undefined
        }
        confirmLabel="确认导入"
        confirmTone={importMode === 'replace' ? 'danger' : 'teal'}
        header={target ? <DatabaseBanner name={target.name} /> : null}
        onCancel={closeTarget}
        onConfirm={() => void handleConfirmImport()}
      >
        <Text maxFontSizeMultiplier={textScale.body} style={styles.modeHint}>请选择操作方式：</Text>
        <View style={styles.modes}>
          <Pressable
            style={({ pressed }) => [styles.mode, importMode === 'merge' && styles.modeActive, pressed && styles.pressed]}
            onPress={() => setImportMode('merge')}
          >
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.modeTitle, importMode === 'merge' && styles.modeTitleActive]}>合并</Text>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.modeText}>保留本机记录，按商品合并条码与库存。</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.mode, importMode === 'replace' && styles.modeDanger, pressed && styles.pressed]}
            onPress={() => setImportMode('replace')}
          >
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.modeTitle, importMode === 'replace' && styles.modeDangerTitle]}>覆盖</Text>
            <Text maxFontSizeMultiplier={textScale.body} style={styles.modeText}>用备份内容替换当前库存和日志。</Text>
          </Pressable>
        </View>
      </CenterCard>

      <CenterCard
        visible={askDelete}
        title="删除数据库？"
        description="该数据库的商品与日志会从本机永久移除。"
        confirmLabel="确认删除"
        confirmTone="danger"
        header={target ? <DatabaseBanner name={target.name} /> : null}
        onCancel={closeTarget}
        onConfirm={() => void handleConfirmDelete()}
      >
        <View style={styles.warnBox}>
          <MaterialCommunityIcons name="alert-outline" size={18} color={colors.danger} />
          <Text maxFontSizeMultiplier={textScale.body} style={styles.warnText}>
            该库名下的本机快照会一并清除，操作不可恢复。建议先右滑导出备份。
          </Text>
        </View>
      </CenterCard>

      <CenterCard
        visible={askReset}
        title="重置所有数据库？"
        description="此操作不可逆，将永久删除本机保存的所有数据库、商品与历史日志。"
        confirmLabel="确认重置"
        confirmTone="danger"
        confirmDisabled={resetInput !== CLEAR_CONFIRM_WORD}
        onCancel={closeReset}
        onConfirm={() => void handleConfirmReset()}
      >
        <View style={styles.warnBox}>
          <MaterialCommunityIcons name="alert-outline" size={18} color={colors.danger} />
          <Text maxFontSizeMultiplier={textScale.body} style={styles.warnText}>重置后本机数据无法找回，建议先逐库导出备份。</Text>
        </View>
        <TextInput
          value={resetInput}
          onChangeText={setResetInput}
          placeholder="请输入 Yes 确认重置"
          placeholderTextColor={colors.muted}
          style={styles.confirmInput}
          maxFontSizeMultiplier={textScale.body}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          returnKeyType="done"
        />
        <Text maxFontSizeMultiplier={textScale.body} style={styles.confirmHint}>区分大小写，需精准输入 {CLEAR_CONFIRM_WORD} 才能点击确认重置。</Text>
      </CenterCard>

      <UpdatingModal
        visible={upgradeStatus !== null}
        status={upgradeStatus ?? 'processing'}
        showBackupNotice={upgradeResult?.kind === 'active'}
        onCancel={cancelUpgrade}
        onApply={() => void handleApplyUpgrade()}
      />

      {toast ? (
        <ToastBar
          message={toast.message}
          tone={toast.tone}
          actionHint={toast.actionHint}
          bottom={insets.bottom + space.xl}
        />
      ) : null}
    </View>
  );
}

/** 弹窗顶部的操作对象提示，防止把 A 库的备份导进 B 库。 */
function DatabaseBanner({ name }: { name: string }) {
  return (
    <View style={styles.banner}>
      <MaterialCommunityIcons name="database" size={15} color={colors.green} />
      <Text maxFontSizeMultiplier={textScale.body} numberOfLines={1} style={styles.bannerText}>{`当前操作数据库：【${name}】`}</Text>
    </View>
  );
}

type UpgradeOptionProps = {
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  title: string;
  text: string;
  /** 当前激活库等需要强调的标识。 */
  badge?: string;
  onPress: () => void;
};

/** 「数据库更新」主弹窗里的目标选择卡片：卡片质感与页面列表保持一致。 */
function UpgradeOption({ icon, title, text, badge, onPress }: UpgradeOptionProps) {
  return (
    <Pressable
      style={({ pressed }) => [styles.optionCard, pressed && styles.cardPressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      <View style={[styles.cardIcon, { backgroundColor: colors.navySoft }]}>
        <MaterialCommunityIcons name={icon} size={22} color={colors.navy} />
      </View>
      <View style={styles.cardBody}>
        <View style={styles.optionHead}>
          <Text maxFontSizeMultiplier={textScale.body} style={styles.optionTitle}>{title}</Text>
          {badge ? (
            <View style={styles.optionBadge}>
              <MaterialCommunityIcons name="check-circle" size={12} color={colors.greenStrong} />
              <Text maxFontSizeMultiplier={textScale.body} style={styles.optionBadgeText}>{badge}</Text>
            </View>
          ) : null}
        </View>
        <Text maxFontSizeMultiplier={textScale.body} style={styles.cardText}>{text}</Text>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={20} color={colors.muted} />
    </Pressable>
  );
}

type PreloadCardProps = {
  preload: PreImport | null;
  disabled: boolean;
  onPress: () => void;
};

/**
 * 新建数据库时的可选预导入入口：
 * 未导入为蓝色提示卡，导入成功后立刻转为绿色，并展示解析出的真实统计。
 */
function PreloadCard({ preload, disabled, onPress }: PreloadCardProps) {
  const ready = preload !== null;
  const accent = ready ? colors.green : colors.navy;
  const soft = ready ? colors.greenSoft : colors.navySoft;
  return (
    <Pressable
      style={({ pressed }) => [
        styles.preloadCard,
        { backgroundColor: soft },
        pressed && styles.pressed,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={ready ? '重新导入备份数据' : '导入数据库'}
    >
      <View style={styles.preloadIcon}>
        <MaterialCommunityIcons
          // 空心圆圈内带对勾（本套字形里对应的名字是 check-circle-outline）
          name={ready ? 'check-circle-outline' : 'database-import-outline'}
          size={20}
          color={accent}
        />
      </View>
      <View style={styles.cardBody}>
        <Text maxFontSizeMultiplier={textScale.body} style={[styles.preloadTitle, { color: accent }]}>
          {ready ? '导入成功' : '导入数据库'}
        </Text>
        {preload ? (
          <>
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.cardText, { color: accent }]}>
              {`包含 ${preload.data.products.length} 个商品 · ${preload.data.logs.length} 条日志 · 最后更新 ${formatTimestamp(preload.updatedAt)}`}
            </Text>
            <Text maxFontSizeMultiplier={textScale.body} style={[styles.cardText, { color: accent }]}>再次点击可以重新导入</Text>
          </>
        ) : (
          <Text maxFontSizeMultiplier={textScale.body} style={[styles.cardText, { color: accent }]}>选择现有备份直接填充新建库（可选）</Text>
        )}
      </View>
    </Pressable>
  );
}

type SwipeActionProps = {
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  label: string;
  /** 图标主色，取语义色的 `base` 档。 */
  color: string;
  /** 标签字色，取同色相的 `strong` 档，与图标拉开一层。 */
  textColor: string;
  background: string;
  /** 与数据库卡片对齐的高度（取卡片实测高度），保证上下边缘与卡片一致。 */
  height?: number;
  disabled?: boolean;
  onPress: () => void;
};

/** 数据库卡片滑出的操作按钮：浅色底 + 正色图标 + 深色字。 */
function SwipeAction({
  icon,
  label,
  color,
  textColor,
  background,
  height = 0,
  disabled = false,
  onPress,
}: SwipeActionProps) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: background },
        height > 0 ? { height } : null,
        pressed && styles.pressed,
        disabled && styles.actionDisabled,
      ]}
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <MaterialCommunityIcons name={icon} size={20} color={color} />
      <Text maxFontSizeMultiplier={textScale.body} style={[styles.actionText, { color: textColor }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    // 左右各留 8，配合 swipeRow 的 8px 留白，卡片正好对齐页面 16px 边距。
    // 纵向节奏交给各元素自身的外边距，卡片间距由 swipeRow 的对称内边距撑出。
    paddingHorizontal: space.sm,
    paddingTop: space.md,
    paddingBottom: space.xxl,
    gap: 0,
  },
  titleTap: {
    alignSelf: 'flex-start',
  },
  headerTitle: {
    color: colors.ink,
    ...type.display,
    fontWeight: weight.bold,
  },
  /** 二级界面头部按钮：紧凑行动按钮（32 + 16 图标）。 */
  headerButton: {
    width: size.actionCompact,
    height: size.actionCompact,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.teal,
  },
  /** 统一按压反馈。 */
  pressed: {
    opacity: press.opacity,
  },
  sectionTitle: {
    marginHorizontal: space.sm,
    marginBottom: space.xs,
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.bold,
  },
  /** 第二个分组标题：与上一组拉开距离，区分「本机数据库 / 危险操作」。 */
  sectionTitleSpaced: {
    marginTop: space.lg,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    // 顶部强调条以边框实现：始终落在圆角内缘，不会与圆角图案冲突。
    // 未选中时用透明边占位，保证所有卡片高度与内容基线完全一致。
    borderTopWidth: space.xs,
    borderTopColor: 'transparent',
    paddingHorizontal: space.lg,
    // 12 + 4px 边框 = 视觉上仍是 16 的上内边距。
    paddingTop: space.md,
    paddingBottom: space.lg,
    ...elevation.card,
  },
  /** 使用中的数据库：顶部 4px 主题绿强调条。 */
  cardActive: {
    borderTopColor: colors.green,
  },
  cardPressed: {
    backgroundColor: colors.bg,
  },
  cardIcon: {
    width: size.iconTile,
    height: size.iconTile,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: {
    flex: 1,
    gap: space.xs,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  cardTitle: {
    flexShrink: 1,
    ...type.title,
    fontWeight: weight.bold,
  },
  cardText: {
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
  },
  /**
   * 「使用中」徽标：高度钉死在标题行高以内（18 + 4 = 22 < 24），
   * 这样选中态不会把标题行撑高，卡片高度始终一致。
   */
  activeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    height: type.caption.lineHeight + space.xs,
    backgroundColor: colors.greenSoft,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
  },
  activeText: {
    color: colors.greenStrong,
    ...type.caption,
    fontWeight: weight.bold,
  },
  hint: {
    marginHorizontal: space.sm,
    marginTop: space.xs,
    marginBottom: space.xs,
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
  },
  /**
   * Swipeable 容器会裁掉溢出内容，上下对称留 8 既能完整容纳阴影，
   * 又让卡片正好落在容器垂直中线上 —— 左右滑出的按钮按中线居中后与卡片严丝合缝。
   */
  swipeRow: {
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
  },
  /** 不在 Swipeable 里的独立卡片（如「重置所有数据库」）需要手动对齐左右与上方留白。 */
  cardOffset: {
    marginHorizontal: space.sm,
    marginTop: space.sm,
  },
  swipeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.sm,
    backgroundColor: colors.bg,
  },
  action: {
    width: size.swipeAction,
    // 与数据库卡片保持同一圆角，滑动时视觉不割裂。
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  actionText: {
    ...type.caption,
    fontWeight: weight.bold,
  },
  actionDisabled: {
    opacity: state.disabled,
  },
  rows: {
    gap: space.sm,
  },
  /** 「数据库更新」主弹窗的目标选择卡：与页面卡片同一套圆角、阴影与内边距。 */
  optionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    ...elevation.card,
  },
  optionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  optionTitle: {
    flexShrink: 1,
    color: colors.ink,
    ...type.title,
    fontWeight: weight.bold,
  },
  optionBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    height: type.caption.lineHeight + space.xs,
    backgroundColor: colors.greenSoft,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
  },
  optionBadgeText: {
    color: colors.greenStrong,
    ...type.caption,
    fontWeight: weight.bold,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.greenSoft,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  bannerText: {
    flex: 1,
    color: colors.greenStrong,
    ...type.caption,
    fontWeight: weight.bold,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: size.control,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    paddingHorizontal: space.md,
  },
  inputRowError: {
    borderWidth: 1,
    borderColor: colors.danger,
  },
  nameInput: {
    flex: 1,
    height: '100%',
    color: colors.ink,
    ...type.body,
  },
  inputClear: {
    width: size.touch,
    height: size.touch,
    alignItems: 'center',
    justifyContent: 'center',
  },
  /** 「新建数据库」里可选的预导入入口：靠统一的卡片海拔立起来。 */
  preloadCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    ...elevation.card,
  },
  preloadIcon: {
    width: size.iconTileSm,
    height: size.iconTileSm,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
  },
  preloadTitle: {
    ...type.title,
    fontWeight: weight.bold,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  // 红色圆形底块 + 与弹窗同色的微型 × 图标
  errorDot: {
    width: size.badge,
    height: size.badge,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.danger,
  },
  errorText: {
    flex: 1,
    color: colors.dangerStrong,
    ...type.caption,
    fontWeight: weight.bold,
  },
  snapshotLoading: {
    paddingVertical: space.lg,
    alignItems: 'center',
  },
  clipboardButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: size.touch,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.navySoft,
  },
  clipboardButtonText: {
    color: colors.navyStrong,
    ...type.body,
    fontWeight: weight.bold,
  },
  textArea: {
    height: size.textAreaHeight,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    color: colors.ink,
    ...type.body,
  },
  fieldError: {
    color: colors.dangerStrong,
    ...type.caption,
    fontWeight: weight.bold,
  },
  /** 确认导入弹窗里引导选择合并/覆盖的提示行。 */
  modeHint: {
    // 与上方「当前操作数据库」提示条拉开一档：12（内容区统一上边距）+ 4 = 16。
    marginTop: space.xs,
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.bold,
  },
  modes: {
    gap: space.sm,
  },
  mode: {
    borderRadius: radius.md,
    padding: space.md,
    backgroundColor: colors.bg,
  },
  modeActive: {
    backgroundColor: colors.tealSoft,
  },
  modeDanger: {
    backgroundColor: colors.dangerSoft,
  },
  modeTitle: {
    color: colors.ink,
    ...type.title,
    fontWeight: weight.bold,
  },
  modeTitleActive: {
    color: colors.tealStrong,
  },
  modeDangerTitle: {
    color: colors.dangerStrong,
  },
  modeText: {
    marginTop: space.xs,
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
  },
  warnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    backgroundColor: colors.dangerSoft,
    borderRadius: radius.md,
    padding: space.md,
  },
  warnText: {
    flex: 1,
    color: colors.dangerStrong,
    ...type.caption,
    fontWeight: weight.regular,
  },
  confirmInput: {
    minHeight: size.control,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.bg,
    paddingHorizontal: space.md,
    color: colors.ink,
    ...type.body,
  },
  confirmHint: {
    color: colors.muted,
    ...type.caption,
    fontWeight: weight.regular,
  },
});
