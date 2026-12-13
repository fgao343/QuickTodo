import "./styles.css";
import { androidSettings, api } from "./api";
import { icons } from "./icons";
import type {
  AppSettings,
  MedicationPlan,
  MedReminderPayload,
  MedRepeatRule,
  PlatformInfo,
  RepeatRule,
  TodoItem,
  TrashItem,
  UpdateCheckResult,
} from "./types";
import {
  dateKeyDiffDays,
  escapeHtml,
  formatClockTime,
  formatHHMM,
  formatMedSchedulePreview,
  formatNotePreview,
  formatReminderLabel,
  formatShortDateTime,
  fromLocalDatetimeInput,
  makeEveryNDaysRule,
  parseEveryNDays,
  presetReminderIso,
  renderInlineMarkdown,
  renderMarkdownHtml,
  repeatRuleText,
  shiftDateKey,
  toDateKey,
  toLocalDatetimeInput,
  todoOccursOnDate,
} from "./utils";

interface MedDraftRow {
  tempKey: string;
  id: string | null;
  name: string;
  clonedFrom?: string;
  doseQty: string;
  doseUnit: string;
  note: string;
  dailyTimes: string[];
  repeatRule: MedRepeatRule;
  intervalDays: number;
  startDate: string;
  enabled: boolean;
}

interface MedManagerState {
  rows: MedDraftRow[];
  expandedKey: string | null;
}

interface TodoEditDraft {
  title: string;
  note: string;
  tags: string[];
  newTagInput: string;
  remLocal: string;
  repeatRule: string;
  repeatDays: number;
  isPinned: boolean;
}

type TodoSortMode = "created_desc" | "created_asc";

const SORT_MODE_STORAGE_KEY = "quicktodo_sort_mode";

function normalizeSortMode(raw: string | null | undefined): TodoSortMode {
  return raw === "created_asc" ? "created_asc" : "created_desc";
}

function loadSavedSortMode(): TodoSortMode {
  try {
    return normalizeSortMode(window.localStorage.getItem(SORT_MODE_STORAGE_KEY));
  } catch {
    return "created_desc";
  }
}

function saveSortMode(mode: TodoSortMode) {
  try {
    window.localStorage.setItem(SORT_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

interface UIState {
  platform: PlatformInfo;
  settings: AppSettings;
  todos: TodoItem[];
  medications: MedicationPlan[];
  medCardCollapsed: boolean;
  medCardTab: "today" | "manage";
  medManager: MedManagerState | null;
  viewMode: "list" | "calendar";
  calYear: number;
  calMonth: number; // 0..11
  calSelectedDate: string; // YYYY-MM-DD
  calShowMedDots: boolean;
  calExpandedMedSlot: string | null; // `${dateKey}|${slot}`
  selectedTag: string; // "__all__" | "__reminder__" | tagName
  searchQuery: string;
  sortMode: TodoSortMode;
  showCompleted: boolean;
  quickPinned: boolean;
  quickReminderAt: string | null;
  quickRepeatRule: RepeatRule;
  quickRepeatDays: number;
  showQuickReminderPopover: boolean;
  editingId: string | null;
  detailMode: "view" | "edit";
  detailMetaPanel: "none" | "tags" | "reminder";
  detailTagPickerOpen: boolean;
  detailEditingTag: string | null;
  editDraft: TodoEditDraft | null;
  renamingTag: string | null;
  confirmDeleteTag: boolean;
  showSettings: boolean;
  settingsTab: "general" | "reminder" | "sync";
  settingsDraft: AppSettings | null;
  showMarkdown: boolean;
  showTrash: boolean;
  trash: TrashItem[];
  markdownContent: string;
  syncing: boolean;
  syncStatusText: string;
  toastText: string;
  toastUndoId: string | null;
  activeReminder: TodoItem | null;
  activeMedReminder: MedReminderPayload | null;
  webdavTestMsg: string;
  showWebDavImportBox: boolean;
  checkingUpdate: boolean;
  updateInfo: UpdateCheckResult | null;
  showUpdateModal: boolean;
  dismissedUpdateVersion: string | null;
  updateStatusText: string;
}

const initToday = new Date();

const state: UIState = {
  platform: { isDesktop: true, platform: "windows", dataDir: "" },
  settings: {
    theme: "light",
    alwaysOnTop: false,
    globalShortcut: "Alt+Q",
    autoStart: false,
    colorblindMode: false,
    autoCheckUpdate: true,
    webdav: {
      enabled: false,
      serverUrl: "",
      remoteDir: "QuickTodo",
      username: "",
      password: "",
      autoSync: true,
      syncIntervalSecs: 900,
    },
  },
  todos: [],
  medications: [],
  medCardCollapsed: false,
  medCardTab: "today",
  medManager: null,
  viewMode: "list",
  calYear: initToday.getFullYear(),
  calMonth: initToday.getMonth(),
  calSelectedDate: toDateKey(initToday),
  calShowMedDots: false,
  calExpandedMedSlot: null,
  selectedTag: "__all__",
  searchQuery: "",
  sortMode: loadSavedSortMode(),
  showCompleted: false,
  quickPinned: false,
  quickReminderAt: null,
  quickRepeatRule: null,
  quickRepeatDays: 2,
  showQuickReminderPopover: false,
  editingId: null,
  detailMode: "view",
  detailMetaPanel: "none",
  detailTagPickerOpen: false,
  detailEditingTag: null,
  editDraft: null,
  renamingTag: null,
  confirmDeleteTag: false,
  showSettings: false,
  settingsTab: "general",
  settingsDraft: null,
  showMarkdown: false,
  showTrash: false,
  trash: [],
  markdownContent: "",
  syncing: false,
  syncStatusText: "本地模式",
  toastText: "",
  toastUndoId: null,
  activeReminder: null,
  activeMedReminder: null,
  webdavTestMsg: "",
  showWebDavImportBox: false,
  checkingUpdate: false,
  updateInfo: null,
  showUpdateModal: false,
  dismissedUpdateVersion: null,
  updateStatusText: "",
};

let toastTimer: number | null = null;
let autoSyncDebounce: number | null = null;
let pendingResync = false;
let periodicSyncTimer: number | null = null;
let lastSyncCompletedAtMs = 0;
let draggedId: string | null = null;
let lastChipClickTag = "";
let lastChipClickAt = 0;
let detailAnimateIn = false;
let copiedTodoId: string | null = null;
let copiedTodoTimer: number | null = null;
let sharedAudioCtx: AudioContext | null = null;

function ensureAudioContext(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

// Unlock Web Audio on first user interaction so future reminder chimes always play cleanly
const unlockAudioOnce = () => {
  ensureAudioContext();
  window.removeEventListener("pointerdown", unlockAudioOnce);
  window.removeEventListener("keydown", unlockAudioOnce);
};
window.addEventListener("pointerdown", unlockAudioOnce, { passive: true });
window.addEventListener("keydown", unlockAudioOnce, { passive: true });

function playReminderSound(soundId?: string, allowNativeSystem = true) {
  const id = soundId || state.settings.reminderSound || "chime";
  if (id === "mute") return;
  // On Android, always preview via the EXACT same native MediaPlayer alarm engine!
  if (!state.platform.isDesktop && androidSettings.available()) {
    if (allowNativeSystem) {
      androidSettings.previewReminderSound(id);
    }
    return;
  }
  if (id === "system") {
    if (!allowNativeSystem) return;
    void api.playSystemBeep();
    return;
  }

  const ctx = ensureAudioContext();
  if (!ctx) return;
  try {
    const base = ctx.currentTime + 0.04;
    type NoteSpec = {
      freq: number;
      at: number;
      dur: number;
      type?: OscillatorType;
      vol?: number;
    };
    let notes: NoteSpec[] = [];

    if (id === "bell") {
      // Bright crystal ding-dong (A5 -> E6, twice)
      notes = [
        { freq: 880, at: 0.0, dur: 0.34, type: "triangle", vol: 0.26 },
        { freq: 1318.5, at: 0.22, dur: 0.55, type: "sine", vol: 0.24 },
        { freq: 880, at: 0.95, dur: 0.34, type: "triangle", vol: 0.26 },
        { freq: 1318.5, at: 1.17, dur: 0.6, type: "sine", vol: 0.24 },
      ];
    } else if (id === "digital") {
      // Classic crisp alarm beeps (di-di-di, pause, di-di-di)
      notes = [
        { freq: 1046.5, at: 0.0, dur: 0.11, type: "square", vol: 0.14 },
        { freq: 1046.5, at: 0.17, dur: 0.11, type: "square", vol: 0.14 },
        { freq: 1046.5, at: 0.34, dur: 0.11, type: "square", vol: 0.14 },
        { freq: 1046.5, at: 0.72, dur: 0.11, type: "square", vol: 0.14 },
        { freq: 1046.5, at: 0.89, dur: 0.11, type: "square", vol: 0.14 },
        { freq: 1046.5, at: 1.06, dur: 0.11, type: "square", vol: 0.14 },
      ];
    } else if (id === "soft") {
      // Gentle warm low-pitch dual tone
      notes = [
        { freq: 440, at: 0.0, dur: 0.42, type: "sine", vol: 0.18 },
        { freq: 554.37, at: 0.3, dur: 0.58, type: "sine", vol: 0.18 },
      ];
    } else {
      // Default "chime": warm 3-note wind chime (E5 -> G#5 -> B5, twice)
      notes = [
        { freq: 659.25, at: 0.0, dur: 0.24, type: "sine", vol: 0.22 },
        { freq: 830.61, at: 0.16, dur: 0.24, type: "sine", vol: 0.22 },
        { freq: 987.77, at: 0.32, dur: 0.42, type: "sine", vol: 0.22 },
        { freq: 659.25, at: 0.95, dur: 0.24, type: "sine", vol: 0.22 },
        { freq: 830.61, at: 1.11, dur: 0.24, type: "sine", vol: 0.22 },
        { freq: 987.77, at: 1.27, dur: 0.5, type: "sine", vol: 0.22 },
      ];
    }

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type ?? "sine";
      osc.frequency.setValueAtTime(n.freq, base + n.at);
      gain.gain.setValueAtTime(0.0001, base + n.at);
      gain.gain.exponentialRampToValueAtTime(n.vol ?? 0.22, base + n.at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + n.at + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + n.at);
      osc.stop(base + n.at + n.dur + 0.03);
    }
  } catch {
    // ignore audio failures
  }
}

function showToast(msg: string, opts?: { undoId?: string; durationMs?: number }) {
  state.toastText = msg;
  state.toastUndoId = opts?.undoId ?? null;
  renderToastOnly();
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  const ms = opts?.durationMs ?? (opts?.undoId ? 5000 : 2600);
  toastTimer = window.setTimeout(() => {
    state.toastText = "";
    state.toastUndoId = null;
    renderToastOnly();
  }, ms);
}

function renderToastOnly() {
  const existing = document.getElementById("qt-toast");
  if (!state.toastText) {
    existing?.remove();
    return;
  }
  const el = existing ?? document.createElement("div");
  el.id = "qt-toast";
  el.className = "toast";
  el.innerHTML = `
    <span>${escapeHtml(state.toastText)}</span>
    ${
      state.toastUndoId
        ? `<button class="toast-action" id="qt-toast-undo">撤销</button>`
        : ""
    }
  `;
  if (!existing) {
    document.body.appendChild(el);
  }
  if (state.toastUndoId) {
    const undoId = state.toastUndoId;
    document.getElementById("qt-toast-undo")?.addEventListener("click", () => {
      void handleRestoreFromTrash(undoId);
    });
  }
}

function applyTheme(theme: string) {
  document.documentElement.setAttribute(
    "data-theme",
    theme === "dark" ? "dark" : "light"
  );
}

function applyColorblindMode(enabled: boolean) {
  if (enabled) {
    document.documentElement.setAttribute("data-colorblind", "true");
  } else {
    document.documentElement.removeAttribute("data-colorblind");
  }
}

function scheduleAutoSync() {
  if (!state.settings.webdav.enabled || !state.settings.webdav.autoSync) return;
  if (autoSyncDebounce !== null) window.clearTimeout(autoSyncDebounce);
  autoSyncDebounce = window.setTimeout(() => {
    autoSyncDebounce = null;
    void triggerSync(true);
  }, 2800);
}

function flushAutoSyncNow() {
  if (!state.settings.webdav.enabled || !state.settings.webdav.autoSync) return;
  if (autoSyncDebounce !== null) {
    window.clearTimeout(autoSyncDebounce);
    autoSyncDebounce = null;
  }
  void triggerSync(true);
}

function setupPeriodicSync() {
  if (periodicSyncTimer !== null) {
    window.clearInterval(periodicSyncTimer);
    periodicSyncTimer = null;
  }
  if (!state.settings.webdav.enabled || !state.settings.webdav.autoSync) return;
  const rawSecs = state.settings.webdav.syncIntervalSecs;
  if (rawSecs === 0) return;
  const secs = Math.max(60, rawSecs || 900);
  const intervalMs = Math.min(secs * 1000, 2_000_000_000);
  periodicSyncTimer = window.setInterval(() => {
    if (document.hidden) return;
    void triggerSync(true);
  }, intervalMs);
}

function syncAndroidAlarms() {
  if (!state.platform.isDesktop) {
    androidSettings.syncReminders(state.todos, state.medications);
  }
}

function reconcileActiveReminderBanners() {
  if (state.activeMedReminder) {
    const { dateKey, slot, meds } = state.activeMedReminder;
    const todayKey = toDateKey(new Date());
    if (dateKey < todayKey) {
      state.activeMedReminder = null;
    } else {
      const remaining: MedicationPlan[] = [];
      for (const oldMed of meds) {
        const fresh = state.medications.find((m) => m.id === oldMed.id);
        if (
          fresh &&
          fresh.enabled &&
          fresh.dailyTimes.includes(slot) &&
          !fresh.checkins?.[dateKey]?.[slot]
        ) {
          remaining.push(fresh);
        }
      }
      state.activeMedReminder =
        remaining.length > 0 ? { dateKey, slot, meds: remaining } : null;
    }
  }

  if (state.activeReminder) {
    const fresh = state.todos.find((t) => t.id === state.activeReminder?.id);
    if (!fresh || fresh.isCompleted || fresh.isDeleted) {
      state.activeReminder = null;
    } else if (fresh.reminderAt) {
      const targetMs = Date.parse(fresh.reminderAt);
      if (!Number.isNaN(targetMs) && targetMs > Date.now() + 5000) {
        state.activeReminder = null;
      }
    }
  }
}

function setTodosAndSyncAlarms(next: TodoItem[]) {
  state.todos = next;
  reconcileActiveReminderBanners();
  syncAndroidAlarms();
}

function setMedsAndSyncAlarms(next: MedicationPlan[], checkAutoCollapse = false) {
  const prevGroups = buildMedTimeGroups(toDateKey(new Date()));
  const wasAllDone =
    prevGroups.length > 0 && prevGroups.every((g) => g.allDone);

  state.medications = next;
  reconcileActiveReminderBanners();
  syncAndroidAlarms();

  if (checkAutoCollapse) {
    const nowGroups = buildMedTimeGroups(toDateKey(new Date()));
    const isAllDone =
      nowGroups.length > 0 && nowGroups.every((g) => g.allDone);
    if (!wasAllDone && isAllDone) {
      state.medCardCollapsed = true;
    }
  }
}

function openSettingsModal(tab: "general" | "reminder" | "sync" = "general") {
  state.webdavTestMsg = "";
  state.settingsTab = tab;
  state.settingsDraft = {
    ...state.settings,
    webdav: { ...state.settings.webdav },
  };
  state.showSettings = true;
  render();
}

let medTempSeq = 1;
function nextMedTempKey(): string {
  medTempSeq += 1;
  return `med_row_${medTempSeq}`;
}

function parseDosage(raw?: string): { qty: string; unit: string } {
  const s = (raw || "").trim().replace(/^每次\s*/, "");
  if (!s) return { qty: "", unit: "" };
  const m = s.match(/^([0-9]+(?:\.[0-9]+)?|半)\s*(.*)$/);
  if (m) {
    return { qty: m[1], unit: m[2].trim() };
  }
  return { qty: "", unit: s };
}

function formatDosage(qty: string, unit: string): string {
  const q = qty.trim();
  const u = unit.trim();
  if (q && u) return `${q} ${u}`;
  return q || u;
}

function medRuleNeedsAnchor(rule: string): boolean {
  return (
    parseEveryNDays(rule) !== null || rule === "weekly" || rule === "monthly"
  );
}

function clampIntervalDays(raw: string | number, fallback = 2): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 2) return fallback;
  return Math.min(365, n);
}

function makeBlankMedRow(): MedDraftRow {
  return {
    tempKey: nextMedTempKey(),
    id: null,
    name: "",
    doseQty: "1",
    doseUnit: "",
    note: "",
    dailyTimes: ["08:30"],
    repeatRule: "daily",
    intervalDays: 2,
    startDate: toDateKey(new Date()),
    enabled: true,
  };
}

function medPlanToDraftRow(m: MedicationPlan): MedDraftRow {
  const { qty, unit } = parseDosage(m.dosage);
  const everyN = parseEveryNDays(m.repeatRule);
  const createdDate = m.createdAt ? new Date(m.createdAt) : null;
  const fallbackDate =
    createdDate && !Number.isNaN(createdDate.getTime())
      ? toDateKey(createdDate)
      : toDateKey(new Date());
  const rule = (m.repeatRule || "daily") as MedRepeatRule;
  const defaultStart = medRuleNeedsAnchor(rule)
    ? fallbackDate
    : toDateKey(new Date());
  return {
    tempKey: nextMedTempKey(),
    id: m.id,
    name: m.name,
    doseQty: qty,
    doseUnit: unit,
    note: m.note || "",
    dailyTimes: m.dailyTimes.length > 0 ? [...m.dailyTimes] : ["08:30"],
    repeatRule: rule,
    intervalDays: everyN ?? 2,
    startDate: m.startDate?.trim() || defaultStart,
    enabled: m.enabled,
  };
}

function focusExpandedMedName() {
  window.requestAnimationFrame(() => {
    const el = document.getElementById(
      "med-mgr-name"
    ) as HTMLInputElement | null;
    if (el) {
      el.scrollIntoView({ block: "nearest" });
      el.focus();
    }
  });
}

function openMedManager(opts?: {
  expandId?: string | null;
  appendNew?: boolean;
}) {
  const rows = state.medications.map(medPlanToDraftRow);
  let expandedKey: string | null = null;

  if (opts?.expandId) {
    const found = rows.find((r) => r.id === opts.expandId);
    expandedKey = found ? found.tempKey : null;
  } else if (opts?.appendNew || rows.length === 0) {
    const blank = makeBlankMedRow();
    rows.push(blank);
    expandedKey = blank.tempKey;
  } else if (rows.length === 1) {
    expandedKey = rows[0].tempKey;
  }

  state.medManager = { rows, expandedKey };
  state.showQuickReminderPopover = false;
  render();
  if (expandedKey) {
    focusExpandedMedName();
  }
}

function captureExpandedMedRowFromDom() {
  const mgr = state.medManager;
  if (!mgr || !mgr.expandedKey) return;
  const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
  if (!row) return;

  const nameEl = document.getElementById("med-mgr-name") as HTMLInputElement | null;
  const qtyEl = document.getElementById("med-mgr-qty") as HTMLInputElement | null;
  const unitEl = document.getElementById("med-mgr-unit") as HTMLInputElement | null;
  const noteEl = document.getElementById("med-mgr-note") as HTMLInputElement | null;
  const repEl = document.getElementById("med-mgr-repeat") as HTMLSelectElement | null;
  const intervalEl = document.getElementById(
    "med-mgr-interval"
  ) as HTMLInputElement | null;
  const startEl = document.getElementById(
    "med-mgr-start-date"
  ) as HTMLInputElement | null;
  const enEl = document.getElementById("med-mgr-enabled") as HTMLInputElement | null;
  if (nameEl) row.name = nameEl.value;
  if (qtyEl) row.doseQty = qtyEl.value;
  if (unitEl) row.doseUnit = unitEl.value;
  if (noteEl) row.note = noteEl.value;
  if (intervalEl && intervalEl.value.trim()) {
    row.intervalDays = clampIntervalDays(intervalEl.value, row.intervalDays || 2);
  }
  if (startEl && startEl.value.trim()) {
    row.startDate = startEl.value.trim();
  }
  if (repEl) {
    if (repEl.value === "every") {
      row.repeatRule = makeEveryNDaysRule(row.intervalDays || 2);
    } else {
      row.repeatRule = (repEl.value || "daily") as MedRepeatRule;
    }
  }
  if (enEl) row.enabled = enEl.checked;
}

const UPDATE_CHECK_STORAGE_KEY = "quicktodo.lastUpdateCheckAt";
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function openUpdateDownload(url: string, label = "下载链接") {
  try {
    await api.openExternalUrl(url);
  } catch (err) {
    showToast(`无法打开${label}：${String(err)}`);
  }
}

async function runCheckForUpdates(opts: {
  silent: boolean;
  autoOpenDownloadOnFound?: boolean;
}) {
  if (state.checkingUpdate) return;
  state.checkingUpdate = true;
  if (!opts.silent) {
    state.updateStatusText = "正在检查 GitHub Release…";
    render();
  }

  try {
    const res = await api.checkForUpdates();
    try {
      window.localStorage.setItem(UPDATE_CHECK_STORAGE_KEY, String(Date.now()));
    } catch {
      // ignore
    }
    state.updateInfo = res;
    if (res.hasUpdate) {
      state.updateStatusText = `发现新版本 v${res.latestVersion}`;
      if (!opts.silent) {
        state.dismissedUpdateVersion = null;
        state.showUpdateModal = true;
        render();
        if (opts.autoOpenDownloadOnFound && res.downloadUrl) {
          showToast(`发现新版本 v${res.latestVersion}，正在跳转下载…`);
          void openUpdateDownload(res.downloadUrl);
        } else {
          showToast(`发现新版本 v${res.latestVersion}`);
        }
      }
    } else {
      state.updateStatusText = `当前已是最新 (v${res.currentVersion})`;
      if (!opts.silent) {
        showToast(`当前已是最新版本 (v${res.currentVersion})`);
      }
    }
  } catch (err) {
    const msg = String(err);
    if (!opts.silent) {
      state.updateStatusText = msg;
      showToast(msg);
    }
  } finally {
    state.checkingUpdate = false;
    render();
  }
}

function captureCurrentSettingsTabIntoDraft() {
  if (!state.settingsDraft) return;
  const d = state.settingsDraft;
  if (state.settingsTab === "general") {
    const sc = document.getElementById("set-shortcut") as HTMLInputElement | null;
    const top = document.getElementById("set-topmost") as HTMLInputElement | null;
    const auto = document.getElementById("set-autostart") as HTMLInputElement | null;
    const snd = document.getElementById("set-rem-sound") as HTMLSelectElement | null;
    const cb = document.getElementById("set-colorblind") as HTMLInputElement | null;
    const upd = document.getElementById("set-auto-update") as HTMLInputElement | null;
    if (sc && sc.value.trim()) d.globalShortcut = sc.value.trim();
    if (top) d.alwaysOnTop = top.checked;
    if (auto) d.autoStart = auto.checked;
    if (snd) d.reminderSound = snd.value || "chime";
    if (cb) d.colorblindMode = cb.checked;
    if (upd) d.autoCheckUpdate = upd.checked;
  } else if (state.settingsTab === "sync") {
    const en = document.getElementById("wd-enabled") as HTMLInputElement | null;
    const url = document.getElementById("wd-url") as HTMLInputElement | null;
    const dir = document.getElementById("wd-dir") as HTMLInputElement | null;
    const user = document.getElementById("wd-user") as HTMLInputElement | null;
    const pass = document.getElementById("wd-pass") as HTMLInputElement | null;
    const auto = document.getElementById("wd-autosync") as HTMLInputElement | null;
    const intervalMins = document.getElementById("wd-interval-mins") as HTMLInputElement | null;
    if (en) d.webdav.enabled = en.checked;
    if (url) d.webdav.serverUrl = url.value.trim();
    if (dir) d.webdav.remoteDir = dir.value.trim() || "QuickTodo";
    if (user) d.webdav.username = user.value.trim();
    if (pass) d.webdav.password = pass.value;
    if (auto) d.webdav.autoSync = auto.checked;
    if (intervalMins) {
      const rawStr = intervalMins.value.trim();
      const mins = rawStr === "" ? 0 : Math.floor(Number(rawStr));
      if (Number.isFinite(mins) && mins <= 0) {
        d.webdav.syncIntervalSecs = 0;
      } else if (Number.isFinite(mins)) {
        d.webdav.syncIntervalSecs = Math.min(mins, 10080) * 60;
      } else {
        d.webdav.syncIntervalSecs = 900;
      }
    }
  }
}

async function triggerSync(silent: boolean) {
  if (!state.settings.webdav.enabled) {
    if (!silent) {
      openSettingsModal("sync");
      showToast("请先在同步设置中启用并配置 WebDAV");
    }
    return;
  }
  if (state.syncing) {
    pendingResync = true;
    return;
  }

  state.syncing = true;
  state.syncStatusText = "正在同步 WebDAV…";
  render();

  try {
    const resp = await api.syncNow();
    state.todos = resp.items;
    setMedsAndSyncAlarms(resp.medications, true);
    lastSyncCompletedAtMs = Date.now();
    state.syncStatusText = `已同步 ${formatClockTime(resp.result.syncedAt)}`;
    if (!silent || resp.result.markdownImported) {
      showToast(resp.result.message);
    }
  } catch (err) {
    const msg = String(err);
    state.syncStatusText = "同步失败";
    if (!silent) showToast(msg);
  } finally {
    state.syncing = false;
    render();
    if (pendingResync) {
      pendingResync = false;
      void triggerSync(true);
    }
  }
}

function collectAllTags(): string[] {
  const set = new Set<string>();
  for (const t of state.todos) {
    if (t.isCompleted) continue;
    for (const tag of t.tags) set.add(tag);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function getFilteredTodos() {
  const q = state.searchQuery.trim().toLowerCase();
  const matches = (t: TodoItem) => {
    if (state.selectedTag === "__reminder__") {
      if (!t.reminderAt) return false;
    } else if (state.selectedTag !== "__all__") {
      if (!t.tags.includes(state.selectedTag)) return false;
    }
    if (q) {
      const hay = `${t.title} ${t.note} ${t.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const sortItems = (list: TodoItem[]): TodoItem[] => {
    const dir = state.sortMode === "created_asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      const ta = Date.parse(a.createdAt) || 0;
      const tb = Date.parse(b.createdAt) || 0;
      if (ta !== tb) return (ta - tb) * dir;
      return a.id.localeCompare(b.id) * dir;
    });
  };

  const allMatching = state.todos.filter(matches);
  const pinned = sortItems(
    allMatching.filter((t) => !t.isCompleted && t.isPinned)
  );
  const pending = sortItems(
    allMatching.filter((t) => !t.isCompleted && !t.isPinned)
  );
  const completed = sortItems(allMatching.filter((t) => t.isCompleted));
  return { pinned, pending, completed };
}

const QUICK_INPUT_MAX_HEIGHT = 120;

function getActiveContextTag(): string | null {
  if (state.selectedTag !== "__all__" && state.selectedTag !== "__reminder__") {
    return state.selectedTag;
  }
  return null;
}

function autoResizeQuickInput(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  const next = Math.min(el.scrollHeight, QUICK_INPUT_MAX_HEIGHT);
  el.style.height = `${Math.max(32, next)}px`;
  el.style.overflowY =
    el.scrollHeight > QUICK_INPUT_MAX_HEIGHT ? "auto" : "hidden";
}

function focusQuickInput() {
  window.requestAnimationFrame(() => {
    const input = document.getElementById(
      "quick-input"
    ) as HTMLTextAreaElement | null;
    if (input) {
      autoResizeQuickInput(input);
      input.focus();
      const len = input.value.length;
      input.setSelectionRange(len, len);
    }
  });
}

async function handleQuickAdd() {
  const input = document.getElementById(
    "quick-input"
  ) as HTMLTextAreaElement | null;
  const raw = input?.value.trim() ?? "";
  if (!raw) return;

  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const title = lines[0].trim();
  if (!title) return;
  const note = lines.slice(1).join("\n").trim();
  const contextTag = getActiveContextTag();

  try {
    setTodosAndSyncAlarms(
      await api.addTodo({
        title,
        note,
        isPinned: state.quickPinned,
        tags: contextTag ? [contextTag] : [],
        reminderAt: state.quickReminderAt,
        repeatRule: state.quickRepeatRule,
      })
    );
    if (input) {
      input.value = "";
      autoResizeQuickInput(input);
    }
    state.quickPinned = false;
    state.quickReminderAt = null;
    state.quickRepeatRule = null;
    state.showQuickReminderPopover = false;
    render();
    focusQuickInput();
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleToggleMedCheckin(
  medId: string,
  dateKey: string,
  slot: string
) {
  const prev = state.medications.find((m) => m.id === medId);
  const wasChecked = Boolean(prev?.checkins?.[dateKey]?.[slot]);
  try {
    const next = await api.toggleMedicationCheckin(medId, dateKey, slot);
    setMedsAndSyncAlarms(next, dateKey === toDateKey(new Date()));
    render();
    showToast(
      wasChecked
        ? `已撤销「${prev?.name ?? "药品"}」${slot} 打卡`
        : `已完成「${prev?.name ?? "药品"}」${slot} 打卡 ✓`
    );
    flushAutoSyncNow();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleBatchMedSlot(
  ids: string[],
  dateKey: string,
  slot: string,
  checked: boolean
) {
  if (ids.length === 0) return;
  try {
    const next = await api.batchToggleMedicationSlot(
      ids,
      dateKey,
      slot,
      checked
    );
    setMedsAndSyncAlarms(next, checked && dateKey === toDateKey(new Date()));
    if (
      checked &&
      state.activeMedReminder &&
      state.activeMedReminder.slot === slot
    ) {
      state.activeMedReminder = null;
    }
    render();
    showToast(
      checked
        ? ids.length > 1
          ? `已完成 ${slot} 全部 ${ids.length} 种药打卡 ✓`
          : `已完成 ${slot} 吃药打卡 ✓`
        : `已撤销 ${slot} 打卡`
    );
    flushAutoSyncNow();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleToggleComplete(id: string) {
  const prev = state.todos.find((t) => t.id === id);
  const wasRepeating = Boolean(prev && !prev.isCompleted && prev.repeatRule);
  try {
    setTodosAndSyncAlarms(await api.toggleTodo(id));
    if (state.activeReminder?.id === id) {
      state.activeReminder = null;
    }
    if (wasRepeating) {
      const updated = state.todos.find((t) => t.id === id);
      const nextLbl = formatReminderLabel(updated?.reminderAt ?? null);
      showToast(
        nextLbl
          ? `已完成打卡，下次提醒：${nextLbl.text}`
          : "已完成本次打卡，已顺延至下一次"
      );
    }
    render();
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

async function handleCopyTodoText(id: string) {
  const item = state.todos.find((t) => t.id === id);
  if (!item) return;
  const text = item.note?.trim()
    ? `${item.title}\n\n${item.note}`
    : item.title;
  const ok = await copyTextToClipboard(text);
  if (!ok) {
    showToast("复制失败，请手动选中复制");
    return;
  }
  copiedTodoId = id;
  if (copiedTodoTimer !== null) {
    window.clearTimeout(copiedTodoTimer);
  }
  render();
  showToast("已复制全部文本");
  copiedTodoTimer = window.setTimeout(() => {
    copiedTodoTimer = null;
    if (copiedTodoId === id) {
      copiedTodoId = null;
      render();
    }
  }, 1200);
}

async function handleTogglePin(id: string) {
  try {
    setTodosAndSyncAlarms(await api.togglePin(id));
    render();
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleRemoveTodoTag(id: string, tag: string) {
  const item = state.todos.find((t) => t.id === id);
  if (!item) return;
  const nextTags = item.tags.filter((t) => t !== tag);
  if (nextTags.length === item.tags.length) return;
  try {
    setTodosAndSyncAlarms(
      await api.updateTodo({
        id: item.id,
        title: item.title,
        note: item.note,
        isPinned: item.isPinned,
        tags: nextTags,
        reminderAt: item.reminderAt,
        repeatRule: item.repeatRule ?? null,
      })
    );
    render();
    showToast(`已从该待办移除 #${tag}`);
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleAddTodoTags(id: string, rawInput: string): Promise<boolean> {
  const item = state.todos.find((t) => t.id === id);
  if (!item) return false;
  const incoming = rawInput
    .split(/[\s,，]+/)
    .map((t) => t.replace(/^#/, "").trim())
    .filter(Boolean);
  if (incoming.length === 0) {
    showToast("请输入标签名");
    return false;
  }
  const nextTags = [...item.tags];
  const added: string[] = [];
  for (const t of incoming) {
    if (!nextTags.some((x) => x.toLowerCase() === t.toLowerCase())) {
      nextTags.push(t);
      added.push(t);
    }
  }
  if (added.length === 0) {
    showToast("该待办已有此标签");
    return false;
  }
  try {
    setTodosAndSyncAlarms(
      await api.updateTodo({
        id: item.id,
        title: item.title,
        note: item.note,
        isPinned: item.isPinned,
        tags: nextTags,
        reminderAt: item.reminderAt,
        repeatRule: item.repeatRule ?? null,
      })
    );
    render();
    showToast(`已添加 ${added.map((t) => `#${t}`).join(" ")}`);
    scheduleAutoSync();
    return true;
  } catch (err) {
    showToast(String(err));
    return false;
  }
}

async function handleRenameTodoTag(
  id: string,
  oldTag: string,
  rawNew: string
): Promise<boolean> {
  const item = state.todos.find((t) => t.id === id);
  if (!item) return false;
  const newTag = rawNew.trim().replace(/^#/, "");
  if (!newTag) {
    showToast("标签名称不能为空");
    return false;
  }
  if (/[\s#]/.test(newTag)) {
    showToast("标签名称不能包含空格或 #");
    return false;
  }
  if (newTag === oldTag) {
    state.detailEditingTag = null;
    render();
    return true;
  }
  const nextTags: string[] = [];
  for (const t of item.tags) {
    const candidate = t === oldTag ? newTag : t;
    if (!nextTags.some((x) => x.toLowerCase() === candidate.toLowerCase())) {
      nextTags.push(candidate);
    }
  }
  try {
    setTodosAndSyncAlarms(
      await api.updateTodo({
        id: item.id,
        title: item.title,
        note: item.note,
        isPinned: item.isPinned,
        tags: nextTags,
        reminderAt: item.reminderAt,
        repeatRule: item.repeatRule ?? null,
      })
    );
    state.detailEditingTag = null;
    render();
    showToast(`已将此待办的 #${oldTag} 改为 #${newTag}`);
    scheduleAutoSync();
    return true;
  } catch (err) {
    showToast(String(err));
    return false;
  }
}

async function refreshTrash() {
  try {
    state.trash = await api.getTrash();
  } catch {
    // ignore
  }
}

async function handleDelete(id: string) {
  const victim = state.todos.find((t) => t.id === id);
  try {
    setTodosAndSyncAlarms(await api.deleteTodo(id));
    if (state.editingId === id) {
      state.editingId = null;
      state.detailMode = "view";
      state.detailMetaPanel = "none";
      state.detailTagPickerOpen = false;
      state.detailEditingTag = null;
      state.editDraft = null;
    }
    if (state.activeReminder?.id === id) state.activeReminder = null;
    await refreshTrash();
    render();
    const shortTitle = victim
      ? victim.title.length > 14
        ? `${victim.title.slice(0, 14)}…`
        : victim.title
      : "待办";
    showToast(`已删除「${shortTitle}」`, { undoId: id, durationMs: 5000 });
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleRestoreFromTrash(id: string) {
  try {
    setTodosAndSyncAlarms(await api.restoreTrashItem(id));
    await refreshTrash();
    state.toastText = "";
    state.toastUndoId = null;
    render();
    showToast("已恢复待办");
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleMoveRelative(id: string, delta: -1 | 1) {
  const activeIds = state.todos
    .filter((t) => !t.isCompleted)
    .map((t) => t.id);
  const idx = activeIds.indexOf(id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= activeIds.length) return;
  const [moved] = activeIds.splice(idx, 1);
  activeIds.splice(target, 0, moved);
  const completedIds = state.todos
    .filter((t) => t.isCompleted)
    .map((t) => t.id);
  try {
    state.todos = await api.reorderTodos([...activeIds, ...completedIds]);
    render();
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

async function handleDropReorder(sourceId: string, targetId: string) {
  if (sourceId === targetId) return;
  const ids = state.todos.map((t) => t.id);
  const from = ids.indexOf(sourceId);
  const to = ids.indexOf(targetId);
  if (from < 0 || to < 0) return;
  const [moved] = ids.splice(from, 1);
  ids.splice(to, 0, moved);
  try {
    state.todos = await api.reorderTodos(ids);
    render();
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
  }
}

function currentLocalHHMM(): string {
  const d = new Date();
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function medOccursOnDate(med: MedicationPlan, dateKey: string): boolean {
  if (!med.enabled || !med.dailyTimes || med.dailyTimes.length === 0) {
    return false;
  }
  const createdObj = med.createdAt ? new Date(med.createdAt) : null;
  const createdKey =
    createdObj && !Number.isNaN(createdObj.getTime())
      ? toDateKey(createdObj)
      : null;
  const startKey =
    med.startDate && /^\d{4}-\d{2}-\d{2}$/.test(med.startDate.trim())
      ? med.startDate.trim()
      : null;
  const anchorKey = startKey || createdKey;
  const floorKey =
    createdKey && startKey
      ? createdKey > startKey
        ? createdKey
        : startKey
      : createdKey || startKey;

  const hasExplicitCheckin = Boolean(
    med.checkins?.[dateKey] && Object.keys(med.checkins[dateKey]).length > 0
  );
  if (floorKey && dateKey < floorKey && !hasExplicitCheckin) {
    return false;
  }

  const [y, m, d] = dateKey.split("-").map(Number);
  const target = new Date(y, m - 1, d, 0, 0, 0, 0);
  const rule = med.repeatRule || "daily";
  if (rule === "daily") return true;
  if (rule === "weekdays") {
    const dow = target.getDay();
    return dow >= 1 && dow <= 5;
  }

  const everyN = parseEveryNDays(rule);
  if (everyN !== null) {
    if (!anchorKey) return true;
    const diff = dateKeyDiffDays(dateKey, anchorKey);
    return diff >= 0 && diff % everyN === 0;
  }

  if (!anchorKey) return true;
  const [ay, am, ad] = anchorKey.split("-").map(Number);
  const anchorDate = new Date(ay, am - 1, ad, 0, 0, 0, 0);
  if (rule === "weekly") {
    return target.getDay() === anchorDate.getDay();
  }
  if (rule === "monthly") {
    const lastDay = new Date(y, m, 0).getDate();
    return target.getDate() === Math.min(ad, lastDay);
  }
  return true;
}

interface MedTimeGroup {
  slot: string;
  meds: MedicationPlan[];
  doneCount: number;
  allDone: boolean;
  overdue: boolean;
}

function buildMedTimeGroups(dateKey: string): MedTimeGroup[] {
  const todayKey = toDateKey(new Date());
  const nowHHMM = currentLocalHHMM();
  const map = new Map<string, MedicationPlan[]>();

  for (const med of state.medications) {
    if (!medOccursOnDate(med, dateKey)) continue;
    for (const slot of med.dailyTimes) {
      const list = map.get(slot);
      if (list) list.push(med);
      else map.set(slot, [med]);
    }
  }

  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([slot, meds]) => {
      const doneCount = meds.filter((m) =>
        Boolean(m.checkins?.[dateKey]?.[slot])
      ).length;
      const allDone = meds.length > 0 && doneCount === meds.length;
      const overdue =
        !allDone &&
        (dateKey < todayKey || (dateKey === todayKey && slot < nowHHMM));
      return { slot, meds, doneCount, allDone, overdue };
    });
}

function renderMedicationCard(): string {
  if (state.medications.length === 0) return "";
  if (state.selectedTag !== "__all__" && state.selectedTag !== "__reminder__") {
    return "";
  }
  const q = state.searchQuery.trim().toLowerCase();
  if (q) {
    const anyMatch = state.medications.some((m) =>
      `${m.name} ${m.dosage || ""} ${m.note || ""}`.toLowerCase().includes(q)
    );
    if (!anyMatch) return "";
  }

  const todayKey = toDateKey(new Date());
  const groups = buildMedTimeGroups(todayKey);
  const totalGroups = groups.length;
  const doneGroups = groups.filter((g) => g.allDone).length;
  const allDone = totalGroups > 0 && doneGroups === totalGroups;

  const badgeHtml =
    totalGroups === 0
      ? `<span class="med-progress-badge">今日无服药</span>`
      : allDone
      ? `<span class="med-progress-badge done">✓ 今日 ${doneGroups}/${totalGroups} 顿已全服</span>`
      : `<span class="med-progress-badge">今日 ${doneGroups}/${totalGroups} 顿</span>`;

  let bodyHtml = "";
  if (!state.medCardCollapsed) {
    const subbarHtml = `
      <div class="med-card-subbar">
        <div class="med-subtabs">
          <button class="med-subtab ${
            state.medCardTab === "today" ? "active" : ""
          }" id="med-tab-today">按时间打卡</button>
          <button class="med-subtab ${
            state.medCardTab === "manage" ? "active" : ""
          }" id="med-tab-manage">药品清单 (${state.medications.length})</button>
        </div>
        <span class="hint">${
          state.medCardTab === "today" ? "同点合为一组" : "点击编辑药品"
        }</span>
      </div>
    `;

    if (state.medCardTab === "today") {
      if (groups.length === 0) {
        bodyHtml = `${subbarHtml}<div class="med-slot-group"><span class="hint">今日暂无启用的服药安排，切到「药品清单」可管理药品。</span></div>`;
      } else {
        bodyHtml =
          subbarHtml +
          `<div class="med-group-list">
            ${groups
              .map((g) => {
                const idsCsv = g.meds.map((m) => m.id).join(",");
                const timeCls = g.allDone
                  ? "done"
                  : g.overdue
                  ? "overdue"
                  : "";
                const statusHtml = g.allDone
                  ? `<span class="hint" style="color:var(--success);font-weight:600">✓ 已服</span>`
                  : g.overdue
                  ? `<span class="rem-pill overdue">已过点</span>`
                  : `<span class="hint">待服</span>`;
                const batchCls = g.allDone
                  ? "done"
                  : g.overdue
                  ? "overdue"
                  : "";
                const batchLabel = g.allDone
                  ? "✓ 已全服"
                  : g.meds.length > 1
                  ? `一键全服 (${g.meds.length})`
                  : "打卡已服";

                const pillsHtml = g.meds
                  .map((m) => {
                    const checkedAt = m.checkins?.[todayKey]?.[g.slot];
                    const isDone = Boolean(checkedAt);
                    const tip = isDone
                      ? `${checkedAt} 已服（点击撤销）`
                      : "点击单独打卡该药";
                    return `<button
                      class="med-drug-pill ${isDone ? "done" : ""}"
                      data-med-toggle-one="${escapeHtml(m.id)}"
                      data-med-slot="${escapeHtml(g.slot)}"
                      data-med-date="${todayKey}"
                      title="${escapeHtml(tip)}"
                    >
                      <span>${isDone ? "✓" : "○"}</span>
                      <span class="med-drug-name">${escapeHtml(m.name)}</span>
                      ${
                        m.dosage
                          ? `<span class="hint" style="color:inherit;opacity:0.8">${escapeHtml(
                              m.dosage
                            )}</span>`
                          : ""
                      }
                    </button>`;
                  })
                  .join("");

                return `
                  <div class="med-slot-group ${g.allDone ? "done" : ""}">
                    <div class="med-slot-head">
                      <div class="row-wrap">
                        <span class="med-slot-time ${timeCls}">${escapeHtml(
                  g.slot
                )}</span>
                        ${statusHtml}
                        ${
                          g.meds.length > 1 && !g.allDone && g.doneCount > 0
                            ? `<span class="hint">(${g.doneCount}/${g.meds.length})</span>`
                            : ""
                        }
                      </div>
                      <button
                        class="med-batch-btn ${batchCls}"
                        data-med-batch-ids="${escapeHtml(idsCsv)}"
                        data-med-batch-slot="${escapeHtml(g.slot)}"
                        data-med-batch-date="${todayKey}"
                        data-med-batch-next="${g.allDone ? "0" : "1"}"
                      >${batchLabel}</button>
                    </div>
                    <div class="med-pills-wrap">${pillsHtml}</div>
                  </div>
                `;
              })
              .join("")}
          </div>`;
      }
    } else {
      bodyHtml =
        subbarHtml +
        `<div class="med-group-list">
          ${state.medications
            .map((m) => {
              const repTxt =
                m.repeatRule && m.repeatRule !== "daily"
                  ? ` · ${repeatRuleText(m.repeatRule)}${
                      m.startDate && medRuleNeedsAnchor(m.repeatRule)
                        ? `（起 ${m.startDate.slice(5)}）`
                        : ""
                    }`
                  : "";
              return `
                <div class="med-manage-row ${
                  m.enabled ? "" : "disabled"
                }" data-med-edit="${escapeHtml(m.id)}">
                  <div style="min-width:0">
                    <div class="row-wrap">
                      <strong style="font-size:13.5px">${escapeHtml(
                        m.name
                      )}</strong>
                      ${
                        m.dosage
                          ? `<span class="dosage-pill">${escapeHtml(
                              m.dosage
                            )}</span>`
                          : ""
                      }
                      ${
                        !m.enabled
                          ? `<span class="rem-pill">已停用</span>`
                          : ""
                      }
                    </div>
                    <div class="hint" style="margin-top:3px">
                      一天 ${m.dailyTimes.length} 次：${escapeHtml(
                m.dailyTimes.join(" / ")
              )}${escapeHtml(repTxt)}${
                m.note ? ` · ${escapeHtml(m.note)}` : ""
              }
                    </div>
                  </div>
                  <button class="btn sm" data-med-edit="${escapeHtml(
                    m.id
                  )}" style="flex-shrink:0">编辑</button>
                </div>
              `;
            })
            .join("")}
        </div>`;
    }
  }

  return `
    <section class="med-card ${allDone ? "all-done" : ""}" id="med-card">
      <div class="med-card-head" id="med-card-head">
        <div class="med-card-head-left">
          <span class="med-card-title">💊 每日吃药</span>
          ${badgeHtml}
        </div>
        <div class="row-wrap" style="flex-shrink:0">
          <button class="btn sm" id="med-card-add-btn">管理</button>
          <button class="mini-btn" id="med-card-collapse-btn" title="${
            state.medCardCollapsed ? "展开" : "收起"
          }">${state.medCardCollapsed ? "▸" : "▾"}</button>
        </div>
      </div>
      ${bodyHtml}
    </section>
  `;
}

const COMMON_DOSE_UNITS = ["片", "颗", "粒", "袋", "ml", "滴", "支", "勺"];

function renderMedModal(): string {
  const mgr = state.medManager;
  if (!mgr) return "";

  const rowsHtml =
    mgr.rows.length === 0
      ? `<div class="empty-state" style="padding:20px 12px">还没有添加药品，点下方按钮添加</div>`
      : mgr.rows
          .map((row) => {
            const isOpen = mgr.expandedKey === row.tempKey;
            const doseSummary = formatDosage(row.doseQty, row.doseUnit);
            const subParts: string[] = [];
            if (doseSummary) subParts.push(doseSummary);
            if (row.dailyTimes.length > 0) {
              subParts.push(row.dailyTimes.join(" / "));
            }
            if (row.repeatRule && row.repeatRule !== "daily") {
              const repLabel = repeatRuleText(row.repeatRule);
              if (medRuleNeedsAnchor(row.repeatRule) && row.startDate) {
                subParts.push(`${repLabel}（起 ${row.startDate.slice(5)}）`);
              } else {
                subParts.push(repLabel);
              }
            }
            if (!row.enabled) subParts.push("已停用");

            const detailHtml = isOpen
              ? `
                <div class="med-mgr-detail">
                  <div class="field">
                    <label>药品名称</label>
                    <input
                      class="input"
                      id="med-mgr-name"
                      value="${escapeHtml(row.name)}"
                      placeholder="${
                        row.clonedFrom
                          ? `已复制「${escapeHtml(row.clonedFrom)}」全部设置，直接输入新药名…`
                          : "例如：奥普溴铵片、维生素D"
                      }"
                    />
                  </div>

                  <div class="field">
                    <label>每次用量（数量与单位均可自由输入）</label>
                    <div class="dose-split">
                      <input
                        class="input"
                        id="med-mgr-qty"
                        value="${escapeHtml(row.doseQty)}"
                        placeholder="数量（如 1 / 0.5 / 半）"
                      />
                      <input
                        class="input"
                        id="med-mgr-unit"
                        value="${escapeHtml(row.doseUnit)}"
                        placeholder="单位（可自定义）"
                      />
                    </div>
                    <div class="row-wrap" style="margin-top:2px">
                      ${COMMON_DOSE_UNITS.map(
                        (u) =>
                          `<button class="unit-chip ${
                            row.doseUnit.trim() === u ? "active" : ""
                          }" data-mgr-unit="${escapeHtml(u)}">${escapeHtml(
                            u
                          )}</button>`
                      ).join("")}
                    </div>
                  </div>

                  <div class="field">
                    <label>提醒时间（相同时间点会自动合并提醒与打卡）</label>
                    <div class="row-wrap">
                      <button class="preset-btn" data-mgr-freq="08:30">一天 1 次</button>
                      <button class="preset-btn" data-mgr-freq="08:30,20:00">一天 2 次</button>
                      <button class="preset-btn" data-mgr-freq="08:30,12:30,20:00">一天 3 次</button>
                    </div>
                    <div class="med-slot-editor-list" style="margin-top:4px">
                      ${row.dailyTimes
                        .map(
                          (t, idx) => `
                        <div class="med-time-edit-box">
                          <input type="time" value="${escapeHtml(
                            t
                          )}" data-mgr-time-idx="${idx}" />
                          ${
                            row.dailyTimes.length > 1
                              ? `<button class="med-time-rm" data-mgr-time-rm="${idx}" title="移除该时间点">×</button>`
                              : ""
                          }
                        </div>
                      `
                        )
                        .join("")}
                      <button class="btn sm" id="med-mgr-add-slot">+ 添加时间</button>
                    </div>
                  </div>

                  <div class="dose-split">
                    <div class="field">
                      <label>服药周期</label>
                      <select class="input" id="med-mgr-repeat">
                        <option value="daily" ${row.repeatRule === "daily" ? "selected" : ""}>每天</option>
                        <option value="every" ${parseEveryNDays(row.repeatRule) !== null ? "selected" : ""}>每 N 天一次</option>
                        <option value="weekdays" ${row.repeatRule === "weekdays" ? "selected" : ""}>工作日</option>
                        <option value="weekly" ${row.repeatRule === "weekly" ? "selected" : ""}>每周</option>
                        <option value="monthly" ${row.repeatRule === "monthly" ? "selected" : ""}>每月</option>
                      </select>
                    </div>
                    <div class="field">
                      <label>备注（可选）</label>
                      <input
                        class="input"
                        id="med-mgr-note"
                        value="${escapeHtml(row.note)}"
                        placeholder="如：饭后、睡前"
                      />
                    </div>
                  </div>

                  ${
                    parseEveryNDays(row.repeatRule) !== null
                      ? `
                  <div class="field">
                    <label>周期天数</label>
                    <div class="interval-inline">
                      <span>每</span>
                      <input
                        class="input interval-num-input"
                        type="number"
                        min="2"
                        max="365"
                        step="1"
                        id="med-mgr-interval"
                        value="${row.intervalDays}"
                      />
                      <span>天一次</span>
                      <div class="row-wrap">
                        <button type="button" class="unit-chip ${row.intervalDays === 2 ? "active" : ""}" data-mgr-interval="2">隔天</button>
                        <button type="button" class="unit-chip ${row.intervalDays === 3 ? "active" : ""}" data-mgr-interval="3">每3天</button>
                        <button type="button" class="unit-chip ${row.intervalDays === 4 ? "active" : ""}" data-mgr-interval="4">每4天</button>
                      </div>
                    </div>
                  </div>
                  `
                      : ""
                  }

                  ${
                    medRuleNeedsAnchor(row.repeatRule)
                      ? (() => {
                          const todayKey = toDateKey(new Date());
                          const tomorrowKey = shiftDateKey(todayKey, 1);
                          const effectiveStart = row.startDate || todayKey;
                          return `
                  <div class="field">
                    <label>开始日期（首次服药日）</label>
                    <div class="date-anchor-row">
                      <input
                        class="input"
                        type="date"
                        id="med-mgr-start-date"
                        value="${escapeHtml(effectiveStart)}"
                      />
                      <button type="button" class="unit-chip ${effectiveStart === todayKey ? "active" : ""}" data-mgr-start="${todayKey}">今天</button>
                      <button type="button" class="unit-chip ${effectiveStart === tomorrowKey ? "active" : ""}" data-mgr-start="${tomorrowKey}">明天</button>
                    </div>
                    <div class="med-schedule-preview" id="med-mgr-schedule-preview">🗓 ${escapeHtml(
                      formatMedSchedulePreview(row.repeatRule, effectiveStart, 3)
                    )}</div>
                  </div>
                  `;
                        })()
                      : ""
                  }

                  <label class="switch-row">
                    <span>启用提醒（停药时关掉可保留配置）</span>
                    <input type="checkbox" id="med-mgr-enabled" ${
                      row.enabled ? "checked" : ""
                    } />
                  </label>
                </div>
              `
              : "";

            return `
              <div class="med-mgr-item ${isOpen ? "expanded" : ""}">
                <div class="med-mgr-row-head" data-mgr-toggle="${escapeHtml(
                  row.tempKey
                )}">
                  <div class="med-mgr-row-main">
                    <span class="med-mgr-chev">${isOpen ? "▾" : "▸"}</span>
                    <div class="med-mgr-row-info">
                      <div class="med-mgr-row-name ${
                        row.name.trim() ? "" : "unnamed"
                      }">${escapeHtml(row.name.trim() || "未命名药品（点击编辑）")}</div>
                      <div class="med-mgr-row-sub">${escapeHtml(
                        subParts.join(" · ") || "点击设置用量与提醒时间"
                      )}</div>
                    </div>
                  </div>
                  <div class="med-mgr-row-actions">
                    <button
                      class="mini-btn"
                      data-mgr-clone="${escapeHtml(row.tempKey)}"
                      title="复制此药全部设置，只需改名"
                    >${icons.copy}</button>
                    <button
                      class="mini-btn danger"
                      data-mgr-remove="${escapeHtml(row.tempKey)}"
                      title="删除此药"
                    >${icons.trash}</button>
                  </div>
                </div>
                ${detailHtml}
              </div>
            `;
          })
          .join("");

  return `
    <div class="modal-backdrop" id="med-backdrop">
      <div class="modal" style="max-width:460px">
        <div class="modal-header">
          <span>💊 吃药计划管理</span>
          <button class="icon-btn" id="close-med-btn">${icons.close}</button>
        </div>
        <div class="modal-body">
          <div class="hint">可一次性录入多种药；点行首展开详情，点右侧复制图标可一键套用全部提醒与用量。</div>
          <div class="med-mgr-list">
            ${rowsHtml}
          </div>
          <button class="med-mgr-add-btn" id="med-mgr-append-btn">+ 新增一种药</button>
        </div>
        <div class="modal-footer">
          <span class="hint">共 ${mgr.rows.length} 种药</span>
          <div class="row-wrap">
            <button class="btn" id="med-mgr-cancel">取消</button>
            <button class="btn primary" id="med-mgr-save-all">全部保存</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderTodoCard(item: TodoItem): string {
  const rem = formatReminderLabel(item.reminderAt);
  const repTxt = repeatRuleText(item.repeatRule);
  const metaHtml =
    item.tags.length > 0 || rem || repTxt
      ? `<div class="todo-meta">
          ${item.tags
            .map(
              (t) =>
                `<span class="tag-pill has-rm" data-action="filter-tag" data-tag="${escapeHtml(
                  t
                )}" title="点击筛选此标签">#${escapeHtml(
                  t
                )}<button class="tag-pill-rm" data-action="remove-todo-tag" data-id="${escapeHtml(
                  item.id
                )}" data-tag="${escapeHtml(t)}" title="从此待办移除 #${escapeHtml(
                  t
                )}">×</button></span>`
            )
            .join("")}
          ${
            repTxt
              ? `<span class="repeat-pill">🔁 ${escapeHtml(repTxt)}</span>`
              : ""
          }
          ${
            rem
              ? `<span class="rem-pill ${
                  rem.overdue && !item.isCompleted ? "overdue" : ""
                }">${icons.bell} ${escapeHtml(rem.text)}</span>`
              : ""
          }
        </div>`
      : "";

  const notePreview = formatNotePreview(item.note);
  const noteHtml = notePreview
    ? `<div class="todo-note">${escapeHtml(notePreview)}</div>`
    : "";

  return `
    <div
      class="todo-card ${item.isPinned && !item.isCompleted ? "pinned" : ""} ${
        item.isCompleted ? "completed" : ""
      }"
      data-id="${escapeHtml(item.id)}"
    >
      <button
        class="check-btn ${item.isCompleted ? "checked" : ""}"
        data-action="toggle"
        data-id="${escapeHtml(item.id)}"
        title="${item.isCompleted ? "标记为未完成" : "标记完成"}"
      >${item.isCompleted ? icons.check : ""}</button>
      <div class="todo-body" data-action="edit" data-id="${escapeHtml(item.id)}">
        <div class="todo-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
        ${noteHtml}
        ${metaHtml}
      </div>
      <div class="todo-actions">
        <button
          class="mini-btn ${copiedTodoId === item.id ? "copied" : ""}"
          data-action="copy"
          data-id="${escapeHtml(item.id)}"
          title="复制全部文本"
        >${copiedTodoId === item.id ? icons.check : icons.copy}</button>
        ${
          !item.isCompleted
            ? `<button
                class="mini-btn ${item.isPinned ? "starred" : ""}"
                data-action="pin"
                data-id="${escapeHtml(item.id)}"
                title="${item.isPinned ? "取消置顶" : "星标置顶"}"
              >${item.isPinned ? icons.starFilled : icons.star}</button>`
            : ""
        }
        <button
          class="mini-btn danger"
          data-action="delete"
          data-id="${escapeHtml(item.id)}"
          title="删除"
        >${icons.trash}</button>
      </div>
    </div>
  `;
}

function makeTodoEditDraft(item: TodoItem): TodoEditDraft {
  const everyN = parseEveryNDays(item.repeatRule);
  return {
    title: item.title,
    note: item.note,
    tags: [...item.tags],
    newTagInput: "",
    remLocal: toLocalDatetimeInput(item.reminderAt),
    repeatRule: item.repeatRule ?? "",
    repeatDays: everyN ?? 2,
    isPinned: item.isPinned,
  };
}

function autoResizeDetailTitle(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  const next = Math.min(el.scrollHeight, 132);
  el.style.height = `${Math.max(44, next)}px`;
  el.style.overflowY = el.scrollHeight > 132 ? "auto" : "hidden";
}

function captureEditDraftFromDom() {
  if (!state.editDraft) return;
  const titleEl = document.getElementById(
    "edit-title"
  ) as HTMLTextAreaElement | null;
  const noteEl = document.getElementById(
    "edit-note"
  ) as HTMLTextAreaElement | null;
  const tagsEl = document.getElementById(
    "edit-tags"
  ) as HTMLInputElement | null;
  const remEl = document.getElementById(
    "edit-reminder"
  ) as HTMLInputElement | null;
  const repEl = document.getElementById(
    "edit-repeat"
  ) as HTMLSelectElement | null;
  const repDaysEl = document.getElementById(
    "edit-repeat-days"
  ) as HTMLInputElement | null;
  if (titleEl) state.editDraft.title = titleEl.value;
  if (noteEl) state.editDraft.note = noteEl.value;
  if (tagsEl) state.editDraft.newTagInput = tagsEl.value;
  if (remEl) state.editDraft.remLocal = remEl.value;
  if (repDaysEl && repDaysEl.value.trim()) {
    state.editDraft.repeatDays = clampIntervalDays(
      repDaysEl.value,
      state.editDraft.repeatDays || 2
    );
  }
  if (repEl) {
    if (repEl.value === "every") {
      state.editDraft.repeatRule = makeEveryNDaysRule(
        state.editDraft.repeatDays || 2
      );
    } else {
      state.editDraft.repeatRule = repEl.value;
    }
  }
}

function openTodoDetail(
  id: string,
  mode: "view" | "edit" = "view",
  metaPanel: "none" | "tags" | "reminder" = "none",
  focusTarget: "title" | "note" | "tags" | "none" = "none"
) {
  const item = state.todos.find((t) => t.id === id);
  if (!item) return;
  if (!state.editingId) {
    detailAnimateIn = true;
  }
  state.editingId = id;
  state.detailMode = mode;
  state.detailMetaPanel = metaPanel;
  state.detailTagPickerOpen = false;
  state.detailEditingTag = null;
  state.editDraft = mode === "edit" ? makeTodoEditDraft(item) : null;
  render();
  if (mode === "edit") {
    window.requestAnimationFrame(() => {
      const titleEl = document.getElementById(
        "edit-title"
      ) as HTMLTextAreaElement | null;
      autoResizeDetailTitle(titleEl);
      if (focusTarget === "note") {
        const noteEl = document.getElementById(
          "edit-note"
        ) as HTMLTextAreaElement | null;
        if (noteEl) {
          noteEl.focus();
          const len = noteEl.value.length;
          noteEl.setSelectionRange(len, len);
        }
      } else if (focusTarget === "tags") {
        const tagsEl = document.getElementById(
          "edit-tags"
        ) as HTMLInputElement | null;
        tagsEl?.focus();
      } else if (focusTarget === "title" && titleEl) {
        titleEl.focus();
      }
    });
  }
}

function renderEditModal(): string {
  if (!state.editingId) return "";
  const item = state.todos.find((t) => t.id === state.editingId);
  if (!item) return "";

  const dragAttr = state.platform.isDesktop ? "data-tauri-drag-region" : "";

  if (state.detailMode === "view") {
    const rem = formatReminderLabel(item.reminderAt);
    const repTxt = repeatRuleText(item.repeatRule);
    const createdStr = formatShortDateTime(item.createdAt);
    const updatedDiffMs =
      new Date(item.updatedAt).getTime() - new Date(item.createdAt).getTime();
    const updatedStr =
      updatedDiffMs > 60_000 ? formatShortDateTime(item.updatedAt) : "";

    const bodyHtml =
      item.note && item.note.trim()
        ? `<article class="detail-md-body">${renderMarkdownHtml(
            item.note
          )}</article>`
        : `<div class="detail-empty-content" id="detail-empty-edit-trigger">暂无正文内容 — 点击补充细节、步骤或代码片段</div>`;

    const activeEditTag =
      state.detailEditingTag && item.tags.includes(state.detailEditingTag)
        ? state.detailEditingTag
        : null;
    const availableTags = collectAllTags().filter(
      (t) => !item.tags.some((cur) => cur.toLowerCase() === t.toLowerCase())
    );
    const tagPickerHtml = activeEditTag
      ? `
        <div class="detail-tag-picker" id="detail-rename-tag-panel">
          <div class="detail-edit-label-row">
            <span class="detail-edit-label">修改此待办的 #${escapeHtml(
              activeEditTag
            )}（仅影响当前待办）</span>
            <button class="text-btn" id="detail-filter-tag-btn" style="color:var(--accent)">按此标签筛选</button>
          </div>
          <div class="detail-tag-picker-row">
            <input
              class="input"
              id="detail-rename-tag-input"
              value="${escapeHtml(activeEditTag)}"
              placeholder="输入新标签名…"
              autocomplete="off"
            />
            <button class="btn sm primary" id="detail-rename-tag-submit">确定</button>
            <button class="btn sm" id="detail-rename-tag-cancel">取消</button>
          </div>
        </div>
      `
      : state.detailTagPickerOpen
      ? `
        <div class="detail-tag-picker" id="detail-tag-picker">
          <div class="detail-tag-picker-row">
            <input
              class="input"
              id="detail-add-tag-input"
              placeholder="输入新标签名，回车添加…"
              autocomplete="off"
            />
            <button class="btn sm primary" id="detail-add-tag-submit">添加</button>
            <button class="btn sm" id="detail-add-tag-close">完成</button>
          </div>
          ${
            availableTags.length > 0
              ? `<div class="row-wrap">
                  ${availableTags
                    .map(
                      (t) =>
                        `<button class="unit-chip" data-detail-add-existing-tag="${escapeHtml(
                          t
                        )}">+ #${escapeHtml(t)}</button>`
                    )
                    .join("")}
                </div>`
              : ""
          }
        </div>
      `
      : "";

    const animCls = detailAnimateIn ? "animate-in" : "";

    return `
      <div class="detail-page ${animCls}" id="detail-page">
        <header class="detail-topbar" ${dragAttr}>
          <button class="detail-back-btn" id="close-edit-btn" title="返回清单 (Esc)">
            ${icons.back}
            <span>返回</span>
          </button>
          <div class="detail-topbar-actions">
            <button
              class="detail-pill-btn ${item.isCompleted ? "done" : ""}"
              id="detail-toggle-btn"
              title="${item.isCompleted ? "标记为未完成" : "标记完成"}"
            >${item.isCompleted ? "✓ 已完成" : "✓ 完成"}</button>
            <button
              class="mini-btn ${copiedTodoId === item.id ? "copied" : ""}"
              id="detail-copy-btn"
              title="复制全部文本"
            >${copiedTodoId === item.id ? icons.check : icons.copy}</button>
            ${
              !item.isCompleted
                ? `<button
                    class="mini-btn ${item.isPinned ? "starred" : ""}"
                    id="detail-pin-btn"
                    title="${item.isPinned ? "取消置顶" : "星标置顶"}"
                  >${item.isPinned ? icons.starFilled : icons.star}</button>`
                : ""
            }
            <button class="detail-pill-btn primary" id="detail-enter-edit-btn">
              ${icons.edit}
              <span>编辑</span>
            </button>
            <button class="mini-btn danger" id="edit-delete-btn" title="删除">${icons.trash}</button>
          </div>
        </header>

        <div class="detail-scroll">
          <div class="detail-doc-head">
            <div class="detail-status-line">
              <span class="detail-status-badge ${
                item.isCompleted ? "completed" : ""
              }">${item.isCompleted ? "✓ 已完成" : "● 进行中"}</span>
              ${
                createdStr
                  ? `<span class="detail-time-meta">创建于 ${escapeHtml(
                      createdStr
                    )}${updatedStr ? ` · 更新于 ${escapeHtml(updatedStr)}` : ""}</span>`
                  : ""
              }
            </div>
            <h1 class="detail-title ${
              item.isCompleted ? "completed" : ""
            }">${renderInlineMarkdown(item.title)}</h1>
            <div class="detail-meta-row">
              ${item.tags
                .map(
                  (t) =>
                    `<span class="tag-pill has-rm ${
                      activeEditTag === t ? "editing" : ""
                    }" data-detail-tag="${escapeHtml(
                      t
                    )}" title="${
                      state.platform.isDesktop
                        ? `单击按 #${escapeHtml(t)} 筛选 · 双击修改此待办的该标签`
                        : `轻点按 #${escapeHtml(t)} 筛选 · 长按修改此待办的该标签`
                    }">#${escapeHtml(
                      t
                    )}<button class="tag-pill-rm" data-detail-rm-tag="${escapeHtml(
                      t
                    )}" title="从此待办移除 #${escapeHtml(t)}">×</button></span>`
                )
                .join("")}
              <button
                class="detail-meta-quick-link ${
                  state.detailTagPickerOpen ? "active" : ""
                }"
                id="detail-add-tag-btn"
              >+ 标签</button>
              ${
                repTxt
                  ? `<span class="repeat-pill">🔁 ${escapeHtml(repTxt)}</span>`
                  : ""
              }
              ${
                rem
                  ? `<span class="rem-pill ${
                      rem.overdue && !item.isCompleted ? "overdue" : ""
                    }" id="detail-quick-rem-btn" style="cursor:pointer" title="点击修改提醒">${icons.bell} ${escapeHtml(
                      rem.text
                    )}</span>`
                  : `<button class="detail-meta-quick-link" id="detail-quick-rem-btn">+ 提醒</button>`
              }
            </div>
            ${tagPickerHtml}
          </div>

          ${bodyHtml}
        </div>
      </div>
    `;
  }

  // Edit Mode
  const draft = state.editDraft ?? makeTodoEditDraft(item);
  const parsedTags = draft.tags;
  const draftRemIso = fromLocalDatetimeInput(draft.remLocal);
  const draftRemLabel = formatReminderLabel(draftRemIso);
  const draftRepTxt = repeatRuleText(
    ((draft.repeatRule || null) as RepeatRule) ?? null
  );
  const unselectedExistingTags = collectAllTags().filter(
    (t) => !parsedTags.some((cur) => cur.toLowerCase() === t.toLowerCase())
  );

  let drawerHtml = "";
  if (state.detailMetaPanel === "tags") {
    drawerHtml = `
      <div class="detail-meta-drawer">
        <div class="row-wrap">
          <span class="detail-edit-label">已选标签：</span>
          ${
            parsedTags.length > 0
              ? parsedTags
                  .map(
                    (t) =>
                      `<button class="unit-chip active" data-edit-tag-rm="${escapeHtml(
                        t
                      )}" title="点击从此待办移除">#${escapeHtml(t)} ×</button>`
                  )
                  .join("")
              : `<span class="hint">暂无</span>`
          }
        </div>
        <div class="detail-tag-picker-row">
          <input
            class="input"
            id="edit-tags"
            value="${escapeHtml(draft.newTagInput)}"
            placeholder="输入新标签名，回车添加…"
            autocomplete="off"
          />
          <button class="btn sm primary" id="edit-tag-add-btn">添加</button>
        </div>
        ${
          unselectedExistingTags.length > 0
            ? `<div class="row-wrap">
                <span class="hint">已有标签：</span>
                ${unselectedExistingTags
                  .map(
                    (t) =>
                      `<button class="unit-chip" data-edit-tag-add="${escapeHtml(
                        t
                      )}" title="点击添加到此待办">+ #${escapeHtml(t)}</button>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
    `;
  } else if (state.detailMetaPanel === "reminder") {
    drawerHtml = `
      <div class="detail-meta-drawer">
        <div class="row-wrap">
          <button class="preset-btn" data-edit-preset="15m">15分钟后</button>
          <button class="preset-btn" data-edit-preset="1h">1小时后</button>
          <button class="preset-btn" data-edit-preset="today18">今天 18:00</button>
          <button class="preset-btn" data-edit-preset="tomorrow9">明天 09:00</button>
          <button class="preset-btn" data-edit-preset="clear">清除</button>
        </div>
        <div class="dose-split">
          <input
            class="input"
            type="datetime-local"
            id="edit-reminder"
            value="${escapeHtml(draft.remLocal)}"
          />
          <select class="input" id="edit-repeat">
            <option value="" ${!draft.repeatRule ? "selected" : ""}>不重复</option>
            <option value="daily" ${draft.repeatRule === "daily" ? "selected" : ""}>🔁 每天</option>
            <option value="every" ${parseEveryNDays(draft.repeatRule) !== null ? "selected" : ""}>🔁 每 N 天</option>
            <option value="weekdays" ${draft.repeatRule === "weekdays" ? "selected" : ""}>🔁 工作日</option>
            <option value="weekly" ${draft.repeatRule === "weekly" ? "selected" : ""}>🔁 每周</option>
            <option value="monthly" ${draft.repeatRule === "monthly" ? "selected" : ""}>🔁 每月</option>
          </select>
        </div>
        ${
          parseEveryNDays(draft.repeatRule) !== null
            ? `
        <div class="interval-inline">
          <span>每</span>
          <input
            class="input interval-num-input"
            type="number"
            min="2"
            max="365"
            step="1"
            id="edit-repeat-days"
            value="${draft.repeatDays}"
          />
          <span>天一次</span>
          <button type="button" class="unit-chip ${draft.repeatDays === 2 ? "active" : ""}" data-edit-interval="2">隔天</button>
          <button type="button" class="unit-chip ${draft.repeatDays === 3 ? "active" : ""}" data-edit-interval="3">每3天</button>
          <button type="button" class="unit-chip ${draft.repeatDays === 4 ? "active" : ""}" data-edit-interval="4">每4天</button>
        </div>
        `
            : ""
        }
      </div>
    `;
  }

  return `
    <div class="detail-page" id="detail-page">
      <header class="detail-topbar" ${dragAttr}>
        <button class="detail-back-btn" id="edit-cancel-btn">
          ${icons.back}
          <span>取消</span>
        </button>
        <span class="detail-topbar-title">编辑待办</span>
        <button class="btn sm primary" id="edit-save-btn" title="保存 (Ctrl+Enter)">保存</button>
      </header>

      <div class="detail-edit-main">
        <div class="detail-edit-section">
          <label class="detail-edit-label" for="edit-title">标题</label>
          <textarea
            class="detail-title-input"
            id="edit-title"
            rows="2"
            placeholder="简明概括事项（可带 #标签）"
          >${escapeHtml(draft.title)}</textarea>
        </div>
        <div class="detail-edit-section grow">
          <div class="detail-edit-label-row">
            <label class="detail-edit-label" for="edit-note">内容</label>
            <span class="detail-edit-hint">支持 Markdown · Ctrl+Enter 保存</span>
          </div>
          <textarea
            class="detail-content-input"
            id="edit-note"
            placeholder="写下详细说明、清单、代码片段或参考链接…"
          >${escapeHtml(draft.note)}</textarea>
        </div>
      </div>

      ${drawerHtml}

      <div class="detail-meta-bar">
        <div class="detail-meta-bar-left">
          <button
            class="detail-meta-chip ${
              state.detailMetaPanel === "tags" || parsedTags.length > 0
                ? "active"
                : ""
            }"
            id="detail-meta-tags-btn"
          ># ${parsedTags.length > 0 ? `标签 (${parsedTags.length})` : "标签"}</button>
          <button
            class="detail-meta-chip ${
              state.detailMetaPanel === "reminder" ||
              draftRemLabel ||
              draftRepTxt
                ? "active"
                : ""
            }"
            id="detail-meta-rem-btn"
          >⏰ ${
            draftRemLabel
              ? escapeHtml(draftRemLabel.text)
              : draftRepTxt
              ? escapeHtml(draftRepTxt)
              : "提醒"
          }</button>
          <button
            class="detail-meta-chip ${draft.isPinned ? "starred" : ""}"
            id="detail-meta-pin-btn"
          >${draft.isPinned ? "★ 已置顶" : "☆ 置顶"}</button>
        </div>
        ${
          !item.isCompleted
            ? `<div class="detail-meta-bar-right">
                <button class="btn sm" id="edit-move-up" title="上移">↑</button>
                <button class="btn sm" id="edit-move-down" title="下移">↓</button>
              </div>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderSettingsModal(): string {
  if (!state.showSettings) return "";
  const s = state.settingsDraft ?? state.settings;
  const w = s.webdav;
  const isDesktop = state.platform.isDesktop;
  const tab =
    isDesktop && state.settingsTab === "reminder" ? "general" : state.settingsTab;

  const tabsHtml = isDesktop
    ? `
      <div class="seg-tabs">
        <button class="seg-tab ${tab === "general" ? "active" : ""}" data-stab="general">常规与桌面</button>
        <button class="seg-tab ${tab === "sync" ? "active" : ""}" data-stab="sync">WebDAV 同步</button>
      </div>
    `
    : `
      <div class="seg-tabs">
        <button class="seg-tab ${tab === "general" ? "active" : ""}" data-stab="general">常规</button>
        <button class="seg-tab ${tab === "reminder" ? "active" : ""}" data-stab="reminder">提醒权限</button>
        <button class="seg-tab ${tab === "sync" ? "active" : ""}" data-stab="sync">WebDAV 同步</button>
      </div>
    `;

  let bodyHtml = "";
  if (tab === "general") {
    const curSound = s.reminderSound || "chime";
    bodyHtml = `
      <div class="settings-card">
        <div class="row">
          <span>界面主题</span>
          <div class="row-wrap">
            <button class="btn sm ${s.theme === "light" ? "primary" : ""}" id="theme-opt-light">浅色</button>
            <button class="btn sm ${s.theme === "dark" ? "primary" : ""}" id="theme-opt-dark">深色</button>
          </div>
        </div>
        <label class="switch-row">
          <span>色弱友好模式（日历多形状高对比标记）</span>
          <input type="checkbox" id="set-colorblind" ${
            s.colorblindMode ? "checked" : ""
          } />
        </label>
        <div class="row">
          <span>提醒声音</span>
          <div class="row-wrap" style="flex-wrap:nowrap">
            <select class="input" id="set-rem-sound" style="width:auto;padding:5px 8px;font-size:12.5px">
              <option value="chime" ${curSound === "chime" ? "selected" : ""}>清脆风铃（默认）</option>
              <option value="bell" ${curSound === "bell" ? "selected" : ""}>明亮铃铛</option>
              <option value="digital" ${curSound === "digital" ? "selected" : ""}>电子闹钟</option>
              <option value="soft" ${curSound === "soft" ? "selected" : ""}>温柔轻提示</option>
              <option value="system" ${curSound === "system" ? "selected" : ""}>系统默认铃声</option>
              <option value="mute" ${curSound === "mute" ? "selected" : ""}>静音（仅弹窗）</option>
            </select>
            <button class="btn sm" id="btn-preview-sound" style="flex-shrink:0">试听</button>
          </div>
        </div>
      </div>

      ${
        isDesktop
          ? `
        <div class="settings-card">
          <div class="field">
            <label>全局呼出快捷键（点击输入框后按组合键）</label>
            <input class="input" id="set-shortcut" value="${escapeHtml(
              s.globalShortcut
            )}" placeholder="例如 Alt+Q" />
            <div class="row-wrap">
              <button class="preset-btn" data-sc="Alt+Q">Alt+Q</button>
              <button class="preset-btn" data-sc="Ctrl+Alt+T">Ctrl+Alt+T</button>
              <button class="preset-btn" data-sc="Ctrl+Shift+Space">Ctrl+Shift+Space</button>
            </div>
          </div>
          <label class="switch-row">
            <span>窗口置顶显示</span>
            <input type="checkbox" id="set-topmost" ${s.alwaysOnTop ? "checked" : ""} />
          </label>
          <label class="switch-row">
            <span>开机静默自启动到托盘</span>
            <input type="checkbox" id="set-autostart" ${s.autoStart ? "checked" : ""} />
          </label>
        </div>
        <div class="settings-card">
          <div class="row">
            <span>Markdown 预览（todos.md）</span>
            <button class="btn sm" id="settings-open-md-btn">预览</button>
          </div>
          <div class="row">
            <span class="hint">本地数据目录（todos.json / todos.md）</span>
            <button class="btn sm" id="open-data-dir-btn">打开目录</button>
          </div>
        </div>
      `
          : `
        <div class="settings-card">
          <div class="row">
            <span>Markdown 预览（todos.md）</span>
            <button class="btn sm" id="settings-open-md-btn">预览</button>
          </div>
          <div class="row">
            <span>本地最近删除（保留 30 天）</span>
            <button class="btn sm" id="settings-open-trash-btn">查看 (${state.trash.length})</button>
          </div>
        </div>
      `
      }

      <div class="settings-card">
        <div class="row">
          <div class="row-wrap">
            <span>检查更新（GitHub Release）</span>
            ${
              state.updateInfo?.hasUpdate
                ? `<span class="tag-pill" style="background:var(--accent-soft);color:var(--accent)">v${escapeHtml(
                    state.updateInfo.latestVersion
                  )} 可用</span>`
                : state.updateInfo
                ? `<span class="tag-pill" style="background:rgba(16,185,129,0.14);color:var(--success)">已是最新</span>`
                : ""
            }
          </div>
          <button class="btn sm primary" id="btn-check-update" ${
            state.checkingUpdate ? "disabled" : ""
          }>${state.checkingUpdate ? "检查中…" : "检查更新"}</button>
        </div>
        <label class="switch-row">
          <span>启动时自动检查新版本</span>
          <input type="checkbox" id="set-auto-update" ${
            s.autoCheckUpdate !== false ? "checked" : ""
          } />
        </label>
        ${
          state.updateStatusText
            ? `<div class="hint">${escapeHtml(state.updateStatusText)}</div>`
            : `<div class="hint">发现新版时自动跳转下载${
                isDesktop ? " Windows 安装文件" : "新版 APK 链接"
              }</div>`
        }
      </div>
    `;
  } else if (tab === "reminder") {
    const st = androidSettings.getStatus();
    const badge = (ok: boolean | undefined) =>
      ok === undefined
        ? ""
        : ok
        ? `<span class="tag-pill" style="background:rgba(16,185,129,0.14);color:var(--success)">已开启</span>`
        : `<span class="tag-pill" style="background:var(--danger-soft);color:var(--danger)">未放行</span>`;

    bodyHtml = `
      <div class="hint">开启「通知（含锁屏）」「锁屏全屏弹窗」与「耗电管理 → 后台无限制」，息屏到点会自动亮屏弹窗提醒。</div>
      <div class="settings-card">
        <div class="row">
          <div class="row-wrap">
            <span>通知与锁屏通知</span>
            ${badge(st?.notificationsEnabled)}
          </div>
          <button class="btn sm" id="and-channel-btn">去设置</button>
        </div>
        <div class="row">
          <div class="row-wrap">
            <span>锁屏全屏弹窗权限</span>
            ${badge(st?.fullScreenIntentAllowed)}
          </div>
          <button class="btn sm" id="and-fsi-btn">去设置</button>
        </div>
        <div class="row">
          <span>后台无限制（耗电管理）</span>
          <button class="btn sm" id="and-details-btn">去设置</button>
        </div>
      </div>
      <div class="settings-card">
        <div class="row">
          <span class="hint">点完立刻锁屏，10 秒后测试亮屏弹窗</span>
          <button class="btn sm primary" id="and-test-alarm-btn">测试 10 秒提醒</button>
        </div>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="settings-card">
        <label class="switch-row">
          <span>启用 WebDAV 双向同步</span>
          <input type="checkbox" id="wd-enabled" ${w.enabled ? "checked" : ""} />
        </label>
        <div class="field">
          <div class="row">
            <label>服务器地址</label>
            <button class="text-btn" id="wd-fill-jianguo" style="color:var(--accent)">填入坚果云模板</button>
          </div>
          <input class="input" id="wd-url" value="${escapeHtml(
            w.serverUrl
          )}" placeholder="https://dav.jianguoyun.com/dav/" />
        </div>
        <div class="field">
          <label>同步目录名</label>
          <input class="input" id="wd-dir" value="${escapeHtml(
            w.remoteDir
          )}" placeholder="QuickTodo" />
        </div>
        <div class="field">
          <label>用户名 / 邮箱</label>
          <input class="input" id="wd-user" value="${escapeHtml(w.username)}" />
        </div>
        <div class="field">
          <label>密码 / 应用密码（坚果云需用第三方应用密码）</label>
          <input class="input" type="password" id="wd-pass" value="${escapeHtml(
            w.password
          )}" />
        </div>
        <label class="switch-row">
          <span>修改后自动同步</span>
          <input type="checkbox" id="wd-autosync" ${w.autoSync ? "checked" : ""} />
        </label>
        <div class="field">
          <label>定时检查间隔（分钟；填 0 关闭定时检查，填 1440 为每天一次）</label>
          <input
            class="input"
            type="number"
            id="wd-interval-mins"
            min="0"
            max="10080"
            step="1"
            value="${w.syncIntervalSecs === 0 ? 0 : Math.max(1, Math.round((w.syncIntervalSecs || 900) / 60))}"
            placeholder="0 表示关闭定时检查"
          />
          <div class="row-wrap" style="margin-top:6px">
            <button type="button" class="btn sm" data-wd-preset-mins="0">关闭定时 (0)</button>
            <button type="button" class="btn sm" data-wd-preset-mins="15">15 分钟</button>
            <button type="button" class="btn sm" data-wd-preset-mins="60">1 小时</button>
            <button type="button" class="btn sm" data-wd-preset-mins="1440">每天一次 (1440)</button>
          </div>
          <div class="hint" style="margin-top:4px">已启用轻量指纹探测，无改动时不会上传文件。</div>
        </div>
      </div>
      <div class="row-wrap">
        <button class="btn sm" id="wd-test-btn">测试连接</button>
        <button class="btn sm primary" id="wd-sync-btn">立即双向同步</button>
        <button class="btn sm" id="wd-export-btn" title="将当前 WebDAV 配置复制到剪贴板">导出到剪贴板</button>
        <button class="btn sm" id="wd-import-btn" title="从剪贴板或粘贴导入 WebDAV 配置">导入配置</button>
      </div>
      ${
        state.showWebDavImportBox
          ? `<div class="settings-card">
              <div class="field">
                <label>粘贴导出的 WebDAV 配置文本（JSON）</label>
                <textarea
                  class="textarea"
                  id="wd-import-textarea"
                  placeholder='粘贴从另一台设备导出的 {"type":"quicktodo-webdav", ...}'
                  style="min-height:84px;font-family:Consolas,monospace;font-size:12px"
                ></textarea>
              </div>
              <div class="row-wrap">
                <button class="btn sm primary" id="wd-import-apply-btn">确认导入</button>
                <button class="btn sm" id="wd-import-cancel-btn">取消</button>
              </div>
            </div>`
          : ""
      }
      ${
        state.webdavTestMsg
          ? `<div class="hint" style="color:var(--accent)">${escapeHtml(
              state.webdavTestMsg
            )}</div>`
          : ""
      }
      <div class="hint">三方合并同步，云端 todos.json 仅保存当前真实待办与吃药计划（同步生成可读 todos.md）。</div>
    `;
  }

  return `
    <div class="modal-backdrop" id="settings-backdrop" data-settings-tab="${state.settingsTab}">
      <div class="modal">
        <div class="modal-header">
          <span>设置</span>
          <button class="icon-btn" id="close-settings-btn">${icons.close}</button>
        </div>
        ${tabsHtml}
        <div class="modal-body">
          ${bodyHtml}
        </div>
        <div class="modal-footer">
          <span class="hint">QuickTodo v1.8.7</span>
          <div class="row-wrap">
            <button class="btn" id="settings-cancel-btn">取消</button>
            <button class="btn primary" id="settings-save-btn">保存设置</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function formatDeletedTime(utcIso: string): string {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function renderRenameTagModal(): string {
  if (!state.renamingTag) return "";
  const oldTag = state.renamingTag;
  const affectedCount = state.todos.filter((t) =>
    t.tags.includes(oldTag)
  ).length;
  return `
    <div class="modal-backdrop" id="rename-tag-backdrop">
      <div class="modal" style="max-width:360px">
        <div class="modal-header">
          <span>管理标签 #${escapeHtml(oldTag)}</span>
          <button class="icon-btn" id="close-rename-tag-btn">${icons.close}</button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label>重命名标签（不含 # 和空格）</label>
            <input
              class="input"
              id="rename-tag-input"
              value="${escapeHtml(oldTag)}"
              placeholder="输入新标签名"
              autocomplete="off"
            />
          </div>
          <div class="hint">将同步更新 ${affectedCount} 条关联待办；若目标标签已存在会自动合并。</div>
          ${
            state.confirmDeleteTag
              ? `<div class="hint" style="color:var(--danger);background:var(--danger-soft);padding:8px 10px;border-radius:var(--radius-sm)">确认删除标签 #${escapeHtml(
                  oldTag
                )}？将仅从 ${affectedCount} 条待办中移除该标签，待办内容本身不会被删除。</div>`
              : ""
          }
        </div>
        <div class="modal-footer">
          <button class="btn danger" id="rename-tag-delete-btn">${
            state.confirmDeleteTag ? "确认删除" : "删除标签"
          }</button>
          <div class="row-wrap">
            <button class="btn" id="rename-tag-cancel-btn">取消</button>
            <button class="btn primary" id="rename-tag-save-btn">保存</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderUpdateModal(): string {
  if (!state.showUpdateModal || !state.updateInfo) return "";
  const u = state.updateInfo;
  const sizeStr = formatFileSize(u.assetSize);
  const targetLabel = state.platform.isDesktop
    ? "立即下载 Windows 新版"
    : "立即下载新版 APK";
  return `
    <div class="modal-backdrop" id="update-backdrop">
      <div class="modal" style="max-width:440px">
        <div class="modal-header">
          <span>🎉 发现新版本 v${escapeHtml(u.latestVersion)}</span>
          <button class="icon-btn" id="close-update-btn">${icons.close}</button>
        </div>
        <div class="modal-body">
          <div class="update-version-row">
            <span class="tag-pill">当前 v${escapeHtml(u.currentVersion)}</span>
            <span class="hint">→</span>
            <span class="tag-pill" style="background:var(--accent-soft);color:var(--accent);font-weight:700">最新 v${escapeHtml(
              u.latestVersion
            )}</span>
            ${
              u.assetName
                ? `<span class="hint">${escapeHtml(u.assetName)}${
                    sizeStr ? ` · ${escapeHtml(sizeStr)}` : ""
                  }</span>`
                : ""
            }
          </div>
          ${
            u.releaseNotes
              ? `<div class="update-notes">${renderMarkdownHtml(
                  u.releaseNotes
                )}</div>`
              : `<div class="hint">点击下方按钮即可通过浏览器下载最新安装包。</div>`
          }
        </div>
        <div class="modal-footer">
          <button class="btn sm" id="update-open-release-btn">Release 页面</button>
          <div class="row-wrap">
            <button class="btn sm" id="update-later-btn">稍后再说</button>
            <button class="btn sm primary" id="update-download-btn">${targetLabel}</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderTrashModal(): string {
  if (!state.showTrash) return "";
  return `
    <div class="modal-backdrop" id="trash-backdrop">
      <div class="modal">
        <div class="modal-header">
          <span>最近删除 (${state.trash.length})</span>
          <button class="icon-btn" id="close-trash-btn">${icons.close}</button>
        </div>
        <div class="modal-body">
          <div class="hint">仅保存在本机，自动保留最近 30 天，绝不同步到云端 WebDAV。</div>
          ${
            state.trash.length === 0
              ? `<div class="empty-state" style="padding:28px 12px">最近删除为空</div>`
              : state.trash
                  .map(
                    (entry) => `
                  <div class="trash-card">
                    <div class="trash-body">
                      <div class="trash-title">${escapeHtml(entry.item.title)}</div>
                      ${
                        entry.item.note
                          ? `<div class="todo-note">${escapeHtml(entry.item.note)}</div>`
                          : ""
                      }
                      <div class="trash-meta">删除于 ${escapeHtml(
                        formatDeletedTime(entry.deletedAt)
                      )}</div>
                    </div>
                    <div class="row-wrap" style="flex-shrink:0">
                      <button class="btn sm primary" data-trash-restore="${escapeHtml(
                        entry.item.id
                      )}">恢复</button>
                      <button class="mini-btn danger" data-trash-purge="${escapeHtml(
                        entry.item.id
                      )}" title="彻底删除">${icons.trash}</button>
                    </div>
                  </div>
                `
                  )
                  .join("")
          }
        </div>
        <div class="modal-footer">
          ${
            state.trash.length > 0
              ? `<button class="btn sm danger" id="trash-clear-all-btn">一键清空</button>`
              : `<span></span>`
          }
          <button class="btn sm" id="trash-done-btn">关闭</button>
        </div>
      </div>
    </div>
  `;
}

function renderMarkdownModal(): string {
  if (!state.showMarkdown) return "";
  return `
    <div class="modal-backdrop" id="md-backdrop">
      <div class="modal">
        <div class="modal-header">
          <span>todos.md 预览</span>
          <button class="icon-btn" id="close-md-btn">${icons.close}</button>
        </div>
        <div class="modal-body">
          <div class="hint">每次保存都会自动同步导出此 Markdown 文件；直接编辑待办行也会被自动合并回来。</div>
          <pre class="md-preview">${escapeHtml(state.markdownContent)}</pre>
        </div>
        <div class="modal-footer">
          ${
            state.platform.isDesktop
              ? `<button class="btn sm" id="md-open-dir-btn">打开所在文件夹</button>`
              : `<span></span>`
          }
          <div class="row-wrap">
            <button class="btn sm primary" id="md-copy-btn">复制 Markdown</button>
            <button class="btn sm" id="md-done-btn">关闭</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

type CalendarAgendaEntry =
  | {
      kind: "todo";
      item: TodoItem;
      timeHHMM: string;
    }
  | {
      kind: "med-group";
      group: MedTimeGroup;
      timeHHMM: string;
    };

function getCalendarEntriesForDate(
  activeTimedTodos: TodoItem[],
  dateKey: string
): CalendarAgendaEntry[] {
  const entries: CalendarAgendaEntry[] = [];

  for (const item of activeTimedTodos) {
    if (
      item.reminderAt &&
      todoOccursOnDate(item.reminderAt, item.repeatRule, dateKey)
    ) {
      entries.push({
        kind: "todo",
        item,
        timeHHMM: formatHHMM(item.reminderAt) || "--:--",
      });
    }
  }

  for (const group of buildMedTimeGroups(dateKey)) {
    entries.push({
      kind: "med-group",
      group,
      timeHHMM: group.slot,
    });
  }

  entries.sort((a, b) => a.timeHHMM.localeCompare(b.timeHHMM));
  return entries;
}

function renderCalendarBoard(): string {
  const year = state.calYear;
  const month = state.calMonth;
  const todayKey = toDateKey(new Date());
  const hasEnabledMeds = state.medications.some((m) => m.enabled);

  const activeTimedTodos = state.todos.filter(
    (t) => !t.isCompleted && Boolean(t.reminderAt)
  );

  const firstOfMonth = new Date(year, month, 1);
  const firstDow = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - firstDow);

  const cells: string[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i
    );
    const key = toDateKey(d);
    const isOther = d.getMonth() !== month;
    const isToday = key === todayKey;
    const isSelected = key === state.calSelectedDate;

    const entries = getCalendarEntriesForDate(activeTimedTodos, key);
    const todoEntries = entries.filter((e) => e.kind === "todo");
    const medEntries = entries.filter((e) => e.kind === "med-group");
    const dots: string[] = [];

    if (todoEntries.length > 0) {
      const hasOneOff = todoEntries.some((e) => !e.item.repeatRule);
      dots.push(`<span class="cal-dot ${hasOneOff ? "" : "repeat"}"></span>`);
    }

    // Medication dots are opt-in (off by default) so daily meds don't clutter every day of the month
    if (state.calShowMedDots && medEntries.length > 0) {
      if (key <= todayKey) {
        const allMedDone = medEntries.every((e) => e.group.allDone);
        const anyMedOverdue = medEntries.some((e) => e.group.overdue);
        if (allMedDone) {
          dots.push(`<span class="cal-dot done"></span>`);
        } else if (anyMedOverdue) {
          dots.push(`<span class="cal-dot missed"></span>`);
        } else {
          dots.push(`<span class="cal-dot med-scheduled"></span>`);
        }
      } else {
        dots.push(`<span class="cal-dot med-scheduled"></span>`);
      }
    }

    const dotsHtml = dots.join("");

    cells.push(`
      <button
        class="cal-day ${isOther ? "other-month" : ""} ${
      isToday ? "today" : ""
    } ${isSelected ? "selected" : ""}"
        data-cal-date="${key}"
      >
        <span class="cal-day-num">${d.getDate()}</span>
        <span class="cal-dots">${dotsHtml}</span>
      </button>
    `);
  }

  const dayEntries = getCalendarEntriesForDate(
    activeTimedTodos,
    state.calSelectedDate
  );

  const [sy, sm, sd] = state.calSelectedDate.split("-").map(Number);
  const selDateObj = new Date(sy, sm - 1, sd);
  const weekNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const dayLabel = `${sm}月${sd}日 ${weekNames[selDateObj.getDay()]}`;

  const isFutureDay = state.calSelectedDate > todayKey;
  const medGroups = dayEntries.filter((e) => e.kind === "med-group");
  const medDone = medGroups.filter((e) => e.group.allDone).length;

  const agendaHtml =
    dayEntries.length === 0
      ? `<div class="empty-state" style="padding:26px 16px">这天暂无定时安排<br/>点右上角「+ 当日新建」可快速添加提醒</div>`
      : dayEntries
          .map((entry) => {
            if (entry.kind === "med-group") {
              const g = entry.group;
              const idsCsv = g.meds.map((m) => m.id).join(",");
              const slotKey = `${state.calSelectedDate}|${g.slot}`;
              const isExpanded = state.calExpandedMedSlot === slotKey;
              const statusHtml = isFutureDay
                ? `<span class="cal-med-status upcoming">💊 计划服药 · ${g.meds.length} 种</span>`
                : g.allDone
                ? `<span class="dosage-pill">✓ 已全部服用</span>`
                : g.overdue
                ? `<span class="rem-pill overdue">未打卡${
                    g.meds.length > 1 ? ` (${g.doneCount}/${g.meds.length})` : ""
                  }</span>`
                : `<span class="repeat-pill">💊 吃药提醒${
                    g.meds.length > 1 ? ` (${g.doneCount}/${g.meds.length})` : ""
                  }</span>`;

              const medRowsHtml = g.meds
                .map((m) => {
                  const checkedAt =
                    m.checkins?.[state.calSelectedDate]?.[g.slot] || "";
                  const isChecked = Boolean(checkedAt);
                  const repShort =
                    m.repeatRule && m.repeatRule !== "daily"
                      ? repeatRuleText(m.repeatRule)
                      : "";
                  return `
                    <div class="cal-med-row ${isChecked ? "done" : ""}">
                      ${
                        !isFutureDay
                          ? `<button
                              class="cal-med-mini-check ${isChecked ? "checked" : ""}"
                              data-med-toggle-one="${escapeHtml(m.id)}"
                              data-med-slot="${escapeHtml(g.slot)}"
                              data-med-date="${escapeHtml(state.calSelectedDate)}"
                              title="${isChecked ? "点击撤销此药打卡" : "单独打卡此药"}"
                            >${isChecked ? icons.check : ""}</button>`
                          : `<span class="cal-med-bullet" aria-hidden="true"></span>`
                      }
                      <div class="cal-med-row-content">
                        <span class="cal-med-name">${escapeHtml(m.name)}</span>
                        ${
                          m.dosage
                            ? `<span class="cal-med-dose">${escapeHtml(
                                m.dosage
                              )}</span>`
                            : ""
                        }
                        ${
                          repShort
                            ? `<span class="cal-med-cycle">${escapeHtml(
                                repShort
                              )}</span>`
                            : ""
                        }
                        ${
                          m.note
                            ? `<span class="cal-med-note">${escapeHtml(
                                m.note
                              )}</span>`
                            : ""
                        }
                        ${
                          isChecked && !isFutureDay
                            ? `<span class="cal-med-checked-at">${escapeHtml(
                                checkedAt
                              )} 已服</span>`
                            : ""
                        }
                      </div>
                    </div>
                  `;
                })
                .join("");

              const detailDrawerHtml = isExpanded
                ? `
                  <div class="cal-med-detail">
                    ${g.meds
                      .map((m) => {
                        const repLabel = repeatRuleText(m.repeatRule) || "每天";
                        const anchorStr =
                          medRuleNeedsAnchor(m.repeatRule) && m.startDate
                            ? ` · 起 ${m.startDate}`
                            : "";
                        return `
                          <div class="cal-med-detail-item">
                            <div class="cal-med-detail-name">
                              <strong>${escapeHtml(m.name)}</strong>${
                          m.dosage ? ` · ${escapeHtml(m.dosage)}` : ""
                        }
                            </div>
                            <div class="cal-med-detail-meta">
                              <span>每日时段：${escapeHtml(
                                m.dailyTimes.join(" / ")
                              )}</span>
                              <span>周期：${escapeHtml(repLabel)}${escapeHtml(
                          anchorStr
                        )}</span>
                              ${
                                m.note
                                  ? `<span>备注：${escapeHtml(m.note)}</span>`
                                  : ""
                              }
                            </div>
                          </div>
                        `;
                      })
                      .join("")}
                    <div class="cal-med-detail-foot">
                      <span class="hint">点卡片可收起详情</span>
                      <button
                        class="text-btn"
                        data-med-edit="${escapeHtml(g.meds[0]?.id ?? "")}"
                      >编辑吃药计划</button>
                    </div>
                  </div>
                `
                : "";

              return `
                <div class="cal-agenda-card cal-med-card ${
                  g.allDone ? "completed" : ""
                } ${isExpanded ? "expanded" : ""}" data-cal-med-toggle="${escapeHtml(
                slotKey
              )}">
                  <div class="cal-med-head">
                    <div class="cal-med-head-left">
                      <span class="cal-item-time" ${
                        g.overdue ? `style="color:var(--danger)"` : ""
                      }>${escapeHtml(g.slot)}</span>
                      ${statusHtml}
                    </div>
                    <div class="cal-med-head-right">
                      ${
                        !isFutureDay
                          ? `<button
                              class="cal-med-batch-btn ${g.allDone ? "done" : ""}"
                              data-med-batch-ids="${escapeHtml(idsCsv)}"
                              data-med-batch-slot="${escapeHtml(g.slot)}"
                              data-med-batch-date="${escapeHtml(
                                state.calSelectedDate
                              )}"
                              data-med-batch-next="${g.allDone ? "0" : "1"}"
                              title="${
                                g.allDone
                                  ? "已全服，点击撤销"
                                  : "一键打卡该时段全部药品"
                              }"
                            >${
                              g.allDone
                                ? "✓ 已服"
                                : g.meds.length > 1
                                ? "全服"
                                : "打卡"
                            }</button>`
                          : ""
                      }
                      <span class="cal-med-chev" title="${
                        isExpanded ? "收起详情" : "查看详情"
                      }">${isExpanded ? "▾" : "▸"}</span>
                    </div>
                  </div>
                  <div class="cal-med-items">
                    ${medRowsHtml}
                  </div>
                  ${detailDrawerHtml}
                </div>
              `;
            }

            const { item, timeHHMM } = entry;
            const repTxt = repeatRuleText(item.repeatRule);
            return `
              <div class="todo-card cal-todo-card ${item.isPinned ? "pinned" : ""}">
                <span class="cal-item-time">${escapeHtml(timeHHMM)}</span>
                <button
                  class="check-btn"
                  data-action="toggle"
                  data-id="${escapeHtml(item.id)}"
                  title="${repTxt ? "完成今日打卡并顺延" : "标记完成"}"
                ></button>
                <div class="todo-body" data-action="edit" data-id="${escapeHtml(
                  item.id
                )}">
                  <div class="todo-title cal-todo-title">${escapeHtml(
                    item.title
                  )}</div>
                  ${
                    item.note
                      ? `<div class="todo-note cal-todo-note">${escapeHtml(
                          formatNotePreview(item.note)
                        )}</div>`
                      : ""
                  }
                  ${
                    repTxt || item.tags.length > 0
                      ? `<div class="todo-meta">
                          ${
                            repTxt
                              ? `<span class="repeat-pill">🔁 ${escapeHtml(
                                  repTxt
                                )}</span>`
                              : ""
                          }
                          ${item.tags
                            .map(
                              (t) =>
                                `<span class="tag-pill">#${escapeHtml(t)}</span>`
                            )
                            .join("")}
                        </div>`
                      : ""
                  }
                </div>
              </div>
            `;
          })
          .join("");

  return `
    <main class="cal-wrap" id="cal-board">
      <div class="cal-card">
        <div class="cal-header">
          <span class="cal-month-title">${year}年${month + 1}月</span>
          <div class="cal-nav">
            ${
              hasEnabledMeds
                ? `<button class="cal-med-toggle ${
                    state.calShowMedDots ? "active" : ""
                  }" id="cal-med-dots-btn" title="${
                    state.calShowMedDots
                      ? "隐藏月历吃药圆点"
                      : "在月历上显示吃药状态圆点"
                  }">💊 标记</button>`
                : ""
            }
            <button class="btn sm" id="cal-prev-btn">‹</button>
            <button class="btn sm" id="cal-today-btn">今天</button>
            <button class="btn sm" id="cal-next-btn">›</button>
          </div>
        </div>
        <div class="cal-weekdays">
          <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
        </div>
        <div class="cal-grid">
          ${cells.join("")}
        </div>
        ${
          state.calShowMedDots && hasEnabledMeds
            ? `<div class="cal-legend">
                <span><i class="cal-dot"></i>待办</span>
                <span><i class="cal-dot repeat"></i>重复</span>
                <span><i class="cal-dot done"></i>已全服</span>
                <span><i class="cal-dot med-scheduled"></i>待服</span>
                <span><i class="cal-dot missed"></i>未服</span>
              </div>`
            : ""
        }
      </div>

      <div class="cal-agenda-head">
        <div class="cal-agenda-title-wrap">
          <span class="cal-agenda-title">${dayLabel} · ${dayEntries.length} 项安排</span>
          ${
            medGroups.length > 0
              ? `<span class="cal-agenda-sub">${
                  isFutureDay
                    ? `吃药 ${medGroups.length} 顿`
                    : `吃药 ${medDone}/${medGroups.length} 顿`
                }</span>`
              : ""
          }
        </div>
        <button class="btn sm primary cal-add-btn" id="cal-add-day-btn">+ 当日新建</button>
      </div>

      <div id="todo-list" style="display:flex;flex-direction:column;gap:8px">
        ${agendaHtml}
      </div>
    </main>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  const prevListScrollTop =
    document.getElementById("todo-list")?.scrollTop ?? 0;
  const prevCalScrollTop =
    document.getElementById("cal-board")?.scrollTop ?? 0;
  const prevDetailScrollEl = document.querySelector(
    ".detail-scroll"
  ) as HTMLElement | null;
  const prevDetailScrollTop = prevDetailScrollEl?.scrollTop ?? 0;
  const hadDetailPage = Boolean(document.getElementById("detail-page"));
  const prevModalScrolls = new Map<string, number>();
  document
    .querySelectorAll<HTMLElement>(".modal-backdrop[id]")
    .forEach((backdrop) => {
      const body = backdrop.querySelector<HTMLElement>(".modal-body");
      if (body && body.scrollTop > 0) {
        prevModalScrolls.set(backdrop.id, body.scrollTop);
      }
    });
  const prevSettingsTabAttr =
    document.getElementById("settings-backdrop")?.dataset.settingsTab ?? null;

  const prevQuickInput = document.getElementById(
    "quick-input"
  ) as HTMLTextAreaElement | null;
  const quickDraft = prevQuickInput ? prevQuickInput.value : "";
  const activeElId = document.activeElement?.id ?? "";
  const quickSelStart =
    activeElId === "quick-input" && prevQuickInput
      ? prevQuickInput.selectionStart
      : null;
  const searchSelStart =
    activeElId === "search-input"
      ? (document.activeElement as HTMLInputElement).selectionStart
      : null;

  const tags = collectAllTags();
  if (
    state.selectedTag !== "__all__" &&
    state.selectedTag !== "__reminder__" &&
    !tags.includes(state.selectedTag)
  ) {
    const existsAnywhere = state.todos.some((t) =>
      t.tags.includes(state.selectedTag)
    );
    if (existsAnywhere) {
      tags.push(state.selectedTag);
    } else {
      state.selectedTag = "__all__";
    }
  }

  const contextTag = getActiveContextTag();
  const { pinned, pending, completed } = getFilteredTodos();
  const totalActive = state.todos.filter((t) => !t.isCompleted).length;
  const totalReminders = state.todos.filter(
    (t) => !t.isCompleted && Boolean(t.reminderAt)
  ).length;
  const stagedRemLabel = formatReminderLabel(state.quickReminderAt);
  const medCardHtml = renderMedicationCard();

  root.innerHTML = `
    <div class="shell ${state.platform.isDesktop ? "desktop-mode" : "mobile-mode"}">
      <header class="topbar" ${state.platform.isDesktop ? "data-tauri-drag-region" : ""}>
        <div class="brand" ${state.platform.isDesktop ? "data-tauri-drag-region" : ""}>
          <span class="brand-dot">${icons.check}</span>
          <span>QuickTodo</span>
        </div>
        <div class="topbar-actions">
          <button class="icon-btn ${
            state.medManager ? "active" : ""
          }" id="btn-meds" title="吃药计划管理">
            ${icons.pill}
          </button>
          <button class="icon-btn ${
            state.viewMode === "calendar" ? "active" : ""
          }" id="btn-view-mode" title="${
            state.viewMode === "calendar" ? "返回清单视图" : "日历看板"
          }">
            ${state.viewMode === "calendar" ? icons.list : icons.calendar}
          </button>
          ${
            state.platform.isDesktop
              ? `<button class="icon-btn ${
                  state.settings.alwaysOnTop ? "active" : ""
                }" id="btn-topmost" title="${
                  state.settings.alwaysOnTop ? "取消窗口置顶" : "窗口置顶"
                }">${icons.pin}</button>`
              : ""
          }
          <button class="icon-btn ${state.syncing ? "spinning" : ""}" id="btn-sync" title="立即同步 WebDAV">
            ${icons.sync}
          </button>
          <button class="icon-btn" id="btn-settings" title="设置">
            ${icons.settings}
          </button>
          ${
            state.platform.isDesktop
              ? `<button class="icon-btn" id="btn-hide" title="隐藏到托盘 (Esc)">${icons.close}</button>`
              : ""
          }
        </div>
      </header>

      ${
        state.updateInfo?.hasUpdate &&
        state.dismissedUpdateVersion !== state.updateInfo.latestVersion
          ? `
        <div class="update-banner">
          <div class="update-banner-left">
            <span>🎉 发现新版本 <strong>v${escapeHtml(
              state.updateInfo.latestVersion
            )}</strong></span>
          </div>
          <div class="update-banner-actions">
            <button class="btn sm primary" id="update-banner-download-btn">${
              state.platform.isDesktop ? "下载更新" : "下载 APK"
            }</button>
            <button class="btn sm" id="update-banner-detail-btn">详情</button>
            <button class="mini-btn" id="update-banner-dismiss-btn" title="暂不提醒">${
              icons.close
            }</button>
          </div>
        </div>
      `
          : ""
      }

      ${
        state.activeReminder
          ? `
        <div class="reminder-banner">
          <div class="reminder-banner-head">
            <span>⏰ 定时提醒到点了</span>
            <button class="mini-btn" id="rem-dismiss-btn">${icons.close}</button>
          </div>
          <div class="reminder-banner-title">${escapeHtml(
            state.activeReminder.title
          )}</div>
          <div class="reminder-banner-actions">
            <button class="btn sm primary" id="rem-done-btn">标记完成</button>
            <button class="btn sm" id="rem-snooze-btn">10分钟后再提醒</button>
          </div>
        </div>
      `
          : ""
      }

      ${
        state.activeMedReminder
          ? `
        <div class="reminder-banner">
          <div class="reminder-banner-head">
            <span>💊 ${escapeHtml(state.activeMedReminder.slot)} 该吃药啦${
              state.activeMedReminder.meds.length > 1
                ? `（共 ${state.activeMedReminder.meds.length} 种）`
                : ""
            }</span>
            <button class="mini-btn" id="med-rem-dismiss-btn">${icons.close}</button>
          </div>
          <div class="reminder-banner-title">${state.activeMedReminder.meds
            .map((m) =>
              escapeHtml(m.dosage ? `${m.name} · ${m.dosage}` : m.name)
            )
            .join("<br/>")}</div>
          <div class="reminder-banner-actions">
            <button class="btn sm primary" id="med-rem-done-btn">${
              state.activeMedReminder.meds.length > 1
                ? "✓ 全部已服 / 一键打卡"
                : "✓ 已服 / 打卡"
            }</button>
            <button class="btn sm" id="med-rem-close-btn">稍后</button>
          </div>
        </div>
      `
          : ""
      }

      ${
        state.viewMode === "calendar"
          ? renderCalendarBoard()
          : `
      <section class="composer-wrap">
        <div class="composer">
          <textarea
            id="quick-input"
            rows="1"
            enterkeyhint="${state.platform.isDesktop ? "done" : "enter"}"
            placeholder="${
              contextTag
                ? state.platform.isDesktop
                  ? `在 #${escapeHtml(contextTag)} 下随手记… 回车保存`
                  : `在 #${escapeHtml(contextTag)} 下随手记… 点 + 保存`
                : state.platform.isDesktop
                ? "随手记一下… 回车保存，支持 #标签"
                : "随手记一下… 支持 #标签，点 + 保存"
            }"
            autocomplete="off"
          >${escapeHtml(quickDraft)}</textarea>
          <button
            class="mini-btn ${state.quickPinned ? "starred" : ""}"
            id="btn-quick-pin"
            title="新建时自动置顶"
          >${state.quickPinned ? icons.starFilled : icons.star}</button>
          <button
            class="mini-btn ${
              state.quickReminderAt || state.quickRepeatRule ? "starred" : ""
            }"
            id="btn-quick-rem"
            title="设置定时提醒"
          >${icons.bell}</button>
          <button class="composer-add-btn" id="btn-quick-add" title="添加 (Enter)">
            ${icons.plus}
          </button>
        </div>

        ${
          state.quickPinned || stagedRemLabel || state.quickRepeatRule
            ? `<div class="staged-meta">
                ${
                  state.quickPinned
                    ? `<span class="staged-pill" id="clear-staged-pin">★ 将置顶 ×</span>`
                    : ""
                }
                ${
                  state.quickRepeatRule
                    ? `<span class="staged-pill" id="clear-staged-repeat">🔁 ${escapeHtml(
                        repeatRuleText(state.quickRepeatRule)
                      )} ×</span>`
                    : ""
                }
                ${
                  stagedRemLabel
                    ? `<span class="staged-pill" id="clear-staged-rem">⏰ ${escapeHtml(
                        stagedRemLabel.text
                      )} ×</span>`
                    : ""
                }
              </div>`
            : ""
        }

        ${
          state.showQuickReminderPopover
            ? `
          <div class="popover" id="quick-rem-popover">
            <div class="popover-title">设置提醒时间</div>
            <div class="preset-grid">
              <button class="preset-btn" data-quick-preset="15m">15 分钟后</button>
              <button class="preset-btn" data-quick-preset="1h">1 小时后</button>
              <button class="preset-btn" data-quick-preset="today18">今天 18:00</button>
              <button class="preset-btn" data-quick-preset="tomorrow9">明天 09:00</button>
            </div>
            <input
              class="input"
              type="datetime-local"
              id="quick-rem-custom"
              value="${escapeHtml(toLocalDatetimeInput(state.quickReminderAt))}"
            />
            <select class="input" id="quick-repeat-select">
              <option value="" ${!state.quickRepeatRule ? "selected" : ""}>不重复</option>
              <option value="daily" ${state.quickRepeatRule === "daily" ? "selected" : ""}>🔁 每天</option>
              <option value="every" ${parseEveryNDays(state.quickRepeatRule) !== null ? "selected" : ""}>🔁 每 N 天</option>
              <option value="weekdays" ${state.quickRepeatRule === "weekdays" ? "selected" : ""}>🔁 工作日</option>
              <option value="weekly" ${state.quickRepeatRule === "weekly" ? "selected" : ""}>🔁 每周</option>
              <option value="monthly" ${state.quickRepeatRule === "monthly" ? "selected" : ""}>🔁 每月</option>
            </select>
            ${
              parseEveryNDays(state.quickRepeatRule) !== null
                ? `
            <div class="interval-inline">
              <span>每</span>
              <input
                class="input interval-num-input"
                type="number"
                min="2"
                max="365"
                step="1"
                id="quick-repeat-days"
                value="${state.quickRepeatDays}"
              />
              <span>天</span>
              <button type="button" class="unit-chip ${state.quickRepeatDays === 2 ? "active" : ""}" data-quick-interval="2">隔天</button>
              <button type="button" class="unit-chip ${state.quickRepeatDays === 3 ? "active" : ""}" data-quick-interval="3">每3天</button>
            </div>
            `
                : ""
            }
            <div class="row">
              <button class="btn sm" id="quick-rem-clear">清除</button>
              <button class="btn sm primary" id="quick-rem-apply">确定</button>
            </div>
          </div>
        `
            : ""
        }
      </section>

      <section class="filter-bar">
        <div class="search-row">
          <div class="search-box">
            ${icons.search}
            <input
              id="search-input"
              type="text"
              value="${escapeHtml(state.searchQuery)}"
              placeholder="搜索待办、药品或标签…"
            />
            ${
              state.searchQuery
                ? `<button class="search-clear" id="btn-search-clear">×</button>`
                : ""
            }
          </div>
          <button
            class="sort-btn ${state.sortMode === "created_asc" ? "active" : ""}"
            id="btn-sort-mode"
            title="${
              state.sortMode === "created_asc"
                ? "当前：按创建时间正序（最早在前），点击切换最新在前"
                : "当前：按创建时间倒序（最新在前），点击切换最早在前"
            }"
          >${state.sortMode === "created_asc" ? "创建 ↑" : "创建 ↓"}</button>
        </div>
        <div class="chips">
          <button class="chip ${
            state.selectedTag === "__all__" ? "active" : ""
          }" data-tag="__all__">全部 (${totalActive})</button>
          ${
            totalReminders > 0
              ? `<button class="chip ${
                  state.selectedTag === "__reminder__" ? "active" : ""
                }" data-tag="__reminder__">⏰ 提醒 (${totalReminders})</button>`
              : ""
          }
          ${tags
            .map((tag) => {
              const isActive = state.selectedTag === tag;
              return `<button class="chip ${
                isActive ? "active" : ""
              }" data-tag="${escapeHtml(tag)}" title="${
                state.platform.isDesktop
                  ? "双击管理标签（重命名 / 删除）"
                  : "长按管理标签（重命名 / 删除）"
              }">#${escapeHtml(tag)}</button>`;
            })
            .join("")}
        </div>
      </section>

      <main class="list-scroll" id="todo-list">
        ${medCardHtml}

        ${
          pinned.length > 0
            ? `<div class="section-label"><span>★ 置顶 (${pinned.length})</span></div>
               ${pinned.map(renderTodoCard).join("")}`
            : ""
        }

        ${
          pending.length > 0
            ? `${
                pinned.length > 0 || medCardHtml
                  ? `<div class="section-label"><span>待办 (${pending.length})</span></div>`
                  : ""
              }
              ${pending.map(renderTodoCard).join("")}`
            : ""
        }

        ${
          pinned.length === 0 && pending.length === 0 && !medCardHtml
            ? `<div class="empty-state">
                ${
                  state.searchQuery || state.selectedTag !== "__all__"
                    ? "没有匹配的待办事项"
                    : "目前很清净 ✨<br/>想到什么想做的事，直接在上面随手记一下吧"
                }
              </div>`
            : ""
        }

        ${
          completed.length > 0
            ? `
          <div class="completed-toggle">
            <button class="completed-toggle-btn ${
              state.showCompleted ? "open" : ""
            }" id="btn-toggle-completed">
              ${icons.chevron}
              <span>已完成 (${completed.length})</span>
            </button>
            <button class="text-btn" id="btn-clear-completed">清空</button>
          </div>
          ${state.showCompleted ? completed.map(renderTodoCard).join("") : ""}
        `
            : ""
        }
      </main>
      `
      }

      <footer class="footer">
        <div class="footer-left">
          <span class="footer-sync">${escapeHtml(state.syncStatusText)}</span>
          <button class="footer-trash-btn" id="btn-open-trash" title="查看本地最近删除（保留30天）">
            最近删除${state.trash.length > 0 ? ` (${state.trash.length})` : ""}
          </button>
        </div>
        <span>${
          state.platform.isDesktop
            ? `${escapeHtml(state.settings.globalShortcut || "Alt+Q")} 呼出 · Esc 隐藏`
            : `待办 ${totalActive} 项`
        }</span>
      </footer>

      ${renderMedModal()}
      ${renderEditModal()}
      ${renderRenameTagModal()}
      ${renderSettingsModal()}
      ${renderMarkdownModal()}
      ${renderTrashModal()}
      ${renderUpdateModal()}
    </div>
  `;

  bindEvents();
  detailAnimateIn = false;
  renderToastOnly();

  const nextListEl = document.getElementById("todo-list");
  if (nextListEl && prevListScrollTop > 0) {
    nextListEl.scrollTop = prevListScrollTop;
  }
  const nextCalEl = document.getElementById("cal-board");
  if (nextCalEl && prevCalScrollTop > 0) {
    nextCalEl.scrollTop = prevCalScrollTop;
  }
  if (hadDetailPage && state.editingId) {
    const nextDetailScroll = document.querySelector(
      ".detail-scroll"
    ) as HTMLElement | null;
    if (nextDetailScroll && prevDetailScrollTop > 0) {
      nextDetailScroll.scrollTop = prevDetailScrollTop;
    }
  }
  prevModalScrolls.forEach((scrollTop, backdropId) => {
    if (
      backdropId === "settings-backdrop" &&
      prevSettingsTabAttr !== null &&
      prevSettingsTabAttr !== state.settingsTab
    ) {
      return;
    }
    const body = document
      .getElementById(backdropId)
      ?.querySelector<HTMLElement>(".modal-body");
    if (body) {
      body.scrollTop = scrollTop;
    }
  });

  const quickEl = document.getElementById(
    "quick-input"
  ) as HTMLTextAreaElement | null;
  autoResizeQuickInput(quickEl);
  if (activeElId === "quick-input" && quickEl) {
    quickEl.focus();
    if (quickSelStart !== null) {
      quickEl.setSelectionRange(quickSelStart, quickSelStart);
    }
  } else if (activeElId === "search-input") {
    const searchEl = document.getElementById(
      "search-input"
    ) as HTMLInputElement | null;
    if (searchEl) {
      searchEl.focus();
      if (searchSelStart !== null) {
        searchEl.setSelectionRange(searchSelStart, searchSelStart);
      }
    }
  }
}

function bindEvents() {
  // Topbar: Pill / Medication manager entry
  document.getElementById("btn-meds")?.addEventListener("click", () => {
    openMedManager({ appendNew: state.medications.length === 0 });
  });

  // Topbar: Calendar view toggle
  document.getElementById("btn-view-mode")?.addEventListener("click", () => {
    state.viewMode = state.viewMode === "calendar" ? "list" : "calendar";
    state.showQuickReminderPopover = false;
    render();
    if (state.viewMode === "list" && state.platform.isDesktop) {
      focusQuickInput();
    }
  });

  // Calendar controls
  document.getElementById("cal-med-dots-btn")?.addEventListener("click", () => {
    state.calShowMedDots = !state.calShowMedDots;
    render();
  });
  document.getElementById("cal-prev-btn")?.addEventListener("click", () => {
    if (state.calMonth === 0) {
      state.calYear -= 1;
      state.calMonth = 11;
    } else {
      state.calMonth -= 1;
    }
    render();
  });
  document.getElementById("cal-next-btn")?.addEventListener("click", () => {
    if (state.calMonth === 11) {
      state.calYear += 1;
      state.calMonth = 0;
    } else {
      state.calMonth += 1;
    }
    render();
  });
  document.getElementById("cal-today-btn")?.addEventListener("click", () => {
    const now = new Date();
    state.calYear = now.getFullYear();
    state.calMonth = now.getMonth();
    state.calSelectedDate = toDateKey(now);
    state.calExpandedMedSlot = null;
    render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-cal-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.calDate;
      if (!key) return;
      const [y, m] = key.split("-").map(Number);
      state.calYear = y;
      state.calMonth = m - 1;
      if (state.calSelectedDate !== key) {
        state.calExpandedMedSlot = null;
      }
      state.calSelectedDate = key;
      render();
    });
  });
  document
    .querySelectorAll<HTMLElement>("[data-cal-med-toggle]")
    .forEach((card) => {
      card.addEventListener("click", () => {
        const slotKey = card.dataset.calMedToggle || null;
        if (!slotKey) return;
        state.calExpandedMedSlot =
          state.calExpandedMedSlot === slotKey ? null : slotKey;
        render();
      });
    });
  document.getElementById("cal-add-day-btn")?.addEventListener("click", () => {
    state.quickReminderAt = fromLocalDatetimeInput(
      `${state.calSelectedDate}T09:00`
    );
    state.viewMode = "list";
    state.showQuickReminderPopover = true;
    render();
    focusQuickInput();
  });

  document.getElementById("btn-topmost")?.addEventListener("click", async () => {
    try {
      const next = !state.settings.alwaysOnTop;
      state.settings.alwaysOnTop = await api.setAlwaysOnTop(next);
      render();
      showToast(next ? "已固定窗口置顶" : "已取消窗口置顶");
    } catch (err) {
      showToast(String(err));
    }
  });

  document.getElementById("btn-sync")?.addEventListener("click", () => {
    void triggerSync(false);
  });

  document.getElementById("btn-markdown")?.addEventListener("click", async () => {
    try {
      state.markdownContent = await api.getMarkdownPreview();
      state.showMarkdown = true;
      render();
    } catch (err) {
      showToast(String(err));
    }
  });

  document.getElementById("btn-theme")?.addEventListener("click", async () => {
    const next = state.settings.theme === "dark" ? "light" : "dark";
    state.settings.theme = next;
    applyTheme(next);
    render();
    try {
      await api.saveSettings(state.settings);
    } catch {
      // ignore
    }
  });

  document.getElementById("btn-settings")?.addEventListener("click", () => {
    openSettingsModal("general");
  });

  document.getElementById("btn-hide")?.addEventListener("click", () => {
    void api.hideMainWindow();
  });

  // Update Banner Events
  document
    .getElementById("update-banner-download-btn")
    ?.addEventListener("click", () => {
      const url = state.updateInfo?.downloadUrl || state.updateInfo?.releaseUrl;
      if (url) {
        showToast("正在打开下载链接…");
        void openUpdateDownload(url);
      }
    });
  document
    .getElementById("update-banner-detail-btn")
    ?.addEventListener("click", () => {
      state.showUpdateModal = true;
      render();
    });
  document
    .getElementById("update-banner-dismiss-btn")
    ?.addEventListener("click", () => {
      if (state.updateInfo) {
        state.dismissedUpdateVersion = state.updateInfo.latestVersion;
      }
      render();
    });

  // Update Details Modal Events
  if (state.showUpdateModal && state.updateInfo) {
    const closeUpdate = () => {
      state.showUpdateModal = false;
      render();
    };
    document
      .getElementById("close-update-btn")
      ?.addEventListener("click", closeUpdate);
    document
      .getElementById("update-later-btn")
      ?.addEventListener("click", closeUpdate);
    document
      .getElementById("update-backdrop")
      ?.addEventListener("click", (e) => {
        if (e.target === e.currentTarget) closeUpdate();
      });
    document
      .getElementById("update-open-release-btn")
      ?.addEventListener("click", () => {
        if (state.updateInfo?.releaseUrl) {
          void openUpdateDownload(state.updateInfo.releaseUrl, "Release 页面");
        }
      });
    document
      .getElementById("update-download-btn")
      ?.addEventListener("click", () => {
        const url =
          state.updateInfo?.downloadUrl || state.updateInfo?.releaseUrl;
        if (url) {
          showToast("正在打开下载链接…");
          void openUpdateDownload(url);
        }
      });
  }

  // Medication Reminder Banner
  document
    .getElementById("med-rem-dismiss-btn")
    ?.addEventListener("click", () => {
      state.activeMedReminder = null;
      render();
    });
  document
    .getElementById("med-rem-close-btn")
    ?.addEventListener("click", () => {
      state.activeMedReminder = null;
      render();
    });
  document.getElementById("med-rem-done-btn")?.addEventListener("click", () => {
    if (state.activeMedReminder) {
      const { meds, dateKey, slot } = state.activeMedReminder;
      void handleBatchMedSlot(
        meds.map((m) => m.id),
        dateKey,
        slot,
        true
      );
    }
  });

  // Regular Reminder Banner
  document.getElementById("rem-dismiss-btn")?.addEventListener("click", () => {
    state.activeReminder = null;
    render();
  });
  document.getElementById("rem-done-btn")?.addEventListener("click", () => {
    if (state.activeReminder) void handleToggleComplete(state.activeReminder.id);
  });
  document
    .getElementById("rem-snooze-btn")
    ?.addEventListener("click", async () => {
      if (!state.activeReminder) return;
      try {
        setTodosAndSyncAlarms(
          await api.snoozeReminder(state.activeReminder.id, 10)
        );
        state.activeReminder = null;
        render();
        showToast("已推迟 10 分钟再提醒");
        scheduleAutoSync();
      } catch (err) {
        showToast(String(err));
      }
    });

  // Medication Card Events (both in List and Calendar)
  document.getElementById("med-card-add-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    openMedManager();
  });
  document
    .getElementById("med-card-collapse-btn")
    ?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.medCardCollapsed = !state.medCardCollapsed;
      render();
    });
  document.getElementById("med-card-head")?.addEventListener("click", () => {
    state.medCardCollapsed = !state.medCardCollapsed;
    render();
  });
  document.getElementById("med-tab-today")?.addEventListener("click", () => {
    state.medCardTab = "today";
    render();
  });
  document.getElementById("med-tab-manage")?.addEventListener("click", () => {
    state.medCardTab = "manage";
    render();
  });

  document
    .querySelectorAll<HTMLElement>("[data-med-batch-ids]")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const ids = (btn.dataset.medBatchIds || "").split(",").filter(Boolean);
        const slot = btn.dataset.medBatchSlot || "";
        const dateKey = btn.dataset.medBatchDate || toDateKey(new Date());
        const checked = btn.dataset.medBatchNext === "1";
        if (ids.length > 0 && slot) {
          void handleBatchMedSlot(ids, dateKey, slot, checked);
        }
      });
    });

  document
    .querySelectorAll<HTMLElement>("[data-med-toggle-one]")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.medToggleOne || "";
        const slot = btn.dataset.medSlot || "";
        const dateKey = btn.dataset.medDate || toDateKey(new Date());
        if (id && slot) void handleToggleMedCheckin(id, dateKey, slot);
      });
    });

  document.querySelectorAll<HTMLElement>("[data-med-edit]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = el.dataset.medEdit;
      if (id) openMedManager({ expandId: id });
    });
  });

  // Quick Capture
  const quickInput = document.getElementById(
    "quick-input"
  ) as HTMLTextAreaElement | null;
  quickInput?.addEventListener("input", () => {
    autoResizeQuickInput(quickInput);
  });
  quickInput?.addEventListener("keydown", (e) => {
    if (
      state.platform.isDesktop &&
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing
    ) {
      e.preventDefault();
      void handleQuickAdd();
    }
  });

  document.getElementById("btn-quick-add")?.addEventListener("click", () => {
    void handleQuickAdd();
  });

  document.getElementById("btn-quick-pin")?.addEventListener("click", () => {
    state.quickPinned = !state.quickPinned;
    render();
    focusQuickInput();
  });

  document.getElementById("btn-quick-rem")?.addEventListener("click", () => {
    state.showQuickReminderPopover = !state.showQuickReminderPopover;
    render();
  });

  document.getElementById("clear-staged-pin")?.addEventListener("click", () => {
    state.quickPinned = false;
    render();
  });

  document.getElementById("clear-staged-rem")?.addEventListener("click", () => {
    state.quickReminderAt = null;
    render();
  });

  document
    .getElementById("clear-staged-repeat")
    ?.addEventListener("click", () => {
      state.quickRepeatRule = null;
      render();
    });

  const readQuickRepeatFromDom = (): RepeatRule => {
    const repSel = document.getElementById(
      "quick-repeat-select"
    ) as HTMLSelectElement | null;
    const daysEl = document.getElementById(
      "quick-repeat-days"
    ) as HTMLInputElement | null;
    if (daysEl && daysEl.value.trim()) {
      state.quickRepeatDays = clampIntervalDays(
        daysEl.value,
        state.quickRepeatDays || 2
      );
    }
    const val = repSel?.value ?? "";
    if (!val) return null;
    if (val === "every") {
      return makeEveryNDaysRule(state.quickRepeatDays || 2);
    }
    return val as RepeatRule;
  };

  document
    .getElementById("quick-repeat-select")
    ?.addEventListener("change", () => {
      const custom = document.getElementById(
        "quick-rem-custom"
      ) as HTMLInputElement | null;
      if (custom?.value) {
        state.quickReminderAt = fromLocalDatetimeInput(custom.value);
      }
      state.quickRepeatRule = readQuickRepeatFromDom();
      render();
    });

  document
    .getElementById("quick-repeat-days")
    ?.addEventListener("input", () => {
      state.quickRepeatRule = readQuickRepeatFromDom();
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-quick-interval]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const n = clampIntervalDays(btn.dataset.quickInterval || 2, 2);
        state.quickRepeatDays = n;
        state.quickRepeatRule = makeEveryNDaysRule(n);
        render();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-quick-preset]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.quickPreset as
          | "15m"
          | "1h"
          | "today18"
          | "tomorrow9";
        state.quickRepeatRule = readQuickRepeatFromDom();
        state.quickReminderAt = presetReminderIso(preset);
        state.showQuickReminderPopover = false;
        render();
        focusQuickInput();
      });
    });

  document.getElementById("quick-rem-clear")?.addEventListener("click", () => {
    state.quickReminderAt = null;
    state.quickRepeatRule = null;
    state.showQuickReminderPopover = false;
    render();
  });

  document.getElementById("quick-rem-apply")?.addEventListener("click", () => {
    const custom = document.getElementById(
      "quick-rem-custom"
    ) as HTMLInputElement | null;
    state.quickReminderAt = fromLocalDatetimeInput(custom?.value ?? "");
    state.quickRepeatRule = readQuickRepeatFromDom();
    state.showQuickReminderPopover = false;
    render();
    focusQuickInput();
  });

  // Search & Tags
  const searchInput = document.getElementById(
    "search-input"
  ) as HTMLInputElement | null;
  searchInput?.addEventListener("input", () => {
    state.searchQuery = searchInput.value;
    render();
  });

  document.getElementById("btn-search-clear")?.addEventListener("click", () => {
    state.searchQuery = "";
    render();
  });

  document.getElementById("btn-sort-mode")?.addEventListener("click", () => {
    const next: TodoSortMode =
      state.sortMode === "created_desc" ? "created_asc" : "created_desc";
    state.sortMode = next;
    state.settings.sortMode = next;
    saveSortMode(next);
    render();
    showToast(
      next === "created_asc"
        ? "按创建时间正序（最早在前）"
        : "按创建时间倒序（最新在前）"
    );
    void api.saveSettings(state.settings).catch(() => {});
  });

  const openManageTagModal = (tag: string) => {
    state.renamingTag = tag;
    state.confirmDeleteTag = false;
    render();
    window.requestAnimationFrame(() => {
      const inp = document.getElementById(
        "rename-tag-input"
      ) as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        inp.select();
      }
    });
  };

  document.querySelectorAll<HTMLButtonElement>(".chip").forEach((chip) => {
    const tag = chip.dataset.tag || "__all__";
    const isCustomTag = tag !== "__all__" && tag !== "__reminder__";
    let lpTimer: number | null = null;
    let lpTriggered = false;
    let lpStartX = 0;
    let lpStartY = 0;

    const clearLongPress = () => {
      if (lpTimer !== null) {
        window.clearTimeout(lpTimer);
        lpTimer = null;
      }
    };

    if (isCustomTag) {
      chip.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse") return;
        lpTriggered = false;
        lpStartX = e.clientX;
        lpStartY = e.clientY;
        clearLongPress();
        lpTimer = window.setTimeout(() => {
          lpTimer = null;
          lpTriggered = true;
          try {
            navigator.vibrate?.(18);
          } catch {
            // ignore
          }
          openManageTagModal(tag);
        }, 480);
      });
      chip.addEventListener("pointermove", (e) => {
        if (lpTimer === null) return;
        if (
          Math.abs(e.clientX - lpStartX) > 8 ||
          Math.abs(e.clientY - lpStartY) > 8
        ) {
          clearLongPress();
        }
      });
      chip.addEventListener("pointerup", clearLongPress);
      chip.addEventListener("pointercancel", clearLongPress);
      chip.addEventListener("pointerleave", clearLongPress);
      chip.addEventListener("contextmenu", (e) => {
        if (!state.platform.isDesktop) e.preventDefault();
      });
    }

    chip.addEventListener("click", () => {
      clearLongPress();
      if (lpTriggered) {
        lpTriggered = false;
        return;
      }
      if (state.platform.isDesktop && isCustomTag) {
        const now = Date.now();
        if (lastChipClickTag === tag && now - lastChipClickAt < 380) {
          lastChipClickTag = "";
          lastChipClickAt = 0;
          openManageTagModal(tag);
          return;
        }
        lastChipClickTag = tag;
        lastChipClickAt = now;
      } else {
        lastChipClickTag = "";
        lastChipClickAt = 0;
      }
      state.selectedTag = tag;
      render();
      if (state.platform.isDesktop) {
        focusQuickInput();
      }
    });
  });

  // Todo list actions
  const listEl = document.getElementById("todo-list");
  listEl?.querySelectorAll<HTMLElement>("[data-action]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const action = el.dataset.action;
      if (action === "remove-todo-tag") {
        const id = el.dataset.id;
        const tag = el.dataset.tag;
        if (id && tag) void handleRemoveTodoTag(id, tag);
        return;
      }
      if (action === "filter-tag") {
        const tag = el.dataset.tag;
        if (tag) {
          state.selectedTag = tag;
          render();
          focusQuickInput();
        }
        return;
      }
      const id = el.dataset.id;
      if (!id) return;
      if (action === "toggle") void handleToggleComplete(id);
      else if (action === "copy") void handleCopyTodoText(id);
      else if (action === "pin") void handleTogglePin(id);
      else if (action === "delete") void handleDelete(id);
      else if (action === "edit") {
        openTodoDetail(id, "view");
      }
    });
  });

  // Drag-and-drop reorder
  listEl
    ?.querySelectorAll<HTMLElement>(".todo-card[draggable='true']")
    .forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        draggedId = card.dataset.id || null;
        card.classList.add("dragging");
        e.dataTransfer?.setData("text/plain", draggedId || "");
      });
      card.addEventListener("dragend", () => {
        draggedId = null;
        card.classList.remove("dragging");
        listEl
          .querySelectorAll(".drag-over")
          .forEach((x) => x.classList.remove("drag-over"));
      });
      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (draggedId && draggedId !== card.dataset.id) {
          card.classList.add("drag-over");
        }
      });
      card.addEventListener("dragleave", () => {
        card.classList.remove("drag-over");
      });
      card.addEventListener("drop", (e) => {
        e.preventDefault();
        card.classList.remove("drag-over");
        const targetId = card.dataset.id;
        if (draggedId && targetId) {
          void handleDropReorder(draggedId, targetId);
        }
      });
    });

  // Completed toggle & clear
  document
    .getElementById("btn-toggle-completed")
    ?.addEventListener("click", () => {
      state.showCompleted = !state.showCompleted;
      render();
    });

  document
    .getElementById("btn-clear-completed")
    ?.addEventListener("click", async () => {
      try {
        setTodosAndSyncAlarms(await api.clearCompleted());
        await refreshTrash();
        render();
        showToast("已清空已完成事项（可在最近删除中恢复）");
        scheduleAutoSync();
      } catch (err) {
        showToast(String(err));
      }
    });

  document
    .getElementById("btn-open-trash")
    ?.addEventListener("click", async () => {
      await refreshTrash();
      state.showTrash = true;
      render();
    });

  // Batch Medication Manager Modal Events
  if (state.medManager) {
    const closeMgr = () => {
      state.medManager = null;
      render();
    };
    document.getElementById("close-med-btn")?.addEventListener("click", closeMgr);
    document.getElementById("med-mgr-cancel")?.addEventListener("click", closeMgr);
    document.getElementById("med-backdrop")?.addEventListener("click", (e) => {
      if (e.target === e.currentTarget) closeMgr();
    });

    // Live sync name/qty/unit input into header preview without full re-render
    const syncRowPreview = () => {
      captureExpandedMedRowFromDom();
      const mgr = state.medManager;
      if (!mgr || !mgr.expandedKey) return;
      const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
      if (!row) return;
      const head = document.querySelector<HTMLElement>(
        `[data-mgr-toggle="${row.tempKey}"]`
      );
      if (!head) return;
      const nameEl = head.querySelector(".med-mgr-row-name");
      const subEl = head.querySelector(".med-mgr-row-sub");
      if (nameEl) {
        const clean = row.name.trim();
        nameEl.textContent = clean || "未命名药品（点击编辑）";
        nameEl.classList.toggle("unnamed", !clean);
      }
      if (subEl) {
        const parts: string[] = [];
        const dose = formatDosage(row.doseQty, row.doseUnit);
        if (dose) parts.push(dose);
        if (row.dailyTimes.length > 0) parts.push(row.dailyTimes.join(" / "));
        if (row.repeatRule && row.repeatRule !== "daily") {
          const repLabel = repeatRuleText(row.repeatRule);
          if (medRuleNeedsAnchor(row.repeatRule) && row.startDate) {
            parts.push(`${repLabel}（起 ${row.startDate.slice(5)}）`);
          } else {
            parts.push(repLabel);
          }
        }
        if (!row.enabled) parts.push("已停用");
        subEl.textContent = parts.join(" · ") || "点击设置用量与提醒时间";
      }
      const previewEl = document.getElementById("med-mgr-schedule-preview");
      if (previewEl && medRuleNeedsAnchor(row.repeatRule)) {
        previewEl.textContent = `🗓 ${formatMedSchedulePreview(
          row.repeatRule,
          row.startDate || toDateKey(new Date()),
          3
        )}`;
      }
      document
        .querySelectorAll<HTMLButtonElement>("[data-mgr-interval]")
        .forEach((chip) => {
          chip.classList.toggle(
            "active",
            Number(chip.dataset.mgrInterval) === row.intervalDays
          );
        });
      document
        .querySelectorAll<HTMLButtonElement>("[data-mgr-start]")
        .forEach((chip) => {
          chip.classList.toggle("active", chip.dataset.mgrStart === row.startDate);
        });
    };

    ["med-mgr-name", "med-mgr-qty", "med-mgr-unit", "med-mgr-note"].forEach(
      (id) => {
        document.getElementById(id)?.addEventListener("input", syncRowPreview);
      }
    );
    document
      .getElementById("med-mgr-repeat")
      ?.addEventListener("change", () => {
        captureExpandedMedRowFromDom();
        render();
      });
    document
      .getElementById("med-mgr-interval")
      ?.addEventListener("input", syncRowPreview);
    document
      .getElementById("med-mgr-start-date")
      ?.addEventListener("input", syncRowPreview);
    document
      .getElementById("med-mgr-start-date")
      ?.addEventListener("change", syncRowPreview);
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-interval]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          captureExpandedMedRowFromDom();
          const mgr = state.medManager;
          if (!mgr || !mgr.expandedKey) return;
          const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
          if (!row) return;
          const n = clampIntervalDays(btn.dataset.mgrInterval || 2, 2);
          row.intervalDays = n;
          row.repeatRule = makeEveryNDaysRule(n);
          render();
        });
      });
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-start]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          captureExpandedMedRowFromDom();
          const mgr = state.medManager;
          if (!mgr || !mgr.expandedKey || !btn.dataset.mgrStart) return;
          const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
          if (!row) return;
          row.startDate = btn.dataset.mgrStart;
          render();
        });
      });
    document
      .getElementById("med-mgr-enabled")
      ?.addEventListener("change", syncRowPreview);

    // Accordion expand/collapse
    document
      .querySelectorAll<HTMLElement>("[data-mgr-toggle]")
      .forEach((head) => {
        head.addEventListener("click", () => {
          captureExpandedMedRowFromDom();
          if (!state.medManager) return;
          const key = head.dataset.mgrToggle || null;
          state.medManager.expandedKey =
            state.medManager.expandedKey === key ? null : key;
          render();
          if (state.medManager.expandedKey) {
            focusExpandedMedName();
          }
        });
      });

    // Clone all attributes of a medicine row
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-clone]")
      .forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          captureExpandedMedRowFromDom();
          if (!state.medManager) return;
          const key = btn.dataset.mgrClone;
          const idx = state.medManager.rows.findIndex((r) => r.tempKey === key);
          if (idx < 0) return;
          const src = state.medManager.rows[idx];
          const cloned: MedDraftRow = {
            tempKey: nextMedTempKey(),
            id: null,
            name: "",
            clonedFrom: src.name.trim() || "原药品",
            doseQty: src.doseQty,
            doseUnit: src.doseUnit,
            note: src.note,
            dailyTimes: [...src.dailyTimes],
            repeatRule: src.repeatRule,
            intervalDays: src.intervalDays,
            startDate: src.startDate,
            enabled: src.enabled,
          };
          state.medManager.rows.splice(idx + 1, 0, cloned);
          state.medManager.expandedKey = cloned.tempKey;
          render();
          showToast(`已复制「${cloned.clonedFrom}」全部设置，填新药名即可`);
          focusExpandedMedName();
        });
      });

    // Remove a medicine row from draft
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-remove]")
      .forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          captureExpandedMedRowFromDom();
          if (!state.medManager) return;
          const key = btn.dataset.mgrRemove;
          state.medManager.rows = state.medManager.rows.filter(
            (r) => r.tempKey !== key
          );
          if (state.medManager.expandedKey === key) {
            state.medManager.expandedKey =
              state.medManager.rows[0]?.tempKey ?? null;
          }
          render();
        });
      });

    // Quick-fill unit chip (non-restrictive)
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-unit]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          captureExpandedMedRowFromDom();
          const mgr = state.medManager;
          if (!mgr || !mgr.expandedKey || !btn.dataset.mgrUnit) return;
          const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
          if (!row) return;
          row.doseUnit = btn.dataset.mgrUnit;
          render();
        });
      });

    // Frequency quick presets
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-freq]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          captureExpandedMedRowFromDom();
          const mgr = state.medManager;
          if (!mgr || !mgr.expandedKey || !btn.dataset.mgrFreq) return;
          const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
          if (!row) return;
          row.dailyTimes = btn.dataset.mgrFreq.split(",").filter(Boolean);
          render();
        });
      });

    // Edit individual time input
    document
      .querySelectorAll<HTMLInputElement>("[data-mgr-time-idx]")
      .forEach((inp) => {
        inp.addEventListener("change", () => {
          const mgr = state.medManager;
          if (!mgr || !mgr.expandedKey || !inp.value) return;
          const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
          if (!row) return;
          const idx = Number(inp.dataset.mgrTimeIdx);
          row.dailyTimes[idx] = inp.value;
          syncRowPreview();
        });
      });

    // Remove individual time slot
    document
      .querySelectorAll<HTMLButtonElement>("[data-mgr-time-rm]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          captureExpandedMedRowFromDom();
          const mgr = state.medManager;
          if (!mgr || !mgr.expandedKey) return;
          const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
          if (!row || row.dailyTimes.length <= 1) return;
          const idx = Number(btn.dataset.mgrTimeRm);
          row.dailyTimes.splice(idx, 1);
          render();
        });
      });

    // Add time slot
    document.getElementById("med-mgr-add-slot")?.addEventListener("click", () => {
      captureExpandedMedRowFromDom();
      const mgr = state.medManager;
      if (!mgr || !mgr.expandedKey) return;
      const row = mgr.rows.find((r) => r.tempKey === mgr.expandedKey);
      if (!row) return;
      row.dailyTimes.push("15:00");
      render();
    });

    // Append a brand new medicine row without closing modal
    document
      .getElementById("med-mgr-append-btn")
      ?.addEventListener("click", () => {
        captureExpandedMedRowFromDom();
        if (!state.medManager) return;
        const blank = makeBlankMedRow();
        state.medManager.rows.push(blank);
        state.medManager.expandedKey = blank.tempKey;
        render();
        focusExpandedMedName();
      });

    // Save entire batch atomically
    document
      .getElementById("med-mgr-save-all")
      ?.addEventListener("click", async () => {
        captureExpandedMedRowFromDom();
        const mgr = state.medManager;
        if (!mgr) return;

        // Validate every row; if any row has empty name, expand it and notify
        for (let i = 0; i < mgr.rows.length; i++) {
          const r = mgr.rows[i];
          if (!r.name.trim()) {
            mgr.expandedKey = r.tempKey;
            render();
            showToast(`第 ${i + 1} 种药还没填写药名`);
            focusExpandedMedName();
            return;
          }
          const cleanTimes = Array.from(
            new Set(r.dailyTimes.map((s) => s.trim()).filter(Boolean))
          ).sort();
          if (cleanTimes.length === 0) {
            mgr.expandedKey = r.tempKey;
            render();
            showToast(`「${r.name.trim()}」请至少设置一个提醒时间`);
            return;
          }
        }

        const payload = mgr.rows.map((r) => ({
          id: r.id,
          name: r.name.trim(),
          dosage: formatDosage(r.doseQty, r.doseUnit),
          note: r.note.trim(),
          dailyTimes: Array.from(
            new Set(r.dailyTimes.map((s) => s.trim()).filter(Boolean))
          ).sort(),
          repeatRule: r.repeatRule,
          startDate: medRuleNeedsAnchor(r.repeatRule)
            ? r.startDate || toDateKey(new Date())
            : null,
          enabled: r.enabled,
        }));

        try {
          const next = await api.saveMedicationsBatch(payload);
          setMedsAndSyncAlarms(next, false);
          state.medManager = null;
          const hasTodayDoses = buildMedTimeGroups(toDateKey(new Date())).length > 0;
          state.medCardCollapsed = next.length > 0 && !hasTodayDoses;
          if (state.viewMode !== "calendar") {
            state.selectedTag = "__all__";
            state.searchQuery = "";
          }
          render();
          showToast(
            next.length > 0
              ? `已保存吃药计划（共 ${next.length} 种药）`
              : "已清空吃药计划"
          );
          scheduleAutoSync();
        } catch (err) {
          showToast(String(err));
        }
      });
  }

  // Full-View Todo Detail Reader & Editor Events
  if (state.editingId) {
    const activeId = state.editingId;

    const closeDetail = () => {
      state.editingId = null;
      state.detailMode = "view";
      state.detailMetaPanel = "none";
      state.detailTagPickerOpen = false;
      state.detailEditingTag = null;
      state.editDraft = null;
      render();
    };

    if (state.detailMode === "view") {
      document
        .getElementById("close-edit-btn")
        ?.addEventListener("click", closeDetail);
      document
        .getElementById("detail-toggle-btn")
        ?.addEventListener("click", () => {
          void handleToggleComplete(activeId);
        });
      document
        .getElementById("detail-pin-btn")
        ?.addEventListener("click", () => {
          void handleTogglePin(activeId);
        });
      document
        .getElementById("detail-copy-btn")
        ?.addEventListener("click", () => {
          void handleCopyTodoText(activeId);
        });
      document
        .getElementById("detail-enter-edit-btn")
        ?.addEventListener("click", () => {
          openTodoDetail(activeId, "edit", "none", "note");
        });
      document
        .getElementById("detail-empty-edit-trigger")
        ?.addEventListener("click", () => {
          openTodoDetail(activeId, "edit", "none", "note");
        });
      document
        .getElementById("detail-add-tag-btn")
        ?.addEventListener("click", () => {
          state.detailEditingTag = null;
          state.detailTagPickerOpen = !state.detailTagPickerOpen;
          render();
          if (state.detailTagPickerOpen) {
            window.requestAnimationFrame(() => {
              document.getElementById("detail-add-tag-input")?.focus();
            });
          }
        });
      document
        .getElementById("detail-add-tag-close")
        ?.addEventListener("click", () => {
          state.detailTagPickerOpen = false;
          render();
        });
      const submitDetailAddTag = async () => {
        const inp = document.getElementById(
          "detail-add-tag-input"
        ) as HTMLInputElement | null;
        const val = inp?.value ?? "";
        const ok = await handleAddTodoTags(activeId, val);
        if (ok) {
          window.requestAnimationFrame(() => {
            const nextInp = document.getElementById(
              "detail-add-tag-input"
            ) as HTMLInputElement | null;
            if (nextInp) {
              nextInp.value = "";
              nextInp.focus();
            }
          });
        }
      };
      document
        .getElementById("detail-add-tag-submit")
        ?.addEventListener("click", () => void submitDetailAddTag());
      document
        .getElementById("detail-add-tag-input")
        ?.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            void submitDetailAddTag();
          }
        });
      document
        .querySelectorAll<HTMLButtonElement>("[data-detail-add-existing-tag]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const tag = btn.dataset.detailAddExistingTag;
            if (tag) void handleAddTodoTags(activeId, tag);
          });
        });
      document
        .getElementById("detail-quick-rem-btn")
        ?.addEventListener("click", () => {
          openTodoDetail(activeId, "edit", "reminder", "none");
        });
      document
        .getElementById("edit-delete-btn")
        ?.addEventListener("click", () => {
          void handleDelete(activeId);
        });
      document
        .querySelectorAll<HTMLElement>("[data-detail-rm-tag]")
        .forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const tag = btn.dataset.detailRmTag;
            if (tag) {
              if (state.detailEditingTag === tag) state.detailEditingTag = null;
              void handleRemoveTodoTag(activeId, tag);
            }
          });
        });
      const openDetailTagRename = (tag: string) => {
        state.detailTagPickerOpen = false;
        state.detailEditingTag = tag;
        render();
        window.requestAnimationFrame(() => {
          const inp = document.getElementById(
            "detail-rename-tag-input"
          ) as HTMLInputElement | null;
          if (inp) {
            inp.focus();
            inp.select();
          }
        });
      };

      document
        .querySelectorAll<HTMLElement>("[data-detail-tag]")
        .forEach((el) => {
          const tag = el.dataset.detailTag;
          if (!tag) return;
          let lpTimer: number | null = null;
          let lpTriggered = false;
          let lpStartX = 0;
          let lpStartY = 0;
          let clickTimer: number | null = null;
          const clearLp = () => {
            if (lpTimer !== null) {
              window.clearTimeout(lpTimer);
              lpTimer = null;
            }
          };
          const clearClick = () => {
            if (clickTimer !== null) {
              window.clearTimeout(clickTimer);
              clickTimer = null;
            }
          };
          const goFilterTag = () => {
            state.selectedTag = tag;
            state.viewMode = "list";
            closeDetail();
          };

          el.addEventListener("click", (e) => {
            clearLp();
            if ((e.target as HTMLElement).closest("[data-detail-rm-tag]")) {
              return;
            }
            if (lpTriggered) {
              lpTriggered = false;
              return;
            }
            if (state.platform.isDesktop) {
              clearClick();
              clickTimer = window.setTimeout(() => {
                clickTimer = null;
                goFilterTag();
              }, 220);
            } else {
              goFilterTag();
            }
          });

          el.addEventListener("dblclick", (e) => {
            clearClick();
            clearLp();
            if ((e.target as HTMLElement).closest("[data-detail-rm-tag]")) {
              return;
            }
            openDetailTagRename(tag);
          });

          el.addEventListener("pointerdown", (e) => {
            if (e.pointerType === "mouse") return;
            if ((e.target as HTMLElement).closest("[data-detail-rm-tag]")) {
              return;
            }
            lpTriggered = false;
            lpStartX = e.clientX;
            lpStartY = e.clientY;
            clearLp();
            lpTimer = window.setTimeout(() => {
              lpTimer = null;
              lpTriggered = true;
              try {
                navigator.vibrate?.(18);
              } catch {
                // ignore
              }
              openDetailTagRename(tag);
            }, 480);
          });
          el.addEventListener("pointermove", (e) => {
            if (lpTimer === null) return;
            if (
              Math.abs(e.clientX - lpStartX) > 8 ||
              Math.abs(e.clientY - lpStartY) > 8
            ) {
              clearLp();
            }
          });
          el.addEventListener("pointerup", clearLp);
          el.addEventListener("pointercancel", clearLp);
          el.addEventListener("pointerleave", clearLp);
          el.addEventListener("contextmenu", (e) => {
            if (!state.platform.isDesktop) e.preventDefault();
          });
        });
      if (state.detailEditingTag) {
        const curEditTag = state.detailEditingTag;
        const submitRenameTodoTag = () => {
          const inp = document.getElementById(
            "detail-rename-tag-input"
          ) as HTMLInputElement | null;
          void handleRenameTodoTag(activeId, curEditTag, inp?.value ?? "");
        };
        document
          .getElementById("detail-rename-tag-submit")
          ?.addEventListener("click", submitRenameTodoTag);
        document
          .getElementById("detail-rename-tag-cancel")
          ?.addEventListener("click", () => {
            state.detailEditingTag = null;
            render();
          });
        document
          .getElementById("detail-rename-tag-input")
          ?.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              submitRenameTodoTag();
            }
          });
        document
          .getElementById("detail-filter-tag-btn")
          ?.addEventListener("click", () => {
            state.selectedTag = curEditTag;
            state.viewMode = "list";
            closeDetail();
          });
      }
    } else {
      const titleEl = document.getElementById(
        "edit-title"
      ) as HTMLTextAreaElement | null;
      const noteEl = document.getElementById(
        "edit-note"
      ) as HTMLTextAreaElement | null;
      autoResizeDetailTitle(titleEl);
      titleEl?.addEventListener("input", () => autoResizeDetailTitle(titleEl));

      const exitEditToView = () => {
        state.detailMode = "view";
        state.detailMetaPanel = "none";
        state.editDraft = null;
        render();
      };

      const appendDraftTags = (raw: string): boolean => {
        if (!state.editDraft) return false;
        const incoming = raw
          .split(/[\s,，]+/)
          .map((t) => t.replace(/^#/, "").trim())
          .filter(Boolean);
        let changed = false;
        for (const t of incoming) {
          if (
            !state.editDraft.tags.some(
              (x) => x.toLowerCase() === t.toLowerCase()
            )
          ) {
            state.editDraft.tags.push(t);
            changed = true;
          }
        }
        return changed;
      };

      const submitDetailSave = async () => {
        captureEditDraftFromDom();
        if (!state.editingId || !state.editDraft) return;
        const d = state.editDraft;
        const title = d.title.replace(/\r?\n+/g, " ").trim();
        if (!title) {
          showToast("标题不能为空");
          titleEl?.focus();
          return;
        }
        if (d.newTagInput.trim()) {
          appendDraftTags(d.newTagInput);
          d.newTagInput = "";
        }
        const tags = [...d.tags];
        try {
          setTodosAndSyncAlarms(
            await api.updateTodo({
              id: state.editingId,
              title,
              note: d.note,
              isPinned: d.isPinned,
              tags,
              reminderAt: fromLocalDatetimeInput(d.remLocal),
              repeatRule: ((d.repeatRule || null) as RepeatRule) ?? null,
            })
          );
          state.detailMode = "view";
          state.detailMetaPanel = "none";
          state.editDraft = null;
          render();
          showToast("已保存修改");
          scheduleAutoSync();
        } catch (err) {
          showToast(String(err));
        }
      };

      document
        .getElementById("edit-cancel-btn")
        ?.addEventListener("click", exitEditToView);
      document
        .getElementById("edit-save-btn")
        ?.addEventListener("click", () => void submitDetailSave());

      const handleCtrlEnter = (e: KeyboardEvent) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          void submitDetailSave();
        }
      };
      titleEl?.addEventListener("keydown", handleCtrlEnter);
      noteEl?.addEventListener("keydown", handleCtrlEnter);

      document
        .getElementById("detail-meta-tags-btn")
        ?.addEventListener("click", () => {
          captureEditDraftFromDom();
          state.detailMetaPanel =
            state.detailMetaPanel === "tags" ? "none" : "tags";
          render();
          if (state.detailMetaPanel === "tags") {
            window.requestAnimationFrame(() => {
              document.getElementById("edit-tags")?.focus();
            });
          }
        });

      document
        .getElementById("detail-meta-rem-btn")
        ?.addEventListener("click", () => {
          captureEditDraftFromDom();
          state.detailMetaPanel =
            state.detailMetaPanel === "reminder" ? "none" : "reminder";
          render();
        });

      document
        .getElementById("detail-meta-pin-btn")
        ?.addEventListener("click", () => {
          captureEditDraftFromDom();
          if (state.editDraft) {
            state.editDraft.isPinned = !state.editDraft.isPinned;
          }
          render();
        });

      const commitEditTagInput = () => {
        captureEditDraftFromDom();
        if (!state.editDraft) return;
        const raw = state.editDraft.newTagInput.trim();
        if (!raw) {
          showToast("请输入标签名");
          return;
        }
        appendDraftTags(raw);
        state.editDraft.newTagInput = "";
        render();
        window.requestAnimationFrame(() => {
          document.getElementById("edit-tags")?.focus();
        });
      };

      document
        .getElementById("edit-tag-add-btn")
        ?.addEventListener("click", commitEditTagInput);
      document
        .getElementById("edit-tags")
        ?.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            commitEditTagInput();
          }
        });

      document
        .querySelectorAll<HTMLButtonElement>("[data-edit-tag-rm]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            captureEditDraftFromDom();
            if (!state.editDraft) return;
            const rm = btn.dataset.editTagRm;
            if (!rm) return;
            state.editDraft.tags = state.editDraft.tags.filter((t) => t !== rm);
            render();
          });
        });

      document
        .querySelectorAll<HTMLButtonElement>("[data-edit-tag-add]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            captureEditDraftFromDom();
            if (!state.editDraft) return;
            const pick = btn.dataset.editTagAdd;
            if (!pick) return;
            appendDraftTags(pick);
            render();
          });
        });

      document
        .querySelectorAll<HTMLButtonElement>("[data-edit-preset]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            captureEditDraftFromDom();
            const remInput = document.getElementById(
              "edit-reminder"
            ) as HTMLInputElement | null;
            const p = btn.dataset.editPreset;
            const nextVal =
              p === "clear"
                ? ""
                : p
                ? toLocalDatetimeInput(
                    presetReminderIso(
                      p as "15m" | "1h" | "today18" | "tomorrow9"
                    )
                  )
                : "";
            if (remInput) remInput.value = nextVal;
            if (state.editDraft) state.editDraft.remLocal = nextVal;
            render();
          });
        });

      document
        .getElementById("edit-repeat")
        ?.addEventListener("change", () => {
          captureEditDraftFromDom();
          render();
        });

      document
        .getElementById("edit-repeat-days")
        ?.addEventListener("input", () => {
          captureEditDraftFromDom();
        });

      document
        .querySelectorAll<HTMLButtonElement>("[data-edit-interval]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            captureEditDraftFromDom();
            if (!state.editDraft) return;
            const n = clampIntervalDays(btn.dataset.editInterval || 2, 2);
            state.editDraft.repeatDays = n;
            state.editDraft.repeatRule = makeEveryNDaysRule(n);
            render();
          });
        });

      document.getElementById("edit-move-up")?.addEventListener("click", () => {
        void handleMoveRelative(activeId, -1);
      });
      document
        .getElementById("edit-move-down")
        ?.addEventListener("click", () => {
          void handleMoveRelative(activeId, 1);
        });
    }
  }

  // Manage Tag (Rename / Delete) Modal Events
  if (state.renamingTag) {
    const oldTag = state.renamingTag;
    const closeRename = () => {
      state.renamingTag = null;
      state.confirmDeleteTag = false;
      render();
    };
    const submitRename = async () => {
      const inp = document.getElementById(
        "rename-tag-input"
      ) as HTMLInputElement | null;
      const newName = (inp?.value ?? "").trim().replace(/^#/, "");
      if (!newName) {
        showToast("标签名称不能为空");
        return;
      }
      if (/[\s#]/.test(newName)) {
        showToast("标签名称不能包含空格或 #");
        return;
      }
      if (newName === oldTag) {
        closeRename();
        return;
      }
      try {
        setTodosAndSyncAlarms(await api.renameTag(oldTag, newName));
        state.selectedTag = newName;
        state.renamingTag = null;
        state.confirmDeleteTag = false;
        render();
        showToast(`已将 #${oldTag} 重命名为 #${newName}`);
        scheduleAutoSync();
      } catch (err) {
        showToast(String(err));
      }
    };

    document
      .getElementById("rename-tag-delete-btn")
      ?.addEventListener("click", async () => {
        if (!state.confirmDeleteTag) {
          state.confirmDeleteTag = true;
          render();
          return;
        }
        try {
          setTodosAndSyncAlarms(await api.deleteTag(oldTag));
          if (state.selectedTag === oldTag) {
            state.selectedTag = "__all__";
          }
          state.renamingTag = null;
          state.confirmDeleteTag = false;
          render();
          showToast(`已删除标签 #${oldTag}（待办内容已保留）`);
          scheduleAutoSync();
        } catch (err) {
          showToast(String(err));
        }
      });

    document
      .getElementById("close-rename-tag-btn")
      ?.addEventListener("click", closeRename);
    document
      .getElementById("rename-tag-cancel-btn")
      ?.addEventListener("click", closeRename);
    document
      .getElementById("rename-tag-backdrop")
      ?.addEventListener("click", (e) => {
        if (e.target === e.currentTarget) closeRename();
      });
    document
      .getElementById("rename-tag-save-btn")
      ?.addEventListener("click", () => void submitRename());
    document
      .getElementById("rename-tag-input")
      ?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          void submitRename();
        }
      });
  }

  // Settings Modal Events
  if (state.showSettings) {
    const closeSettings = () => {
      state.showSettings = false;
      state.settingsDraft = null;
      state.showWebDavImportBox = false;
      applyTheme(state.settings.theme);
      applyColorblindMode(Boolean(state.settings.colorblindMode));
      androidSettings.setReminderSound(state.settings.reminderSound || "chime");
      render();
    };
    document
      .getElementById("close-settings-btn")
      ?.addEventListener("click", closeSettings);
    document
      .getElementById("settings-cancel-btn")
      ?.addEventListener("click", closeSettings);
    document
      .getElementById("settings-backdrop")
      ?.addEventListener("click", (e) => {
        if (e.target === e.currentTarget) closeSettings();
      });

    document.querySelectorAll<HTMLButtonElement>("[data-stab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        captureCurrentSettingsTabIntoDraft();
        const nextTab = btn.dataset.stab as "general" | "reminder" | "sync";
        if (nextTab) {
          state.settingsTab = nextTab;
          render();
        }
      });
    });

    document.getElementById("theme-opt-light")?.addEventListener("click", () => {
      captureCurrentSettingsTabIntoDraft();
      if (state.settingsDraft) state.settingsDraft.theme = "light";
      applyTheme("light");
      render();
    });
    document.getElementById("theme-opt-dark")?.addEventListener("click", () => {
      captureCurrentSettingsTabIntoDraft();
      if (state.settingsDraft) state.settingsDraft.theme = "dark";
      applyTheme("dark");
      render();
    });
    document
      .getElementById("set-colorblind")
      ?.addEventListener("change", (e) => {
        const checked = (e.currentTarget as HTMLInputElement).checked;
        if (state.settingsDraft) state.settingsDraft.colorblindMode = checked;
        applyColorblindMode(checked);
      });
    document
      .getElementById("btn-check-update")
      ?.addEventListener("click", () => {
        captureCurrentSettingsTabIntoDraft();
        void runCheckForUpdates({
          silent: false,
          autoOpenDownloadOnFound: true,
        });
      });

    const soundSel = document.getElementById(
      "set-rem-sound"
    ) as HTMLSelectElement | null;
    soundSel?.addEventListener("change", () => {
      const val = soundSel.value || "chime";
      if (state.settingsDraft) state.settingsDraft.reminderSound = val;
      // Sync to Android SharedPreferences immediately so testing before clicking Save uses the newly picked sound
      androidSettings.setReminderSound(val);
      if (val !== "mute") playReminderSound(val, true);
    });
    document
      .getElementById("btn-preview-sound")
      ?.addEventListener("click", () => {
        const val =
          soundSel?.value ||
          state.settingsDraft?.reminderSound ||
          state.settings.reminderSound ||
          "chime";
        if (val === "mute") {
          showToast("当前为静音模式，仅弹窗不响铃");
        } else {
          playReminderSound(val, true);
        }
      });

    document
      .getElementById("settings-open-md-btn")
      ?.addEventListener("click", async () => {
        try {
          state.markdownContent = await api.getMarkdownPreview();
          state.showSettings = false;
          state.settingsDraft = null;
          state.showMarkdown = true;
          render();
        } catch (err) {
          showToast(String(err));
        }
      });

    document
      .getElementById("settings-open-trash-btn")
      ?.addEventListener("click", async () => {
        state.showSettings = false;
        state.settingsDraft = null;
        await refreshTrash();
        state.showTrash = true;
        render();
      });

    const scInput = document.getElementById(
      "set-shortcut"
    ) as HTMLInputElement | null;
    scInput?.addEventListener("keydown", (e) => {
      e.preventDefault();
      if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
      const mods: string[] = [];
      if (e.ctrlKey) mods.push("Ctrl");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey) mods.push("Shift");
      if (e.metaKey) mods.push("Super");
      if (mods.length === 0) return;
      const key =
        e.key === " "
          ? "Space"
          : e.key.length === 1
          ? e.key.toUpperCase()
          : e.key;
      scInput.value = [...mods, key].join("+");
    });

    document.querySelectorAll<HTMLButtonElement>("[data-sc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (scInput && btn.dataset.sc) scInput.value = btn.dataset.sc;
      });
    });

    document
      .getElementById("open-data-dir-btn")
      ?.addEventListener("click", () => {
        void api.openDataDir();
      });

    document
      .getElementById("and-test-alarm-btn")
      ?.addEventListener("click", () => {
        const msg = androidSettings.scheduleTestReminder(10);
        if (msg) showToast(msg);
      });
    document
      .getElementById("and-channel-btn")
      ?.addEventListener("click", () => {
        androidSettings.openReminderChannel();
      });
    document
      .getElementById("and-fsi-btn")
      ?.addEventListener("click", () => {
        androidSettings.openFullScreenIntent();
      });
    document
      .getElementById("and-details-btn")
      ?.addEventListener("click", () => {
        androidSettings.openAppDetails();
      });

    document
      .getElementById("wd-fill-jianguo")
      ?.addEventListener("click", () => {
        const urlEl = document.getElementById(
          "wd-url"
        ) as HTMLInputElement | null;
        const dirEl = document.getElementById(
          "wd-dir"
        ) as HTMLInputElement | null;
        if (urlEl) urlEl.value = "https://dav.jianguoyun.com/dav/";
        if (dirEl && !dirEl.value.trim()) dirEl.value = "QuickTodo";
        const en = document.getElementById(
          "wd-enabled"
        ) as HTMLInputElement | null;
        if (en) en.checked = true;
      });

    document
      .querySelectorAll<HTMLButtonElement>("[data-wd-preset-mins]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mins = btn.dataset.wdPresetMins ?? "0";
          const input = document.getElementById(
            "wd-interval-mins"
          ) as HTMLInputElement | null;
          if (input) {
            input.value = mins;
            captureCurrentSettingsTabIntoDraft();
          }
        });
      });

    const readSettingsForm = (): AppSettings => {
      captureCurrentSettingsTabIntoDraft();
      const d = state.settingsDraft ?? state.settings;
      return {
        ...d,
        webdav: { ...d.webdav },
      };
    };

    const parseWebDavImportText = (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const start = trimmed.indexOf("{");
      const end = trimmed.lastIndexOf("}");
      if (start < 0 || end <= start) return null;
      const parsed = JSON.parse(trimmed.slice(start, end + 1)) as Record<
        string,
        unknown
      >;
      const serverUrl = String(
        parsed.serverUrl ?? parsed.url ?? ""
      ).trim();
      const username = String(
        parsed.username ?? parsed.user ?? ""
      ).trim();
      const password = String(parsed.password ?? parsed.pass ?? "");
      if (!serverUrl && !username && !password) return null;
      const remoteDir =
        String(parsed.remoteDir ?? parsed.dir ?? "QuickTodo").trim() ||
        "QuickTodo";
      const autoSync =
        typeof parsed.autoSync === "boolean" ? parsed.autoSync : true;
      const syncIntervalSecs =
        typeof parsed.syncIntervalSecs === "number" &&
        (parsed.syncIntervalSecs === 0 || parsed.syncIntervalSecs >= 60)
          ? parsed.syncIntervalSecs
          : 900;
      const enabled =
        typeof parsed.enabled === "boolean" ? parsed.enabled : true;
      return {
        enabled,
        serverUrl,
        remoteDir,
        username,
        password,
        autoSync,
        syncIntervalSecs,
      };
    };

    const applyImportedWebDav = (raw: string): boolean => {
      try {
        const cfg = parseWebDavImportText(raw);
        if (!cfg) return false;
        const form = readSettingsForm();
        form.webdav = cfg;
        state.settingsDraft = form;
        state.showWebDavImportBox = false;
        state.webdavTestMsg = "已导入配置，可点「测试连接」或「保存设置」";
        render();
        showToast("已导入 WebDAV 配置");
        return true;
      } catch {
        return false;
      }
    };

    document
      .getElementById("wd-export-btn")
      ?.addEventListener("click", async () => {
        const form = readSettingsForm();
        const w = form.webdav;
        if (!w.serverUrl.trim() && !w.username.trim()) {
          showToast("请先填写 WebDAV 配置后再导出");
          return;
        }
        const payload = {
          type: "quicktodo-webdav",
          version: 1,
          enabled: w.enabled,
          serverUrl: w.serverUrl.trim(),
          remoteDir: w.remoteDir.trim() || "QuickTodo",
          username: w.username.trim(),
          password: w.password,
          autoSync: w.autoSync,
          syncIntervalSecs: w.syncIntervalSecs,
        };
        const ok = await copyTextToClipboard(JSON.stringify(payload, null, 2));
        if (ok) {
          state.webdavTestMsg =
            "已导出配置到剪贴板（含应用密码，请勿发给他人）";
          state.settingsDraft = form;
          render();
          showToast("已导出 WebDAV 配置到剪贴板");
        } else {
          showToast("导出失败，请重试");
        }
      });

    document
      .getElementById("wd-import-btn")
      ?.addEventListener("click", async () => {
        const form = readSettingsForm();
        state.settingsDraft = form;
        if (state.showWebDavImportBox) {
          state.showWebDavImportBox = false;
          render();
          return;
        }
        try {
          if (navigator.clipboard?.readText) {
            const clip = await navigator.clipboard.readText();
            if (clip && applyImportedWebDav(clip)) {
              return;
            }
          }
        } catch {
          // Android WebView or permission restriction: fall back to paste box
        }
        state.showWebDavImportBox = true;
        render();
        window.requestAnimationFrame(() => {
          document.getElementById("wd-import-textarea")?.focus();
        });
      });

    document
      .getElementById("wd-import-apply-btn")
      ?.addEventListener("click", () => {
        const ta = document.getElementById(
          "wd-import-textarea"
        ) as HTMLTextAreaElement | null;
        if (!applyImportedWebDav(ta?.value ?? "")) {
          showToast("配置格式无效，请粘贴完整的导出文本");
        }
      });

    document
      .getElementById("wd-import-cancel-btn")
      ?.addEventListener("click", () => {
        state.showWebDavImportBox = false;
        render();
      });

    document
      .getElementById("wd-test-btn")
      ?.addEventListener("click", async () => {
        const form = readSettingsForm();
        state.webdavTestMsg = "正在测试连接…";
        render();
        try {
          state.webdavTestMsg = await api.testWebDav(form.webdav);
        } catch (err) {
          state.webdavTestMsg = String(err);
        }
        state.settingsDraft = form;
        render();
      });

    document
      .getElementById("wd-sync-btn")
      ?.addEventListener("click", async () => {
        const form = readSettingsForm();
        try {
          state.settings = await api.saveSettings(form);
          androidSettings.syncWebDavConfig(state.settings.webdav);
          state.settingsDraft = {
            ...state.settings,
            webdav: { ...state.settings.webdav },
          };
          setupPeriodicSync();
          await triggerSync(false);
        } catch (err) {
          showToast(String(err));
        }
      });

    document
      .getElementById("settings-save-btn")
      ?.addEventListener("click", async () => {
        const form = readSettingsForm();
        try {
          state.settings = await api.saveSettings(form);
          applyTheme(state.settings.theme);
          applyColorblindMode(Boolean(state.settings.colorblindMode));
          androidSettings.setReminderSound(
            state.settings.reminderSound || "chime"
          );
          androidSettings.syncWebDavConfig(state.settings.webdav);
          state.settingsDraft = null;
          state.showSettings = false;
          state.showWebDavImportBox = false;
          state.syncStatusText = state.settings.webdav.enabled
            ? "WebDAV 已启用"
            : "本地模式";
          setupPeriodicSync();
          render();
          showToast("设置已保存");
          if (state.settings.webdav.enabled && state.settings.webdav.autoSync) {
            void triggerSync(true);
          }
        } catch (err) {
          showToast(String(err));
        }
      });
  }

  // Trash Modal Events
  if (state.showTrash) {
    const closeTrash = () => {
      state.showTrash = false;
      render();
    };
    document.getElementById("close-trash-btn")?.addEventListener("click", closeTrash);
    document.getElementById("trash-done-btn")?.addEventListener("click", closeTrash);
    document.getElementById("trash-backdrop")?.addEventListener("click", (e) => {
      if (e.target === e.currentTarget) closeTrash();
    });
    document
      .querySelectorAll<HTMLButtonElement>("[data-trash-restore]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.trashRestore;
          if (id) void handleRestoreFromTrash(id);
        });
      });
    document
      .querySelectorAll<HTMLButtonElement>("[data-trash-purge]")
      .forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.trashPurge;
          if (!id) return;
          try {
            state.trash = await api.deleteTrashItem(id);
            render();
            showToast("已彻底删除");
          } catch (err) {
            showToast(String(err));
          }
        });
      });
    document
      .getElementById("trash-clear-all-btn")
      ?.addEventListener("click", async () => {
        try {
          state.trash = await api.clearTrash();
          render();
          showToast("已清空最近删除");
        } catch (err) {
          showToast(String(err));
        }
      });
  }

  // Markdown Modal Events
  if (state.showMarkdown) {
    const closeMd = () => {
      state.showMarkdown = false;
      render();
    };
    document.getElementById("close-md-btn")?.addEventListener("click", closeMd);
    document.getElementById("md-done-btn")?.addEventListener("click", closeMd);
    document.getElementById("md-backdrop")?.addEventListener("click", (e) => {
      if (e.target === e.currentTarget) closeMd();
    });
    document
      .getElementById("md-open-dir-btn")
      ?.addEventListener("click", () => {
        void api.openDataDir();
      });
    document
      .getElementById("md-copy-btn")
      ?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(state.markdownContent);
          showToast("已复制到剪贴板");
        } catch {
          showToast("复制失败，请手动选中复制");
        }
      });
  }
}

let drainingPendingCheckins = false;

async function drainAndroidPendingCheckins() {
  if (state.platform.isDesktop || drainingPendingCheckins) return;
  const pending = androidSettings.consumePendingCheckins();
  if (pending.length === 0) return;
  drainingPendingCheckins = true;
  try {
    setMedsAndSyncAlarms(await api.applyPendingCheckins(pending), true);
    render();
    showToast(`已同步 ${pending.length} 条通知栏/锁屏吃药打卡 ✓`);
    flushAutoSyncNow();
  } catch {
    // ignore
  } finally {
    drainingPendingCheckins = false;
  }
}

function handleAndroidBack(): boolean {
  if (state.showQuickReminderPopover) {
    state.showQuickReminderPopover = false;
    render();
    return true;
  }
  if (state.medManager) {
    state.medManager = null;
    render();
    return true;
  }
  if (state.renamingTag) {
    state.renamingTag = null;
    state.confirmDeleteTag = false;
    render();
    return true;
  }
  if (state.showUpdateModal) {
    state.showUpdateModal = false;
    render();
    return true;
  }
  if (state.showSettings) {
    if (state.showWebDavImportBox) {
      state.showWebDavImportBox = false;
      render();
      return true;
    }
    state.showSettings = false;
    state.settingsDraft = null;
    applyTheme(state.settings.theme);
    applyColorblindMode(Boolean(state.settings.colorblindMode));
    androidSettings.setReminderSound(state.settings.reminderSound || "chime");
    render();
    return true;
  }
  if (state.showMarkdown) {
    state.showMarkdown = false;
    render();
    return true;
  }
  if (state.showTrash) {
    state.showTrash = false;
    render();
    return true;
  }
  if (state.editingId) {
    if (state.detailEditingTag) {
      state.detailEditingTag = null;
    } else if (state.detailTagPickerOpen) {
      state.detailTagPickerOpen = false;
    } else if (state.detailMode === "edit") {
      state.detailMode = "view";
      state.detailMetaPanel = "none";
      state.editDraft = null;
    } else {
      state.editingId = null;
      state.detailMetaPanel = "none";
      state.editDraft = null;
    }
    render();
    return true;
  }
  if (state.viewMode === "calendar") {
    state.viewMode = "list";
    render();
    return true;
  }
  if (state.searchQuery) {
    state.searchQuery = "";
    render();
    return true;
  }
  if (state.selectedTag !== "__all__") {
    state.selectedTag = "__all__";
    render();
    return true;
  }
  return false;
}

(
  window as unknown as {
    __quicktodoHandleBack?: () => boolean;
    __quicktodoDrainPendingCheckins?: () => void;
  }
).__quicktodoHandleBack = handleAndroidBack;
(
  window as unknown as {
    __quicktodoDrainPendingCheckins?: () => void;
  }
).__quicktodoDrainPendingCheckins = () => {
  void drainAndroidPendingCheckins();
};

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (autoSyncDebounce !== null) {
      flushAutoSyncNow();
    }
  } else {
    if (!state.platform.isDesktop) {
      void drainAndroidPendingCheckins();
      if (state.showSettings) render();
    }
    const rawSecs = state.settings.webdav.syncIntervalSecs;
    const minVisibleGapMs = Math.max(60, rawSecs || 900) * 1000;
    if (
      state.settings.webdav.enabled &&
      state.settings.webdav.autoSync &&
      rawSecs > 0 &&
      !state.syncing &&
      Date.now() - lastSyncCompletedAtMs >= minVisibleGapMs
    ) {
      void triggerSync(true);
    }
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.showQuickReminderPopover) {
    state.showQuickReminderPopover = false;
    render();
    return;
  }
  if (state.medManager) {
    state.medManager = null;
    render();
    return;
  }
  if (state.editingId) {
    if (state.detailEditingTag) {
      state.detailEditingTag = null;
    } else if (state.detailTagPickerOpen) {
      state.detailTagPickerOpen = false;
    } else if (state.detailMode === "edit") {
      state.detailMode = "view";
      state.detailMetaPanel = "none";
      state.editDraft = null;
    } else {
      state.editingId = null;
      state.detailMetaPanel = "none";
      state.editDraft = null;
    }
    render();
    return;
  }
  if (state.renamingTag) {
    state.renamingTag = null;
    state.confirmDeleteTag = false;
    render();
    return;
  }
  if (state.showUpdateModal) {
    state.showUpdateModal = false;
    render();
    return;
  }
  if (state.showSettings) {
    state.showSettings = false;
    state.settingsDraft = null;
    state.showWebDavImportBox = false;
    applyTheme(state.settings.theme);
    applyColorblindMode(Boolean(state.settings.colorblindMode));
    androidSettings.setReminderSound(state.settings.reminderSound || "chime");
    render();
    return;
  }
  if (state.showMarkdown) {
    state.showMarkdown = false;
    render();
    return;
  }
  if (state.showTrash) {
    state.showTrash = false;
    render();
    return;
  }
  const quickInput = document.getElementById(
    "quick-input"
  ) as HTMLTextAreaElement | null;
  if (quickInput && quickInput.value.trim()) {
    quickInput.value = "";
    autoResizeQuickInput(quickInput);
    return;
  }
  if (state.searchQuery) {
    state.searchQuery = "";
    render();
    return;
  }
  if (state.platform.isDesktop) {
    void api.hideMainWindow();
  }
});

async function bootstrap() {
  try {
    const [platform, settings, todos, medications, trash] = await Promise.all([
      api.getPlatformInfo(),
      api.getSettings(),
      api.getTodos(),
      api.getMedications(),
      api.getTrash().catch(() => [] as TrashItem[]),
    ]);
    state.platform = platform;
    state.settings = settings;
    state.sortMode = normalizeSortMode(
      settings.sortMode ?? window.localStorage.getItem(SORT_MODE_STORAGE_KEY)
    );
    saveSortMode(state.sortMode);
    state.todos = todos;
    state.medications = medications;
    state.trash = trash;

    // Auto-collapse med card on boot if no doses today or all today's doses are already completed
    const todayGroups = buildMedTimeGroups(toDateKey(new Date()));
    if (
      medications.length > 0 &&
      (todayGroups.length === 0 || todayGroups.every((g) => g.allDone))
    ) {
      state.medCardCollapsed = true;
    }

    syncAndroidAlarms();
    androidSettings.setReminderSound(settings.reminderSound || "chime");
    androidSettings.syncWebDavConfig(settings.webdav);
    state.syncStatusText = settings.webdav.enabled
      ? "WebDAV 已就绪"
      : "本地模式";
    applyTheme(settings.theme);
    applyColorblindMode(Boolean(settings.colorblindMode));
    render();
    void api.notifyFrontendReady();
    focusQuickInput();

    void api.ensureNotificationPermission();

    await api.onFocusInput(() => {
      void Promise.all([api.getTodos(), api.getMedications()]).then(
        ([freshTodos, freshMeds]) => {
          state.todos = freshTodos;
          state.medications = freshMeds;
          reconcileActiveReminderBanners();
          render();
          focusQuickInput();
        }
      );
    });

    await api.onTriggerSync(() => {
      void triggerSync(false);
    });

    await api.onReminder((item) => {
      state.activeReminder = item;
      // Rust already triggered native MessageBeep if reminderSound === "system"
      playReminderSound(state.settings.reminderSound, false);
      void api.getTodos().then((fresh) => {
        setTodosAndSyncAlarms(fresh);
        render();
      });
    });

    await api.onMedReminder((payload) => {
      state.activeMedReminder = payload;
      playReminderSound(state.settings.reminderSound, false);
      render();
    });

    await drainAndroidPendingCheckins();

    setupPeriodicSync();
    if (settings.webdav.enabled && settings.webdav.autoSync) {
      window.setTimeout(() => void triggerSync(true), 1500);
    }
    if (settings.autoCheckUpdate !== false) {
      let shouldCheck = true;
      try {
        const last = Number(
          window.localStorage.getItem(UPDATE_CHECK_STORAGE_KEY) || "0"
        );
        if (Number.isFinite(last) && Date.now() - last < UPDATE_CHECK_INTERVAL_MS) {
          shouldCheck = false;
        }
      } catch {
        // ignore
      }
      if (shouldCheck) {
        window.setTimeout(() => void runCheckForUpdates({ silent: true }), 4000);
      }
    }
  } catch (err) {
    const root = document.getElementById("app");
    if (root) {
      root.innerHTML = `<div class="empty-state">初始化失败：${escapeHtml(
        String(err)
      )}</div>`;
    }
    void api.notifyFrontendReady();
  }
}

void bootstrap();
