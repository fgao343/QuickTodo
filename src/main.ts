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
} from "./types";
import {
  escapeHtml,
  formatClockTime,
  formatHHMM,
  formatReminderLabel,
  fromLocalDatetimeInput,
  presetReminderIso,
  repeatRuleText,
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
  enabled: boolean;
}

interface MedManagerState {
  rows: MedDraftRow[];
  expandedKey: string | null;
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
  selectedTag: string; // "__all__" | "__reminder__" | tagName
  searchQuery: string;
  showCompleted: boolean;
  quickPinned: boolean;
  quickReminderAt: string | null;
  quickRepeatRule: RepeatRule;
  showQuickReminderPopover: boolean;
  editingId: string | null;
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
}

const initToday = new Date();

const state: UIState = {
  platform: { isDesktop: true, platform: "windows", dataDir: "" },
  settings: {
    theme: "light",
    alwaysOnTop: false,
    globalShortcut: "Alt+Q",
    autoStart: false,
    webdav: {
      enabled: false,
      serverUrl: "",
      remoteDir: "QuickTodo",
      username: "",
      password: "",
      autoSync: true,
      syncIntervalSecs: 120,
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
  selectedTag: "__all__",
  searchQuery: "",
  showCompleted: false,
  quickPinned: false,
  quickReminderAt: null,
  quickRepeatRule: null,
  showQuickReminderPopover: false,
  editingId: null,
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
};

let toastTimer: number | null = null;
let autoSyncDebounce: number | null = null;
let periodicSyncTimer: number | null = null;
let draggedId: string | null = null;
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

function scheduleAutoSync() {
  if (!state.settings.webdav.enabled || !state.settings.webdav.autoSync) return;
  if (autoSyncDebounce !== null) window.clearTimeout(autoSyncDebounce);
  autoSyncDebounce = window.setTimeout(() => {
    void triggerSync(true);
  }, 2800);
}

function setupPeriodicSync() {
  if (periodicSyncTimer !== null) {
    window.clearInterval(periodicSyncTimer);
    periodicSyncTimer = null;
  }
  if (!state.settings.webdav.enabled || !state.settings.webdav.autoSync) return;
  const secs = Math.max(30, state.settings.webdav.syncIntervalSecs || 120);
  periodicSyncTimer = window.setInterval(() => {
    void triggerSync(true);
  }, secs * 1000);
}

function syncAndroidAlarms() {
  if (!state.platform.isDesktop) {
    androidSettings.syncReminders(state.todos, state.medications);
  }
}

function setTodosAndSyncAlarms(next: TodoItem[]) {
  state.todos = next;
  syncAndroidAlarms();
}

function setMedsAndSyncAlarms(next: MedicationPlan[], checkAutoCollapse = false) {
  const prevGroups = buildMedTimeGroups(toDateKey(new Date()));
  const wasAllDone =
    prevGroups.length > 0 && prevGroups.every((g) => g.allDone);

  state.medications = next;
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
    enabled: true,
  };
}

function medPlanToDraftRow(m: MedicationPlan): MedDraftRow {
  const { qty, unit } = parseDosage(m.dosage);
  return {
    tempKey: nextMedTempKey(),
    id: m.id,
    name: m.name,
    doseQty: qty,
    doseUnit: unit,
    note: m.note || "",
    dailyTimes: m.dailyTimes.length > 0 ? [...m.dailyTimes] : ["08:30"],
    repeatRule: (m.repeatRule || "daily") as MedRepeatRule,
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
  const enEl = document.getElementById("med-mgr-enabled") as HTMLInputElement | null;
  if (nameEl) row.name = nameEl.value;
  if (qtyEl) row.doseQty = qtyEl.value;
  if (unitEl) row.doseUnit = unitEl.value;
  if (noteEl) row.note = noteEl.value;
  if (repEl) row.repeatRule = (repEl.value || "daily") as MedRepeatRule;
  if (enEl) row.enabled = enEl.checked;
}

function captureCurrentSettingsTabIntoDraft() {
  if (!state.settingsDraft) return;
  const d = state.settingsDraft;
  if (state.settingsTab === "general") {
    const sc = document.getElementById("set-shortcut") as HTMLInputElement | null;
    const top = document.getElementById("set-topmost") as HTMLInputElement | null;
    const auto = document.getElementById("set-autostart") as HTMLInputElement | null;
    const snd = document.getElementById("set-rem-sound") as HTMLSelectElement | null;
    if (sc && sc.value.trim()) d.globalShortcut = sc.value.trim();
    if (top) d.alwaysOnTop = top.checked;
    if (auto) d.autoStart = auto.checked;
    if (snd) d.reminderSound = snd.value || "chime";
  } else if (state.settingsTab === "sync") {
    const en = document.getElementById("wd-enabled") as HTMLInputElement | null;
    const url = document.getElementById("wd-url") as HTMLInputElement | null;
    const dir = document.getElementById("wd-dir") as HTMLInputElement | null;
    const user = document.getElementById("wd-user") as HTMLInputElement | null;
    const pass = document.getElementById("wd-pass") as HTMLInputElement | null;
    const auto = document.getElementById("wd-autosync") as HTMLInputElement | null;
    if (en) d.webdav.enabled = en.checked;
    if (url) d.webdav.serverUrl = url.value.trim();
    if (dir) d.webdav.remoteDir = dir.value.trim() || "QuickTodo";
    if (user) d.webdav.username = user.value.trim();
    if (pass) d.webdav.password = pass.value;
    if (auto) d.webdav.autoSync = auto.checked;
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
  if (state.syncing) return;

  state.syncing = true;
  state.syncStatusText = "正在同步 WebDAV…";
  render();

  try {
    const resp = await api.syncNow();
    state.todos = resp.items;
    setMedsAndSyncAlarms(resp.medications, false);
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

  const allMatching = state.todos.filter(matches);
  const pinned = allMatching.filter((t) => !t.isCompleted && t.isPinned);
  const pending = allMatching.filter((t) => !t.isCompleted && !t.isPinned);
  const completed = allMatching.filter((t) => t.isCompleted);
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
    scheduleAutoSync();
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
    scheduleAutoSync();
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

async function handleTogglePin(id: string) {
  try {
    setTodosAndSyncAlarms(await api.togglePin(id));
    render();
    scheduleAutoSync();
  } catch (err) {
    showToast(String(err));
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
    if (state.editingId === id) state.editingId = null;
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
  const anchor = new Date(med.createdAt);
  if (!Number.isNaN(anchor.getTime())) {
    const createdKey = toDateKey(anchor);
    const hasExplicitCheckin = Boolean(
      med.checkins?.[dateKey] && Object.keys(med.checkins[dateKey]).length > 0
    );
    if (dateKey < createdKey && !hasExplicitCheckin) {
      return false;
    }
  }
  const [y, m, d] = dateKey.split("-").map(Number);
  const target = new Date(y, m - 1, d, 0, 0, 0, 0);
  const rule = med.repeatRule || "daily";
  if (rule === "daily") return true;
  if (rule === "weekdays") {
    const dow = target.getDay();
    return dow >= 1 && dow <= 5;
  }
  if (Number.isNaN(anchor.getTime())) return true;
  if (rule === "weekly") {
    return target.getDay() === anchor.getDay();
  }
  if (rule === "monthly") {
    const lastDay = new Date(y, m, 0).getDate();
    return target.getDate() === Math.min(anchor.getDate(), lastDay);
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
                  ? ` · ${repeatRuleText(m.repeatRule)}`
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
              subParts.push(repeatRuleText(row.repeatRule));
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
                `<span class="tag-pill" data-action="filter-tag" data-tag="${escapeHtml(
                  t
                )}" title="点击筛选此标签">#${escapeHtml(t)}</span>`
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

  const noteHtml = item.note
    ? `<div class="todo-note">${escapeHtml(item.note)}</div>`
    : "";

  return `
    <div
      class="todo-card ${item.isPinned && !item.isCompleted ? "pinned" : ""} ${
        item.isCompleted ? "completed" : ""
      }"
      data-id="${escapeHtml(item.id)}"
      draggable="${!item.isCompleted && state.platform.isDesktop ? "true" : "false"}"
    >
      ${
        !item.isCompleted
          ? `<span class="drag-handle" title="拖拽排序">${icons.grip}</span>`
          : ""
      }
      <button
        class="check-btn ${item.isCompleted ? "checked" : ""}"
        data-action="toggle"
        data-id="${escapeHtml(item.id)}"
        title="${item.isCompleted ? "标记为未完成" : "标记完成"}"
      >${item.isCompleted ? icons.check : ""}</button>
      <div class="todo-body" data-action="edit" data-id="${escapeHtml(item.id)}">
        <div class="todo-title">${escapeHtml(item.title)}</div>
        ${noteHtml}
        ${metaHtml}
      </div>
      <div class="todo-actions">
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

function renderEditModal(): string {
  if (!state.editingId) return "";
  const item = state.todos.find((t) => t.id === state.editingId);
  if (!item) return "";

  const remLocal = toLocalDatetimeInput(item.reminderAt);
  return `
    <div class="modal-backdrop" id="edit-backdrop">
      <div class="modal">
        <div class="modal-header">
          <span>编辑待办</span>
          <button class="icon-btn" id="close-edit-btn">${icons.close}</button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label>内容（可带 #标签）</label>
            <input class="input" id="edit-title" value="${escapeHtml(item.title)}" />
          </div>
          <div class="field">
            <label>备注</label>
            <textarea class="textarea" id="edit-note" placeholder="补充细节、链接或想法…">${escapeHtml(
              item.note
            )}</textarea>
          </div>
          <div class="field">
            <label>标签（空格或逗号分隔）</label>
            <input class="input" id="edit-tags" value="${escapeHtml(
              item.tags.join(" ")
            )}" placeholder="例如：工作 想法" />
          </div>
          <div class="field">
            <label>定时提醒</label>
            <div class="row-wrap">
              <button class="preset-btn" data-edit-preset="15m">15分钟后</button>
              <button class="preset-btn" data-edit-preset="1h">1小时后</button>
              <button class="preset-btn" data-edit-preset="today18">今天 18:00</button>
              <button class="preset-btn" data-edit-preset="tomorrow9">明天 09:00</button>
              <button class="preset-btn" data-edit-preset="clear">清除</button>
            </div>
            <input class="input" type="datetime-local" id="edit-reminder" value="${escapeHtml(
              remLocal
            )}" />
          </div>
          <div class="field">
            <label>重复周期</label>
            <select class="input" id="edit-repeat">
              <option value="" ${!item.repeatRule ? "selected" : ""}>不重复</option>
              <option value="daily" ${item.repeatRule === "daily" ? "selected" : ""}>每天</option>
              <option value="weekdays" ${item.repeatRule === "weekdays" ? "selected" : ""}>工作日（周一至周五）</option>
              <option value="weekly" ${item.repeatRule === "weekly" ? "selected" : ""}>每周</option>
              <option value="monthly" ${item.repeatRule === "monthly" ? "selected" : ""}>每月</option>
            </select>
          </div>
          <label class="switch-row">
            <span>星标置顶此事项</span>
            <input type="checkbox" id="edit-pinned" ${item.isPinned ? "checked" : ""} />
          </label>
          ${
            !item.isCompleted
              ? `<div class="row">
                  <span class="hint">调整顺序</span>
                  <div class="row-wrap">
                    <button class="btn sm" id="edit-move-up">上移</button>
                    <button class="btn sm" id="edit-move-down">下移</button>
                  </div>
                </div>`
              : ""
          }
        </div>
        <div class="modal-footer">
          <button class="btn danger" id="edit-delete-btn">删除</button>
          <div class="row-wrap">
            <button class="btn" id="edit-cancel-btn">取消</button>
            <button class="btn primary" id="edit-save-btn">保存</button>
          </div>
        </div>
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
          <span>修改后自动同步并定时拉取</span>
          <input type="checkbox" id="wd-autosync" ${w.autoSync ? "checked" : ""} />
        </label>
      </div>
      <div class="row-wrap">
        <button class="btn sm" id="wd-test-btn">测试连接</button>
        <button class="btn sm primary" id="wd-sync-btn">立即双向同步</button>
      </div>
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
    <div class="modal-backdrop" id="settings-backdrop">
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
          <span class="hint">QuickTodo v1.7.2</span>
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

    // Medication dot: at most 1 subtle status dot, only for today & past active days (never spam future days)
    if (medEntries.length > 0 && key <= todayKey) {
      const allMedDone = medEntries.every((e) => e.group.allDone);
      const anyMedOverdue = medEntries.some((e) => e.group.overdue);
      if (allMedDone) {
        dots.push(`<span class="cal-dot done"></span>`);
      } else if (anyMedOverdue) {
        dots.push(`<span class="cal-dot missed"></span>`);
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
              const summary = g.meds
                .map((m) => (m.dosage ? `${m.name} (${m.dosage})` : m.name))
                .join("、");
              return `
                <div class="todo-card ${g.allDone ? "completed" : ""}">
                  <span class="cal-item-time" ${
                    g.overdue ? `style="color:var(--danger)"` : ""
                  }>${escapeHtml(g.slot)}</span>
                  <button
                    class="check-btn ${g.allDone ? "checked" : ""}"
                    data-med-batch-ids="${escapeHtml(idsCsv)}"
                    data-med-batch-slot="${escapeHtml(g.slot)}"
                    data-med-batch-date="${escapeHtml(state.calSelectedDate)}"
                    data-med-batch-next="${g.allDone ? "0" : "1"}"
                    title="${g.allDone ? "已全服，点击撤销" : "一键打卡该时段全部药品"}"
                  >${g.allDone ? icons.check : ""}</button>
                  <div class="todo-body" data-med-edit="${escapeHtml(
                    g.meds[0]?.id ?? ""
                  )}">
                    <div class="todo-title">💊 ${escapeHtml(summary)}</div>
                    <div class="todo-meta">
                      ${
                        g.allDone
                          ? `<span class="dosage-pill">✓ 已全部服用</span>`
                          : g.overdue
                          ? `<span class="rem-pill overdue">未打卡</span>`
                          : `<span class="repeat-pill">吃药提醒</span>`
                      }
                    </div>
                  </div>
                </div>
              `;
            }

            const { item, timeHHMM } = entry;
            const repTxt = repeatRuleText(item.repeatRule);
            return `
              <div class="todo-card ${item.isPinned ? "pinned" : ""}">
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
                  <div class="todo-title">${escapeHtml(item.title)}</div>
                  ${
                    item.note
                      ? `<div class="todo-note">${escapeHtml(item.note)}</div>`
                      : ""
                  }
                  <div class="todo-meta">
                    ${
                      repTxt
                        ? `<span class="repeat-pill">🔁 ${escapeHtml(repTxt)}</span>`
                        : ""
                    }
                    ${item.tags
                      .map(
                        (t) =>
                          `<span class="tag-pill">#${escapeHtml(t)}</span>`
                      )
                      .join("")}
                  </div>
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
      </div>

      <div class="cal-agenda-head">
        <span class="cal-agenda-title">${dayLabel} · ${dayEntries.length} 项安排${
          medGroups.length > 0 ? `（吃药 ${medDone}/${medGroups.length} 顿）` : ""
        }</span>
        <button class="btn sm primary" id="cal-add-day-btn">+ 当日新建</button>
      </div>

      <div id="todo-list" style="display:flex;flex-direction:column;gap:7px">
        ${agendaHtml}
      </div>
    </main>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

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
              <option value="weekdays" ${state.quickRepeatRule === "weekdays" ? "selected" : ""}>🔁 工作日</option>
              <option value="weekly" ${state.quickRepeatRule === "weekly" ? "selected" : ""}>🔁 每周</option>
              <option value="monthly" ${state.quickRepeatRule === "monthly" ? "selected" : ""}>🔁 每月</option>
            </select>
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
            .map(
              (tag) =>
                `<button class="chip ${
                  state.selectedTag === tag ? "active" : ""
                }" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`
            )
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
      ${renderSettingsModal()}
      ${renderMarkdownModal()}
      ${renderTrashModal()}
    </div>
  `;

  bindEvents();
  renderToastOnly();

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
    render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-cal-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.calDate;
      if (!key) return;
      const [y, m] = key.split("-").map(Number);
      state.calYear = y;
      state.calMonth = m - 1;
      state.calSelectedDate = key;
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

  document
    .querySelectorAll<HTMLButtonElement>("[data-quick-preset]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.quickPreset as
          | "15m"
          | "1h"
          | "today18"
          | "tomorrow9";
        const repSel = document.getElementById(
          "quick-repeat-select"
        ) as HTMLSelectElement | null;
        state.quickRepeatRule = ((repSel?.value || null) as RepeatRule) ?? null;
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
    const repSel = document.getElementById(
      "quick-repeat-select"
    ) as HTMLSelectElement | null;
    state.quickReminderAt = fromLocalDatetimeInput(custom?.value ?? "");
    state.quickRepeatRule = ((repSel?.value || null) as RepeatRule) ?? null;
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

  document.querySelectorAll<HTMLButtonElement>(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.selectedTag = chip.dataset.tag || "__all__";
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
      else if (action === "pin") void handleTogglePin(id);
      else if (action === "delete") void handleDelete(id);
      else if (action === "edit") {
        state.editingId = id;
        render();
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
          parts.push(repeatRuleText(row.repeatRule));
        }
        if (!row.enabled) parts.push("已停用");
        subEl.textContent = parts.join(" · ") || "点击设置用量与提醒时间";
      }
    };

    ["med-mgr-name", "med-mgr-qty", "med-mgr-unit", "med-mgr-note"].forEach(
      (id) => {
        document.getElementById(id)?.addEventListener("input", syncRowPreview);
      }
    );
    document
      .getElementById("med-mgr-repeat")
      ?.addEventListener("change", syncRowPreview);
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
          enabled: r.enabled,
        }));

        try {
          const next = await api.saveMedicationsBatch(payload);
          setMedsAndSyncAlarms(next, false);
          state.medManager = null;
          state.medCardCollapsed = false;
          state.viewMode = "list";
          state.selectedTag = "__all__";
          state.searchQuery = "";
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

  // Edit Regular Todo Modal Events
  if (state.editingId) {
    const closeEdit = () => {
      state.editingId = null;
      render();
    };
    document.getElementById("close-edit-btn")?.addEventListener("click", closeEdit);
    document.getElementById("edit-cancel-btn")?.addEventListener("click", closeEdit);
    document.getElementById("edit-backdrop")?.addEventListener("click", (e) => {
      if (e.target === e.currentTarget) closeEdit();
    });

    document
      .querySelectorAll<HTMLButtonElement>("[data-edit-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const remInput = document.getElementById(
            "edit-reminder"
          ) as HTMLInputElement | null;
          if (!remInput) return;
          const p = btn.dataset.editPreset;
          if (p === "clear") {
            remInput.value = "";
          } else if (p) {
            remInput.value = toLocalDatetimeInput(
              presetReminderIso(p as "15m" | "1h" | "today18" | "tomorrow9")
            );
          }
        });
      });

    document.getElementById("edit-move-up")?.addEventListener("click", () => {
      if (state.editingId) void handleMoveRelative(state.editingId, -1);
    });
    document.getElementById("edit-move-down")?.addEventListener("click", () => {
      if (state.editingId) void handleMoveRelative(state.editingId, 1);
    });
    document.getElementById("edit-delete-btn")?.addEventListener("click", () => {
      if (state.editingId) void handleDelete(state.editingId);
    });

    document
      .getElementById("edit-save-btn")
      ?.addEventListener("click", async () => {
        if (!state.editingId) return;
        const title = (
          document.getElementById("edit-title") as HTMLInputElement
        ).value.trim();
        const note = (
          document.getElementById("edit-note") as HTMLTextAreaElement
        ).value;
        const tagsRaw = (
          document.getElementById("edit-tags") as HTMLInputElement
        ).value;
        const remVal = (
          document.getElementById("edit-reminder") as HTMLInputElement | null
        )?.value ?? "";
        const repVal = (
          document.getElementById("edit-repeat") as HTMLSelectElement | null
        )?.value;
        const isPinned = (
          document.getElementById("edit-pinned") as HTMLInputElement
        ).checked;

        const tags = tagsRaw
          .split(/[\s,，]+/)
          .map((t) => t.replace(/^#/, "").trim())
          .filter(Boolean);

        try {
          setTodosAndSyncAlarms(
            await api.updateTodo({
              id: state.editingId,
              title,
              note,
              isPinned,
              tags,
              reminderAt: fromLocalDatetimeInput(remVal),
              repeatRule: ((repVal || null) as RepeatRule) ?? null,
            })
          );
          state.editingId = null;
          render();
          showToast("已保存修改");
          scheduleAutoSync();
        } catch (err) {
          showToast(String(err));
        }
      });
  }

  // Settings Modal Events
  if (state.showSettings) {
    const closeSettings = () => {
      state.showSettings = false;
      state.settingsDraft = null;
      applyTheme(state.settings.theme);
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

    const readSettingsForm = (): AppSettings => {
      captureCurrentSettingsTabIntoDraft();
      const d = state.settingsDraft ?? state.settings;
      return {
        ...d,
        webdav: { ...d.webdav },
      };
    };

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
          androidSettings.setReminderSound(
            state.settings.reminderSound || "chime"
          );
          state.settingsDraft = null;
          state.showSettings = false;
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

async function drainAndroidPendingCheckins() {
  if (state.platform.isDesktop) return;
  const pending = androidSettings.consumePendingCheckins();
  if (pending.length === 0) return;
  try {
    setMedsAndSyncAlarms(await api.applyPendingCheckins(pending), true);
    render();
    showToast(`已同步 ${pending.length} 条锁屏吃药打卡 ✓`);
    scheduleAutoSync();
  } catch {
    // ignore
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !state.platform.isDesktop) {
    void drainAndroidPendingCheckins();
    if (state.showSettings) render();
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
    state.editingId = null;
    render();
    return;
  }
  if (state.showSettings) {
    state.showSettings = false;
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
    state.todos = todos;
    state.medications = medications;
    state.trash = trash;

    // Auto-collapse med card on boot if all today's doses are already completed
    const todayGroups = buildMedTimeGroups(toDateKey(new Date()));
    if (todayGroups.length > 0 && todayGroups.every((g) => g.allDone)) {
      state.medCardCollapsed = true;
    }

    syncAndroidAlarms();
    androidSettings.setReminderSound(settings.reminderSound || "chime");
    state.syncStatusText = settings.webdav.enabled
      ? "WebDAV 已就绪"
      : "本地模式";
    applyTheme(settings.theme);
    render();
    focusQuickInput();

    void api.ensureNotificationPermission();

    await api.onFocusInput(() => {
      void Promise.all([api.getTodos(), api.getMedications()]).then(
        ([freshTodos, freshMeds]) => {
          state.todos = freshTodos;
          state.medications = freshMeds;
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
  } catch (err) {
    const root = document.getElementById("app");
    if (root) {
      root.innerHTML = `<div class="empty-state">初始化失败：${escapeHtml(
        String(err)
      )}</div>`;
    }
  }
}

void bootstrap();
