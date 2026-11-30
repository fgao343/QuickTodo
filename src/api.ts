import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import type {
  AddTodoInput,
  AppSettings,
  MedicationPlan,
  MedReminderPayload,
  PendingCheckinInput,
  PlatformInfo,
  SaveMedicationInput,
  SyncCommandResponse,
  TodoItem,
  TrashItem,
  UpdateTodoInput,
  WebDavConfig,
} from "./types";
import { toDateKey } from "./utils";

export interface AndroidPermissionStatus {
  notificationsEnabled: boolean;
  ignoringBattery: boolean;
  exactAlarmAllowed: boolean;
  fullScreenIntentAllowed?: boolean;
}

interface QuickTodoAndroidBridge {
  openNotificationSettings(): void;
  openReminderChannelSettings(): void;
  openFullScreenIntentSettings(): void;
  openBatterySettings(): void;
  openExactAlarmSettings(): void;
  openAppDetailsSettings(): void;
  syncRemindersJson(itemsJson: string): number;
  consumePendingCheckinsJson(): string;
  scheduleTestReminder(delaySeconds: number): string;
  setReminderSound?(soundId: string): void;
  previewReminderSound?(soundId: string): void;
  getPermissionStatusJson(): string;
}

function getAndroidBridge(): QuickTodoAndroidBridge | null {
  const w = window as unknown as { QuickTodoAndroid?: QuickTodoAndroidBridge };
  return w.QuickTodoAndroid ?? null;
}

export const androidSettings = {
  available: () => getAndroidBridge() !== null,
  getStatus(): AndroidPermissionStatus | null {
    const b = getAndroidBridge();
    if (!b) return null;
    try {
      return JSON.parse(b.getPermissionStatusJson()) as AndroidPermissionStatus;
    } catch {
      return null;
    }
  },
  syncReminders(todos: TodoItem[], medications: MedicationPlan[]): void {
    const b = getAndroidBridge();
    if (!b) return;
    try {
      const todayKey = toDateKey(new Date());
      const payload: Array<Record<string, unknown>> = [];

      // 1. Regular timed todos
      for (const t of todos) {
        if (t.isCompleted || t.isDeleted || !t.reminderAt) continue;
        payload.push({
          id: t.id,
          title: t.title,
          note: t.note,
          dosage: "",
          repeatRule: t.repeatRule || "",
          triggerAtMs: Date.parse(t.reminderAt),
          dailyTimes: [],
          checkedTodaySlots: [],
        });
      }

      // 2. Enabled medications grouped by (repeatRule, slot) into merged alarms
      const groups = new Map<
        string,
        { slot: string; repeatRule: string; meds: MedicationPlan[] }
      >();
      for (const med of medications) {
        if (!med.enabled || !med.dailyTimes || med.dailyTimes.length === 0) {
          continue;
        }
        const rule = med.repeatRule || "daily";
        for (const slot of med.dailyTimes) {
          const key = `${rule}|${slot}`;
          const existing = groups.get(key);
          if (existing) {
            existing.meds.push(med);
          } else {
            groups.set(key, { slot, repeatRule: rule, meds: [med] });
          }
        }
      }

      for (const [key, g] of groups.entries()) {
        const allCheckedToday = g.meds.every((m) =>
          Boolean(m.checkins?.[todayKey]?.[g.slot])
        );
        const title =
          g.meds.length > 1
            ? `💊 ${g.slot} 该吃药啦（共 ${g.meds.length} 种）`
            : `💊 ${g.slot} 该吃药啦`;
        const body = g.meds
          .map((m) => {
            let line = `• ${m.name}`;
            if (m.dosage) line += ` · ${m.dosage}`;
            if (m.note) line += `（${m.note}）`;
            return line;
          })
          .join("\n");
        const anchorMs = g.meds[0]?.createdAt ? Date.parse(g.meds[0].createdAt) : 0;

        payload.push({
          id: `med_batch|${key}`,
          todoIdCsv: g.meds.map((m) => m.id).join(","),
          title,
          body,
          note: "",
          dosage: "",
          repeatRule: g.repeatRule,
          triggerAtMs: Number.isNaN(anchorMs) ? 0 : anchorMs,
          dailyTimes: [g.slot],
          checkedTodaySlots: allCheckedToday ? [g.slot] : [],
        });
      }

      b.syncRemindersJson(JSON.stringify(payload));
    } catch {
      // ignore
    }
  },
  consumePendingCheckins(): PendingCheckinInput[] {
    const b = getAndroidBridge();
    if (!b) return [];
    try {
      const raw = b.consumePendingCheckinsJson();
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? (arr as PendingCheckinInput[]) : [];
    } catch {
      return [];
    }
  },
  scheduleTestReminder(delaySeconds = 10): string | null {
    const b = getAndroidBridge();
    if (!b) return null;
    try {
      return b.scheduleTestReminder(delaySeconds);
    } catch (e) {
      return `测试调度失败: ${String(e)}`;
    }
  },
  openNotifications: () => getAndroidBridge()?.openNotificationSettings(),
  openReminderChannel: () => getAndroidBridge()?.openReminderChannelSettings(),
  openFullScreenIntent: () => getAndroidBridge()?.openFullScreenIntentSettings(),
  openBattery: () => getAndroidBridge()?.openBatterySettings(),
  openExactAlarm: () => getAndroidBridge()?.openExactAlarmSettings(),
  openAppDetails: () => getAndroidBridge()?.openAppDetailsSettings(),
  setReminderSound: (soundId: string) =>
    getAndroidBridge()?.setReminderSound?.(soundId),
  previewReminderSound: (soundId: string) =>
    getAndroidBridge()?.previewReminderSound?.(soundId),
};

export const api = {
  getPlatformInfo: () => invoke<PlatformInfo>("get_platform_info"),
  getTodos: () => invoke<TodoItem[]>("get_todos"),
  getMedications: () => invoke<MedicationPlan[]>("get_medications"),
  addTodo: (input: AddTodoInput) => invoke<TodoItem[]>("add_todo", { input }),
  updateTodo: (input: UpdateTodoInput) =>
    invoke<TodoItem[]>("update_todo", { input }),
  toggleTodo: (id: string) => invoke<TodoItem[]>("toggle_todo", { id }),
  saveMedication: (input: SaveMedicationInput) =>
    invoke<MedicationPlan[]>("save_medication", { input }),
  saveMedicationsBatch: (inputs: SaveMedicationInput[]) =>
    invoke<MedicationPlan[]>("save_medications_batch", { inputs }),
  deleteMedication: (id: string) =>
    invoke<MedicationPlan[]>("delete_medication", { id }),
  toggleMedicationCheckin: (id: string, dateKey: string, slot: string) =>
    invoke<MedicationPlan[]>("toggle_medication_checkin", {
      id,
      dateKey,
      slot,
    }),
  batchToggleMedicationSlot: (
    ids: string[],
    dateKey: string,
    slot: string,
    checked: boolean
  ) =>
    invoke<MedicationPlan[]>("batch_toggle_medication_slot", {
      ids,
      dateKey,
      slot,
      checked,
    }),
  applyPendingCheckins: (entries: PendingCheckinInput[]) =>
    invoke<MedicationPlan[]>("apply_pending_checkins", { entries }),
  togglePin: (id: string) => invoke<TodoItem[]>("toggle_pin", { id }),
  deleteTodo: (id: string) => invoke<TodoItem[]>("delete_todo", { id }),
  clearCompleted: () => invoke<TodoItem[]>("clear_completed"),
  getTrash: () => invoke<TrashItem[]>("get_trash"),
  restoreTrashItem: (id: string) =>
    invoke<TodoItem[]>("restore_trash_item", { id }),
  deleteTrashItem: (id: string) =>
    invoke<TrashItem[]>("delete_trash_item", { id }),
  clearTrash: () => invoke<TrashItem[]>("clear_trash"),
  reorderTodos: (orderedIds: string[]) =>
    invoke<TodoItem[]>("reorder_todos", { orderedIds }),
  renameTag: (oldName: string, newName: string) =>
    invoke<TodoItem[]>("rename_tag", { oldName, newName }),
  deleteTag: (tagName: string) =>
    invoke<TodoItem[]>("delete_tag", { tagName }),
  snoozeReminder: (id: string, minutes: number) =>
    invoke<TodoItem[]>("snooze_reminder", { id, minutes }),
  getMarkdownPreview: () => invoke<string>("get_markdown_preview"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<AppSettings>("save_settings", { settings }),
  setAlwaysOnTop: (enabled: boolean) =>
    invoke<boolean>("set_always_on_top", { enabled }),
  hideMainWindow: () => invoke<void>("hide_main_window"),
  notifyFrontendReady: () => invoke<void>("notify_frontend_ready"),
  playSystemBeep: () => invoke<void>("play_system_beep"),
  openDataDir: () => invoke<void>("open_data_dir"),
  testWebDav: (config: WebDavConfig) =>
    invoke<string>("test_webdav", { config }),
  syncNow: () => invoke<SyncCommandResponse>("sync_now"),

  async ensureNotificationPermission(): Promise<boolean> {
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        const res = await requestPermission();
        granted = res === "granted";
      }
      return granted;
    } catch {
      return false;
    }
  },

  onFocusInput(cb: () => void): Promise<UnlistenFn> {
    return listen("quicktodo://focus-input", () => cb());
  },

  onTriggerSync(cb: () => void): Promise<UnlistenFn> {
    return listen("quicktodo://trigger-sync", () => cb());
  },

  onReminder(cb: (item: TodoItem) => void): Promise<UnlistenFn> {
    return listen<TodoItem>("quicktodo://reminder", (ev) => cb(ev.payload));
  },

  onMedReminder(cb: (payload: MedReminderPayload) => void): Promise<UnlistenFn> {
    return listen<MedReminderPayload>("quicktodo://med-reminder", (ev) =>
      cb(ev.payload)
    );
  },
};
