export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function toLocalDatetimeInput(utcIso: string | null): string {
  if (!utcIso) return "";
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}`;
}

export function fromLocalDatetimeInput(val: string): string | null {
  if (!val || !val.trim()) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function presetReminderIso(
  preset: "15m" | "1h" | "today18" | "tomorrow9"
): string {
  const now = new Date();
  if (preset === "15m") {
    now.setMinutes(now.getMinutes() + 15);
  } else if (preset === "1h") {
    now.setHours(now.getHours() + 1);
  } else if (preset === "today18") {
    now.setHours(18, 0, 0, 0);
    if (now.getTime() <= Date.now()) {
      now.setDate(now.getDate() + 1);
    }
  } else if (preset === "tomorrow9") {
    now.setDate(now.getDate() + 1);
    now.setHours(9, 0, 0, 0);
  }
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function formatReminderLabel(utcIso: string | null): {
  text: string;
  overdue: boolean;
} | null {
  if (!utcIso) return null;
  const target = new Date(utcIso);
  if (Number.isNaN(target.getTime())) return null;

  const now = new Date();
  const overdue = target.getTime() < now.getTime();
  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;

  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);

  if (sameDay(target, now)) {
    return { text: `今天 ${hhmm}`, overdue };
  }
  if (sameDay(target, tomorrow)) {
    return { text: `明天 ${hhmm}`, overdue };
  }
  return {
    text: `${pad2(target.getMonth() + 1)}/${pad2(target.getDate())} ${hhmm}`,
    overdue,
  };
}

export function formatClockTime(utcIso: string): string {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return "";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatHHMM(utcIso: string | null): string {
  if (!utcIso) return "";
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return "";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function repeatRuleText(rule: string | null | undefined): string {
  switch (rule) {
    case "daily":
      return "每天";
    case "weekdays":
      return "工作日";
    case "weekly":
      return "每周";
    case "monthly":
      return "每月";
    default:
      return "";
  }
}

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todoOccursOnDate(
  reminderAt: string | null,
  repeatRule: string | null | undefined,
  dateKey: string
): boolean {
  if (!reminderAt) return false;
  const start = new Date(reminderAt);
  if (Number.isNaN(start.getTime())) return false;

  const [y, m, d] = dateKey.split("-").map(Number);
  const targetStart = new Date(y, m - 1, d, 0, 0, 0, 0);
  const startDay = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate(),
    0,
    0,
    0,
    0
  );

  if (!repeatRule) {
    return targetStart.getTime() === startDay.getTime();
  }

  // Project repeating reminders from their start date forward (and today if overdue)
  const today = new Date();
  const todayStart = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
    0,
    0,
    0,
    0
  );
  const earliest = startDay.getTime() < todayStart.getTime() ? startDay : startDay;
  if (targetStart.getTime() < earliest.getTime()) return false;

  if (repeatRule === "daily") return true;
  if (repeatRule === "weekdays") {
    const dow = targetStart.getDay();
    return dow >= 1 && dow <= 5;
  }
  if (repeatRule === "weekly") {
    return targetStart.getDay() === startDay.getDay();
  }
  if (repeatRule === "monthly") {
    const lastDayOfTargetMonth = new Date(y, m, 0).getDate();
    const expectedDay = Math.min(startDay.getDate(), lastDayOfTargetMonth);
    return targetStart.getDate() === expectedDay;
  }
  return false;
}
