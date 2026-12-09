export type EveryNDaysRule = `every:${number}`;
export type RepeatRule = "daily" | "weekdays" | "weekly" | "monthly" | EveryNDaysRule | null;
export type MedRepeatRule = "daily" | "weekdays" | "weekly" | "monthly" | EveryNDaysRule;

export interface TodoItem {
  id: string;
  title: string;
  note: string;
  isCompleted: boolean;
  isPinned: boolean;
  sortOrder: number;
  tags: string[];
  reminderAt: string | null;
  repeatRule?: RepeatRule;
  reminderFired: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  isDeleted: boolean;
}

export interface MedicationPlan {
  id: string;
  name: string;
  dosage?: string;
  note?: string;
  dailyTimes: string[];
  repeatRule: MedRepeatRule;
  startDate?: string | null;
  enabled: boolean;
  checkins?: Record<string, Record<string, string>>;
  createdAt: string;
  updatedAt: string;
}

export interface SaveMedicationInput {
  id?: string | null;
  name: string;
  dosage: string;
  note: string;
  dailyTimes: string[];
  repeatRule: MedRepeatRule;
  startDate?: string | null;
  enabled: boolean;
}

export interface WebDavConfig {
  enabled: boolean;
  serverUrl: string;
  remoteDir: string;
  username: string;
  password: string;
  autoSync: boolean;
  syncIntervalSecs: number;
}

export type ReminderSoundId =
  | "chime"
  | "bell"
  | "digital"
  | "soft"
  | "system"
  | "mute";

export interface AppSettings {
  theme: "light" | "dark" | string;
  alwaysOnTop: boolean;
  globalShortcut: string;
  autoStart: boolean;
  reminderSound?: ReminderSoundId | string;
  sortMode?: "created_desc" | "created_asc" | string;
  colorblindMode?: boolean;
  autoCheckUpdate?: boolean;
  webdav: WebDavConfig;
}

export interface AddTodoInput {
  title: string;
  note?: string;
  isPinned?: boolean;
  tags?: string[];
  reminderAt?: string | null;
  repeatRule?: RepeatRule;
}

export interface UpdateTodoInput {
  id: string;
  title: string;
  note: string;
  isPinned: boolean;
  tags: string[];
  reminderAt: string | null;
  repeatRule?: RepeatRule;
}

export interface PendingCheckinInput {
  todoId: string;
  dateKey: string;
  slot: string;
  checkedAt: string;
}

export interface MedReminderPayload {
  meds: MedicationPlan[];
  slot: string;
  dateKey: string;
}

export interface SyncResult {
  success: boolean;
  message: string;
  syncedAt: string;
  mergedCount: number;
  markdownImported: boolean;
}

export interface SyncCommandResponse {
  result: SyncResult;
  items: TodoItem[];
  medications: MedicationPlan[];
}

export interface TrashItem {
  item: TodoItem;
  deletedAt: string;
}

export interface PlatformInfo {
  isDesktop: boolean;
  platform: string;
  dataDir: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string;
  assetName?: string | null;
  assetUrl?: string | null;
  assetSize?: number | null;
  downloadUrl: string;
}
