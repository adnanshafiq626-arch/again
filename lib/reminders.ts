import { isRunningInExpoGo } from 'expo';
import { AndroidImportance } from 'expo-notifications';
import * as Notifications from 'expo-notifications';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';

const channelId = 'again-renewals';
const categoryId = 'again-renewal';
const prefix = 'again-renewal:';
const testId = 'again-reminder-test';

Notifications.setNotificationHandler({
  handleNotification: async request => {
    const show = request.request.identifier.startsWith(prefix) || request.request.identifier === testId;
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
  },
});
async function prepareChannel() {
  if (Platform.OS === 'android' && !isRunningInExpoGo()) {
    await Notifications.setNotificationChannelAsync(channelId, {
      name: 'Renewal reminders',
      importance: AndroidImportance.HIGH,
    });
    return { channelId };
  }
  return {};
}

async function reminderActionsAvailable() {
  try {
    await Notifications.setNotificationCategoryAsync(categoryId, [
      { identifier: 'view-plan', buttonTitle: 'View plan', options: { opensAppToForeground: true } },
    ]);
    return true;
  } catch (error) {
    console.warn('Again: notification action unavailable', error);
    return false;
  }
}

async function notificationStep<T>(step: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn('Again: ' + step + ' failed', error);
    throw new Error(step + ': ' + detail);
  }
}

export async function allowReminders() {
  if (Platform.OS === 'web') return false;
  await notificationStep('Notification channel', prepareChannel);
  const current = await notificationStep('Notification permission', Notifications.getPermissionsAsync);
  if (current.granted) return true;
  return current.canAskAgain && (await notificationStep('Permission request', () => Notifications.requestPermissionsAsync())).granted;
}

export async function sendTestReminder(plan?: { id: number; name: string }) {
  if (!(await allowReminders())) return false;
  const channelOptions = Platform.OS === 'android' && !isRunningInExpoGo() ? { channelId } : {};
  const canAddAction = plan && await reminderActionsAvailable();
  const content = {
    title: 'Test reminder',
    body: plan ? 'This is a test for ' + plan.name + '.' : 'Again can send renewal reminders on this device.',
    ...(plan ? { data: { planId: plan.id } } : {}),
  };
  const date = new Date(Date.now() + 10_000);
  try {
    await Notifications.scheduleNotificationAsync({
      identifier: testId,
      content: { ...content, ...(canAddAction ? { categoryIdentifier: categoryId } : {}) },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 10, ...channelOptions },
    });
  } catch (error) {
    console.warn('Again: interval test failed, trying a date trigger without an action', error);
    await notificationStep('Test scheduling', () => Notifications.scheduleNotificationAsync({
      identifier: testId,
      content,
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date, ...channelOptions },
    }));
  }
  return true;
}
export type RenewalReminder = {
  planId: number; chargeDate: string; title: string; body: string;
};

let syncQueue: Promise<void> = Promise.resolve();

export function reconcileReminders(db: SQLiteDatabase, renewals: RenewalReminder[], leadDays: number) {
  if (Platform.OS === 'web') return Promise.resolve();
  const job = syncQueue.then(async () => {
    const now = Date.now();
    const requests = await Notifications.getAllScheduledNotificationsAsync();
    const existing = new Map(requests.filter(request => request.identifier.startsWith(prefix)).map(request => [request.identifier, request]));
    const { granted } = await Notifications.getPermissionsAsync();
    if (!granted) {
      for (const id of existing.keys()) await Notifications.cancelScheduledNotificationAsync(id);
      return;
    }
    const channelOptions = renewals.length ? await prepareChannel() : {};
    const canAddAction = renewals.length > 0 && await reminderActionsAvailable();
    const records = await db.getAllAsync<{ key: string; fire_at: number }>('SELECT key, fire_at FROM reminder_schedule');
    const recorded = new Map(records.map(record => [record.key, record.fire_at]));
    const wanted = renewals.flatMap(renewal => {
      const id = prefix + renewal.planId + ':' + renewal.chargeDate;
      const priorFire = recorded.get(id);
      if (priorFire !== undefined && priorFire <= now) return [];
      const charge = new Date(renewal.chargeDate + 'T00:00:00');
      if (charge.getTime() <= now) return [];
      const regular = new Date(charge);
      regular.setDate(regular.getDate() - leadDays);
      regular.setHours(9, 0, 0, 0);
      const late = new Date(charge);
      late.setDate(late.getDate() - 1);
      late.setHours(18, 0, 0, 0);
      const date = regular.getTime() > now ? regular : late;
      return date.getTime() > now ? [{ renewal, id, date }] : [];
    }).sort((a, b) => a.date.getTime() - b.date.getTime()).slice(0, 48);

    const wantedIds = new Set(wanted.map(item => item.id));
    for (const id of existing.keys()) {
      if (!wantedIds.has(id)) {
        await Notifications.cancelScheduledNotificationAsync(id);
        await db.runAsync('DELETE FROM reminder_schedule WHERE key = ? AND fire_at > ?', id, now);
      }
    }
    for (const { renewal, id, date } of wanted) {
      const request = existing.get(id);
      const fireAt = date.getTime();
      if (request?.content.data?.fireAt === fireAt && request.content.title === renewal.title && request.content.body === renewal.body && (request.content.categoryIdentifier ?? undefined) === (canAddAction ? categoryId : undefined)) {
        if (recorded.get(id) !== fireAt) await db.runAsync('INSERT OR REPLACE INTO reminder_schedule (key, fire_at) VALUES (?, ?)', id, fireAt);
        continue;
      }
      if (request) await Notifications.cancelScheduledNotificationAsync(id);
      await Notifications.scheduleNotificationAsync({
        identifier: id,
        content: { title: renewal.title, body: renewal.body, ...(canAddAction ? { categoryIdentifier: categoryId } : {}), data: { planId: renewal.planId, fireAt } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date, ...channelOptions },
      });
      await db.runAsync('INSERT OR REPLACE INTO reminder_schedule (key, fire_at) VALUES (?, ?)', id, fireAt);
    }
    await db.runAsync('DELETE FROM reminder_schedule WHERE fire_at < ?', now - 10 * 86_400_000);
  });
  syncQueue = job.catch(() => {});
  return job;
}
