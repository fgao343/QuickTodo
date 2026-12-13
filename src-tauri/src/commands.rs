use crate::models::{
    extract_tags, new_short_id, next_repeat_reminder_utc, normalize_daily_times,
    normalize_med_repeat_rule, normalize_repeat_rule, normalize_start_date, now_local_hhmm,
    now_utc_iso, prune_old_checkins, AddTodoInput, AppSettings, MedicationPlan,
    PendingCheckinInput, PlatformInfo, SaveMedicationInput, SyncResult, TodoItem, TrashItem,
    UpdateTodoInput, WebDavConfig,
};
use crate::updater::{self, UpdateCheckResult};
use crate::webdav;
use crate::AppState;
use chrono::{Duration, Utc};
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::{AppHandle, State};

fn active_sorted_items(items: &[TodoItem]) -> Vec<TodoItem> {
    let mut visible: Vec<TodoItem> = items
        .iter()
        .filter(|i| !i.is_deleted)
        .cloned()
        .collect();
    visible.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
    visible
}

fn sorted_medications(meds: &[MedicationPlan]) -> Vec<MedicationPlan> {
    let mut list: Vec<MedicationPlan> = meds.to_vec();
    list.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    list
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCommandResponse {
    pub result: SyncResult,
    pub items: Vec<TodoItem>,
    pub medications: Vec<MedicationPlan>,
}

#[tauri::command]
pub fn get_platform_info(state: State<'_, AppState>) -> PlatformInfo {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let (is_desktop, platform) = (true, std::env::consts::OS.to_string());
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let (is_desktop, platform) = (false, std::env::consts::OS.to_string());

    PlatformInfo {
        is_desktop,
        platform,
        data_dir: state.storage.data_dir().to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn get_todos(state: State<'_, AppState>) -> Result<Vec<TodoItem>, String> {
    if let Ok(fresh) = state.storage.load_store() {
        let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
        *guard = fresh;
        return Ok(active_sorted_items(&guard.items));
    }
    let guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn get_medications(state: State<'_, AppState>) -> Result<Vec<MedicationPlan>, String> {
    if let Ok(fresh) = state.storage.load_store() {
        let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
        *guard = fresh;
        return Ok(sorted_medications(&guard.medications));
    }
    let guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    Ok(sorted_medications(&guard.medications))
}

fn sync_mobile_reminders(_app: &AppHandle, _items: &[TodoItem]) {
    #[cfg(target_os = "android")]
    crate::mobile_reminders::reschedule_all(_app, _items);
}

#[tauri::command]
pub fn add_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    input: AddTodoInput,
) -> Result<Vec<TodoItem>, String> {
    let raw_title = input.title.trim();
    if raw_title.is_empty() {
        return Err("待办内容不能为空".to_string());
    }

    let (clean_title, mut extracted_tags) = extract_tags(raw_title);
    for t in input.tags {
        let clean = t.trim().trim_start_matches('#').to_string();
        if !clean.is_empty() && !extracted_tags.iter().any(|x| x.eq_ignore_ascii_case(&clean)) {
            extracted_tags.push(clean);
        }
    }

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let min_order = guard
        .items
        .iter()
        .filter(|i| !i.is_deleted)
        .map(|i| i.sort_order)
        .min()
        .unwrap_or(100);

    let now = now_utc_iso();
    let repeat_rule = normalize_repeat_rule(input.repeat_rule);
    let mut reminder_at = input.reminder_at.filter(|s| !s.trim().is_empty());
    if repeat_rule.is_some() && reminder_at.is_none() {
        reminder_at = next_repeat_reminder_utc(None, repeat_rule.as_deref().unwrap_or("daily"));
    }

    let item = TodoItem {
        id: new_short_id(),
        title: clean_title,
        note: input.note.trim().to_string(),
        is_completed: false,
        is_pinned: input.is_pinned,
        sort_order: min_order - 10,
        tags: extracted_tags,
        reminder_at,
        repeat_rule,
        todo_type: None,
        dosage: String::new(),
        daily_times: Vec::new(),
        checkins: BTreeMap::new(),
        reminder_fired: false,
        created_at: now.clone(),
        updated_at: now,
        completed_at: None,
        is_deleted: false,
    };

    guard.items.push(item);
    state.storage.save_store(&mut guard)?;
    sync_mobile_reminders(&app, &guard.items);
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn update_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpdateTodoInput,
) -> Result<Vec<TodoItem>, String> {
    let raw_title = input.title.trim();
    if raw_title.is_empty() {
        return Err("待办内容不能为空".to_string());
    }

    let (clean_title, mut tags) = extract_tags(raw_title);
    for t in input.tags {
        let clean = t.trim().trim_start_matches('#').to_string();
        if !clean.is_empty() && !tags.iter().any(|x| x.eq_ignore_ascii_case(&clean)) {
            tags.push(clean);
        }
    }

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let item = guard
        .items
        .iter_mut()
        .find(|i| i.id == input.id)
        .ok_or_else(|| "未找到该待办事项".to_string())?;

    let new_repeat = normalize_repeat_rule(input.repeat_rule);
    let mut new_reminder = input.reminder_at.filter(|s| !s.trim().is_empty());
    if new_repeat.is_some() && new_reminder.is_none() {
        new_reminder = next_repeat_reminder_utc(None, new_repeat.as_deref().unwrap_or("daily"));
    }
    if item.reminder_at != new_reminder || item.repeat_rule != new_repeat {
        item.reminder_at = new_reminder;
        item.repeat_rule = new_repeat;
        item.reminder_fired = false;
    }

    item.title = clean_title;
    item.note = input.note.trim().to_string();
    item.is_pinned = input.is_pinned;
    item.tags = tags;
    item.updated_at = now_utc_iso();

    state.storage.save_store(&mut guard)?;
    sync_mobile_reminders(&app, &guard.items);
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn toggle_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<TodoItem>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let item = guard
        .items
        .iter_mut()
        .find(|i| i.id == id)
        .ok_or_else(|| "未找到该待办事项".to_string())?;

    let now = now_utc_iso();
    if !item.is_completed {
        if let Some(ref rule) = item.repeat_rule.clone() {
            item.reminder_at = next_repeat_reminder_utc(item.reminder_at.as_deref(), rule);
            item.reminder_fired = false;
            item.completed_at = Some(now.clone());
            item.updated_at = now;
            state.storage.save_store(&mut guard)?;
            sync_mobile_reminders(&app, &guard.items);
            return Ok(active_sorted_items(&guard.items));
        }
    }

    item.is_completed = !item.is_completed;
    item.completed_at = if item.is_completed {
        Some(now.clone())
    } else {
        None
    };
    item.updated_at = now;

    state.storage.save_store(&mut guard)?;
    sync_mobile_reminders(&app, &guard.items);
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn save_medication(
    state: State<'_, AppState>,
    input: SaveMedicationInput,
) -> Result<Vec<MedicationPlan>, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("药品名称不能为空".to_string());
    }
    let daily_times = normalize_daily_times(input.daily_times);
    if daily_times.is_empty() {
        return Err("请至少设置一个服药提醒时间".to_string());
    }

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let now = now_utc_iso();
    let dosage = input.dosage.trim().to_string();
    let note = input.note.trim().to_string();
    let repeat_rule = normalize_med_repeat_rule(input.repeat_rule);
    let start_date = if matches!(repeat_rule.as_str(), "daily" | "weekdays") {
        None
    } else {
        normalize_start_date(input.start_date)
    };

    if let Some(ref target_id) = input.id.filter(|s| !s.trim().is_empty()) {
        if let Some(existing) = guard.medications.iter_mut().find(|m| m.id == *target_id) {
            existing.name = name;
            existing.dosage = dosage;
            existing.note = note;
            existing.daily_times = daily_times;
            existing.repeat_rule = repeat_rule;
            existing.start_date = start_date;
            existing.enabled = input.enabled;
            existing.updated_at = now;
            state.storage.save_store(&mut guard)?;
            return Ok(sorted_medications(&guard.medications));
        }
    }

    let med = MedicationPlan {
        id: new_short_id(),
        name,
        dosage,
        note,
        daily_times,
        repeat_rule,
        start_date,
        enabled: input.enabled,
        checkins: BTreeMap::new(),
        created_at: now.clone(),
        updated_at: now,
    };
    guard.medications.push(med);
    state.storage.save_store(&mut guard)?;
    Ok(sorted_medications(&guard.medications))
}

#[tauri::command]
pub fn save_medications_batch(
    state: State<'_, AppState>,
    inputs: Vec<SaveMedicationInput>,
) -> Result<Vec<MedicationPlan>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let now = now_utc_iso();
    let old_meds = guard.medications.clone();
    let mut next_meds: Vec<MedicationPlan> = Vec::with_capacity(inputs.len());

    for (idx, input) in inputs.into_iter().enumerate() {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(format!("第 {} 种药的名称不能为空", idx + 1));
        }
        let daily_times = normalize_daily_times(input.daily_times);
        if daily_times.is_empty() {
            return Err(format!("「{}」请至少设置一个提醒时间", name));
        }
        let dosage = input.dosage.trim().to_string();
        let note = input.note.trim().to_string();
        let repeat_rule = normalize_med_repeat_rule(input.repeat_rule);
        let start_date = if matches!(repeat_rule.as_str(), "daily" | "weekdays") {
            None
        } else {
            normalize_start_date(input.start_date)
        };

        let existing = input
            .id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .and_then(|id| old_meds.iter().find(|m| m.id == id));

        if let Some(prev) = existing {
            let changed = prev.name != name
                || prev.dosage != dosage
                || prev.note != note
                || prev.daily_times != daily_times
                || prev.repeat_rule != repeat_rule
                || prev.start_date != start_date
                || prev.enabled != input.enabled;
            next_meds.push(MedicationPlan {
                id: prev.id.clone(),
                name,
                dosage,
                note,
                daily_times,
                repeat_rule,
                start_date,
                enabled: input.enabled,
                checkins: prev.checkins.clone(),
                created_at: prev.created_at.clone(),
                updated_at: if changed {
                    now.clone()
                } else {
                    prev.updated_at.clone()
                },
            });
        } else {
            next_meds.push(MedicationPlan {
                id: new_short_id(),
                name,
                dosage,
                note,
                daily_times,
                repeat_rule,
                start_date,
                enabled: input.enabled,
                checkins: BTreeMap::new(),
                created_at: now.clone(),
                updated_at: now.clone(),
            });
        }
    }

    guard.medications = next_meds;
    state.storage.save_store(&mut guard)?;
    Ok(sorted_medications(&guard.medications))
}

#[tauri::command]
pub fn delete_medication(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<MedicationPlan>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let before = guard.medications.len();
    guard.medications.retain(|m| m.id != id);
    if guard.medications.len() != before {
        state.storage.save_store(&mut guard)?;
    }
    Ok(sorted_medications(&guard.medications))
}

#[tauri::command]
pub fn toggle_medication_checkin(
    state: State<'_, AppState>,
    id: String,
    date_key: String,
    slot: String,
) -> Result<Vec<MedicationPlan>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let med = guard
        .medications
        .iter_mut()
        .find(|m| m.id == id)
        .ok_or_else(|| "未找到该药品".to_string())?;

    let day_map = med.checkins.entry(date_key.clone()).or_default();
    if day_map.contains_key(&slot) {
        day_map.remove(&slot);
    } else {
        day_map.insert(slot, now_local_hhmm());
    }
    if day_map.is_empty() {
        med.checkins.remove(&date_key);
    }
    prune_old_checkins(&mut med.checkins);

    state.storage.save_store(&mut guard)?;
    Ok(sorted_medications(&guard.medications))
}

#[tauri::command]
pub fn batch_toggle_medication_slot(
    state: State<'_, AppState>,
    ids: Vec<String>,
    date_key: String,
    slot: String,
    checked: bool,
) -> Result<Vec<MedicationPlan>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let hhmm = now_local_hhmm();
    let mut changed = false;

    for med in &mut guard.medications {
        if !ids.contains(&med.id) {
            continue;
        }
        let mut med_changed = false;
        let day_map = med.checkins.entry(date_key.clone()).or_default();
        if checked {
            if !day_map.contains_key(&slot) {
                day_map.insert(slot.clone(), hhmm.clone());
                med_changed = true;
            }
        } else if day_map.remove(&slot).is_some() {
            med_changed = true;
        }
        if day_map.is_empty() {
            med.checkins.remove(&date_key);
        }
        if med_changed {
            prune_old_checkins(&mut med.checkins);
            changed = true;
        }
    }

    if changed {
        state.storage.save_store(&mut guard)?;
    }
    Ok(sorted_medications(&guard.medications))
}

#[tauri::command]
pub fn apply_pending_checkins(
    state: State<'_, AppState>,
    entries: Vec<PendingCheckinInput>,
) -> Result<Vec<MedicationPlan>, String> {
    if entries.is_empty() {
        let guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
        return Ok(sorted_medications(&guard.medications));
    }

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let mut changed = false;

    for entry in entries {
        if entry.slot.is_empty() || entry.date_key.is_empty() {
            continue;
        }
        let ts = if entry.checked_at.trim().is_empty() {
            now_local_hhmm()
        } else {
            entry.checked_at
        };
        for raw_id in entry.todo_id.split(',') {
            let id = raw_id.trim();
            if id.is_empty() {
                continue;
            }
            if let Some(med) = guard.medications.iter_mut().find(|m| m.id == id) {
                let day_map = med.checkins.entry(entry.date_key.clone()).or_default();
                if day_map.get(&entry.slot).map(|v| v != &ts).unwrap_or(true) {
                    day_map.insert(entry.slot.clone(), ts.clone());
                    prune_old_checkins(&mut med.checkins);
                    changed = true;
                }
            }
        }
    }

    if changed {
        state.storage.save_store(&mut guard)?;
    }
    Ok(sorted_medications(&guard.medications))
}

#[tauri::command]
pub fn toggle_pin(state: State<'_, AppState>, id: String) -> Result<Vec<TodoItem>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let item = guard
        .items
        .iter_mut()
        .find(|i| i.id == id)
        .ok_or_else(|| "未找到该待办事项".to_string())?;

    item.is_pinned = !item.is_pinned;
    item.updated_at = now_utc_iso();

    state.storage.save_store(&mut guard)?;
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn delete_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<TodoItem>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    if let Some(pos) = guard.items.iter().position(|i| i.id == id) {
        let removed = guard.items.remove(pos);
        state.storage.push_to_trash(vec![removed])?;
        state.storage.save_store(&mut guard)?;
        sync_mobile_reminders(&app, &guard.items);
    }
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn clear_completed(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<TodoItem>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let mut removed_items: Vec<TodoItem> = Vec::new();
    let mut kept: Vec<TodoItem> = Vec::with_capacity(guard.items.len());
    for item in guard.items.drain(..) {
        if item.is_completed {
            removed_items.push(item);
        } else {
            kept.push(item);
        }
    }
    guard.items = kept;
    if !removed_items.is_empty() {
        state.storage.push_to_trash(removed_items)?;
        state.storage.save_store(&mut guard)?;
        sync_mobile_reminders(&app, &guard.items);
    }
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn get_trash(state: State<'_, AppState>) -> Result<Vec<TrashItem>, String> {
    Ok(state.storage.load_trash())
}

#[tauri::command]
pub fn restore_trash_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<TodoItem>, String> {
    let Some(mut item) = state.storage.take_from_trash(&id)? else {
        let guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
        return Ok(active_sorted_items(&guard.items));
    };

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    item.is_deleted = false;
    item.updated_at = now_utc_iso();
    guard.items.retain(|i| i.id != item.id);
    guard.items.push(item);
    state.storage.save_store(&mut guard)?;
    sync_mobile_reminders(&app, &guard.items);
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn delete_trash_item(state: State<'_, AppState>, id: String) -> Result<Vec<TrashItem>, String> {
    state.storage.delete_from_trash(&id)
}

#[tauri::command]
pub fn clear_trash(state: State<'_, AppState>) -> Result<Vec<TrashItem>, String> {
    state.storage.clear_trash()
}

#[tauri::command]
pub fn reorder_todos(
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> Result<Vec<TodoItem>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let now = now_utc_iso();
    for (idx, id) in ordered_ids.iter().enumerate() {
        if let Some(item) = guard.items.iter_mut().find(|i| i.id == *id) {
            let new_order = (idx as i64) * 10;
            if item.sort_order != new_order {
                item.sort_order = new_order;
                item.updated_at = now.clone();
            }
        }
    }
    state.storage.save_store(&mut guard)?;
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn rename_tag(
    state: State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<Vec<TodoItem>, String> {
    let old_clean = old_name.trim().trim_start_matches('#').to_string();
    let new_clean = new_name.trim().trim_start_matches('#').to_string();
    if old_clean.is_empty() || new_clean.is_empty() {
        return Err("标签名称不能为空".to_string());
    }
    if new_clean.chars().any(|c| c.is_whitespace() || c == '#') {
        return Err("标签名称不能包含空格或 #".to_string());
    }

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    if old_clean == new_clean {
        return Ok(active_sorted_items(&guard.items));
    }

    let now = now_utc_iso();
    let mut any_changed = false;
    for item in &mut guard.items {
        if item.tags.iter().any(|t| t == &old_clean) {
            let mut next_tags: Vec<String> = Vec::with_capacity(item.tags.len());
            for t in &item.tags {
                let candidate = if t == &old_clean {
                    new_clean.as_str()
                } else {
                    t.as_str()
                };
                if !next_tags.iter().any(|x| x.eq_ignore_ascii_case(candidate)) {
                    next_tags.push(candidate.to_string());
                }
            }
            if next_tags != item.tags {
                item.tags = next_tags;
                item.updated_at = now.clone();
                any_changed = true;
            }
        }
    }

    if any_changed {
        state.storage.save_store(&mut guard)?;
    }
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn delete_tag(
    state: State<'_, AppState>,
    tag_name: String,
) -> Result<Vec<TodoItem>, String> {
    let clean = tag_name.trim().trim_start_matches('#').to_string();
    if clean.is_empty() {
        return Err("标签名称不能为空".to_string());
    }

    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let now = now_utc_iso();
    let mut any_changed = false;
    for item in &mut guard.items {
        let prev_len = item.tags.len();
        item.tags.retain(|t| t != &clean);
        if item.tags.len() != prev_len {
            item.updated_at = now.clone();
            any_changed = true;
        }
    }

    if any_changed {
        state.storage.save_store(&mut guard)?;
    }
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn snooze_reminder(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    minutes: i64,
) -> Result<Vec<TodoItem>, String> {
    let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    let item = guard
        .items
        .iter_mut()
        .find(|i| i.id == id)
        .ok_or_else(|| "未找到该待办事项".to_string())?;

    let target = (Utc::now() + Duration::minutes(minutes.max(1)))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    item.reminder_at = Some(target);
    item.reminder_fired = false;
    item.updated_at = now_utc_iso();

    state.storage.save_store(&mut guard)?;
    sync_mobile_reminders(&app, &guard.items);
    Ok(active_sorted_items(&guard.items))
}

#[tauri::command]
pub fn get_markdown_preview(state: State<'_, AppState>) -> Result<String, String> {
    let guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
    Ok(state.storage.read_markdown_preview(&guard))
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let guard = state.settings.lock().map_err(|_| "设置锁异常".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        crate::desktop::set_always_on_top(&app, settings.always_on_top);
        crate::desktop::register_shortcut(&app, &settings.global_shortcut)?;
        let _ = crate::desktop::apply_autostart(&app, settings.auto_start);
    }

    let _ = &app;
    state.storage.save_settings(&settings)?;
    let mut guard = state.settings.lock().map_err(|_| "设置锁异常".to_string())?;
    *guard = settings.clone();
    Ok(settings)
}

#[tauri::command]
pub fn set_always_on_top(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<bool, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    crate::desktop::set_always_on_top(&app, enabled);
    let _ = &app;

    let mut guard = state.settings.lock().map_err(|_| "设置锁异常".to_string())?;
    guard.always_on_top = enabled;
    state.storage.save_settings(&guard)?;
    Ok(enabled)
}

#[tauri::command]
pub fn hide_main_window(app: AppHandle) {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    crate::desktop::hide_main_window(&app);
    let _ = &app;
}

#[tauri::command]
pub fn notify_frontend_ready(app: AppHandle, state: State<'_, AppState>) {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use std::sync::atomic::Ordering;
        if !state.ready_shown.swap(true, Ordering::SeqCst) && !state.start_minimized {
            crate::desktop::show_main_window(&app);
        }
    }
    let _ = (&app, &state);
}

#[tauri::command]
pub fn play_system_beep() {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    crate::desktop::play_system_beep();
}

#[tauri::command]
pub fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        crate::desktop::open_folder(state.storage.data_dir())?;
    }
    let _ = &state;
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("仅支持打开 http/https 链接".to_string());
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        crate::desktop::open_external_url(trimmed)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    updater::check_github_release().await
}

#[tauri::command]
pub async fn test_webdav(config: WebDavConfig) -> Result<String, String> {
    webdav::test_connection(&config).await
}

#[tauri::command]
pub async fn sync_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SyncCommandResponse, String> {
    let _sync_guard = state.sync_lock.lock().await;

    let cfg = {
        let guard = state.settings.lock().map_err(|_| "设置锁异常".to_string())?;
        guard.webdav.clone()
    };

    let local_snapshot = {
        if let Ok(fresh) = state.storage.load_store() {
            let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
            *guard = fresh.clone();
            fresh
        } else {
            let guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
            guard.clone()
        }
    };

    let base_snapshot = state.storage.load_last_synced();
    let prev_sync_state = state.storage.load_sync_state();
    let outcome = webdav::sync_with_webdav(
        base_snapshot.as_ref(),
        &local_snapshot,
        prev_sync_state.as_ref(),
        &cfg,
    )
    .await?;

    let _ = state.storage.save_sync_state(&outcome.sync_state);

    let (visible_items, visible_meds) = {
        let mut guard = state.store.lock().map_err(|_| "状态锁异常".to_string())?;
        if !outcome.skipped_no_change {
            let mut final_store = if guard.last_modified != local_snapshot.last_modified {
                // Preserve local edits/check-ins made while WebDAV network I/O was in flight
                crate::merge::three_way_merge(Some(&local_snapshot), &guard, &outcome.store)
            } else {
                outcome.store.clone()
            };
            state.storage.save_store(&mut final_store)?;
            // Record the exact snapshot that actually reached the cloud as the next merge base
            let _ = state.storage.save_last_synced(&outcome.store);
            *guard = final_store;
            sync_mobile_reminders(&app, &guard.items);
        }
        (
            active_sorted_items(&guard.items),
            sorted_medications(&guard.medications),
        )
    };

    Ok(SyncCommandResponse {
        result: outcome.result,
        items: visible_items,
        medications: visible_meds,
    })
}
