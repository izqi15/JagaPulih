import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ScrollView,
  StyleSheet,
  Alert,
  StatusBar,
  RefreshControl,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  AppState,
  Vibration,
} from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { supabase, DEVICE_ID } from './src/supabaseClient';

type DeviceStatus = {
  device_id: string;
  is_online: boolean;
  battery_percent: number;
  fall_detected: boolean;
  med_alarm_active: boolean;
  med_overdue_alert: boolean;
  last_med_taken_at: string | null;
  last_heartbeat_at: string | null;
};

type MedicationSchedule = {
  id: string;
  device_id: string;
  label: string;
  hour: number;
  minute: number;
  is_enabled: boolean;
};

type Tab = 'home' | 'schedule' | 'add';

const C = {
  ink: '#12303A',
  inkSoft: '#4A6670',
  inkMute: '#8CA2A8',
  bg: '#EEF4F3',
  surface: '#FFFFFF',
  line: '#DCE7E6',
  pulse: '#1FA97A',
  pulseBg: '#DDF5EC',
  pulseText: '#0E7A57',
  alert: '#E5484D',
  alertBg: '#FDECEC',
  alertText: '#A62A2F',
  amber: '#D98A0B',
  amberBg: '#FFF3DB',
  accent: '#0F6E7A',
  accentBg: '#E0F1F3',
};

const pad = (n: number) => String(n).padStart(2, '0');

// ---------- notifikasi ----------
const NOTIF_VISIBLE_MS = 10000; // notifikasi / banner tampil 10 detik
const ALERT_CHANNEL = 'alerts';

// Saat app terbuka: tanpa banner sistem (diganti banner di dalam app), tetap bunyi.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

async function registerForPushNotificationsAsync() {
  if (!Device.isDevice) {
    Alert.alert('Debug 1', 'Terdeteksi bukan perangkat fisik.');
    return;
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') {
    Alert.alert('Debug 2', 'Izin notifikasi ditolak: ' + finalStatus);
    return;
  }

  const projectId =
    Constants?.expoConfig?.extra?.eas?.projectId ??
    Constants?.easConfig?.projectId ??
    '36829580-ecbe-4967-96ef-a88e4831b1a5';

  try {
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    if (!supabase) {
      Alert.alert('Debug 3', 'Koneksi supabase null');
      return;
    }

    const { error } = await supabase
      .from('device_tokens')
      .upsert({ token: token }, { onConflict: 'token' });

    if (error) {
      Alert.alert('Error Supabase', error.message);
    } else {
      Alert.alert('Berhasil!', 'Token tersimpan: ' + token);
    }
    return token;
  } catch (err: any) {
    Alert.alert('Error Expo Token', String(err?.message ?? err));
  }
}

type AlertKind = 'fall' | 'late';
type Banner = { kind: AlertKind; title: string; body: string };

const ALERT_TEXT: Record<AlertKind, { title: string; body: string }> = {
  fall: {
    title: 'Peringatan: pasien terdeteksi jatuh',
    body: 'Sensor mendeteksi potensi jatuh. Segera periksa kondisi pasien.',
  },
  late: {
    title: 'Obat belum diminum',
    body: 'Alarm obat sudah lewat 5 menit tanpa konfirmasi dari pasien.',
  },
};

export default function App() {
  const [tab, setTab] = useState<Tab>('home');
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [schedules, setSchedules] = useState<MedicationSchedule[]>([]);
  const [label, setLabel] = useState('');
  const [hour, setHour] = useState('08');
  const [minute, setMinute] = useState('00');
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);

  // status sebelumnya (null = belum diketahui). Notifikasi hanya saat berubah false -> true.
  const prevFall = useRef<boolean | null>(null);
  const prevLate = useRef<boolean | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---------- notifikasi & push token ----------
  useEffect(() => {
    (async () => {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, {
          name: 'Peringatan pasien',
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 400, 200, 400],
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        });
      }
      await registerForPushNotificationsAsync();
    })().catch(() => { });
  }, []);

  const notify = useCallback(async (kind: AlertKind) => {
    const { title, body } = ALERT_TEXT[kind];

    // 1) banner di dalam app, 10 detik
    setBanner({ kind, title, body });
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    bannerTimer.current = setTimeout(() => setBanner(null), NOTIF_VISIBLE_MS);
    if (AppState.currentState === 'active') Vibration.vibrate([0, 400, 200, 400]);

    // 2) notifikasi sistem (identifier tetap = tidak menumpuk), hilang otomatis 10 detik
    try {
      const id = await Notifications.scheduleNotificationAsync({
        identifier: `jagapulih-${kind}`,
        content: {
          title,
          body,
          sound: true,
          priority: Notifications.AndroidNotificationPriority.MAX,
        },
        trigger: Platform.OS === 'android' ? { channelId: ALERT_CHANNEL } : null,
      });
      setTimeout(() => {
        Notifications.dismissNotificationAsync(id).catch(() => { });
      }, NOTIF_VISIBLE_MS);
    } catch {
      // izin notifikasi ditolak: banner di dalam app tetap tampil
    }
  }, []);

  // Dipanggil tiap status baru masuk (realtime atau muat ulang). Aman dipanggil berulang.
  const checkTransitions = useCallback(
    (row: DeviceStatus) => {
      const fall = Boolean(row.fall_detected);
      const late = Boolean(row.med_overdue_alert);

      if (prevFall.current === false && fall) notify('fall');
      if (prevLate.current === false && late) notify('late');

      prevFall.current = fall;
      prevLate.current = late;
    },
    [notify]
  );

  // ---------- data ----------
  const loadData = useCallback(async () => {
    if (!supabase) return;

    const { data: dev } = await supabase
      .from('device_status')
      .select('*')
      .eq('device_id', DEVICE_ID)
      .single();
    if (dev) {
      setStatus(dev as DeviceStatus);
      checkTransitions(dev as DeviceStatus);
    }

    const { data: sched } = await supabase
      .from('medication_schedules')
      .select('*')
      .eq('device_id', DEVICE_ID)
      .order('hour', { ascending: true })
      .order('minute', { ascending: true });
    if (sched) setSchedules(sched as MedicationSchedule[]);
  }, [checkTransitions]);

  useEffect(() => {
    loadData();
    if (!supabase) return;

    const channel = supabase
      .channel('jagapulih-realtime')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'device_status',
          filter: `device_id=eq.${DEVICE_ID}`,
        },
        (payload) => {
          const row = payload.new as DeviceStatus | undefined;
          if (row && row.device_id === DEVICE_ID) {
            setStatus(row);
            checkTransitions(row);
          } else {
            loadData();
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'medication_schedules' },
        () => loadData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadData, checkTransitions]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const addSchedule = async () => {
    if (!supabase) return;

    const h = parseInt(hour, 10);
    const m = parseInt(minute, 10);
    if (
      !label.trim() ||
      Number.isNaN(h) ||
      Number.isNaN(m) ||
      h < 0 ||
      h > 23 ||
      m < 0 ||
      m > 59
    ) {
      Alert.alert(
        'Input tidak valid',
        'Isi nama obat serta jam (0-23) dan menit (0-59) dengan benar.'
      );
      return;
    }

    const { error } = await supabase.from('medication_schedules').insert({
      device_id: DEVICE_ID,
      label: label.trim(),
      hour: h,
      minute: m,
      is_enabled: true,
    });

    if (error) {
      Alert.alert('Gagal menambah jadwal', error.message);
      return;
    }

    setLabel('');
    await loadData();
    setTab('schedule');
  };

  const deleteSchedule = async (id: string) => {
    if (!supabase) return;
    const { error } = await supabase
      .from('medication_schedules')
      .delete()
      .eq('id', id);
    if (!error) loadData();
  };

  const confirmDelete = (item: MedicationSchedule) => {
    Alert.alert('Hapus jadwal?', `${item.label} • ${pad(item.hour)}:${pad(item.minute)}`, [
      { text: 'Batal', style: 'cancel' },
      { text: 'Hapus', style: 'destructive', onPress: () => deleteSchedule(item.id) },
    ]);
  };

  const clearFallAlert = async () => {
    if (!supabase) return;
    await supabase
      .from('device_status')
      .update({ fall_detected: false })
      .eq('device_id', DEVICE_ID);
  };

  // ---------- online = heartbeat masih baru ----------
  const HEARTBEAT_TIMEOUT_MS = 20000;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  // ---------- derived ----------
  const lastBeat = status?.last_heartbeat_at
    ? new Date(status.last_heartbeat_at).getTime()
    : 0;
  const isOnline =
    Boolean(status?.is_online) && now - lastBeat < HEARTBEAT_TIMEOUT_MS;
  const battery = isOnline ? status?.battery_percent ?? null : null;

  const nextSchedule = useMemo(() => {
    if (schedules.length === 0) return null;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const upcoming = schedules.find((s) => s.hour * 60 + s.minute >= nowMin);
    return upcoming ?? schedules[0]; // lewat tengah malam: balik ke jadwal pertama
  }, [schedules]);

  // ---------- pulse animation (online dot) ----------
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!isOnline) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1600,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [isOnline, pulse]);

  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });

  // ---------- pieces ----------
  const Header = (
    <View style={styles.header}>
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>JagaPulih</Text>
        <Text style={styles.subtitle}>Perangkat {DEVICE_ID}</Text>
      </View>

      <View style={[styles.statusPill, isOnline ? styles.pillOnline : styles.pillOffline]}>
        <View style={styles.dotWrap}>
          {isOnline && (
            <Animated.View
              style={[
                styles.dotRing,
                { opacity: ringOpacity, transform: [{ scale: ringScale }] },
              ]}
            />
          )}
          <View
            style={[
              styles.dot,
              { backgroundColor: isOnline ? C.pulse : C.alert },
            ]}
          />
        </View>
        <Text
          style={[
            styles.pillText,
            { color: isOnline ? C.pulseText : C.alertText },
          ]}
        >
          {isOnline ? 'Online' : 'Offline'}
        </Text>
      </View>
    </View>
  );

  const renderHome = () => (
    <ScrollView
      contentContainerStyle={styles.pageContent}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      showsVerticalScrollIndicator={false}
    >
      {status?.fall_detected && (
        <View style={styles.alertBox}>
          <Text style={styles.alertTitle}>Peringatan deteksi jatuh</Text>
          <Text style={styles.alertDesc}>
            Sensor mendeteksi potensi jatuh pada perangkat pasien. Segera periksa kondisi pasien.
          </Text>
          <TouchableOpacity style={styles.alertBtn} onPress={clearFallAlert} activeOpacity={0.85}>
            <Text style={styles.alertBtnText}>Tandai sudah ditangani</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Next medication */}
      <View style={styles.heroCard}>
        <Text style={styles.heroLabel}>Obat berikutnya</Text>
        {nextSchedule ? (
          <>
            <Text style={styles.heroTime}>
              {pad(nextSchedule.hour)}:{pad(nextSchedule.minute)}
            </Text>
            <Text style={styles.heroMed} numberOfLines={2}>
              {nextSchedule.label}
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.heroEmpty}>Belum ada jadwal</Text>
            <TouchableOpacity onPress={() => setTab('add')} activeOpacity={0.8}>
              <Text style={styles.heroLink}>Tambah jadwal obat</Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      {/* Telemetry */}
      <View style={styles.grid}>
        <View style={styles.metricCard}>
          <Text style={styles.metricLabel}>Baterai</Text>
          <Text style={styles.metricValue}>{battery !== null ? `${battery}%` : '--'}</Text>
          <View style={styles.barTrack}>
            <View
              style={[
                styles.barFill,
                {
                  width: `${Math.max(0, Math.min(100, battery ?? 0))}%`,
                  backgroundColor:
                    battery !== null && battery <= 20 ? C.alert : C.pulse,
                },
              ]}
            />
          </View>
          <Text style={styles.metricHint}>
            {isOnline ? 'Li-Po 300mAh' : 'Perangkat offline'}
          </Text>
        </View>

        <View style={styles.metricCard}>
          <Text style={styles.metricLabel}>Alarm obat</Text>
          <Text
            style={[
              styles.metricValue,
              { color: status?.med_alarm_active ? C.amber : C.ink },
            ]}
          >
            {status?.med_alarm_active ? 'Aktif' : 'Siaga'}
          </Text>
          <View
            style={[
              styles.tag,
              { backgroundColor: status?.med_overdue_alert ? C.amberBg : C.pulseBg },
            ]}
          >
            <Text
              style={[
                styles.tagText,
                { color: status?.med_overdue_alert ? C.amber : C.pulseText },
              ]}
            >
              {status?.med_overdue_alert ? 'Terlambat >5 mnt' : 'Tepat waktu'}
            </Text>
          </View>
        </View>
      </View>
    </ScrollView>
  );

  const renderSchedule = () => (
    <FlatList
      data={schedules}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.pageContent}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      ListHeaderComponent={
        <View style={styles.pageHead}>
          <Text style={styles.pageTitle}>Jadwal obat</Text>
          <Text style={styles.pageSub}>
            {schedules.length > 0
              ? `${schedules.length} jadwal tersimpan`
              : 'Belum ada jadwal'}
          </Text>
        </View>
      }
      ListEmptyComponent={
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>Belum ada jadwal obat</Text>
          <Text style={styles.emptyText}>
            Tambahkan jadwal supaya perangkat pasien membunyikan alarm tepat waktu.
          </Text>
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => setTab('add')}
            activeOpacity={0.85}
          >
            <Text style={styles.primaryBtnText}>Tambah jadwal</Text>
          </TouchableOpacity>
        </View>
      }
      renderItem={({ item }) => (
        <View style={styles.scheduleItem}>
          <View style={styles.timeBadge}>
            <Text style={styles.timeBadgeText}>
              {pad(item.hour)}:{pad(item.minute)}
            </Text>
          </View>
          <Text style={styles.scheduleLabel} numberOfLines={2}>
            {item.label}
          </Text>
          <TouchableOpacity
            onPress={() => confirmDelete(item)}
            style={styles.deleteBtn}
            activeOpacity={0.7}
          >
            <Text style={styles.deleteText}>Hapus</Text>
          </TouchableOpacity>
        </View>
      )}
    />
  );

  const renderAdd = () => (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.pageContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.pageHead}>
          <Text style={styles.pageTitle}>Tambah jadwal obat</Text>
          <Text style={styles.pageSub}>Alarm akan berbunyi di perangkat pasien.</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.fieldLabel}>Nama obat</Text>
          <TextInput
            style={styles.input}
            placeholder="Contoh: Amlodipine 5mg"
            placeholderTextColor={C.inkMute}
            value={label}
            onChangeText={setLabel}
          />

          <View style={styles.row}>
            <View style={styles.halfWrap}>
              <Text style={styles.fieldLabel}>Jam (00–23)</Text>
              <TextInput
                style={[styles.input, styles.timeInput]}
                placeholder="08"
                placeholderTextColor={C.inkMute}
                keyboardType="number-pad"
                maxLength={2}
                value={hour}
                onChangeText={setHour}
              />
            </View>
            <Text style={styles.colon}>:</Text>
            <View style={styles.halfWrap}>
              <Text style={styles.fieldLabel}>Menit (00–59)</Text>
              <TextInput
                style={[styles.input, styles.timeInput]}
                placeholder="00"
                placeholderTextColor={C.inkMute}
                keyboardType="number-pad"
                maxLength={2}
                value={minute}
                onChangeText={setMinute}
              />
            </View>
          </View>

          <TouchableOpacity style={styles.primaryBtn} onPress={addSchedule} activeOpacity={0.85}>
            <Text style={styles.primaryBtnText}>Simpan jadwal</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );

  const NavItem = ({
    id,
    text,
    icon,
    iconActive,
  }: {
    id: Tab;
    text: string;
    icon: keyof typeof Ionicons.glyphMap;
    iconActive: keyof typeof Ionicons.glyphMap;
  }) => {
    const active = tab === id;
    return (
      <TouchableOpacity
        style={styles.navItem}
        onPress={() => setTab(id)}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={text}
        accessibilityState={{ selected: active }}
      >
        <View style={[styles.navPill, active && styles.navPillActive]}>
          <Ionicons
            name={active ? iconActive : icon}
            size={24}
            color={active ? C.accent : C.inkMute}
          />
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <StatusBar barStyle="dark-content" />

      {banner && (
        <TouchableOpacity
          activeOpacity={0.9}
          onPress={() => setBanner(null)}
          style={[
            styles.banner,
            banner.kind === 'fall' ? styles.bannerFall : styles.bannerLate,
            { top: (Platform.OS === 'android' ? StatusBar.currentHeight ?? 24 : 52) + 8 },
          ]}
        >
          <Text style={styles.bannerTitle}>{banner.title}</Text>
          <Text style={styles.bannerBody}>{banner.body}</Text>
        </TouchableOpacity>
      )}
      {Header}

      <View style={{ flex: 1 }}>
        {tab === 'home' && renderHome()}
        {tab === 'schedule' && renderSchedule()}
        {tab === 'add' && renderAdd()}
      </View>

      <View style={styles.navbar}>
        <NavItem id="home" text="Beranda" icon="home-outline" iconActive="home" />
        <NavItem id="schedule" text="Jadwal" icon="alarm-outline" iconActive="alarm" />
        <NavItem id="add" text="Tambah" icon="add-circle-outline" iconActive="add-circle" />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 50,
    elevation: 12,
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  bannerFall: { backgroundColor: C.alert },
  bannerLate: { backgroundColor: C.amber },
  bannerTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  bannerBody: { color: '#FFFFFF', fontSize: 13, marginTop: 3, lineHeight: 18 },
  container: {
    flex: 1,
    backgroundColor: C.bg,
  },

  // header
  header: {
    paddingHorizontal: 20,
    paddingTop: 40,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  title: {
    fontSize: 24,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 12,
    color: C.inkSoft,
    marginTop: 2,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    paddingRight: 14,
    paddingVertical: 8,
    borderRadius: 999,
    gap: 8,
  },
  pillOnline: { backgroundColor: C.pulseBg },
  pillOffline: { backgroundColor: C.alertBg },
  dotWrap: {
    width: 10,
    height: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 999,
  },
  dotRing: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 999,
    backgroundColor: C.pulse,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '700',
  },

  // pages
  pageContent: {
    padding: 20,
    paddingBottom: 28,
  },
  pageHead: {
    marginBottom: 16,
  },
  pageTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.4,
  },
  pageSub: {
    fontSize: 13,
    color: C.inkSoft,
    marginTop: 3,
  },

  // fall alert
  alertBox: {
    backgroundColor: C.alertBg,
    borderWidth: 1,
    borderColor: '#F5B5B7',
    borderRadius: 18,
    padding: 16,
    marginBottom: 16,
  },
  alertTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: C.alertText,
  },
  alertDesc: {
    fontSize: 13,
    lineHeight: 19,
    color: '#7A2024',
    marginTop: 4,
    marginBottom: 12,
  },
  alertBtn: {
    backgroundColor: C.alert,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignSelf: 'flex-start',
  },
  alertBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },

  // hero
  heroCard: {
    backgroundColor: C.ink,
    borderRadius: 22,
    padding: 22,
    marginBottom: 16,
  },
  heroLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#9FC2C9',
  },
  heroTime: {
    fontSize: 54,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: -2,
    marginTop: 6,
  },
  heroMed: {
    fontSize: 17,
    fontWeight: '600',
    color: '#D6E8EB',
    marginTop: 2,
  },
  heroEmpty: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FFFFFF',
    marginTop: 8,
  },
  heroLink: {
    fontSize: 14,
    fontWeight: '700',
    color: '#7FE0BE',
    marginTop: 10,
  },

  // metrics
  grid: {
    flexDirection: 'row',
    gap: 12,
  },
  metricCard: {
    flex: 1,
    backgroundColor: C.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: C.line,
  },
  metricLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: C.inkSoft,
  },
  metricValue: {
    fontSize: 26,
    fontWeight: '800',
    color: C.ink,
    marginTop: 6,
    letterSpacing: -0.5,
  },
  metricHint: {
    fontSize: 12,
    color: C.inkMute,
    marginTop: 8,
  },
  barTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: C.line,
    marginTop: 10,
    overflow: 'hidden',
  },
  barFill: {
    height: 6,
    borderRadius: 999,
  },
  tag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    marginTop: 12,
  },
  tagText: {
    fontSize: 12,
    fontWeight: '700',
  },

  // form
  card: {
    backgroundColor: C.surface,
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
    borderColor: C.line,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: C.inkSoft,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: C.ink,
    backgroundColor: C.bg,
    marginBottom: 14,
  },
  timeInput: {
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  colon: {
    fontSize: 24,
    fontWeight: '800',
    color: C.inkMute,
    marginTop: 14,
  },
  halfWrap: {
    flex: 1,
  },
  primaryBtn: {
    backgroundColor: C.accent,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },

  // schedule list
  scheduleItem: {
    backgroundColor: C.surface,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: C.line,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  timeBadge: {
    backgroundColor: C.accentBg,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  timeBadgeText: {
    color: C.accent,
    fontWeight: '800',
    fontSize: 16,
    letterSpacing: -0.3,
  },
  scheduleLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    color: C.ink,
  },
  deleteBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: C.alertBg,
  },
  deleteText: {
    color: C.alertText,
    fontSize: 13,
    fontWeight: '700',
  },
  emptyCard: {
    backgroundColor: C.surface,
    borderRadius: 18,
    padding: 22,
    borderWidth: 1,
    borderColor: C.line,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: C.ink,
  },
  emptyText: {
    color: C.inkSoft,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 16,
  },

  // navbar
  navbar: {
    flexDirection: 'row',
    backgroundColor: C.surface,
    borderTopWidth: 1,
    borderTopColor: C.line,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
  },
  navPill: {
    width: 64,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
  },
  navPillActive: {
    backgroundColor: C.accentBg,
  },
});