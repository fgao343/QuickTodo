use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveTime, TimeZone, Timelike, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::OnceLock;
use uuid::Uuid;

pub fn normalize_daily_times(times: Vec<String>) -> Vec<String> {
    let mut clean: Vec<String> = Vec::new();
    for raw in times {
        let trimmed = raw.trim();
        if let Ok(t) = NaiveTime::parse_from_str(trimmed, "%H:%M") {
            let formatted = t.format("%H:%M").to_string();
            if !clean.contains(&formatted) {
                clean.push(formatted);
            }
        }
    }
    clean.sort();
    clean
}

pub fn today_local_date_key() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub fn now_local_hhmm() -> String {
    Local::now().format("%H:%M").to_string()
}

pub fn prune_old_checkins(checkins: &mut BTreeMap<String, BTreeMap<String, String>>) -> bool {
    let cutoff = (Local::now().date_naive() - Duration::days(90))
        .format("%Y-%m-%d")
        .to_string();
    let before = checkins.len();
    checkins.retain(|date_key, slots| date_key.as_str() >= cutoff.as_str() && !slots.is_empty());
    checkins.len() != before
}

pub fn parse_every_n_days(rule: &str) -> Option<i64> {
    let trimmed = rule.trim().to_lowercase();
    let rest = trimmed.strip_prefix("every:")?;
    let n = rest.trim().parse::<i64>().ok()?;
    if (2..=365).contains(&n) {
        Some(n)
    } else {
        None
    }
}

pub fn normalize_start_date(raw: Option<String>) -> Option<String> {
    let trimmed = raw?.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    NaiveDate::parse_from_str(&trimmed, "%Y-%m-%d")
        .ok()
        .map(|d| d.format("%Y-%m-%d").to_string())
}

pub fn normalize_med_repeat_rule(raw: Option<String>) -> String {
    normalize_repeat_rule(raw).unwrap_or_else(|| "daily".to_string())
}

pub fn normalize_repeat_rule(raw: Option<String>) -> Option<String> {
    let val = raw?.trim().to_lowercase();
    if val.is_empty() {
        return None;
    }
    match val.as_str() {
        "daily" | "weekdays" | "weekly" | "monthly" => Some(val),
        "every_2_days" => Some("every:2".to_string()),
        _ => {
            if let Some(rest) = val.strip_prefix("every:") {
                if let Ok(n) = rest.trim().parse::<i64>() {
                    if n <= 1 {
                        return Some("daily".to_string());
                    }
                    return Some(format!("every:{}", n.min(365)));
                }
            }
            None
        }
    }
}

/// Checks whether a medication plan is scheduled on `target_date` (local calendar date).
/// Anchor date = `start_date` if present, otherwise `created_at` local date.
/// Active floor = `max(created_at local date, start_date)` so historical dates before creation
/// never trigger missed-dose warnings or false alerts.
pub fn med_occurs_on_date(med: &MedicationPlan, target_date: NaiveDate) -> bool {
    if !med.enabled || med.daily_times.is_empty() {
        return false;
    }

    let created_date = parse_utc(&med.created_at).map(|u| u.with_timezone(&Local).date_naive());
    let start_date = med
        .start_date
        .as_deref()
        .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok());
    let anchor_date = start_date.or(created_date);
    let floor_date = match (created_date, start_date) {
        (Some(c), Some(s)) => Some(c.max(s)),
        (Some(c), None) => Some(c),
        (None, Some(s)) => Some(s),
        (None, None) => None,
    };

    if let Some(floor) = floor_date {
        if target_date < floor {
            return false;
        }
    }

    match med.repeat_rule.as_str() {
        "daily" => true,
        "weekdays" => !matches!(target_date.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun),
        "weekly" => anchor_date
            .map(|a| a.weekday() == target_date.weekday())
            .unwrap_or(true),
        "monthly" => anchor_date
            .map(|a| {
                let max_day = days_in_month(target_date.year(), target_date.month());
                target_date.day() == a.day().min(max_day)
            })
            .unwrap_or(true),
        other => {
            if let Some(n) = parse_every_n_days(other) {
                anchor_date
                    .map(|a| {
                        let diff = (target_date - a).num_days();
                        diff >= 0 && diff % n == 0
                    })
                    .unwrap_or(true)
            } else {
                true
            }
        }
    }
}

/// Computes the next occurrence in UTC ISO-8601 based on local calendar time,
/// always advancing strictly into the future relative to `now`.
pub fn next_repeat_reminder_utc(current_utc: Option<&str>, rule: &str) -> Option<String> {
    let now_local = Local::now();
    let mut dt_local = current_utc
        .and_then(parse_utc)
        .map(|u| u.with_timezone(&Local))
        .unwrap_or(now_local);

    let step = |d: DateTime<Local>| -> DateTime<Local> {
        if let Some(n) = parse_every_n_days(rule) {
            return d + Duration::days(n);
        }
        match rule {
            "daily" => d + Duration::days(1),
            "weekdays" => {
                let mut next = d + Duration::days(1);
                while matches!(next.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun) {
                    next += Duration::days(1);
                }
                next
            }
            "weekly" => d + Duration::days(7),
            "monthly" => {
                let (y, m) = if d.month() == 12 {
                    (d.year() + 1, 1)
                } else {
                    (d.year(), d.month() + 1)
                };
                let max_day = days_in_month(y, m);
                let day = d.day().min(max_day);
                let naive = chrono::NaiveDate::from_ymd_opt(y, m, day)
                    .and_then(|nd| nd.and_hms_opt(d.hour(), d.minute(), d.second()));
                naive
                    .and_then(|ndt| Local.from_local_datetime(&ndt).earliest())
                    .unwrap_or_else(|| d + Duration::days(30))
            }
            _ => d + Duration::days(1),
        }
    };

    // Always advance at least once, and keep advancing until strictly in the future
    for _ in 0..400 {
        dt_local = step(dt_local);
        if dt_local > now_local {
            break;
        }
    }

    Some(
        dt_local
            .with_timezone(&Utc)
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string(),
    )
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let next = if month == 12 {
        chrono::NaiveDate::from_ymd_opt(year + 1, 1, 1)
    } else {
        chrono::NaiveDate::from_ymd_opt(year, month + 1, 1)
    };
    next.and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

pub fn now_utc_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn parse_utc(ts: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(ts)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

pub fn new_short_id() -> String {
    let raw = Uuid::new_v4().simple().to_string();
    raw[..12].to_string()
}

pub fn extract_tags(input: &str) -> (String, Vec<String>) {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = TAG_RE.get_or_init(|| {
        Regex::new(r"(?:^|\s)#([^\s#⏰★]+)").expect("valid tag regex")
    });

    let mut tags: Vec<String> = Vec::new();
    for cap in re.captures_iter(input) {
        if let Some(m) = cap.get(1) {
            let t = m.as_str().trim().to_string();
            if !t.is_empty() && !tags.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
                tags.push(t);
            }
        }
    }

    let cleaned = re.replace_all(input, " ");
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let final_title = if cleaned.is_empty() {
        input.trim().to_string()
    } else {
        cleaned
    };

    (final_title, tags)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub is_completed: bool,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub reminder_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_rule: Option<String>,
    /// Legacy v1.4.x fields: accepted when reading old JSON for auto-migration into `medications`, never serialized.
    #[serde(default, skip_serializing)]
    pub todo_type: Option<String>,
    #[serde(default, skip_serializing)]
    pub dosage: String,
    #[serde(default, skip_serializing)]
    pub daily_times: Vec<String>,
    #[serde(default, skip_serializing)]
    pub checkins: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default)]
    pub reminder_fired: bool,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub completed_at: Option<String>,
    /// Legacy compatibility only: accepted when reading old cloud JSON, never serialized.
    #[serde(default, skip_serializing)]
    pub is_deleted: bool,
}

fn default_med_repeat() -> String {
    "daily".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MedicationPlan {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub dosage: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(default)]
    pub daily_times: Vec<String>,
    #[serde(default = "default_med_repeat")]
    pub repeat_rule: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_date: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub checkins: BTreeMap<String, BTreeMap<String, String>>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMedicationInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub dosage: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub daily_times: Vec<String>,
    #[serde(default)]
    pub repeat_rule: Option<String>,
    #[serde(default)]
    pub start_date: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub item: TodoItem,
    pub deleted_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoStoreData {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "now_utc_iso")]
    pub last_modified: String,
    #[serde(default)]
    pub last_md_hash: Option<String>,
    #[serde(default)]
    pub items: Vec<TodoItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub medications: Vec<MedicationPlan>,
}

fn default_schema_version() -> u32 {
    1
}

impl Default for TodoStoreData {
    fn default() -> Self {
        Self {
            schema_version: 1,
            last_modified: now_utc_iso(),
            last_md_hash: None,
            items: Vec::new(),
            medications: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub server_url: String,
    #[serde(default = "default_remote_dir")]
    pub remote_dir: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default = "default_true")]
    pub auto_sync: bool,
    #[serde(default = "default_sync_interval")]
    pub sync_interval_secs: u64,
}

fn default_remote_dir() -> String {
    "QuickTodo".to_string()
}

fn default_true() -> bool {
    true
}

fn default_sync_interval() -> u64 {
    900
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletedArchiveData {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub items: Vec<TodoItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebDavSyncState {
    #[serde(default)]
    pub dir_url: String,
    #[serde(default)]
    pub json_fingerprint: Option<String>,
    #[serde(default)]
    pub completed_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub md_fingerprint: Option<String>,
}

impl Default for WebDavConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            server_url: String::new(),
            remote_dir: default_remote_dir(),
            username: String::new(),
            password: String::new(),
            auto_sync: true,
            sync_interval_secs: default_sync_interval(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default = "default_shortcut")]
    pub global_shortcut: String,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default = "default_reminder_sound")]
    pub reminder_sound: String,
    #[serde(default = "default_sort_mode")]
    pub sort_mode: String,
    #[serde(default)]
    pub colorblind_mode: bool,
    #[serde(default = "default_true")]
    pub auto_check_update: bool,
    #[serde(default)]
    pub webdav: WebDavConfig,
}

fn default_theme() -> String {
    "light".to_string()
}

fn default_shortcut() -> String {
    "Alt+Q".to_string()
}

fn default_reminder_sound() -> String {
    "chime".to_string()
}

fn default_sort_mode() -> String {
    "created_desc".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            always_on_top: false,
            global_shortcut: default_shortcut(),
            auto_start: false,
            reminder_sound: default_reminder_sound(),
            sort_mode: default_sort_mode(),
            colorblind_mode: false,
            auto_check_update: true,
            webdav: WebDavConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddTodoInput {
    pub title: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub reminder_at: Option<String>,
    #[serde(default)]
    pub repeat_rule: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTodoInput {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub reminder_at: Option<String>,
    #[serde(default)]
    pub repeat_rule: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCheckinInput {
    pub todo_id: String,
    pub date_key: String,
    pub slot: String,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub success: bool,
    pub message: String,
    pub synced_at: String,
    pub merged_count: usize,
    pub markdown_imported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub is_desktop: bool,
    pub platform: String,
    pub data_dir: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_med(rule: &str, start_date: Option<&str>, created_at: &str) -> MedicationPlan {
        MedicationPlan {
            id: "med_test".to_string(),
            name: "测试药".to_string(),
            dosage: "每次 1 片".to_string(),
            note: String::new(),
            daily_times: vec!["08:30".to_string()],
            repeat_rule: rule.to_string(),
            start_date: start_date.map(String::from),
            enabled: true,
            checkins: BTreeMap::new(),
            created_at: created_at.to_string(),
            updated_at: created_at.to_string(),
        }
    }

    #[test]
    fn normalize_repeat_rules_supports_every_n_days() {
        assert_eq!(normalize_repeat_rule(Some("every:2".into())), Some("every:2".into()));
        assert_eq!(normalize_repeat_rule(Some("EVERY:3".into())), Some("every:3".into()));
        assert_eq!(normalize_repeat_rule(Some("every:1".into())), Some("daily".into()));
        assert_eq!(normalize_repeat_rule(Some("every:500".into())), Some("every:365".into()));
        assert_eq!(normalize_med_repeat_rule(Some("every:2".into())), "every:2");
        assert_eq!(normalize_med_repeat_rule(Some("invalid".into())), "daily");
        assert_eq!(parse_every_n_days("every:2"), Some(2));
        assert_eq!(parse_every_n_days("every:1"), None);
    }

    #[test]
    fn med_occurs_on_date_handles_every_n_days_and_anchor_boundaries() {
        let created = Local
            .with_ymd_and_hms(2026, 12, 6, 9, 0, 0)
            .earliest()
            .unwrap()
            .with_timezone(&Utc)
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();

        // Start today (12-06), every 2 days => 12-06, 12-08, 12-10
        let med_today = sample_med("every:2", Some("2026-12-06"), &created);
        assert!(!med_occurs_on_date(&med_today, NaiveDate::from_ymd_opt(2026, 12, 5).unwrap()));
        assert!(med_occurs_on_date(&med_today, NaiveDate::from_ymd_opt(2026, 12, 6).unwrap()));
        assert!(!med_occurs_on_date(&med_today, NaiveDate::from_ymd_opt(2026, 12, 7).unwrap()));
        assert!(med_occurs_on_date(&med_today, NaiveDate::from_ymd_opt(2026, 12, 8).unwrap()));

        // Start yesterday (12-05) before created (12-06), every 2 days:
        // 12-05 is before created floor (never overdue), 12-06 rest day, 12-07 due!
        let med_yesterday = sample_med("every:2", Some("2026-12-05"), &created);
        assert!(!med_occurs_on_date(&med_yesterday, NaiveDate::from_ymd_opt(2026, 12, 5).unwrap()));
        assert!(!med_occurs_on_date(&med_yesterday, NaiveDate::from_ymd_opt(2026, 12, 6).unwrap()));
        assert!(med_occurs_on_date(&med_yesterday, NaiveDate::from_ymd_opt(2026, 12, 7).unwrap()));
        assert!(!med_occurs_on_date(&med_yesterday, NaiveDate::from_ymd_opt(2026, 12, 8).unwrap()));
        assert!(med_occurs_on_date(&med_yesterday, NaiveDate::from_ymd_opt(2026, 12, 9).unwrap()));

        // Start tomorrow (12-07), every 3 days => 12-06 not active, 12-07 due, 12-10 due
        let med_tomorrow = sample_med("every:3", Some("2026-12-07"), &created);
        assert!(!med_occurs_on_date(&med_tomorrow, NaiveDate::from_ymd_opt(2026, 12, 6).unwrap()));
        assert!(med_occurs_on_date(&med_tomorrow, NaiveDate::from_ymd_opt(2026, 12, 7).unwrap()));
        assert!(!med_occurs_on_date(&med_tomorrow, NaiveDate::from_ymd_opt(2026, 12, 9).unwrap()));
        assert!(med_occurs_on_date(&med_tomorrow, NaiveDate::from_ymd_opt(2026, 12, 10).unwrap()));

        // Weekly anchored to custom Monday (2026-12-07) even though created Sunday (2026-12-06)
        let med_weekly = sample_med("weekly", Some("2026-12-07"), &created);
        assert!(!med_occurs_on_date(&med_weekly, NaiveDate::from_ymd_opt(2026, 12, 6).unwrap()));
        assert!(med_occurs_on_date(&med_weekly, NaiveDate::from_ymd_opt(2026, 12, 7).unwrap()));
        assert!(med_occurs_on_date(&med_weekly, NaiveDate::from_ymd_opt(2026, 12, 14).unwrap()));
    }
}
