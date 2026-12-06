use crate::models::{
    extract_tags, new_short_id, normalize_repeat_rule, now_utc_iso, parse_every_n_days, parse_utc,
    MedicationPlan, TodoItem, TodoStoreData,
};
use chrono::{Local, NaiveDateTime, TimeZone, Utc};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

pub fn sha256_hex(content: &str) -> String {
    let normalized = content.replace("\r\n", "\n");
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn format_reminder_local(reminder_utc: &str) -> Option<String> {
    let dt = parse_utc(reminder_utc)?;
    let local_dt = dt.with_timezone(&Local);
    Some(local_dt.format("%Y-%m-%d %H:%M").to_string())
}

fn parse_reminder_local_to_utc(local_str: &str) -> Option<String> {
    let naive = NaiveDateTime::parse_from_str(local_str.trim(), "%Y-%m-%d %H:%M").ok()?;
    let local_dt = Local
        .from_local_datetime(&naive)
        .earliest()
        .or_else(|| Local.from_local_datetime(&naive).latest())?;
    Some(
        local_dt
            .with_timezone(&Utc)
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string(),
    )
}

fn repeat_rule_label(rule: &str) -> String {
    if let Some(n) = parse_every_n_days(rule) {
        return format!("每{}天", n);
    }
    match rule {
        "daily" => "每天".to_string(),
        "weekdays" => "工作日".to_string(),
        "weekly" => "每周".to_string(),
        "monthly" => "每月".to_string(),
        _ => String::new(),
    }
}

fn parse_repeat_rule_label(label: &str) -> Option<String> {
    let clean = label.trim().to_lowercase();
    match clean.as_str() {
        "每天" | "daily" => Some("daily".to_string()),
        "工作日" | "weekdays" => Some("weekdays".to_string()),
        "每周" | "weekly" => Some("weekly".to_string()),
        "每月" | "monthly" => Some("monthly".to_string()),
        "隔天" => Some("every:2".to_string()),
        _ => {
            if let Some(rest) = clean.strip_prefix("每") {
                let digits = rest
                    .trim_end_matches("一次")
                    .trim_end_matches("天")
                    .trim();
                if let Ok(n) = digits.parse::<i64>() {
                    return normalize_repeat_rule(Some(format!("every:{}", n)));
                }
            }
            normalize_repeat_rule(Some(clean))
        }
    }
}

fn format_item_line(item: &TodoItem) -> String {
    let check = if item.is_completed { "x" } else { " " };
    let mut parts: Vec<String> = Vec::new();
    if item.is_pinned && !item.is_completed {
        parts.push("★".to_string());
    }
    parts.push(item.title.trim().to_string());
    for tag in &item.tags {
        let clean = tag.trim().trim_start_matches('#');
        if !clean.is_empty() {
            parts.push(format!("#{}", clean));
        }
    }
    if let Some(ref rem) = item.reminder_at {
        if let Some(local_fmt) = format_reminder_local(rem) {
            parts.push(format!("⏰ {}", local_fmt));
        }
    }
    if let Some(ref rule) = item.repeat_rule {
        let lbl = repeat_rule_label(rule);
        if !lbl.is_empty() {
            parts.push(format!("🔁{}", lbl));
        }
    }

    let mut out = format!("- [{}] {} <!-- id:{} -->", check, parts.join(" "), item.id);
    if !item.note.trim().is_empty() {
        for line in item.note.replace("\r\n", "\n").lines() {
            out.push('\n');
            out.push_str("  > ");
            out.push_str(line);
        }
    }
    out
}

pub fn export_markdown(items: &[TodoItem], medications: &[MedicationPlan]) -> String {
    let mut active: Vec<&TodoItem> = items.iter().filter(|i| !i.is_deleted).collect();
    active.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| b.created_at.cmp(&a.created_at))
    });

    let pinned: Vec<&TodoItem> = active
        .iter()
        .copied()
        .filter(|i| !i.is_completed && i.is_pinned)
        .collect();
    let pending: Vec<&TodoItem> = active
        .iter()
        .copied()
        .filter(|i| !i.is_completed && !i.is_pinned)
        .collect();
    let completed: Vec<&TodoItem> = active
        .iter()
        .copied()
        .filter(|i| i.is_completed)
        .collect();

    let mut md = String::from("# QuickTodo\n");

    if !medications.is_empty() {
        md.push_str("\n## 💊 每日吃药\n");
        for med in medications {
            let status = if med.enabled { "" } else { "（已停用）" };
            let mut parts: Vec<String> = vec![format!("{}{}", med.name.trim(), status)];
            if !med.dosage.trim().is_empty() {
                parts.push(format!("[{}]", med.dosage.trim()));
            }
            if !med.daily_times.is_empty() {
                parts.push(format!("⏰ {}", med.daily_times.join(", ")));
            }
            let lbl = repeat_rule_label(&med.repeat_rule);
            if !lbl.is_empty() {
                parts.push(format!("🔁{}", lbl));
            }
            if let Some(ref sd) = med.start_date {
                if !sd.trim().is_empty() {
                    parts.push(format!("起{}", sd.trim()));
                }
            }
            if !med.note.trim().is_empty() {
                parts.push(format!("（{}）", med.note.trim()));
            }
            md.push_str(&format!("- 💊 {}\n", parts.join(" ")));
        }
    }

    if !pinned.is_empty() {
        md.push_str("\n## 置顶\n");
        for item in pinned {
            md.push_str(&format_item_line(item));
            md.push('\n');
        }
    }

    md.push_str("\n## 待办\n");
    if pending.is_empty() {
        md.push_str("<!-- 暂无普通待办，直接写 `- [ ] 事项 #标签` 即可同步 -->\n");
    } else {
        for item in pending {
            md.push_str(&format_item_line(item));
            md.push('\n');
        }
    }

    if !completed.is_empty() {
        md.push_str("\n## 已完成\n");
        for item in completed {
            md.push_str(&format_item_line(item));
            md.push('\n');
        }
    }

    md
}

#[derive(Debug)]
struct ParsedMdItem {
    id: Option<String>,
    title: String,
    note: String,
    is_completed: bool,
    is_pinned: bool,
    tags: Vec<String>,
    reminder_at: Option<String>,
    repeat_rule: Option<String>,
}

fn parse_markdown_items(md: &str) -> Vec<ParsedMdItem> {
    static TASK_RE: OnceLock<Regex> = OnceLock::new();
    static ID_RE: OnceLock<Regex> = OnceLock::new();
    static REMINDER_RE: OnceLock<Regex> = OnceLock::new();
    static REPEAT_RE: OnceLock<Regex> = OnceLock::new();

    let task_re = TASK_RE.get_or_init(|| {
        Regex::new(r"^\s*[-*]\s+\[([ xX])\]\s+(.+)$").expect("valid task regex")
    });
    let id_re = ID_RE.get_or_init(|| {
        Regex::new(r"<!--\s*id:([A-Za-z0-9_-]+)\s*-->").expect("valid id regex")
    });
    let reminder_re = REMINDER_RE.get_or_init(|| {
        Regex::new(r"⏰\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})").expect("valid reminder regex")
    });
    let repeat_re = REPEAT_RE.get_or_init(|| {
        Regex::new(r"🔁\s*([^\s]+)").expect("valid repeat regex")
    });

    let mut parsed: Vec<ParsedMdItem> = Vec::new();
    let mut in_pinned_section = false;

    for raw_line in md.replace("\r\n", "\n").lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("## ") {
            let heading = trimmed.trim_start_matches("## ").trim();
            in_pinned_section = heading.contains("置顶") || heading.eq_ignore_ascii_case("pinned");
            continue;
        }

        if let Some(cap) = task_re.captures(raw_line) {
            let is_completed = cap
                .get(1)
                .map(|m| m.as_str().eq_ignore_ascii_case("x"))
                .unwrap_or(false);
            let mut body = cap.get(2).map(|m| m.as_str()).unwrap_or("").to_string();

            let id = id_re
                .captures(&body)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().to_string());
            body = id_re.replace_all(&body, "").to_string();

            let reminder_at = reminder_re
                .captures(&body)
                .and_then(|c| c.get(1))
                .and_then(|m| parse_reminder_local_to_utc(m.as_str()));
            body = reminder_re.replace_all(&body, "").to_string();

            let repeat_rule = repeat_re
                .captures(&body)
                .and_then(|c| c.get(1))
                .and_then(|m| parse_repeat_rule_label(m.as_str()));
            body = repeat_re.replace_all(&body, "").to_string();

            let has_star = body.contains('★');
            body = body.replace('★', " ");

            let (title, tags) = extract_tags(&body);
            if title.is_empty() {
                continue;
            }

            parsed.push(ParsedMdItem {
                id,
                title,
                note: String::new(),
                is_completed,
                is_pinned: (has_star || in_pinned_section) && !is_completed,
                tags,
                reminder_at,
                repeat_rule,
            });
        } else if (raw_line.starts_with("  > ") || raw_line.starts_with("\t> ") || trimmed.starts_with("> "))
            && !parsed.is_empty()
        {
            if let Some(last) = parsed.last_mut() {
                let note_line = trimmed.trim_start_matches('>').trim_start();
                if !last.note.is_empty() {
                    last.note.push('\n');
                }
                last.note.push_str(note_line);
            }
        }
    }

    parsed
}

/// Applies changes from an externally edited `todos.md` into `store`.
/// Returns `true` if any item was added, updated, or soft-deleted.
pub fn merge_external_markdown(store: &mut TodoStoreData, md_content: &str) -> bool {
    let md_items = parse_markdown_items(md_content);
    // Guard against accidentally wiping everything if file is completely blank/corrupt
    if md_items.is_empty() && !md_content.contains("# QuickTodo") {
        return false;
    }

    let now = now_utc_iso();
    let mut changed = false;
    let mut seen_ids: HashSet<String> = HashSet::new();

    // Map existing index by id and fallback title
    let mut id_to_idx: HashMap<String, usize> = HashMap::new();
    for (idx, item) in store.items.iter().enumerate() {
        id_to_idx.insert(item.id.clone(), idx);
    }

    let mut next_order = store
        .items
        .iter()
        .map(|i| i.sort_order)
        .max()
        .unwrap_or(0)
        + 10;

    for (pos, md_item) in md_items.into_iter().enumerate() {
        let matched_idx = md_item
            .id
            .as_ref()
            .and_then(|id| id_to_idx.get(id).copied())
            .or_else(|| {
                // Fallback match by title for items without id comment
                store.items.iter().position(|existing| {
                    !existing.is_deleted
                        && !seen_ids.contains(&existing.id)
                        && existing.title.trim() == md_item.title.trim()
                })
            });

        if let Some(idx) = matched_idx {
            let item = &mut store.items[idx];
            seen_ids.insert(item.id.clone());

            let mut item_changed = false;
            if item.is_deleted {
                item.is_deleted = false;
                item_changed = true;
            }
            if item.title != md_item.title {
                item.title = md_item.title;
                item_changed = true;
            }
            if item.note != md_item.note {
                item.note = md_item.note;
                item_changed = true;
            }
            if item.is_completed != md_item.is_completed {
                item.is_completed = md_item.is_completed;
                item.completed_at = if md_item.is_completed {
                    Some(now.clone())
                } else {
                    None
                };
                item_changed = true;
            }
            if !item.is_completed && item.is_pinned != md_item.is_pinned {
                item.is_pinned = md_item.is_pinned;
                item_changed = true;
            }
            if item.tags != md_item.tags {
                item.tags = md_item.tags;
                item_changed = true;
            }
            if item.reminder_at != md_item.reminder_at {
                item.reminder_at = md_item.reminder_at;
                item.reminder_fired = false;
                item_changed = true;
            }
            if item.repeat_rule != md_item.repeat_rule {
                item.repeat_rule = md_item.repeat_rule;
                item_changed = true;
            }
            if item_changed {
                item.updated_at = now.clone();
                changed = true;
            }
        } else {
            let id = md_item.id.unwrap_or_else(new_short_id);
            seen_ids.insert(id.clone());
            let new_item = TodoItem {
                id: id.clone(),
                title: md_item.title,
                note: md_item.note,
                is_completed: md_item.is_completed,
                is_pinned: md_item.is_pinned,
                sort_order: next_order + (pos as i64) * 10,
                tags: md_item.tags,
                reminder_at: md_item.reminder_at,
                todo_type: None,
                repeat_rule: md_item.repeat_rule,
                dosage: String::new(),
                daily_times: Vec::new(),
                checkins: std::collections::BTreeMap::new(),
                reminder_fired: false,
                created_at: now.clone(),
                updated_at: now.clone(),
                completed_at: if md_item.is_completed {
                    Some(now.clone())
                } else {
                    None
                },
                is_deleted: false,
            };
            next_order += 10;
            id_to_idx.insert(id, store.items.len());
            store.items.push(new_item);
            changed = true;
        }
    }

    // Items present as active in store but deleted from todos.md -> remove directly
    let before = store.items.len();
    store.items.retain(|item| seen_ids.contains(&item.id));
    if store.items.len() != before {
        changed = true;
    }

    if changed {
        store.last_modified = now;
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_external_edit_markdown() {
        let mut store = TodoStoreData::default();
        store.items.push(TodoItem {
            id: "abc123456789".to_string(),
            title: "买牛奶".to_string(),
            note: "全脂 1L".to_string(),
            is_completed: false,
            is_pinned: true,
            sort_order: 10,
            tags: vec!["生活".to_string()],
            reminder_at: None,
            todo_type: None,
            repeat_rule: None,
            dosage: String::new(),
            daily_times: Vec::new(),
            checkins: std::collections::BTreeMap::new(),
            reminder_fired: false,
            created_at: "2026-11-25T01:00:00Z".to_string(),
            updated_at: "2026-11-25T01:00:00Z".to_string(),
            completed_at: None,
            is_deleted: false,
        });

        let md = export_markdown(&store.items, &store.medications);
        assert!(md.contains("买牛奶 #生活 <!-- id:abc123456789 -->"));
        assert!(md.contains("  > 全脂 1L"));

        // Simulate user editing todos.md on phone: checking off item & adding a brand new item
        let edited = md.replace("- [ ] ★ 买牛奶", "- [x] ★ 买牛奶")
            + "\n- [ ] 整理周报 #工作\n  > 记得贴数据图\n";
        let changed = merge_external_markdown(&mut store, &edited);
        assert!(changed);
        assert!(store.items[0].is_completed);
        assert_eq!(store.items.len(), 2);
        assert_eq!(store.items[1].title, "整理周报");
        assert_eq!(store.items[1].tags, vec!["工作".to_string()]);
        assert_eq!(store.items[1].note, "记得贴数据图");

        // Verify every-N-days repeat roundtrip in markdown
        let edited2 = edited + "\n- [ ] 浇花 🔁每2天\n- [ ] 换水 🔁隔天\n";
        assert!(merge_external_markdown(&mut store, &edited2));
        let water = store.items.iter().find(|i| i.title == "浇花").unwrap();
        assert_eq!(water.repeat_rule.as_deref(), Some("every:2"));
        let change = store.items.iter().find(|i| i.title == "换水").unwrap();
        assert_eq!(change.repeat_rule.as_deref(), Some("every:2"));
        let exported = export_markdown(&store.items, &store.medications);
        assert!(exported.contains("浇花 🔁每2天"));
    }
}
