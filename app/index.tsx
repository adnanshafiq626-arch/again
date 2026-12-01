import { addNotificationResponseReceivedListener, clearLastNotificationResponse, getLastNotificationResponse } from 'expo-notifications';
import { allowReminders, reconcileReminders, sendTestReminder } from '../lib/reminders';
import Constants from 'expo-constants';
import { getDocumentAsync } from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import type { PressableProps, StyleProp, ViewStyle } from 'react-native';
import Animated, { FadeIn, FadeInRight, FadeInUp, SlideInRight, SlideOutRight, interpolateColor, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { FloatingTabBar, type Destination } from '../components/floating-tab-bar';
import DateTimePicker from '@react-native-community/datetimepicker';
import { MaterialIcons } from '@expo/vector-icons';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { useSQLiteContext, SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import * as Updates from 'expo-updates';
import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, BackHandler, Keyboard, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

if (Platform.OS === 'android' && Constants.executionEnvironment !== 'storeClient') {
  void SplashScreen.preventAutoHideAsync().catch(() => {});
}

const color = {
  surface: '#FCF8FD', low: '#F5F1F6', container: '#EFEBF0', divider: '#E4E0E5',
  text: '#1C1B1F', muted: '#48454E', primary: '#4A4459', selected: '#E6E1E6', outline: '#79747E',
  white: '#FFFFFF', error: '#B3261E',
};
const categories = ['Entertainment', 'Apps & Software', 'Gaming', 'Health & Fitness', 'Bills & Utilities', 'Other'] as const;
type Category = typeof categories[number];
const currencies = { USD: 'US Dollar', PKR: 'Pakistani Rupee', EUR: 'Euro', GBP: 'British Pound', CAD: 'Canadian Dollar', AUD: 'Australian Dollar', AED: 'UAE Dirham', INR: 'Indian Rupee' } as const;
type Currency = keyof typeof currencies;
const isCurrency = (value: unknown): value is Currency => typeof value === 'string' && Object.hasOwn(currencies, value);
type Plan = { id: number; name: string; cents: number; cycle: 'Monthly' | 'Yearly'; date: string; status: 'active' | 'trial' | 'ending'; reminder: number; category: Category; currency: Currency };
const filters = ['All', 'Renewing', 'Ending'] as const;
const money = (cents: number, currency: Currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
const dateText = (value: string, full = false) => new Date(value + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(full && { year: 'numeric' }) });
function localDate(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
function nextRenewal(anchor: string, cycle: Plan['cycle'], today: string) {
  if (anchor >= today) return anchor;
  const [year, month, day] = anchor.split('-').map(Number);
  const [currentYear, currentMonth] = today.split('-').map(Number);
  const period = cycle === 'Yearly' ? 12 : 1;
  const elapsed = (currentYear - year) * 12 + currentMonth - month;
  const candidate = (months: number) => {
    const date = new Date(year, month - 1 + months, 1);
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, lastDay));
    return localDate(date);
  };
  const months = Math.floor(elapsed / period) * period;
  const date = candidate(months);
  return date < today ? candidate(months + period) : date;
}
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00');
  return !Number.isNaN(date.valueOf()) && localDate(date) === value;
}
function Label({ children, size = 14, bold = false, tone = color.text }: { children: React.ReactNode; size?: number; bold?: boolean; tone?: string }) {
  return <Text style={{ color: tone, fontFamily: bold ? 'CadenceBold' : 'CadenceRegular', fontSize: size, fontVariant: ['tabular-nums'], includeFontPadding: false }}>{children}</Text>;
}
function Button({ label, onPress, outline = false, disabled = false }: { label: string; onPress: () => void; outline?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, outline && styles.outline, (pressed || disabled) && styles.faded]}>
    <Label bold tone={outline ? color.primary : color.white}>{label}</Label>
  </Pressable>;
}

export default function Again() {
  const [loaded, fontError] = useFonts({ CadenceRegular: require('../assets/fonts/Manrope-Regular.ttf'), CadenceBold: require('../assets/fonts/Manrope-Bold.ttf'), CadenceDisplay: require('../assets/fonts/Manrope-ExtraBold.ttf') });
  if (!loaded && !fontError) return <View style={[styles.page, styles.overviewPage]} />;
  return <SQLiteProvider databaseName="cadence.db" onInit={async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, cents INTEGER NOT NULL,
      cycle TEXT NOT NULL, date TEXT NOT NULL, status TEXT DEFAULT 'active', reminder INTEGER DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'Other', currency TEXT NOT NULL DEFAULT 'USD'
    );`);
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(plans)');
    if (!columns.some(column => column.name === 'currency')) {
      await db.execAsync("ALTER TABLE plans ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
    }
    await db.execAsync('CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    await db.execAsync('CREATE TABLE IF NOT EXISTS reminder_schedule (key TEXT PRIMARY KEY, fire_at INTEGER NOT NULL)');
    if (!columns.some(column => column.name === 'category')) {
      await db.execAsync("ALTER TABLE plans ADD COLUMN category TEXT NOT NULL DEFAULT 'Other'");
    }
    await db.execAsync(`UPDATE plans SET category = CASE
      WHEN category = 'Media' THEN 'Entertainment'
      WHEN category IN ('Tech', 'Work', 'Productivity', 'Storage', 'AI') THEN 'Apps & Software'
      WHEN category = 'Essentials' THEN 'Bills & Utilities'
      ELSE 'Other'
    END WHERE category IS NULL OR category NOT IN ('Entertainment', 'Apps & Software', 'Gaming', 'Health & Fitness', 'Bills & Utilities', 'Other')`);
  }}><Tracker /></SQLiteProvider>;
}

function Tracker() {
  const { bottom: bottomInset } = useSafeAreaInsets();
  const db = useSQLiteContext();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [clockDate, setClockDate] = useState(localDate());
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Destination>('Overview');
  const [filter, setFilter] = useState<typeof filters[number]>('All');
  const [route, setRoute] = useState<'main' | 'add' | 'detail' | 'settings'>('main');
  const [defaultCurrency, setDefaultCurrency] = useState<Currency>('USD');
  const [spendingCurrency, setSpendingCurrency] = useState<Currency>();
  const [planCurrency, setPlanCurrency] = useState<Currency>('USD');
  const [reminderDays, setReminderDays] = useState('3');
  const [reminder, setReminder] = useState(false);
  const [reminderPermission, setReminderPermission] = useState(false);
  const [renewalConfirmation, setRenewalConfirmation] = useState<Plan>();
  const [testPending, setTestPending] = useState(false);
  const [reminderMessage, setReminderMessage] = useState('');
  const [picker, setPicker] = useState<'defaultCurrency' | 'planCurrency' | 'reminderDays'>();
  const [detailId, setDetailId] = useState<number>();
  const [editing, setEditing] = useState<Plan>();
  const [restoringRenewal, setRestoringRenewal] = useState(false);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [cycle, setCycle] = useState<Plan['cycle']>('Monthly');
  const [category, setCategory] = useState<Category>('Other');
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; amount?: string; date?: string }>({});
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Plan>();
  const [deleteError, setDeleteError] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      db.getAllAsync<Plan>('SELECT * FROM plans ORDER BY date, id'),
      db.getAllAsync<{ key: string; value: string }>('SELECT key, value FROM preferences'),
    ]).then(([rows, preferences]) => {
      const savedCurrency = preferences.find(item => item.key === 'defaultCurrency')?.value;
      const savedDays = preferences.find(item => item.key === 'reminderDays')?.value;
      if (mounted && isCurrency(savedCurrency)) setDefaultCurrency(savedCurrency);
      if (mounted && savedDays && ['1', '3', '7'].includes(savedDays)) setReminderDays(savedDays);
      if (mounted) { setPlans(rows); setReady(true); }
    }).catch(() => Alert.alert('Unable to load subscriptions', 'Close and reopen Again to try again.'));
    return () => { mounted = false; };
  }, [db]);

  const [discardDestination, setDiscardDestination] = useState<'detail' | 'main'>();

  function back() {
    if (saving.current) return;
    if (route === 'settings' && picker) { setPicker(undefined); return; }
    if (datePickerOpen) {
      setDatePickerOpen(false);
      return;
    }
    if (route !== 'add') { setRoute('main'); return; }
    const destination = editing ? 'detail' : 'main';
    const changed = editing
      ? name !== editing.name || amount !== (editing.cents / 100).toFixed(2) || date !== (restoringRenewal ? '' : editing.date) || cycle !== editing.cycle || category !== editing.category || planCurrency !== editing.currency || reminder !== Boolean(editing.reminder)
      : Boolean(name || amount || date || cycle !== 'Monthly' || category !== 'Other' || planCurrency !== defaultCurrency || reminder);
    if (!changed) { setRoute(destination); return; }
    Keyboard.dismiss();
    setDiscardDestination(destination);
  }
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route === 'main') return false;
      back();
      return true;
    });
    return () => sub.remove();
  });

  function openForm(plan?: Plan, restoreRenewal = false) {
    setRestoringRenewal(restoreRenewal);
    setEditing(plan);
    setReminder(Boolean(plan?.reminder));
    setReminderPermission(false);
    setPlanCurrency(plan?.currency ?? defaultCurrency);
    setName(plan?.name ?? '');
    setAmount(plan ? (plan.cents / 100).toFixed(2) : '');
    setDate(restoreRenewal ? '' : plan?.date ?? '');
    setCycle(plan?.cycle ?? 'Monthly');
    setCategory(plan?.category ?? 'Other');
    setErrors({});
    setDatePickerOpen(false);
    setRoute('add');
  }
  function openDatePicker() {
    Keyboard.dismiss();
    setDatePickerOpen(true);
  }

  function applyDate(chosen: Date) {
    setDate(localDate(chosen));
    setErrors(current => ({ ...current, date: undefined }));
    setDatePickerOpen(false);
  }

  const cents = Math.round(Number(amount) * 100);
  const nextErrors = {
      name: name.trim() ? undefined : 'Enter a subscription name.',
      amount: /^\d+(\.\d{1,2})?$/.test(amount) && cents > 0 && Number.isSafeInteger(cents) ? undefined : 'Enter a positive amount with up to two decimals.',
      date: !validDate(date) ? 'Choose a valid date.' : restoringRenewal && date < localDate() ? 'Choose today or a future date.' : undefined,
    };
  const canSave = !Object.values(nextErrors).some(Boolean);

  async function save() {
    if (saving.current) return;
    setErrors(nextErrors);
    if (!canSave) return;
    saving.current = true;
    setBusy(true);
    try {
      const values = { name: name.trim(), cents, cycle, date, category, currency: planCurrency, reminder: reminder ? 1 : 0 };
      if (editing) {
        const original = plans.find(plan => plan.id === editing.id);
        const billingDate = !restoringRenewal && date === editing.date && cycle === editing.cycle ? original?.date ?? date : date;
        const status = restoringRenewal ? 'active' : editing.status;
        await db.runAsync('UPDATE plans SET name = ?, cents = ?, cycle = ?, date = ?, category = ?, currency = ?, reminder = ?, status = ? WHERE id = ?',
          values.name, cents, cycle, billingDate, category, planCurrency, values.reminder, status, editing.id);
        setPlans(rows => rows.map(plan => plan.id === editing.id ? { ...plan, ...values, date: billingDate, status } : plan));
        setRoute('detail');
      } else {
        const result = await db.runAsync('INSERT INTO plans (name, cents, cycle, date, category, currency, reminder) VALUES (?, ?, ?, ?, ?, ?, ?)',
          values.name, cents, cycle, date, category, planCurrency, values.reminder);
        setPlans(rows => [...rows, { ...values, id: result.lastInsertRowId, status: 'active' }]);
        setRoute('main');
      }
    } catch {
      Alert.alert('Subscription could not be saved', 'Your entries are still here. Try again.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    const refresh = () => setClockDate(localDate());
    const timer = setInterval(refresh, 15_000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { clearInterval(timer); listener.remove(); };
  }, []);
  const today = clockDate;
  const month = today.slice(0, 7);
  const monthStart = month + '-01';
  const monthCharges = plans.flatMap(plan => {
    if (plan.status !== 'active') return [];
    const chargeDate = nextRenewal(plan.date, plan.cycle, monthStart);
    return chargeDate.startsWith(month) ? [{ plan, chargeDate }] : [];
  });
  const monthlyDue = new Map<Currency, bigint>();
  const monthlyPaid = new Map<Currency, bigint>();
  for (const { plan, chargeDate } of monthCharges) {
    const totals = chargeDate < today ? monthlyPaid : monthlyDue;
    totals.set(plan.currency, (totals.get(plan.currency) ?? 0n) + BigInt(plan.cents));
  }
  const ordered = plans.map(plan => plan.status === 'active' ? { ...plan, date: nextRenewal(plan.date, plan.cycle, today) } : plan).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const active = ordered.filter(plan => plan.status === 'active');
  const upcomingEnd = new Date(today + 'T00:00:00');
  upcomingEnd.setDate(upcomingEnd.getDate() + 14);
  const upcomingCutoff = localDate(upcomingEnd);
  const scheduled = active;
  const withinWindow = scheduled.filter(plan => plan.date < upcomingCutoff).slice(0, 3);
  const upcoming = withinWindow.length ? withinWindow : scheduled.slice(0, 1);
  const endingPlans = ordered.filter(plan => plan.status !== 'active' && plan.date >= today);
  const statsPlans = [...active, ...endingPlans];
  const totals = new Map<Currency, number>();
  for (const plan of statsPlans) totals.set(plan.currency, (totals.get(plan.currency) ?? 0) + annualCost(plan));
  const statsCurrencies = [...totals.keys()].sort((a, b) => a === defaultCurrency ? -1 : b === defaultCurrency ? 1 : a.localeCompare(b));
  const overviewCurrencies = [...new Set(active.map(plan => plan.currency))]
    .sort((a, b) => a === defaultCurrency ? -1 : b === defaultCurrency ? 1 : a.localeCompare(b));
  const overviewCurrency = spendingCurrency && overviewCurrencies.includes(spendingCurrency) ? spendingCurrency : overviewCurrencies[0] ?? defaultCurrency;
  const currency = spendingCurrency && totals.has(spendingCurrency) ? spendingCurrency : statsCurrencies[0] ?? defaultCurrency;
  const endedPlans = ordered.filter(plan => plan.status !== 'active' && plan.date < today);
  const visible = filter === 'All' ? [...active, ...endingPlans, ...endedPlans] : filter === 'Renewing' ? active : endingPlans;
  const detail = ordered.find(plan => plan.id === detailId);
  const openDetail = (id: number) => { setDetailId(id); setRoute('detail'); };

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    function sync() {
      const renewals = plans.filter(plan => plan.status === 'active' && plan.reminder).flatMap(plan => {
        const dates = [];
        let chargeDate = nextRenewal(plan.date, plan.cycle, localDate());
        for (let cycle = 0; cycle < 3; cycle++) {
          dates.push({ planId: plan.id, chargeDate, title: plan.name + ' renews',
            body: money(plan.cents, plan.currency) + ' · ' + dateText(chargeDate, true) });
          const dayAfter = new Date(chargeDate + 'T12:00:00');
          dayAfter.setDate(dayAfter.getDate() + 1);
          chargeDate = nextRenewal(plan.date, plan.cycle, localDate(dayAfter));
        }
        return dates;
      });
      void reconcileReminders(db, renewals, Number(reminderDays)).catch(() => {
        if (!cancelled) setReminderMessage('Couldn’t update renewal reminders. Reopen Again to try again.');
      });
    }
    sync();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') sync(); });
    return () => { cancelled = true; listener.remove(); };
  }, [db, plans, ready, reminderDays]);

  useEffect(() => {
    if (!ready || Platform.OS === 'web') return;
    const openReminder = (response: ReturnType<typeof getLastNotificationResponse>) => {
      const planId = response?.notification.request.content.data?.planId;
      const identifier = response?.notification.request.identifier;
      if (typeof planId !== 'number' || (!identifier?.startsWith('again-renewal:') && identifier !== 'again-reminder-test')) return;
      clearLastNotificationResponse();
      if (!plans.some(plan => plan.id === planId)) return;
      setTab('Overview');
      setDetailId(planId);
      setRoute('detail');
    };
    const listener = addNotificationResponseReceivedListener(openReminder);
    openReminder(getLastNotificationResponse());
    return () => listener.remove();
  }, [plans, ready]);

  async function updateReminder(enabled: boolean) {
    if (!enabled) {
      setReminder(false);
      setReminderPermission(false);
      return;
    }
    try {
      const granted = await allowReminders();
      setReminder(granted);
      setReminderPermission(!granted);
    } catch {
      setReminderPermission(true);
    }
  }

  async function testReminder() {
    setTestPending(true);
    setReminderMessage('');
    try {
      const scheduled = await sendTestReminder(plans.find(plan => plan.status === 'active'));
      setReminderMessage(scheduled ? 'Test scheduled for about 10 seconds from now.' : 'Allow notifications in device settings to run the test.');
    } catch (error) {
      setReminderMessage(error instanceof Error ? error.message : 'Couldn’t schedule the test notification.');
    } finally {
      setTestPending(false);
    }
  }
  function row(plan: Plan, last: boolean, overview = false) {
    const dateLabel = dateText(plan.date, !overview);
    const caption = plan.status === 'trial' ? 'Trial ends ' + dateLabel : plan.status === 'ending'
      ? (plan.date < today ? 'Ended ' : 'Ends ') + dateLabel
      : (overview ? 'Due ' : 'Renews ') + dateLabel;
    return <PlanRow key={plan.id} plan={plan} caption={caption} amount={money(plan.cents, plan.currency)} amountNote={plan.cycle} last={last} onOpen={openDetail} grouped={overview} inventory={!overview} expired={plan.status !== 'active' && plan.date < today} />;
  }
  function confirmDelete(plan: Plan) {
    setDeleteError(false);
    setDeleteTarget(plan);
  }

  async function deletePlan() {
    if (!deleteTarget || saving.current) return;
    const id = deleteTarget.id;
    saving.current = true;
    setBusy(true);
    setDeleteError(false);
    try {
      await db.runAsync('DELETE FROM plans WHERE id = ?', id);
      setPlans(rows => rows.filter(plan => plan.id !== id));
      setDeleteTarget(undefined);
      setDetailId(undefined);
      setRoute('main');
    } catch {
      setDeleteError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function selectPreference(value: string) {
    if (!picker || (picker !== 'reminderDays' && !isCurrency(value)) || saving.current) return;
    if (picker === 'planCurrency' && isCurrency(value)) {
      setPlanCurrency(value);
      setPicker(undefined);
      return;
    }
    saving.current = true;
    try {
      await db.runAsync('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)', picker, value);
      if (picker === 'defaultCurrency' && isCurrency(value)) setDefaultCurrency(value);
      if (picker === 'reminderDays') setReminderDays(value);
      setPicker(undefined);
    } catch {
      Alert.alert('Unable to save setting', 'Try again.');
    } finally {
      saving.current = false;
    }
  }

  async function exportBackup() {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      if (!(await isAvailableAsync())) throw Error('Sharing is unavailable');
      const file = new File(Paths.cache, 'again-backup-' + localDate() + '-' + Date.now() + '.json');
      file.create();
      file.write(JSON.stringify({ app: 'Again', version: 1, plans }));
      await shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Export Again backup' });
    } catch {
      Alert.alert('Couldn’t export backup', 'Check that file sharing is available on this device.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function mergeBackup(imported: BackupPlan[]) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    let added = 0;
    try {
      await db.withTransactionAsync(async () => {
        const existing = await db.getAllAsync<Plan>('SELECT * FROM plans');
        const remaining = new Map<string, number>();
        for (const plan of existing) {
          const key = backupKey(plan);
          remaining.set(key, (remaining.get(key) ?? 0) + 1);
        }
        for (const plan of imported) {
          const key = backupKey(plan);
          const matches = remaining.get(key) ?? 0;
          if (matches > 0) {
            remaining.set(key, matches - 1);
            continue;
          }
          await db.runAsync('INSERT INTO plans (name, cents, cycle, date, status, reminder, category, currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            plan.name, plan.cents, plan.cycle, plan.date, plan.status, plan.reminder, plan.category, plan.currency);
          added += 1;
        }
      });
      setPlans(await db.getAllAsync<Plan>('SELECT * FROM plans ORDER BY date, id'));
      Alert.alert('Backup restored', added ? added + (added === 1 ? ' plan added.' : ' plans added.') : 'All plans in this backup are already saved.');
    } catch {
      Alert.alert('Couldn’t restore backup', 'Try importing the file again.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function pickBackup() {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const result = await getDocumentAsync({ type: ['application/json', 'text/plain', 'application/octet-stream'], copyToCacheDirectory: true });
      if (result.canceled) return;
      const asset = result.assets[0];
      const file = new File(asset.uri);
      if (file.size > 2_000_000) throw Error('Backup too large');
      const imported = parseBackup(await file.text());
      Alert.alert('Restore backup?', 'Import ' + imported.length + (imported.length === 1 ? ' plan' : ' plans') + '. Existing plans will be kept and identical entries skipped.', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Import', onPress: () => { void mergeBackup(imported); } },
      ]);
    } catch {
      Alert.alert('Couldn’t read backup', 'Choose a valid Again backup file.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function recordStatus(plan: Plan, status: Plan['status']) {
    try {
      await db.runAsync('UPDATE plans SET status = ?, date = ? WHERE id = ?', status, plan.date, plan.id);
      setPlans(rows => rows.map(item => item.id === plan.id ? { ...item, status, date: plan.date } : item));
    } catch { Alert.alert('Unable to update subscription', 'Try again.'); }
  }



  const boldOverview = route === 'main' && tab === 'Overview';
  const boldMain = route === 'main';
  return <SafeAreaView onLayout={() => { if (Platform.OS === 'android' && Constants.executionEnvironment !== 'storeClient') SplashScreen.hide(); }} edges={route === 'main' ? ['top', 'left', 'right'] : undefined} style={[styles.page, styles.overviewPage]}>
    <StatusBar style="dark" />
    {route === 'main' ? <>
      <Animated.View key={tab} style={styles.tabContent} entering={FadeIn.duration(210).reduceMotion(ReduceMotion.System)}>
      <ScrollView contentContainerStyle={[styles.mainContent, { paddingBottom: bottomInset + (tab === 'Stats' ? 76 : 145) }]}>
        <View style={tab !== 'Subscriptions' ? styles.overviewHeader : undefined}>
          <View style={boldMain ? styles.overviewHeading : undefined}>
            <Text accessibilityRole="header" style={styles.pageTitle}>{tab}</Text>
          </View>
          {tab === 'Stats' && <CurrencyTabs currencies={statsCurrencies} selected={currency} onSelect={setSpendingCurrency} />}
          {boldOverview && <SpringPress accessibilityRole="button" accessibilityLabel="Settings" onPress={() => setRoute('settings')} discStyle={styles.overviewSettings}>
            <MaterialIcons name="settings" size={24} color="#24212C" />
          </SpringPress>}
        </View>
        {tab === 'Overview' ? <>
          <View style={styles.overviewCards}>
            <MonthlySpendingCard monthStart={monthStart} currencies={overviewCurrencies} currency={overviewCurrency} onCurrency={setSpendingCurrency}
              due={monthlyDue.get(overviewCurrency) ?? 0n} paid={monthlyPaid.get(overviewCurrency) ?? 0n} ready={ready} />
            <View style={styles.activePlansCard}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={styles.activePlansCount}>{ready ? active.length : '—'}</Text>
              <Text style={styles.overviewCountLabel}>ACTIVE PLANS</Text>
              <View pointerEvents="none" style={styles.activePlansAccent}>
                <MaterialIcons name="layers" size={23} color="#24212C" />
              </View>
            </View>
          </View>
          <View style={styles.overviewCharges}>
            <View style={styles.overviewChargesHeading}>
              <Text accessibilityRole="header" style={styles.overviewChargesTitle}>Upcoming charges</Text>
            </View>
            <View>
              {upcoming.length ? upcoming.map((plan, i) => row(plan, i === upcoming.length - 1, true)) :
                <View style={styles.overviewEmpty}><Label tone={color.muted}>{ready ? 'No upcoming charges.' : 'Loading subscriptions…'}</Label></View>}
            </View>
          </View>
        </> : tab === 'Stats' ? <Stats plans={statsPlans} ready={ready} onOpen={openDetail} currency={currency} totals={totals} /> : <>
          <View style={styles.filters}>
            {filters.map(item => <SpringPress key={item} accessibilityRole="tab" accessibilityState={{ selected: item === filter }} onPress={() => { if (item !== filter) setFilter(item); }} style={styles.filterSlot} discStyle={[styles.filter, item === filter && styles.filterActive]}>
              <Label size={13} bold={item === filter}>{item === 'All' ? 'All ' + ordered.length : item === 'Renewing' ? 'Renewing ' + active.length : 'Ending ' + endingPlans.length}</Label>
            </SpringPress>)}
          </View>
          {visible.length ? visible.map((plan, i) => row(plan, i === visible.length - 1)) : <View style={styles.empty}><Label tone={color.muted}>{ready ? 'No subscriptions in this view.' : 'Loading subscriptions…'}</Label></View>}
        </>}
      </ScrollView>
      </Animated.View>
      <View pointerEvents="box-none" style={[styles.dock, { bottom: bottomInset + 7 }]}>
        {tab !== 'Stats' && <SpringPress disabled={!ready} accessibilityRole="button" accessibilityLabel="Add subscription" onPress={() => openForm()} style={styles.fabSlot} discStyle={[styles.fab, boldMain && styles.overviewFab]}>
          <MaterialIcons name="add" size={27} color={color.text} />
        </SpringPress>}
        <FloatingTabBar selected={tab} onSelect={setTab} boldSurface={boldMain} />
      </View>
    </> : <Animated.View key={route} style={styles.tabContent} entering={route === 'settings' ? SlideInRight.duration(225).reduceMotion(ReduceMotion.System) : FadeInRight.duration(230).reduceMotion(ReduceMotion.System)} exiting={route === 'settings' ? SlideOutRight.duration(180).reduceMotion(ReduceMotion.System) : undefined}>
      <View style={styles.detailToolbar}>
      <SpringPress accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={styles.backSlot} discStyle={[styles.back, styles.detailBack]}>
        <MaterialIcons name="arrow-back" size={24} color={color.text} />
      </SpringPress>
      {route === 'detail' && detail && <SpringPress accessibilityRole="button" accessibilityLabel="Edit subscription" onPress={() => openForm(detail)} discStyle={styles.editAction}>
        <MaterialIcons name="edit" size={16} color={color.primary} /><Label size={14} bold tone={color.primary}>Edit</Label>
      </SpringPress>}
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.tabContent} contentContainerStyle={styles.inner}>
        {route === 'settings' ? (picker === 'defaultCurrency' || picker === 'reminderDays'
          ? <SettingsChoicePage kind={picker} selected={picker === 'reminderDays' ? reminderDays : defaultCurrency} onSelect={selectPreference} />
          : <SettingsScreen currency={defaultCurrency} reminderDays={reminderDays} busy={busy || !ready}
            onCurrency={() => setPicker('defaultCurrency')} onReminders={() => setPicker('reminderDays')}
            onExport={exportBackup} onRestore={pickBackup} onTest={testReminder} testPending={testPending} reminderMessage={reminderMessage} />) : route === 'add' ? <>
          <View style={[styles.overviewHeading, styles.formTitle]}><Text accessibilityRole="header" style={styles.detailTitle}>{restoringRenewal ? 'Restore auto-renew' : editing ? 'Edit subscription' : 'Add subscription'}</Text></View>
          <Animated.View entering={FadeInUp.duration(260).reduceMotion(ReduceMotion.System)} style={styles.fields}>
            <Field label="Subscription name" value={name} onChange={setName} error={errors.name} placeholder="e.g. Netflix" />
            <Field label="Amount" value={amount} onChange={setAmount} decimal error={errors.amount} placeholder="0.00" currency={planCurrency} onCurrencyPress={() => { Keyboard.dismiss(); setPicker('planCurrency'); }} />
            <BillingCycle value={cycle} onSelect={setCycle} />
            <View>
  {Platform.OS !== 'web' && <View style={styles.fieldLabel}><Label size={13} bold>{editing?.status === 'ending' && !restoringRenewal ? 'Access end date' : 'Next charge date'}</Label></View>}
  {Platform.OS === 'web' ? <Field label={editing?.status === 'ending' && !restoringRenewal ? 'Access end date' : 'Next charge date'} value={date} onChange={setDate} placeholder="YYYY-MM-DD" error={errors.date} calendar /> :
    <Pressable accessibilityRole="button" accessibilityLabel={editing?.status === 'ending' && !restoringRenewal ? 'Access end date' : 'Next charge date'} style={[styles.field, datePickerOpen && styles.fieldSelected, errors.date && styles.fieldError]} disabled={datePickerOpen} onPress={openDatePicker}>
      <View style={styles.formCalendarIcon}><MaterialIcons name="calendar-today" size={17} color={color.primary} /></View>
      <View style={styles.inputWrap}><Label size={15} tone={date ? color.text : color.muted}>{date ? dateText(date, true) : 'Select date'}</Label></View>
      <MaterialIcons name="expand-more" size={20} color={color.muted} />
    </Pressable>}
  {Platform.OS !== 'web' && errors.date && <Label size={12} tone={color.error}>{errors.date}</Label>}
  {datePickerOpen && Platform.OS === 'ios' && <DateTimePicker value={date ? new Date(date + 'T00:00:00') : new Date()} mode="date" display="inline" onChange={(_, chosen) => { if (chosen) applyDate(chosen); }} />}
</View>
            <CategoryField value={category} onSelect={setCategory} />
            {(editing?.status !== 'ending' || restoringRenewal) && <View>
              <View style={styles.reminderToggle}>
                <View style={styles.rowGrow}>
                  <Label size={15} bold>Remind me</Label>
                  <Label size={12} tone={color.muted}>{reminderDays} {reminderDays === '1' ? 'day' : 'days'} before renewal</Label>
                </View>
                <Switch accessibilityLabel="Remind me before renewal" value={reminder} onValueChange={updateReminder}
                  trackColor={{ true: '#544365', false: '#BA9F9A' }} thumbColor={reminder ? '#F6E888' : '#FFF7FF'} />
              </View>
            </View>}
          </Animated.View>
        </> : detail && <>
          <SubscriptionDetails plan={detail} today={today} />
        </>}
      </ScrollView>
      {route !== 'settings' && <View style={styles.bottomAction}>
        {route === 'add' ? <Button label={busy ? 'Saving…' : restoringRenewal ? 'Record auto-renew on' : editing ? 'Save changes' : 'Save subscription'} onPress={save} disabled={busy || !canSave || datePickerOpen} /> : detail && (detail.status === 'ending' || detail.status === 'active') && <Button outline
          label={detail.status === 'ending' ? 'Record auto-renew on' : 'Mark auto-renew as off'}
          onPress={() => setRenewalConfirmation(detail)} />}
        {route === 'detail' && detail && <SpringPress accessibilityRole="button" disabled={busy}
          onPress={() => confirmDelete(detail)} discStyle={styles.deleteAction}>
          <Label size={12} bold tone="#52243B">Delete subscription</Label>
        </SpringPress>}
      </View>}
    </Animated.View>}
    {route === 'add' && datePickerOpen && Platform.OS === 'android' && <CalendarDialog
      date={date} label={editing?.status === 'ending' && !restoringRenewal ? 'Access end date' : 'Next charge date'}
      onDismiss={() => setDatePickerOpen(false)} onConfirm={applyDate} />}
    {picker === 'planCurrency' && <ChoiceDialog title="Plan currency" selected={planCurrency}
      options={currencyChoices} onClose={() => setPicker(undefined)} onSelect={selectPreference} />}
    {discardDestination && <ThemedConfirmation title="Discard changes?"
      description="Your unsaved changes will be lost." cancelLabel="Keep editing" confirmLabel="Discard"
      onClose={() => setDiscardDestination(undefined)} onConfirm={() => {
        setRoute(discardDestination);
        setDiscardDestination(undefined);
      }} />}
    {reminderPermission && route === 'add' && <ThemedConfirmation title="Allow notifications"
      description="Enable notifications in device settings so Again can remind you before a charge."
      cancelLabel="Not now" confirmLabel="Open settings" onClose={() => setReminderPermission(false)}
      onConfirm={() => {
        setReminderPermission(false);
        void Linking.openSettings().catch(() => Alert.alert('Couldn’t open device settings'));
      }} />}
    {renewalConfirmation && <ThemedConfirmation
      title={renewalConfirmation.status === 'ending' ? 'Turn auto-renew back on?' : 'Mark auto-renew as off?'}
      description={renewalConfirmation.status === 'ending'
        ? 'Enable auto-renew with your provider first. Then confirm the next charge date in Again.'
        : 'Turn off auto-renew with your provider first. Again will record access through ' + dateText(renewalConfirmation.date, true) + '.'}
      cancelLabel="Cancel" confirmLabel={renewalConfirmation.status === 'ending' ? 'Continue' : 'Confirm'}
      onClose={() => setRenewalConfirmation(undefined)} onConfirm={() => {
        setRenewalConfirmation(undefined);
        if (renewalConfirmation.status === 'ending') openForm(renewalConfirmation, true);
        else void recordStatus(renewalConfirmation, 'ending');
      }} />}
    {deleteTarget && <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent
      onRequestClose={() => { if (!saving.current) setDeleteTarget(undefined); }}>
      <SafeAreaView style={styles.deleteOverlay}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill}
          onPress={() => { if (!saving.current) setDeleteTarget(undefined); }} />
        <Animated.View accessibilityViewIsModal entering={FadeInUp.duration(160).reduceMotion(ReduceMotion.System)} style={styles.deleteDialog}>
          <Text accessibilityRole="header" style={styles.overviewChargesTitle}>Delete subscription?</Text>
          <Label tone={color.muted}>{deleteTarget.name} will be removed from Again.</Label>
          {deleteError && <Label size={13} tone={color.error}>Couldn’t delete the subscription. Try again.</Label>}
          <View style={styles.deleteDialogActions}>
            <SpringPress accessibilityRole="button" disabled={busy} onPress={() => setDeleteTarget(undefined)} discStyle={styles.deleteDialogButton}>
              <Label bold>Keep plan</Label>
            </SpringPress>
            <SpringPress accessibilityRole="button" disabled={busy} onPress={deletePlan}
              discStyle={[styles.deleteDialogButton, styles.deleteDialogConfirm]}>
              <Label bold tone={color.white}>{busy ? 'Deleting…' : 'Delete'}</Label>
            </SpringPress>
          </View>
        </Animated.View>
      </SafeAreaView>
    </Modal>}
      </SafeAreaView>;
}

type BackupPlan = Omit<Plan, 'id'>;
const backupKey = (plan: BackupPlan) => JSON.stringify([plan.name, plan.cents, plan.cycle, plan.date, plan.status, plan.reminder, plan.category, plan.currency]);

function parseBackup(raw: string): BackupPlan[] {
  const backup = JSON.parse(raw);
  if (backup?.app !== 'Again' || backup.version !== 1 || !Array.isArray(backup.plans) || backup.plans.length > 5000) {
    throw Error('Unrecognized backup');
  }
  return backup.plans.map((plan: BackupPlan) => {
    if (!plan || typeof plan.name !== 'string' || !plan.name.trim() || plan.name.length > 70 ||
      !Number.isSafeInteger(plan.cents) || plan.cents <= 0 || plan.cents > 999999999999999 ||
      !['Monthly', 'Yearly'].includes(plan.cycle) || typeof plan.date !== 'string' || !validDate(plan.date) ||
      !['active', 'ending', 'trial'].includes(plan.status) || ![0, 1].includes(plan.reminder) ||
      !categories.includes(plan.category) || !isCurrency(plan.currency)) throw Error('Invalid plan');
    return plan;
  });
}

const currencyChoices = Object.entries(currencies).map(([value, label]) => ({ value, label, badge: value }));
const reminderChoices = ['1', '3', '7'].map(value => ({ value, label: value === '1' ? '1 day before' : value + ' days before', badge: value }));

function SettingsChoicePage({ kind, selected, onSelect }: {
  kind: 'defaultCurrency' | 'reminderDays'; selected: string; onSelect: (value: string) => void;
}) {
  const currency = kind === 'defaultCurrency';
  return <Animated.View entering={SlideInRight.duration(205).reduceMotion(ReduceMotion.System)}>
    <View style={[styles.overviewHeading, styles.formTitle]}>
      <Text accessibilityRole="header" style={styles.detailTitle}>{currency ? 'Default currency' : 'Reminder timing'}</Text>
    </View>
    <View style={styles.settingsPageHint}>
      <Label tone={color.text}>{currency ? 'Used for new subscriptions. Existing prices keep their currency.' : 'Applies to plans with reminders turned on.'}</Label>
    </View>
    <View accessibilityRole="radiogroup" style={styles.settingsChoicePageList}>
      {(currency ? currencyChoices : reminderChoices).map(({ value, badge, label }) => <SpringPress key={value}
        accessibilityRole="radio" accessibilityState={{ checked: selected === value }}
        accessibilityLabel={currency ? badge + ', ' + label : label} onPress={() => onSelect(value)}
        discStyle={[styles.settingsChoice, selected === value && styles.settingsChoiceSelected]}>
        <View style={[styles.settingsChoiceBadge, selected === value && styles.detailRenewalOn]}>
          {currency ? <Label size={12} bold tone={color.primary}>{badge}</Label> : <MaterialIcons name="notifications-none" size={20} color={color.primary} />}
        </View>
        <View style={styles.rowGrow}><Label size={15} bold={selected === value}>{label}</Label></View>
        {selected === value && <MaterialIcons name="check-circle" color={color.primary} size={19} />}
      </SpringPress>)}
    </View>
  </Animated.View>;
}
function ChoiceDialog({ title, selected, options, onClose, onSelect }: {
  title: string; selected: string; options: { value: string; label: string; badge: string }[];
  onClose: () => void; onSelect: (value: string) => void;
}) {
  return <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <SafeAreaView style={styles.deleteOverlay}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
      <View accessibilityViewIsModal style={styles.settingsDialog}>
        <View style={styles.settingsPickerHeader}>
          <Text accessibilityRole="header" style={styles.settingsPickerTitle}>{title}</Text>
          <SpringPress motion={false} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} discStyle={styles.closeChoice}>
            <MaterialIcons name="close" size={20} color="#F5EAF7" />
          </SpringPress>
        </View>
        <ScrollView accessibilityRole="radiogroup" style={styles.settingsChoiceList} contentContainerStyle={styles.settingsChoiceContent}>
          {options.map(({ value, label, badge }) => <SpringPress motion={false} key={value} accessibilityRole="radio"
            accessibilityLabel={badge === value && value.length === 3 ? badge + ', ' + label : label}
            accessibilityState={{ checked: selected === value }} onPress={() => onSelect(value)}
            discStyle={[styles.settingsChoice, selected === value && styles.settingsChoiceSelected]}>
            <View style={styles.settingsChoiceBadge}><Label size={12} bold tone={color.primary}>{badge}</Label></View>
            <View style={styles.rowGrow}><Label size={15} bold={selected === value}>{label}</Label></View>
            {selected === value && <MaterialIcons name="check" color={color.primary} size={20} />}
          </SpringPress>)}
        </ScrollView>
      </View>
    </SafeAreaView>
  </Modal>;
}
function SettingsScreen({ currency, reminderDays, busy, onCurrency, onReminders, onExport, onRestore, onTest, testPending, reminderMessage }: {
  currency: Currency; reminderDays: string; busy: boolean; onCurrency: () => void; onReminders: () => void; onExport: () => void; onRestore: () => void; onTest: () => void; testPending: boolean; reminderMessage: string;
}) {
  return <>
    <View style={[styles.overviewHeading, styles.formTitle]}>
      <Text accessibilityRole="header" style={styles.detailTitle}>Settings</Text>
    </View>
    <View style={styles.statsSection}>
      <Text accessibilityRole="header" style={styles.overviewChargesTitle}>Preferences</Text>
      <View style={styles.detailFactList}>
        <SettingsRow icon="account-balance-wallet" label="Default currency" description={currency + ' · ' + currencies[currency]}
          onPress={onCurrency} />
        <SettingsRow icon="notifications-none" label="Reminder timing"
          description={reminderDays + (reminderDays === '1' ? ' day before renewal' : ' days before renewal')} onPress={onReminders} />
        <SettingsRow icon="tune" label="Notification settings" description="Manage permissions on this device" external
          onPress={() => { void Linking.openSettings().catch(() => Alert.alert('Couldn’t open device settings')); }} />
        <SettingsRow icon="notifications-active" label="Send test notification" description="Arrives in about 10 seconds" last
          disabled={testPending} onPress={onTest} />
      </View>
    </View>
    {!!reminderMessage && <View accessibilityLiveRegion="polite" style={styles.reminderStatus}><Label size={13}>{reminderMessage}</Label></View>}
    <View style={styles.statsSection}>
      <Text accessibilityRole="header" style={styles.overviewChargesTitle}>Backup</Text>
      <View style={styles.detailFactList}>
        <SettingsRow icon="file-download" label="Export backup" description="Save a copy of your subscriptions" disabled={busy} onPress={onExport} />
        <SettingsRow icon="file-upload" label="Restore backup" description="Import an Again backup" last disabled={busy} onPress={onRestore} />
      </View>
    </View>
    <View style={styles.aboutCard}>
      <View style={styles.aboutIdentity}>
        <View style={styles.aboutLogo}><View style={styles.aboutLogoFirst} /><View style={styles.aboutLogoSecond} /></View>
        <View style={styles.rowGrow}>
          <Text accessibilityLabel="Again" style={styles.aboutName}>again.</Text>
          <Label size={12} tone="#E6D7ED">Version {Constants.expoConfig?.version ?? '1.0.0'}</Label>
          {Updates.channel === 'preview' && !Updates.isEmbeddedLaunch && <Label size={12} tone="#F6E888">Preview update active</Label>}
        </View>
      </View>
      <View style={styles.aboutPrivacy}>
        <MaterialIcons name="verified-user" size={17} color="#F6E888" />
        <View style={styles.rowGrow}><Label tone="#F5EAF7">Your plans are stored on this device.</Label></View>
      </View>
    </View>
  </>;
}

function SettingsRow({ icon, label, description, onPress, last = false, external = false, disabled = false }: {
  icon: React.ComponentProps<typeof MaterialIcons>['name']; label: string; description: string; onPress: () => void;
  last?: boolean; external?: boolean; disabled?: boolean;
}) {
  return <SpringPress accessibilityRole="button" disabled={disabled} onPress={onPress}
    discStyle={[styles.settingsRow, !last && styles.categoryOptionDivider]}>
    <View style={styles.settingsIcon}><MaterialIcons name={icon} size={18} color={color.primary} /></View>
    <View style={styles.settingsRowText}><Label size={15} bold>{label}</Label><Label size={12} tone={color.muted}>{description}</Label></View>
    <MaterialIcons name={external ? 'open-in-new' : 'chevron-right'} size={18} color={color.primary} />
  </SpringPress>;
}
function SubscriptionDetails({ plan, today }: { plan: Plan; today: string }) {
  const [year, , day] = plan.date.split('-');
  const month = new Date(plan.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'long' });
  const ending = plan.status === 'ending';
  const trial = plan.status === 'trial';
  const status = ending ? (plan.date < today ? 'Ended' : 'Ending') : trial ? 'Trial' : 'Active';
  const dateCaption = ending ? (plan.date < today ? 'Access ended' : 'Access ends') : trial ? 'Trial ends' : 'Charge date';
  const [categoryIcon, categoryTint] = categoryAppearance[plan.category];

  return <>
    <View style={styles.detailTitleRow}>
      <View style={[styles.overviewHeading, styles.detailName]}>
        <Text accessibilityRole="header" numberOfLines={2} style={styles.detailTitle}>{plan.name}</Text>
      </View>
      <View style={[styles.detailStatus, plan.status !== 'active' && styles.detailStatusQuiet]}>
        <View style={styles.detailStatusDot} />
        <Label size={12} bold>{status}</Label>
      </View>
    </View>
    <View style={styles.detailHero}>
      <View style={styles.detailLead}>
        <Text style={[styles.overviewCountLabel, styles.overviewSpendLabel]}>
          {ending ? 'PLAN PRICE' : trial ? 'FIRST CHARGE' : 'NEXT CHARGE'}
        </Text>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.45} style={styles.overviewTotal}>{money(plan.cents, plan.currency)}</Text>
      </View>
      <View style={styles.detailDate} accessible accessibilityLabel={dateCaption + ' ' + dateText(plan.date, true)}>
        <Label size={12} bold>{dateCaption}</Label>
        <Text style={styles.detailDay}>{day}</Text>
        <Label size={12}>{month} {year}</Label>
      </View>
    </View>
    <View style={styles.detailFacts}>
      <Text accessibilityRole="header" style={styles.overviewChargesTitle}>Plan details</Text>
      <View style={styles.detailFactList}>
        <View style={styles.detailFact}>
          <MaterialIcons name="event-repeat" size={18} color={color.primary} />
          <View style={styles.rowGrow}><Label tone={color.muted}>Billing cycle</Label></View>
          <Label bold>{plan.cycle}</Label>
        </View>
        <View style={styles.detailFact}>
          <MaterialIcons name={categoryIcon} size={18} color={categoryTint} />
          <View style={styles.rowGrow}><Label tone={color.muted}>Category</Label></View>
          <View style={[styles.detailValuePill, { backgroundColor: categoryColors[plan.category] }]}><Label size={13} bold>{plan.category}</Label></View>
        </View>
        <View style={[styles.detailFact, plan.cycle === 'Monthly' && styles.detailLastFact]}>
          <MaterialIcons name="autorenew" size={18} color={color.primary} />
          <View style={styles.rowGrow}><Label tone={color.muted}>Auto-renew</Label></View>
          <View style={[styles.detailValuePill, !ending && !trial && styles.detailRenewalOn]}>
            <Label size={13} bold>{ending ? 'Off' : trial ? 'Trial' : 'On'}</Label>
          </View>
        </View>
        {plan.cycle === 'Yearly' && <View style={[styles.detailFact, styles.detailLastFact]}>
          <MaterialIcons name="account-balance-wallet" size={18} color={color.primary} />
          <View style={styles.rowGrow}><Label tone={color.muted}>Cost per month</Label></View>
          <Label bold>{money(Math.round(annualCost(plan) / 12), plan.currency)}/mo</Label>
        </View>}
      </View>
    </View>
  </>;
}

function ThemedConfirmation({ title, description, cancelLabel, confirmLabel, onClose, onConfirm }: {
  title: string; description: string; cancelLabel: string; confirmLabel: string; onClose: () => void; onConfirm: () => void;
}) {
  return <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <SafeAreaView style={styles.deleteOverlay}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
      <View accessibilityViewIsModal style={styles.deleteDialog}>
        <Text accessibilityRole="header" style={styles.overviewChargesTitle}>{title}</Text>
        <Label tone={color.muted}>{description}</Label>
        <View style={styles.deleteDialogActions}>
          <SpringPress motion={false} accessibilityRole="button" onPress={onClose} discStyle={styles.deleteDialogButton}>
            <Label bold>{cancelLabel}</Label>
          </SpringPress>
          <SpringPress motion={false} accessibilityRole="button" onPress={onConfirm}
            discStyle={[styles.deleteDialogButton, styles.calendarConfirm]}>
            <Label bold tone={color.white}>{confirmLabel}</Label>
          </SpringPress>
        </View>
      </View>
    </SafeAreaView>
  </Modal>;
}

function CalendarDialog({ date, label, onDismiss, onConfirm }: {
  date: string; label: string; onDismiss: () => void; onConfirm: (value: Date) => void;
}) {
  const [selected, setSelected] = useState(() => new Date((date || localDate()) + 'T12:00:00'));
  const [month, setMonth] = useState(() => new Date(selected.getFullYear(), selected.getMonth(), 1, 12));
  const [yearMode, setYearMode] = useState(false);
  const [yearPage, setYearPage] = useState(month.getFullYear());
  const today = localDate();
  const firstColumn = (month.getDay() + 6) % 7;
  const monthLength = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const monthLabel = month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const days = Array.from({ length: 42 }, (_, index) => index - firstColumn + 1);
  const move = (delta: number) => yearMode
    ? setYearPage(year => Math.max(1005, Math.min(9989, year + delta * 12)))
    : setMonth(current => new Date(current.getFullYear(), current.getMonth() + delta, 1, 12));
  return <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onDismiss}>
    <SafeAreaView style={styles.calendarOverlay}>
      <View style={styles.calendarBackdrop} pointerEvents="none" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.calendarCenter}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onDismiss} />
        <View accessibilityViewIsModal style={styles.calendarPanel}>
          <View style={styles.calendarHeader}>
            <Label size={13} bold tone={color.muted}>{label}</Label>
            <Label size={24} bold>{dateText(localDate(selected), true)}</Label>
          </View>
          <View style={styles.calendarNavigation}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: yearMode }} onPress={() => {
              if (!yearMode) setYearPage(month.getFullYear());
              setYearMode(open => !open);
            }} style={styles.calendarMonth}>
              <Label size={15} bold>{yearMode ? 'Choose year' : monthLabel}</Label>
              <MaterialIcons name={yearMode ? 'expand-less' : 'expand-more'} size={20} color={color.primary} />
            </Pressable>
            {([-1, 1] as const).map(delta => <Pressable key={delta} accessibilityRole="button"
              accessibilityLabel={(delta < 0 ? 'Previous ' : 'Next ') + (yearMode ? 'years' : 'month')}
              style={styles.calendarArrow} onPress={() => move(delta)}>
              <MaterialIcons name={delta < 0 ? 'chevron-left' : 'chevron-right'} size={24} color={color.primary} />
            </Pressable>)}
          </View>
          {yearMode ? <View style={styles.calendarYears}>
            {Array.from({ length: 12 }, (_, index) => yearPage - 4 + index).map(year => <Pressable key={year}
              accessibilityRole="button" accessibilityState={{ selected: year === month.getFullYear() }}
              style={[styles.calendarYear, year === month.getFullYear() && styles.calendarSelected]}
              onPress={() => { setMonth(new Date(year, month.getMonth(), 1, 12)); setYearMode(false); }}>
              <Label bold={year === month.getFullYear()} tone={year === month.getFullYear() ? color.white : color.text}>{year}</Label>
            </Pressable>)}
          </View> : <View style={styles.calendarDays}>
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((weekday, index) => <View key={index} style={styles.calendarDaySlot}>
              <Label size={12} tone={color.muted}>{weekday}</Label>
            </View>)}
            {days.map(day => {
              if (day < 1 || day > monthLength) return <View key={day} style={styles.calendarDaySlot} />;
              const value = new Date(month.getFullYear(), month.getMonth(), day, 12);
              const key = localDate(value);
              const checked = key === localDate(selected);
              return <Pressable key={day} accessibilityRole="button" accessibilityLabel={dateText(key, true)}
                accessibilityState={{ selected: checked }} style={styles.calendarDaySlot} onPress={() => setSelected(value)}>
                <View style={[styles.calendarDayFace, key === today && styles.calendarToday, checked && styles.calendarSelected]}>
                  <Label size={14} bold={checked} tone={checked ? color.white : color.text}>{day}</Label>
                </View>
              </Pressable>;
            })}
          </View>}
          <View style={styles.calendarActions}>
            <SpringPress motion={false} accessibilityRole="button" onPress={onDismiss} discStyle={styles.calendarAction}>
              <Label bold tone={color.primary}>Cancel</Label>
            </SpringPress>
            <SpringPress motion={false} accessibilityRole="button" onPress={() => onConfirm(selected)} discStyle={[styles.calendarAction, styles.calendarConfirm]}>
              <Label bold tone={color.white}>Set date</Label>
            </SpringPress>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
function BillingCycle({ value, onSelect }: { value: Plan['cycle']; onSelect: (value: Plan['cycle']) => void }) {
  const position = useSharedValue(value === 'Monthly' ? 0 : 1);
  useEffect(() => {
    position.set(withSpring(value === 'Monthly' ? 0 : 1, {
      stiffness: 340, damping: 26, overshootClamping: true, reduceMotion: ReduceMotion.System,
    }));
  }, [position, value]);
  const highlight = useAnimatedStyle(() => ({ left: position.get() < 0 ? '0%' : `${position.get() * 50}%` as `${number}%` }));

  return <View style={styles.billingControl}>
    <Label size={13} bold>Billing cycle</Label>
    <View accessibilityRole="radiogroup" style={styles.billingRail}>
      <View pointerEvents="none" style={styles.billingIndicatorTrack}>
        <Animated.View style={[styles.billingIndicator, highlight]} />
      </View>
      {(['Monthly', 'Yearly'] as const).map(option => <SpringPress key={option} accessibilityRole="radio"
        accessibilityState={{ checked: option === value }} onPress={() => { if (option !== value) onSelect(option); }} style={styles.billingOption}
        discStyle={styles.billingOptionFace}>
        <MaterialIcons name={option === 'Monthly' ? 'calendar-today' : 'event-repeat'} size={16} color={color.primary} />
        <Label size={14} bold={option === value} tone={option === value ? color.primary : color.muted}>{option}</Label>
      </SpringPress>)}
    </View>
  </View>;
}

const categoryAppearance = {
  Entertainment: ['live-tv', '#A45178', 'Netflix, Spotify'],
  'Apps & Software': ['memory', '#7650A0', 'ChatGPT, Dropbox'],
  Gaming: ['sports-esports', '#A66A35', 'Game Pass, PlayStation Plus'],
  'Health & Fitness': ['fitness-center', '#4F806D', 'Gym, Strava'],
  'Bills & Utilities': ['receipt-long', '#677B89', 'Internet, mobile plans'],
  Other: ['more-horiz', '#857589', 'Shopping, delivery passes'],
} as const satisfies Record<Category, readonly [React.ComponentProps<typeof MaterialIcons>['name'], string, string]>;

function CategoryField({ value, onSelect }: { value: Category; onSelect: (item: Category) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [selectedIcon, selectedTint] = categoryAppearance[value];
  return <View>
    <View style={styles.fieldLabel}><Label size={13} bold>Category</Label></View>
    <SpringPress accessibilityRole="button" accessibilityLabel={'Category, ' + value} accessibilityState={{ expanded }}
      onPress={() => { Keyboard.dismiss(); setExpanded(open => !open); }} discStyle={styles.field}>
      <View style={[styles.categorySwatch, { backgroundColor: categoryColors[value] }]}>
        <MaterialIcons name={selectedIcon} size={16} color={selectedTint} />
      </View>
      <View style={styles.rowGrow}><Label size={15} bold>{value}</Label></View>
      <MaterialIcons name={expanded ? 'expand-less' : 'expand-more'} size={20} color={color.muted} />
    </SpringPress>
    {expanded && <Animated.View entering={FadeInUp.duration(150).reduceMotion(ReduceMotion.System)}
      accessibilityRole="radiogroup" accessibilityLabel="Subscription categories" style={styles.categoryOptions}>
      {categories.map((item, index) => {
        const selected = item === value;
        const [icon, tint, examples] = categoryAppearance[item];
        return <SpringPress key={item} accessibilityRole="radio" accessibilityState={{ checked: selected }}
          onPress={() => {
            if (!selected) onSelect(item);
            setExpanded(false);
          }} discStyle={[styles.categoryOptionRow, index < categories.length - 1 && styles.categoryOptionDivider]}>
          <View style={[styles.categorySwatch, { backgroundColor: categoryColors[item] }]}><MaterialIcons name={icon} size={16} color={tint} /></View>
          <View style={styles.rowGrow}><Label size={14} bold={selected}>{item}</Label><Label size={11} tone={color.muted}>{examples}</Label></View>
          {selected && <MaterialIcons name="check" size={17} color={color.primary} />}
        </SpringPress>;
      })}
    </Animated.View>}
  </View>;
}
const annualCost = (plan: Plan) => plan.cycle === 'Yearly' ? plan.cents : plan.cents * 12;

const categoryColors: Record<Category, string> = {
  Entertainment: '#F6E888', 'Apps & Software': '#E6B7F0', Gaming: '#F4B49F',
  'Health & Fitness': '#BFE5CF', 'Bills & Utilities': '#B9D5E2', Other: '#D8CED9',
};
const formatShare = (share: number) => (share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 }) + '%';

function exactMoney(cents: bigint, currency: Currency) {
  const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 0,
    maximumFractionDigits: 0 });
  const fraction = cents % 100n;
  const digits = currency === 'PKR' && fraction === 0n ? '' : '.' + String(fraction).padStart(2, '0');
  const integer = String(cents / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return formatter.formatToParts(0).map(part => part.type === 'integer' ? integer + digits : part.value).join('');
}

function MonthlySpendingCard({ monthStart, currencies: available, currency, onCurrency, due, paid, ready }: {
  monthStart: string; currencies: Currency[]; currency: Currency; onCurrency: (value: Currency) => void; due: bigint; paid: bigint; ready: boolean;
}) {
  const total = due + paid;
  const progress = total > 0n ? Number(paid * 10_000n / total) / 100 : 0;
  const amount = exactMoney(due, currency);
  const monthName = new Date(monthStart + 'T00:00:00').toLocaleDateString('en-US', { month: 'long' });
  return <View style={styles.monthCard}>
    <View style={styles.monthHeading}>
      <Text accessibilityRole="header" style={styles.monthTitle}>{monthName}</Text>
      <CurrencyTabs currencies={available} selected={currency} onSelect={onCurrency} compact />
    </View>
    <View style={styles.monthAmountSlot}><Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.32} style={styles.monthAmount}>{ready ? amount : '—'}</Text></View>
    <Label size={13} tone="#E6D7ED">{ready && total === 0n ? 'Nothing due this month' : 'Remaining'}</Label>
    <View style={styles.monthProgress} accessible accessibilityRole="progressbar" accessibilityLabel="Monthly charges paid"
      accessibilityValue={{ min: 0, max: 100, now: progress }}>
      {progress > 0 && <View style={[styles.monthProgressFill, { width: `${progress}%` }]} />}
    </View>
    <View style={styles.monthFooter}>
      <Label size={13} tone="#E6D7ED">Billed</Label>
      <Text numberOfLines={1} adjustsFontSizeToFit style={styles.monthFooterText}>{ready ? exactMoney(paid, currency) : "—"}</Text>
    </View>
  </View>;
}
function CurrencyTabs({ currencies, selected, onSelect, compact = false }: {
  currencies: Currency[]; selected: Currency; onSelect: (currency: Currency) => void; compact?: boolean;
}) {
  if (currencies.length < 2) return null;
  return <View style={[styles.currencyTabs, compact && styles.compactCurrencyTabs]} accessibilityRole="tablist" accessibilityLabel="Spending currency">
    {currencies.map(code => <SpringPress key={code} motion={false} accessibilityRole="tab" accessibilityState={{ selected: selected === code }}
      onPress={() => onSelect(code)} discStyle={[styles.currencyPill, compact && styles.compactCurrencyPill, selected === code && styles.detailRenewalOn]}>
      <Label size={compact ? 11 : 12} bold tone={compact && code !== selected ? '#F5EAF7' : color.text}>{code}</Label>
    </SpringPress>)}
  </View>;
}

function Stats({ plans: allPlans, ready, onOpen, currency, totals }: {
  plans: Plan[]; ready: boolean; onOpen: (id: number) => void; currency: Currency; totals: Map<Currency, number>;
}) {
  const plans = allPlans.filter(plan => plan.currency === currency);
  const { width, fontScale } = useWindowDimensions();
  const longestTotal = Math.max(7, ...[...totals].flatMap(([code, cents]) => [
    spendingDigits(cents, code).length, spendingDigits(Math.round(cents / 12), code).length,
  ]));
  const totalFontSize = Math.max(14, Math.min(64, Math.floor((width - 82) / (longestTotal * 0.67 * fontScale))));
  const monthlyContribution = plans.reduce((sum, plan) => sum + (plan.cycle === 'Monthly' ? annualCost(plan) : 0), 0);
  const yearlyContribution = plans.reduce((sum, plan) => sum + (plan.cycle === 'Yearly' ? annualCost(plan) : 0), 0);
  const projected = monthlyContribution + yearlyContribution;
  const byCategory = new Map<Category, number>();
  for (const plan of plans) {
    byCategory.set(plan.category, (byCategory.get(plan.category) ?? 0) + annualCost(plan));
  }
  const breakdown = [...byCategory].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const costs = plans.map(plan => ({ plan, monthly: Math.round(annualCost(plan) / 12) }))
    .sort((a, b) => b.monthly - a.monthly || a.plan.name.localeCompare(b.plan.name) || a.plan.id - b.plan.id);
  const mostExpensive = costs[0];
  const leastExpensive = costs.at(-1);
  const showComparison = mostExpensive && leastExpensive && mostExpensive.monthly !== leastExpensive.monthly;
  return <>
    <StatsSpendingCard monthlyContribution={monthlyContribution} yearlyContribution={yearlyContribution}
      count={plans.length} currency={currency} ready={ready} totalFontSize={totalFontSize} />
    {ready && plans.length === 0 && <View style={styles.statsSection}>
      <Label size={17} bold>No active plans yet</Label>
      <Label tone={color.muted}>Add a paid subscription to see your spending breakdown.</Label>
    </View>}
    {plans.length > 0 && <>
      <View style={styles.statsCategoryPanel}>
        <Text accessibilityRole="header" style={styles.overviewChargesTitle}>Spending by category</Text>
        <View style={styles.categoryChartList}>
          {breakdown.map(([name, cents]) => {
            const share = cents / projected;
            const percent = formatShare(share);
            const monthly = money(Math.round(cents / 12), currency);
            const [icon] = categoryAppearance[name];
            const labelInside = share >= 0.22;
            return <View key={name} accessible accessibilityLabel={name + ', ' + monthly + ' per month, ' + percent + ' of spending'}
              style={styles.categoryChartRow}>
              <View style={styles.categoryChartLabels}>
                <MaterialIcons name={icon} size={18} color={color.primary} />
                <Text style={[styles.categoryChartName, styles.rowGrow]}>{name}</Text>
                <Text style={styles.categoryChartAmount}>{monthly}<Text style={styles.categoryChartUnit}> /mo</Text></Text>
              </View>
              <View style={styles.categoryPercentTrack}>
                <View style={[styles.categoryPercentFill, { width: `${share * 100}%`, backgroundColor: categoryColors[name] }]}>
                  {labelInside && <View style={styles.categoryPercentInside}><Label size={12}>{percent}</Label></View>}
                </View>
                {!labelInside && <View style={styles.categoryPercentOutside}><Label size={12}>{percent}</Label></View>}
              </View>
            </View>;
          })}
        </View>
      </View>
      {showComparison && <View style={styles.costComparison}>
        <CostComparisonCard title="Most expensive" plan={mostExpensive.plan} monthly={mostExpensive.monthly} onOpen={onOpen} />
        <CostComparisonCard title="Least expensive" plan={leastExpensive.plan} monthly={leastExpensive.monthly} onOpen={onOpen} />
      </View>}
    </>}
  </>;
}

function spendingDigits(cents: number, currency: Currency) {
  const digits = currency === 'PKR' && cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(cents / 100);
}

function StatsSpendingCard({ monthlyContribution, yearlyContribution, count, currency, ready, totalFontSize }: {
  monthlyContribution: number; yearlyContribution: number; count: number; currency: Currency; ready: boolean; totalFontSize: number;
}) {
  const [period, setPeriod] = useState<'Monthly' | 'Annual'>('Annual');
  const annual = period === 'Annual';
  const position = useSharedValue(1);
  useEffect(() => {
    position.set(withSpring(annual ? 1 : 0, { stiffness: 340, damping: 26, overshootClamping: true, reduceMotion: ReduceMotion.System }));
  }, [annual, position]);
  const highlight = useAnimatedStyle(() => ({ left: `${position.get() * 50}%` as `${number}%` }));
  const scale = annual ? 1 : 12;
  const total = spendingDigits(Math.round((monthlyContribution + yearlyContribution) / scale), currency);

  return <View style={styles.annualCard}>
    <View accessibilityRole="radiogroup" accessibilityLabel="Spending period" style={styles.statsPeriod}>
      <View pointerEvents="none" style={styles.billingIndicatorTrack}>
        <Animated.View style={[styles.statsPeriodIndicator, highlight]} />
      </View>
      {(['Monthly', 'Annual'] as const).map(option => <SpringPress key={option} accessibilityRole="radio"
        accessibilityState={{ checked: option === period }} onPress={() => setPeriod(option)} style={styles.billingOption}
        discStyle={styles.statsPeriodOption}>
        <Label size={14} bold={option === period} tone={option === period ? color.text : '#F5EAF7'}>{option}</Label>
      </SpringPress>)}
    </View>
    <View style={styles.statsProjection}>
      <Label size={13} tone={color.primary}>{annual ? 'Annualized cost' : 'Monthly equivalent'}</Label>
      <Label size={14} bold tone={color.primary}>{currency}</Label>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.45} style={[styles.annualAmount, { fontSize: totalFontSize, lineHeight: Math.ceil(totalFontSize * 1.22) }]}>
        {ready ? total : '—'}
      </Text>
      {ready && <Label size={12} tone={color.primary}>{count + (count === 1 ? ' active plan' : ' active plans')}</Label>}
    </View>
    {ready && <View style={styles.annualSplit}>
      <View style={styles.annualSplitRow}>
        <Text style={styles.annualSplitLabel}>Billed monthly</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={styles.annualSplitValue}>{money(Math.round(monthlyContribution / scale), currency)}</Text>
      </View>
      <View style={[styles.annualSplitRow, styles.annualSplitSecond]}>
        <Text style={styles.annualSplitLabel}>Billed annually</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={styles.annualSplitValue}>{money(Math.round(yearlyContribution / scale), currency)}</Text>
      </View>
    </View>}
  </View>;
}
function CostComparisonCard({ title, plan, monthly, onOpen }: {
  title: 'Most expensive' | 'Least expensive'; plan: Plan; monthly: number; onOpen: (id: number) => void;
}) {
  const amount = money(monthly, plan.currency);
  const quiet = title === 'Least expensive';
  return <SpringPress accessibilityRole="button" accessibilityHint="Opens subscription details"
    accessibilityLabel={title + ', ' + plan.name + ', ' + amount + ' per month'}
    onPress={() => onOpen(plan.id)} style={styles.costComparisonSlot}
    discStyle={[styles.costComparisonCard, quiet && styles.costComparisonQuiet]}>
    <Label size={12} bold tone={quiet ? '#F5EAF7' : color.text}>{title}</Label>
    <Text numberOfLines={1} style={[styles.costComparisonName, quiet && styles.costComparisonLight]}>{plan.name}</Text>
    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.costComparisonAmount, quiet && styles.costComparisonLight]}>{amount}<Text style={[styles.categoryChartUnit, quiet && styles.costComparisonLight]}> /mo</Text></Text>
  </SpringPress>;
}
function PlanRow({ plan, caption, amount, amountNote, last, onOpen, grouped = false, inventory = false, expired = false }: {
  plan: Plan; caption: string; amount: string; amountNote?: string; last: boolean; onOpen: (id: number) => void; grouped?: boolean; inventory?: boolean; expired?: boolean;
}) {
  const ending = inventory && plan.status === 'ending' && !expired;
  return <SpringPress accessibilityRole="button"
    accessibilityLabel={[plan.name, caption, amount, amountNote, ending && 'Auto-renew off'].filter(Boolean).join(', ')}
    accessibilityHint="Opens subscription details"
    onPress={() => onOpen(plan.id)} discStyle={[styles.row, grouped && styles.groupedChargeRow, inventory && styles.inventoryRow, inventory && (expired ? styles.inventoryEnded : plan.status === 'ending' && styles.inventoryEnding), !last && (inventory ? styles.inventorySpacing : styles.separator)]}>
    <View style={styles.rowLine}>
      <Text numberOfLines={1} style={[styles.rowName, styles.rowGrow, inventory && expired && styles.endedName]}>{plan.name}</Text>
      <Text numberOfLines={1} style={[styles.rowAmount, grouped && styles.groupedChargeAmount, inventory && styles.inventoryAmount, ending && styles.endingAmount, inventory && expired && styles.endedAmount]}>{amount}</Text>
    </View>
    <View style={styles.rowLine}>
      <View style={styles.rowMeta}>
        {inventory && <View style={[styles.inventoryDot, plan.status !== 'active' && styles.inventoryEndingDot]} />}
        <Text numberOfLines={1} style={[styles.rowCaption, styles.rowGrow, inventory && styles.inventoryCaption, inventory && expired && styles.expiredCaption]}>{caption}</Text>
      </View>
      {amountNote && <Text numberOfLines={1} style={[styles.rowCaption, inventory && styles.inventoryCaption, inventory && expired && styles.expiredCaption]}>{amountNote}</Text>}
    </View>
    {ending && <View style={[styles.endingAmount, styles.endingBadge]}>
      <MaterialIcons name="sync-disabled" size={13} color={color.primary} />
      <Label size={11} tone={color.primary}>Auto-renew off</Label>
    </View>}
  </SpringPress>;
}
function SpringPress({ style, discStyle, children, onPress, motion: animate = true, ...props }: Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  discStyle?: StyleProp<ViewStyle>;
  motion?: boolean;
  children: React.ReactNode;
}) {
  const scale = useSharedValue(1);
  const motion = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  return <Pressable {...props} style={style}
    onPressIn={animate ? () => scale.set(withSpring(0.94, { stiffness: 430, damping: 26, reduceMotion: ReduceMotion.System })) : undefined}
    onPressOut={animate ? () => scale.set(withSpring(1, { stiffness: 400, damping: 17, reduceMotion: ReduceMotion.System })) : undefined}
    onPress={event => {
      onPress?.(event);
    }}>
    <Animated.View style={[discStyle, motion]}>{children}</Animated.View>
  </Pressable>;
}

function Field({ label, value, onChange, decimal, error, placeholder, calendar, currency, onCurrencyPress }: {
  label: string; value: string; onChange: (value: string) => void; decimal?: boolean; error?: string; placeholder?: string; calendar?: boolean; currency?: Currency; onCurrencyPress?: () => void;
}) {
  const focus = useSharedValue(0);
  const focusStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(focus.get(), [0, 1], [error ? color.error : color.outline, error ? color.error : color.primary]),
    backgroundColor: interpolateColor(focus.get(), [0, 1], ['#FCFAF9', '#F2E5F5']),
    transform: [{ translateY: -focus.get() * 2 }],
  }));
  const changeFocus = (value: number) => focus.set(withTiming(value, { duration: 170, reduceMotion: ReduceMotion.System }));
  return <View>
    <View style={styles.fieldLabel}><Label size={13} bold>{label}</Label></View>
    <Animated.View style={[styles.field, focusStyle]}>
      {calendar && <MaterialIcons name="calendar-today" size={19} color={color.muted} />}
      {decimal && <Label size={17} bold tone={color.primary}>{currency && new Intl.NumberFormat('en-US', { style: 'currency', currency }).formatToParts(0).find(part => part.type === 'currency')?.value}</Label>}
      <View style={styles.inputWrap}>
        <TextInput style={styles.input} onFocus={() => changeFocus(1)} onBlur={() => changeFocus(0)} accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={color.outline}
          keyboardType={decimal ? 'decimal-pad' : calendar ? 'numbers-and-punctuation' : 'default'} maxLength={calendar ? 10 : decimal ? 15 : 70} />
      </View>
      {decimal && <SpringPress motion={false} accessibilityRole="button" accessibilityLabel={'Plan currency, ' + currency} onPress={onCurrencyPress} discStyle={styles.currencyPill}><Label size={11} bold>{currency} ▾</Label></SpringPress>}
    </Animated.View>
    {error && <View style={styles.error}><Label size={12} tone={color.error}>{error}</Label></View>}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.surface },
  tabContent: { flex: 1 },
  overviewPage: { backgroundColor: '#F4A68E' },
  overviewHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  overviewSettings: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#F6E888', alignItems: 'center', justifyContent: 'center' },
  overviewHeading: { alignSelf: 'flex-start', backgroundColor: '#F2DFF7', borderWidth: 1, borderColor: '#24212C', borderRadius: 20, paddingHorizontal: 13, paddingVertical: 2 },
  overviewSpendLabel: { color: '#F5EAF7' },
  overviewCards: { flexDirection: 'row', marginTop: 17, gap: 9 },
  activePlansCard: { flex: 1, minWidth: 0, justifyContent: 'center', paddingHorizontal: 12, paddingTop: 14, paddingBottom: 42, borderRadius: 25, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#E6B7F0', overflow: 'hidden' },
  activePlansCount: { fontFamily: 'CadenceDisplay', fontSize: 64, letterSpacing: -2, color: '#24212C', includeFontPadding: false },
  activePlansAccent: { position: 'absolute', right: -1, bottom: -1, width: 54, height: 47, paddingTop: 7, paddingLeft: 9, justifyContent: 'center', alignItems: 'center', borderTopLeftRadius: 52, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#F6E888' },
  monthCard: { flex: 2.05, minWidth: 0, minHeight: 194, justifyContent: 'center', padding: 13, gap: 7, borderRadius: 25, backgroundColor: '#544365' },
  monthHeading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 5 },
  monthTitle: { color: '#F5EAF7', fontFamily: 'CadenceBold', fontSize: 16, includeFontPadding: false },
  monthAmountSlot: { height: 64, justifyContent: 'center' },
  monthAmount: { color: '#FFF7FF', fontFamily: 'CadenceDisplay', fontSize: 56, letterSpacing: -2.3, fontVariant: ['tabular-nums'], includeFontPadding: false },
  monthProgress: { height: 7, borderRadius: 4, backgroundColor: '#786984', overflow: 'hidden' },
  monthProgressFill: { height: '100%', borderRadius: 4, backgroundColor: '#F6E888' },
  monthFooter: { height: 23, alignItems: 'center', flexDirection: 'row', gap: 7 },
  monthFooterText: { flex: 1, textAlign: 'right', fontFamily: 'CadenceBold', fontSize: 17, color: '#F6E888', includeFontPadding: false },
  compactCurrencyTabs: { alignSelf: 'flex-start', maxWidth: '100%', marginTop: 0, gap: 2, padding: 2, borderRadius: 20, backgroundColor: '#463751' },
  compactCurrencyPill: { minHeight: 33, paddingHorizontal: 8, borderRadius: 16, backgroundColor: 'transparent' },
  currencyTabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, maxWidth: '58%' },
  currencyPill: { minHeight: 38, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 14, backgroundColor: '#F2DFF7' },
  overviewTotal: { fontFamily: 'CadenceDisplay', fontSize: 53, letterSpacing: -2.8, fontVariant: ['tabular-nums'], includeFontPadding: false, color: '#FFF7FF' },
  overviewCountLabel: { fontFamily: 'CadenceDisplay', fontSize: 16, lineHeight: 20, letterSpacing: 0.45, color: '#24212C', includeFontPadding: false },
  overviewCharges: { marginTop: 18, padding: 10, borderWidth: 1, borderColor: '#24212C', borderRadius: 26, backgroundColor: '#EAE7E5' },
  overviewChargesHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingHorizontal: 3, marginBottom: 9 },
  groupedChargeRow: { backgroundColor: '#FCFAF9', borderWidth: 1, borderColor: '#24212C' },
  groupedChargeAmount: { backgroundColor: '#E9E3E0', borderRadius: 12, paddingHorizontal: 9, paddingVertical: 2 },
  overviewChargesTitle: { fontFamily: 'CadenceDisplay', fontSize: 21, letterSpacing: -0.55, color: color.text },
  overviewEmpty: { minHeight: 62, justifyContent: 'center' },
  overviewFab: { backgroundColor: '#E6B7F0', borderWidth: 1, borderColor: '#24212C', borderRadius: 28 },
  mainContent: { paddingHorizontal: 24, paddingTop: 22 },
  pageTitle: { fontFamily: 'CadenceDisplay', fontSize: 29, letterSpacing: -1.0, color: color.text },
  fabSlot: { alignSelf: 'flex-end' },
  backSlot: { alignSelf: 'flex-start', marginStart: 10 },
  filterSlot: { flex: 1 },
  calendarOverlay: { flex: 1 },
  calendarBackdrop: { ...StyleSheet.absoluteFill, backgroundColor: '#20182869' },
  calendarCenter: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 10 },
  calendarPanel: { width: '100%', maxWidth: 374, backgroundColor: color.surface, borderRadius: 28, paddingVertical: 14 },
  calendarHeader: { paddingHorizontal: 22, paddingTop: 5, gap: 5 },
  calendarNavigation: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, marginTop: 7 },
  calendarMonth: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5 },
  calendarArrow: { width: 43, height: 44, alignItems: 'center', justifyContent: 'center' },
  calendarDays: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 10, paddingBottom: 5 },
  calendarDaySlot: { width: '14.285%', minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  calendarDayFace: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  calendarToday: { borderWidth: 1, borderColor: '#544365' },
  calendarSelected: { backgroundColor: '#544365' },
  calendarYears: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingBottom: 7 },
  calendarYear: { width: '33.333%', minHeight: 47, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  calendarActions: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 16, gap: 8 },
  calendarAction: { minHeight: 44, paddingHorizontal: 16, borderRadius: 22, justifyContent: 'center' },
  calendarConfirm: { backgroundColor: color.primary },
  billingControl: { gap: 8 },
  detailTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  detailName: { flexShrink: 1, paddingVertical: 5, borderRadius: 21 },
  detailTitle: { fontFamily: 'CadenceDisplay', fontSize: 23, letterSpacing: -0.7, color: color.text },
  detailStatus: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 6, backgroundColor: '#F6E888', borderRadius: 18, borderWidth: 1, borderColor: '#24212C' },
  detailStatusQuiet: { backgroundColor: '#F2DFF7' },
  detailStatusDot: { height: 6, width: 6, borderRadius: 3, backgroundColor: '#544365' },
  detailHero: { marginTop: 15, flexDirection: 'row', gap: 8 },
  detailLead: { flex: 1.65, minWidth: 0, minHeight: 146, padding: 14, backgroundColor: '#544365', borderRadius: 24, justifyContent: 'center', gap: 5 },
  detailDate: { flex: 1, minWidth: 0, paddingVertical: 12, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', gap: 3, backgroundColor: '#E6B7F0', borderRadius: 24, borderWidth: 1, borderColor: '#24212C' },
  detailDay: { fontFamily: 'CadenceDisplay', fontSize: 42, letterSpacing: -1.6, color: color.text, includeFontPadding: false },
  detailFacts: { marginTop: 14, padding: 11, gap: 9, backgroundColor: '#EAE7E5', borderRadius: 23, borderWidth: 1, borderColor: '#24212C' },
  detailFactList: { backgroundColor: '#FCFAF9', paddingHorizontal: 10, borderRadius: 15, borderWidth: 1, borderColor: '#24212C' },
  detailFact: { minHeight: 45, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.divider },
  detailLastFact: { borderBottomWidth: 0 },
  detailValuePill: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 15, backgroundColor: '#F2DFF7' },
  detailRenewalOn: { backgroundColor: '#F6E888' },
  detailBack: { width: 44, height: 44, marginLeft: 14, backgroundColor: '#F2DFF7', borderRadius: 22, borderWidth: 1, borderColor: '#24212C' },
  reminderToggle: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 49 },
  reminderStatus: { paddingTop: 8 },
  settingsRow: { minHeight: 65, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 9 },
  settingsRowText: { flex: 1, gap: 3 },
  settingsIcon: { width: 34, height: 34, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F2DFF7' },
  settingsDialog: { width: '100%', maxWidth: 374, maxHeight: '84%', borderRadius: 25, overflow: 'hidden', backgroundColor: '#FBF6F8', borderWidth: 1, borderColor: '#24212C' },
  settingsPickerHeader: { minHeight: 63, backgroundColor: '#544365', paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  settingsPickerTitle: { flex: 1, fontFamily: 'CadenceDisplay', fontSize: 21, letterSpacing: -0.55, color: '#FFF7FF' },
  closeChoice: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  settingsPageHint: { marginTop: 13, marginBottom: 11, paddingHorizontal: 2 },
  settingsChoicePageList: { backgroundColor: '#FCFAF9', padding: 6, gap: 3, borderRadius: 19, borderWidth: 1, borderColor: '#24212C' },
  settingsChoiceList: { flexGrow: 0 },
  settingsChoiceContent: { padding: 9, gap: 3 },
  settingsChoice: { minHeight: 53, paddingVertical: 5, paddingHorizontal: 9, borderRadius: 15, flexDirection: 'row', alignItems: 'center', gap: 10 },
  settingsChoiceSelected: { backgroundColor: '#F2DFF7' },
  settingsChoiceBadge: { minWidth: 42, minHeight: 30, paddingHorizontal: 5, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ECE4EF' },
  aboutCard: { marginTop: 14, padding: 15, borderRadius: 23, backgroundColor: '#544365', gap: 13 },
  aboutIdentity: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  aboutName: { fontFamily: 'CadenceDisplay', fontSize: 36, letterSpacing: -1.7, color: '#FFF7FF', includeFontPadding: false },
  aboutLogo: { width: 54, height: 54, borderRadius: 14, backgroundColor: '#F6E888', borderWidth: 1, borderColor: '#24212C' },
  aboutLogoFirst: { position: 'absolute', top: 9, left: 9, width: 24, height: 24, borderRadius: 8, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#E6B7F0' },
  aboutLogoSecond: { position: 'absolute', bottom: 9, right: 9, width: 24, height: 24, borderRadius: 8, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#F4A68E' },
  aboutPrivacy: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 11, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#8B749B' },
  deleteOverlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 22, backgroundColor: '#2B193D75' },
  deleteDialog: { width: '100%', maxWidth: 380, padding: 19, gap: 10, borderRadius: 24, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#F2DFF7' },
  deleteDialogActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 7, marginTop: 5 },
  deleteDialogButton: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 22 },
  deleteDialogConfirm: { backgroundColor: '#733A53' },
  deleteAction: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 3 },
  billingRail: { position: 'relative', flexDirection: 'row', padding: 4, borderRadius: 18, backgroundColor: '#FCFAF9', borderWidth: 1, borderColor: '#24212C' },
  billingIndicatorTrack: { position: 'absolute', top: 4, bottom: 4, left: 4, right: 4 },
  billingIndicator: { position: 'absolute', top: 0, bottom: 0, width: '50%', borderRadius: 14, backgroundColor: '#F6E888' },
  billingOption: { flex: 1 },
  billingOptionFace: { minHeight: 44, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' },
  annualCard: { marginTop: 16, padding: 10, borderRadius: 24, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#F2DFF7' },
  statsPeriod: { flexDirection: 'row', padding: 4, borderRadius: 24, backgroundColor: '#544365' },
  statsPeriodIndicator: { position: 'absolute', top: 0, bottom: 0, width: '50%', borderRadius: 21, backgroundColor: '#F6E888' },
  statsPeriodOption: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  statsProjection: { paddingHorizontal: 4, paddingTop: 14, paddingBottom: 13, gap: 5, alignItems: 'center' },
  annualAmount: { width: '100%', textAlign: 'center', fontFamily: 'CadenceBold', color: '#24212C', letterSpacing: -1.6, fontVariant: ['tabular-nums'], includeFontPadding: false },
  annualSplit: { borderRadius: 15, backgroundColor: '#E6B7F0', paddingHorizontal: 10 },
  annualSplitRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 40, paddingVertical: 4, gap: 8 },
  annualSplitLabel: { flex: 1, fontFamily: 'CadenceRegular', fontSize: 13, color: color.text },
  annualSplitSecond: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#A783B1' },
  annualSplitValue: { maxWidth: '56%', fontFamily: 'CadenceBold', fontSize: 15, color: color.text, fontVariant: ['tabular-nums'] },
  costComparison: { flexDirection: 'row', gap: 8, marginTop: 15 },
  costComparisonSlot: { flex: 1, minWidth: 0 },
  costComparisonCard: { flex: 1, minHeight: 105, padding: 11, gap: 6, justifyContent: 'space-between', borderRadius: 18, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#F6E888' },
  costComparisonQuiet: { backgroundColor: '#544365' },
  costComparisonLight: { color: '#FFF7FF' },
  costComparisonName: { fontFamily: 'CadenceRegular', fontSize: 14, color: color.text },
  costComparisonAmount: { fontFamily: 'CadenceDisplay', fontSize: 21, color: color.text, letterSpacing: -0.5, fontVariant: ['tabular-nums'] },
  statsCategoryPanel: { marginTop: 17, padding: 13, gap: 10, borderRadius: 23, borderWidth: 1, borderColor: '#24212C', backgroundColor: '#EAE7E5' },
  categoryChartList: { gap: 11 },
  categoryChartRow: { gap: 5 },
  categoryChartLabels: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  categoryPercentTrack: { height: 26, borderRadius: 9, backgroundColor: '#54436524', flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  categoryPercentFill: { height: '100%', borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, borderColor: '#544365', justifyContent: 'center', overflow: 'hidden' },
  categoryPercentInside: { paddingHorizontal: 6 },
  categoryPercentOutside: { marginLeft: 5 },
  categoryChartName: { fontFamily: 'CadenceBold', fontSize: 13, color: '#30243C' },
  categoryChartAmount: { fontFamily: 'CadenceBold', fontSize: 16, color: '#30243C', fontVariant: ['tabular-nums'], flexShrink: 1 },
  categoryChartUnit: { fontFamily: 'CadenceRegular', fontSize: 11, color: '#544365' },
  statsSection: { marginTop: 16, gap: 5 },
  statsPanelHeading: { minWidth: 0, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  categoryOptions: { marginTop: 6, paddingHorizontal: 11, borderRadius: 15, backgroundColor: '#FCFAF9', borderWidth: 1, borderColor: '#B5A5AD' },
  categoryOptionRow: { minHeight: 49, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  categoryOptionDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.divider },
  categorySwatch: { width: 25, height: 25, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  fieldSelected: { backgroundColor: '#F0EBF6', borderColor: color.primary },
  row: { minHeight: 74, paddingVertical: 13, paddingHorizontal: 14, justifyContent: 'center', gap: 4, backgroundColor: color.low, borderRadius: 16 },
  rowLine: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 14 },
  rowGrow: { flex: 1 },
  rowName: { color: color.text, fontFamily: 'CadenceBold', fontSize: 17, letterSpacing: -0.35 },
  rowAmount: { color: color.text, fontFamily: 'CadenceBold', fontSize: 17, letterSpacing: -0.4, fontVariant: ['tabular-nums'], maxWidth: '52%' },
  rowMeta: { flexDirection: 'row', flex: 1, alignItems: 'center', gap: 6 },
  inventoryRow: { minHeight: 79, paddingHorizontal: 14, paddingVertical: 12, gap: 6, backgroundColor: '#FCFAF9', borderRadius: 19, borderWidth: 1, borderColor: '#24212C' },
  inventoryEnded: { backgroundColor: '#EAE7E5', borderColor: '#A2959E' },
  inventoryEnding: { backgroundColor: '#F2DFF7' },
  expiredCaption: { color: '#6D626D' },
  endedName: { color: '#6D5C6C' },
  endedAmount: { color: '#6D5C6C', backgroundColor: 'transparent' },
  inventoryAmount: { backgroundColor: '#E9E3E0', borderRadius: 14, paddingHorizontal: 9, paddingVertical: 2 },
  endingAmount: { backgroundColor: '#E6C8ED' },
  endingBadge: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3, borderRadius: 14, paddingHorizontal: 9, paddingVertical: 6 },
  inventorySpacing: { marginBottom: 8 },
  inventoryCaption: { fontSize: 11 },
  inventoryDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#947332' },
  inventoryEndingDot: { backgroundColor: '#544365' },
  rowCaption: { fontFamily: 'CadenceRegular', fontSize: 12, color: color.muted },
  detailToolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingRight: 24 },
  editAction: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 14, borderRadius: 22, backgroundColor: '#F6E888', borderWidth: 1, borderColor: '#24212C' },
  separator: { marginBottom: 6 },
  empty: { minHeight: 70, justifyContent: 'center' },
  dock: { position: 'absolute', left: 24, right: 24, gap: 13, alignItems: 'stretch' },
  fab: { width: 56, height: 56, borderRadius: 16, backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center', elevation: 0 },
  filters: { flexDirection: 'row', marginTop: 16, marginBottom: 15, gap: 4, padding: 4, borderRadius: 26, backgroundColor: '#F4D5C9' },
  filter: { minHeight: 40, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  filterActive: { backgroundColor: '#F6E888' },
  back: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
  inner: { paddingHorizontal: 24, paddingTop: 14, paddingBottom: 24 },
  fields: { gap: 17, marginTop: 19 },
  formTitle: { paddingVertical: 5, borderRadius: 21 },
  fieldLabel: { marginBottom: 5 },
  formCalendarIcon: { width: 31, height: 31, borderRadius: 16, backgroundColor: '#E6B7F0', alignItems: 'center', justifyContent: 'center' },
  field: { minHeight: 49, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 11, paddingVertical: 5, borderWidth: 1, borderRadius: 14, borderColor: '#24212C', backgroundColor: '#FCFAF9' },
  fieldError: { borderColor: color.error },
  inputWrap: { flex: 1 },
  input: { fontFamily: 'CadenceRegular', color: color.text, fontSize: 16, padding: 0, minHeight: 24 },
  error: { marginTop: 5 },
  bottomAction: { flexShrink: 0, paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24 },
  button: { backgroundColor: '#544365', minHeight: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 15 },
  outline: { backgroundColor: '#F2DFF7', borderWidth: 1, borderColor: '#24212C' },
  faded: { opacity: 0.7 },
});
