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

export function formatShortDateTime(utcIso: string | null | undefined): string {
  if (!utcIso) return "";
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return `今天 ${hhmm}`;
  if (sameDay(d, yesterday)) return `昨天 ${hhmm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hhmm}`;
  }
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hhmm}`;
}

export function formatNotePreview(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s+/, "")
        .replace(/^```[\w-]*$/, "")
    )
    .filter(Boolean)
    .join("  ");
}

function renderInlineMarkdownEscaped(escaped: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000MDTOK${idx}\u0000`;
  };

  // 1. Protect inline `code` spans first
  let out = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(`<code class="md-inline-code">${code}</code>`)
  );

  // 2. Markdown links [text](https://...)
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_m, label: string, url: string) =>
      stash(
        `<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
      )
  );

  // 3. Bare http(s) URLs
  out = out.replace(
    /(https?:\/\/[^\s<)"']+)/g,
    (_m, url: string) =>
      stash(
        `<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
      )
  );

  // 4. Bold (**text**) and strikethrough (~~text~~)
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");

  // 5. Restore stashed tokens
  return out.replace(/\u0000MDTOK(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? "");
}

export function renderInlineMarkdown(raw: string): string {
  if (!raw) return "";
  return renderInlineMarkdownEscaped(escapeHtml(raw));
}

export function renderMarkdownHtml(raw: string): string {
  if (!raw || !raw.trim()) return "";
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  const isBlockStarter = (line: string): boolean => {
    const t = line.trim();
    if (!t) return true;
    if (/^```/.test(t)) return true;
    if (/^#{1,4}\s+/.test(t)) return true;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return true;
    if (/^>\s?/.test(t)) return true;
    if (/^[-*•]\s+/.test(t)) return true;
    if (/^\d+[.)]\s+/.test(t)) return true;
    return false;
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block ```lang
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith("```")) {
        i += 1;
      }
      const langBadge = lang
        ? `<div class="md-code-lang">${escapeHtml(lang)}</div>`
        : "";
      blocks.push(
        `<div class="md-code-block">${langBadge}<pre><code>${escapeHtml(
          codeLines.join("\n")
        )}</code></pre></div>`
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(`<hr class="md-hr" />`);
      i += 1;
      continue;
    }

    // Headings # .. ####
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = renderInlineMarkdown(headingMatch[2].trim());
      blocks.push(`<h${level + 1} class="md-h md-h${level}">${text}</h${level + 1}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        `<blockquote class="md-quote">${quoteLines
          .map((l) => renderInlineMarkdown(l))
          .join("<br/>")}</blockquote>`
      );
      continue;
    }

    // Unordered / Task list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        const content = lines[i].trim().replace(/^[-*•]\s+/, "");
        const taskMatch = content.match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          items.push(
            `<li class="md-task-item ${checked ? "done" : ""}"><span class="md-task-box">${
              checked ? "✓" : ""
            }</span><span>${renderInlineMarkdown(taskMatch[2])}</span></li>`
          );
        } else {
          items.push(`<li>${renderInlineMarkdown(content)}</li>`);
        }
        i += 1;
      }
      blocks.push(`<ul class="md-list">${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        const content = lines[i].trim().replace(/^\d+[.)]\s+/, "");
        items.push(`<li>${renderInlineMarkdown(content)}</li>`);
        i += 1;
      }
      blocks.push(`<ol class="md-list md-olist">${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (join consecutive plain lines until blank or block starter)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim()) break;
      if (paraLines.length > 0 && isBlockStarter(cur)) break;
      paraLines.push(cur);
      i += 1;
    }
    blocks.push(
      `<p class="md-p">${paraLines
        .map((l) => renderInlineMarkdown(l))
        .join("<br/>")}</p>`
    );
  }

  return blocks.join("");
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
