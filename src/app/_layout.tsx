import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { InventoryProvider, useInventory } from '@/context/InventoryContext';
import { SettingsProvider, useSettings } from '@/context/SettingsContext';
import { colors, weight } from '@/theme';

function RootNavigator() {
  const { ready } = useInventory();
  const { ready: settingsReady } = useSettings();

  if (!ready || !settingsReady) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" color={colors.teal} />
      </View>
    );
  }

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.bg },
        headerShadowVisible: false,
        headerTintColor: colors.ink,
        headerTitleStyle: { fontWeight: weight.bold, color: colors.ink },
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="scan/[mode]" options={{ headerShown: false, animation: 'slide_from_bottom' }} />
      <Stack.Screen name="product/[id]" options={{ title: '商品详情' }} />
      <Stack.Screen name="database/index" options={{ title: '数据库管理' }} />
      <Stack.Screen name="about" options={{ title: '关于' }} />
      <Stack.Screen name="changelog" options={{ title: '更新日志' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    // 商品详情页的条码左滑操作依赖手势系统，安卓必须在根部提供 GestureHandlerRootView。
    <GestureHandlerRootView style={styles.root}>
      <SettingsProvider>
        <InventoryProvider>
          <StatusBar style="dark" />
          <RootNavigator />
        </InventoryProvider>
      </SettingsProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
});
