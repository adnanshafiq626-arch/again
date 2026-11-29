import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { MaterialIcons } from '@expo/vector-icons';
import { RobotoFlex_400Regular, RobotoFlex_700Bold } from '@expo-google-fonts/roboto-flex';
import { useFonts } from 'expo-font';
import { useSQLiteContext, SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const color = {
  surface: '#FCF8FD', low: '#F5F1F6', container: '#EFEBF0', divider: '#E4E0E5',
  text: '#1C1B1F', muted: '#48454E', primary: '#4A4459', selected: '#E6E1E6', outline: '#79747E',
  white: '#FFFFFF', error: '#B3261E',
};
type Plan = { id: number; name: string; cents: number; cycle: 'Monthly' | 'Yearly'; date: string; status: 'active' | 'trial' | 'ending'; reminder: number };
const filters = ['All', 'Active', 'Ending'] as const;
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const dateText = (value: string, full = false) => new Date(value + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(full && { year: 'numeric' }) });
function localDate(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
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

export default function Cadence() {
  const [loaded] = useFonts({ CadenceRegular: RobotoFlex_400Regular, CadenceBold: RobotoFlex_700Bold });
  if (!loaded) return <View style={styles.page} />;
  return <SQLiteProvider databaseName="cadence.db" onInit={async db => {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, cents INTEGER NOT NULL,
      cycle TEXT NOT NULL, date TEXT NOT NULL, status TEXT DEFAULT 'active', reminder INTEGER DEFAULT 0
    );`);
  }}><Tracker /></SQLiteProvider>;
}

function Tracker() {
  const db = useSQLiteContext();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<'Overview' | 'Subscriptions'>('Overview');
  const [filter, setFilter] = useState<typeof filters[number]>('All');
  const [route, setRoute] = useState<'main' | 'add' | 'detail'>('main');
  const [detailId, setDetailId] = useState<number>();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [cycle, setCycle] = useState<Plan['cycle']>('Monthly');
  const [menu, setMenu] = useState(false);
  const [iosDatePicker, setIosDatePicker] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; amount?: string; date?: string }>({});
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    let mounted = true;
    db.getAllAsync<Plan>('SELECT * FROM plans ORDER BY date, id').then(rows => {
      if (mounted) { setPlans(rows); setReady(true); }
    }).catch(() => Alert.alert('Unable to load subscriptions', 'Close and reopen Cadence to try again.'));
    return () => { mounted = false; };
  }, [db]);

  function back() {
    if (saving.current) return;
    if (route === 'add' && (name || amount || date || cycle !== 'Monthly')) {
      Alert.alert('Discard this subscription?', 'Your changes will be lost.', [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => setRoute('main') },
      ]);
    } else setRoute('main');
  }
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route === 'main') return false;
      back();
      return true;
    });
    return () => sub.remove();
  });

  function openAdd() {
    setName(''); setAmount(''); setDate(''); setCycle('Monthly'); setErrors({}); setMenu(false); setIosDatePicker(false); setRoute('add');
  }
  async function save() {
    if (saving.current) return;
    const cents = Math.round(Number(amount) * 100);
    const nextErrors = {
      name: name.trim() ? undefined : 'Enter a subscription name.',
      amount: /^\d+(\.\d{1,2})?$/.test(amount) && cents > 0 && Number.isSafeInteger(cents) ? undefined : 'Enter a positive amount with up to two decimals.',
      date: validDate(date) ? undefined : 'Enter a valid date as YYYY-MM-DD.',
    };
    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) return;
    saving.current = true;
    setBusy(true);
    try {
      const result = await db.runAsync('INSERT INTO plans (name, cents, cycle, date) VALUES (?, ?, ?, ?)', name.trim(), cents, cycle, date);
      setPlans(rows => [...rows, { id: result.lastInsertRowId, name: name.trim(), cents, cycle, date, status: 'active', reminder: 0 }]);
      setRoute('main');
    } catch {
      Alert.alert('Subscription could not be saved', 'Your entries are still here. Try again.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const today = localDate();
  const ordered = [...plans].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const active = ordered.filter(plan => plan.status === 'active');
  const upcoming = active.filter(plan => plan.date >= today);
  const total = active.reduce((sum, plan) => sum + plan.cents / (plan.cycle === 'Yearly' ? 12 : 1), 0);
  const trial = ordered.find(plan => plan.status === 'trial' && plan.date >= today);
  const visible = ordered.filter(plan => filter === 'All' || (filter === 'Active' ? plan.status === 'active' : plan.status !== 'active' && plan.date >= today));
  const detail = plans.find(plan => plan.id === detailId);
  const openDetail = (id: number) => { setDetailId(id); setRoute('detail'); };

  function row(plan: Plan, last: boolean, overview = false) {
    const dateLabel = dateText(plan.date);
    const caption = plan.status === 'trial' ? 'Trial ends ' + dateLabel : plan.status === 'ending'
      ? (plan.date < today ? 'Access ended ' : 'Access ends ') + dateLabel
      : (overview ? '' : 'Renews ') + dateLabel + ' · ' + plan.cycle;
    return <Pressable key={plan.id} accessibilityRole="button" accessibilityLabel={plan.name + ', ' + caption} onPress={() => openDetail(plan.id)} style={({ pressed }) => [styles.row, !last && styles.separator, pressed && styles.faded]}>
      <View style={styles.rowText}>
        <Label size={17} bold>{plan.name}</Label>
        <Label tone={color.muted}>{caption}</Label>
      </View>
      <Label size={16} bold>{money(plan.cents)}</Label>
      <MaterialIcons name="chevron-right" size={23} color={color.muted} />
    </Pressable>;
  }

  async function recordStatus(plan: Plan, status: Plan['status']) {
    try {
      await db.runAsync('UPDATE plans SET status = ? WHERE id = ?', status, plan.id);
      setPlans(rows => rows.map(item => item.id === plan.id ? { ...item, status } : item));
    } catch { Alert.alert('Unable to update subscription', 'Try again.'); }
  }

  const [reminderDraft, setReminderDraft] = useState(false);

  return <SafeAreaView style={styles.page}>
    <StatusBar style="dark" />
    {route === 'main' ? <>
      <ScrollView contentContainerStyle={styles.mainContent}>
        <Label size={tab === 'Overview' ? 24 : 36} bold>{tab}</Label>
        {tab === 'Overview' ? <>
          <View style={styles.summary}>
            <Label size={16} bold>Monthly equivalent</Label>
            <View style={styles.bigTotal}><Label size={68} bold>{money(Math.round(total))}</Label></View>
            <Label tone={color.muted}>{active.length} active {active.length === 1 ? 'plan' : 'plans'} · Annual costs averaged</Label>
          </View>
          <View style={styles.upcoming}><Label size={22} bold>Upcoming charges</Label></View>
          {upcoming.length ? upcoming.map((plan, i) => row(plan, i === upcoming.length - 1, true)) : <View style={styles.empty}><Label tone={color.muted}>{ready ? 'No upcoming charges.' : 'Loading subscriptions…'}</Label></View>}
          {trial && <Pressable style={styles.trial} onPress={() => openDetail(trial.id)} accessibilityRole="button">
            <Label size={16} bold>{trial.name} trial</Label>
            <Label tone={color.muted}>Ends {dateText(trial.date)} · {money(trial.cents)} first charge</Label>
          </Pressable>}
        </> : <>
          <View style={styles.filters}>
            {filters.map(item => <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === filter }} onPress={() => setFilter(item)} style={[styles.filter, item === filter && styles.filterActive]}>
              <Label bold={item === filter}>{item}</Label>
            </Pressable>)}
          </View>
          {visible.length ? visible.map((plan, i) => row(plan, i === visible.length - 1)) : <View style={styles.empty}><Label tone={color.muted}>{ready ? 'No subscriptions in this view.' : 'Loading subscriptions…'}</Label></View>}
        </>}
      </ScrollView>
      <View style={styles.dock}>
        <Pressable disabled={!ready} accessibilityRole="button" accessibilityLabel="Add subscription" onPress={() => { setReminderDraft(false); openAdd(); }} style={({ pressed }) => [styles.fab, pressed && styles.faded]}>
          <MaterialIcons name="add" size={27} color={color.white} />
        </Pressable>
        <View style={styles.footer}>
          {(['Overview', 'Subscriptions'] as const).map((item, index) => <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === tab }} onPress={() => setTab(item)} style={[styles.destination, index === 0 ? styles.leftTab : styles.rightTab, item === tab && styles.selected]}>
            <MaterialIcons name={index === 0 ? 'space-dashboard' : 'subscriptions'} size={19} color={color.primary} />
            <Label bold tone={color.primary}>{item}</Label>
          </Pressable>)}
        </View>
      </View>
    </> : <>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={styles.back}>
        <MaterialIcons name="arrow-back" size={24} color={color.text} />
      </Pressable>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.inner}>
        {route === 'add' ? <>
          <Label size={36} bold>Add subscription</Label>
          <View style={styles.fields}>
            <Field label="Subscription name" value={name} onChange={setName} error={errors.name} />
            <Field label="Amount (USD)" value={amount} onChange={setAmount} decimal error={errors.amount} />
            <View>
              <Pressable accessibilityRole="button" accessibilityLabel={'Billing cycle, ' + cycle} onPress={() => setMenu(!menu)} style={styles.field}>
                <Label tone={color.muted}>Billing cycle</Label><Label bold>{cycle}</Label>
                <MaterialIcons name="arrow-drop-down" size={23} color={color.muted} />
              </Pressable>
              {menu && <View style={styles.menu}>
                {(['Monthly', 'Yearly'] as const).map(item => <Pressable key={item} style={styles.menuItem} onPress={() => { setCycle(item); setMenu(false); }}><Label>{item}</Label></Pressable>)}
              </View>}
            </View>
            <View>
  {Platform.OS === 'web' ? <Field label="Next charge date" value={date} onChange={setDate} placeholder="YYYY-MM-DD" error={errors.date} calendar /> :
    <Pressable accessibilityRole="button" accessibilityLabel="Next charge date" style={[styles.field, errors.date && styles.fieldError]} onPress={() => {
      if (Platform.OS === 'android') {
        DateTimePickerAndroid.open({ mode: 'date', value: date ? new Date(date + 'T00:00:00') : new Date(), onChange: (event, chosen) => {
          if (event.type === 'set' && chosen) setDate(localDate(chosen));
        } });
      } else setIosDatePicker(open => !open);
    }}>
      <MaterialIcons name="calendar-today" size={19} color={color.muted} />
      <View style={styles.inputWrap}>
        <Label size={date ? 12 : 16} tone={color.muted}>Next charge date</Label>
        {!!date && <Label size={16}>{dateText(date, true)}</Label>}
      </View>
    </Pressable>}
  {Platform.OS !== 'web' && errors.date && <Label size={12} tone={color.error}>{errors.date}</Label>}
  {iosDatePicker && <DateTimePicker value={date ? new Date(date + 'T00:00:00') : new Date()} mode="date" display="inline" onChange={(_, chosen) => { if (chosen) { setDate(localDate(chosen)); setIosDatePicker(false); } }} />}
</View>
          </View>
          <View style={styles.settings}>
            <View style={styles.switchRow}><Label size={16}>Renewal reminder</Label><Switch accessibilityLabel="Renewal reminder" value={reminderDraft} disabled /></View>
            <Label tone={color.muted}>Reminders aren’t enabled in this preview.</Label>
          </View>
        </> : detail && <>
          <Label size={36} bold>{detail.name}</Label>
          <View style={[styles.summary, styles.detailSummary]}>
            <Label size={16} bold>{detail.status === 'ending' ? (detail.date < today ? 'Access ended' : 'Access ends') : 'Next charge'}</Label>
            <Label size={55} bold>{detail.status === 'ending' ? dateText(detail.date) : money(detail.cents)}</Label>
            <Label size={15} tone={color.muted}>{dateText(detail.date, true)} · {detail.cycle}</Label>
          </View>
          <View style={styles.settings}><Label size={22} bold>Billing settings</Label></View>
          <View style={styles.switchRow}><Label size={16}>Renewal reminder</Label><Switch accessibilityLabel="Renewal reminder" value={false} disabled /></View>
          <Label tone={color.muted}>Reminders aren’t enabled in this preview.</Label>
          <View style={styles.settings}>
            <Label size={22} bold>Auto-renew</Label>
            <Label size={15} tone={color.muted}>{detail.status === 'ending' ? 'Auto-renew is off in your tracker.' : 'Turn off auto-renew with your provider first.'}</Label>
          </View>
        </>}
      </ScrollView>
      <View style={styles.bottomAction}>
        {route === 'add' ? <Button label={busy ? 'Saving…' : 'Save subscription'} onPress={save} disabled={busy} /> : detail && detail.status === 'active' && <Button outline label="Record auto-renew off" onPress={() => Alert.alert('Record auto-renew off?', 'Access ends ' + dateText(detail.date, true) + '.', [
          { text: 'Cancel', style: 'cancel' }, { text: 'Confirm', onPress: () => { void recordStatus(detail, 'ending'); } },
        ])} />}
      </View>
    </>}
  </SafeAreaView>;
}

function Field({ label, value, onChange, decimal, error, placeholder, calendar }: {
  label: string; value: string; onChange: (value: string) => void; decimal?: boolean; error?: string; placeholder?: string; calendar?: boolean;
}) {
  return <View>
    <View style={[styles.field, error && styles.fieldError]}>
      {calendar && <MaterialIcons name="calendar-today" size={19} color={color.muted} />}
      <View style={styles.inputWrap}>
        <Label size={12} tone={color.muted}>{label}</Label>
        <TextInput style={styles.input} accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={color.outline}
          keyboardType={decimal ? 'decimal-pad' : calendar ? 'numbers-and-punctuation' : 'default'} maxLength={calendar ? 10 : decimal ? 15 : 70} />
      </View>
    </View>
    {error && <View style={styles.error}><Label size={12} tone={color.error}>{error}</Label></View>}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.surface },
  mainContent: { paddingHorizontal: 24, paddingTop: 22, paddingBottom: 12 },
  summary: { marginTop: 30, borderRadius: 30, backgroundColor: color.container, padding: 22, minHeight: 220, justifyContent: 'space-between' },
  bigTotal: { alignSelf: 'stretch' },
  upcoming: { marginTop: 40, marginBottom: 19 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 90, paddingVertical: 14 },
  rowText: { flex: 1, gap: 8 },
  separator: { borderBottomWidth: 1, borderBottomColor: color.divider },
  empty: { minHeight: 70, justifyContent: 'center' },
  trial: { marginTop: 18, backgroundColor: color.low, borderRadius: 20, minHeight: 108, padding: 20, gap: 10, justifyContent: 'center' },
  dock: { marginHorizontal: 24, marginBottom: 7, gap: 13, alignItems: 'stretch' },
  fab: { width: 56, height: 56, alignSelf: 'flex-end', borderRadius: 16, backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  footer: { flexDirection: 'row', borderRadius: 36, backgroundColor: color.container, padding: 8, gap: 3, minHeight: 72 },
  destination: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  leftTab: { borderTopLeftRadius: 28, borderBottomLeftRadius: 28, borderTopRightRadius: 8, borderBottomRightRadius: 8 },
  rightTab: { borderTopRightRadius: 28, borderBottomRightRadius: 28, borderTopLeftRadius: 8, borderBottomLeftRadius: 8 },
  selected: { backgroundColor: color.selected },
  filters: { flexDirection: 'row', borderBottomWidth: 1, borderColor: color.divider, marginTop: 21, marginBottom: 12 },
  filter: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  filterActive: { borderBottomColor: color.primary },
  back: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center', marginStart: 10 },
  inner: { paddingHorizontal: 24, paddingTop: 14, paddingBottom: 24 },
  fields: { gap: 22, marginTop: 39 },
  field: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 15, paddingVertical: 7, borderWidth: 1, borderRadius: 16, borderColor: color.outline },
  fieldError: { borderColor: color.error },
  inputWrap: { flex: 1 },
  input: { fontFamily: 'CadenceRegular', color: color.text, fontSize: 16, padding: 0, minHeight: 24 },
  error: { marginTop: 5 },
  menu: { marginTop: 4, borderRadius: 4, backgroundColor: color.container },
  menuItem: { minHeight: 48, paddingHorizontal: 16, justifyContent: 'center' },
  settings: { marginTop: 43, gap: 10 },
  switchRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bottomAction: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24 },
  button: { backgroundColor: color.primary, minHeight: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 15 },
  outline: { backgroundColor: 'transparent', borderWidth: 1, borderColor: color.outline },
  faded: { opacity: 0.7 },
  detailSummary: { minHeight: 188, marginTop: 26 },
});

