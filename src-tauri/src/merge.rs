use crate::models::{
    normalize_daily_times, normalize_med_repeat_rule, normalize_start_date, now_utc_iso,
    parse_every_n_days, parse_utc, prune_old_checkins, MedicationPlan, TodoItem, TodoStoreData,
};
use std::collections::{BTreeMap, HashMap, HashSet};

fn ts_gt(a: &str, b: &str) -> bool {
    match (parse_utc(a), parse_utc(b)) {
        (Some(da), Some(db)) => da > db,
        _ => a > b,
    }
}

fn ts_eq(a: &str, b: &str) -> bool {
    match (parse_utc(a), parse_utc(b)) {
        (Some(da), Some(db)) => da == db,
        _ => a == b,
    }
}

fn max_ts(a: &str, b: &str) -> String {
    if ts_gt(b, a) {
        b.to_string()
    } else {
        a.to_string()
    }
}

fn med_rule_needs_anchor(rule: &str) -> bool {
    parse_every_n_days(rule).is_some() || matches!(rule, "weekly" | "monthly")
}

/// Compares two slices of active (non-deleted) TodoItems ignoring vector order.
pub fn items_business_equal(a: &[TodoItem], b: &[TodoItem]) -> bool {
    let mut a_items: Vec<&TodoItem> = a.iter().filter(|i| !i.is_deleted).collect();
    let mut b_items: Vec<&TodoItem> = b.iter().filter(|i| !i.is_deleted).collect();
    if a_items.len() != b_items.len() {
        return false;
    }
    a_items.sort_by(|x, y| x.id.cmp(&y.id));
    b_items.sort_by(|x, y| x.id.cmp(&y.id));
    a_items == b_items
}

/// Compares two stores by their effective business content (active items + medications),
/// ignoring transport/metadata timestamps (`last_modified`, `last_md_hash`) and vector ordering.
pub fn stores_business_equal(a: &TodoStoreData, b: &TodoStoreData) -> bool {
    if !items_business_equal(&a.items, &b.items) || a.medications.len() != b.medications.len() {
        return false;
    }

    let mut a_meds: Vec<&MedicationPlan> = a.medications.iter().collect();
    let mut b_meds: Vec<&MedicationPlan> = b.medications.iter().collect();
    a_meds.sort_by(|x, y| x.id.cmp(&y.id));
    b_meds.sort_by(|x, y| x.id.cmp(&y.id));
    a_meds == b_meds
}

/// Removes any legacy `is_deleted: true` entries, auto-migrates legacy v1.4.x medicine todos
/// into `store.medications`, and prunes check-ins older than 90 days.
pub fn strip_deleted(store: &mut TodoStoreData) -> bool {
    let mut changed = false;

    // 1. Remove soft-deleted legacy items
    let before = store.items.len();
    store.items.retain(|i| !i.is_deleted);
    if store.items.len() != before {
        changed = true;
    }

    // 2. Migrate any legacy v1.4.x medicine TodoItem into MedicationPlan
    let existing_med_ids: HashSet<String> = store.medications.iter().map(|m| m.id.clone()).collect();
    let mut kept_items: Vec<TodoItem> = Vec::with_capacity(store.items.len());
    for item in store.items.drain(..) {
        let is_legacy_med = item.todo_type.as_deref() == Some("medicine")
            || !item.dosage.trim().is_empty()
            || !item.daily_times.is_empty();
        if is_legacy_med {
            changed = true;
            if !existing_med_ids.contains(&item.id) {
                let mut times = normalize_daily_times(item.daily_times);
                if times.is_empty() {
                    times.push("08:30".to_string());
                }
                let mut checkins = item.checkins;
                prune_old_checkins(&mut checkins);
                store.medications.push(MedicationPlan {
                    id: item.id,
                    name: item.title,
                    dosage: item.dosage.trim().to_string(),
                    note: item.note,
                    daily_times: times,
                    repeat_rule: normalize_med_repeat_rule(item.repeat_rule),
                    start_date: None,
                    enabled: !item.is_completed,
                    checkins,
                    created_at: item.created_at,
                    updated_at: item.updated_at,
                });
            }
        } else {
            kept_items.push(item);
        }
    }
    store.items = kept_items;

    // 3. Normalize & prune medications
    for med in &mut store.medications {
        let norm = normalize_daily_times(med.daily_times.clone());
        if norm != med.daily_times {
            med.daily_times = norm;
            changed = true;
        }
        let norm_rule = normalize_med_repeat_rule(Some(med.repeat_rule.clone()));
        if norm_rule != med.repeat_rule {
            med.repeat_rule = norm_rule;
            changed = true;
        }
        let norm_start = normalize_start_date(med.start_date.clone());
        if norm_start != med.start_date {
            med.start_date = norm_start;
            changed = true;
        }
        if prune_old_checkins(&mut med.checkins) {
            changed = true;
        }
    }

    changed
}

fn merge_checkins(
    base: Option<&BTreeMap<String, BTreeMap<String, String>>>,
    local: &BTreeMap<String, BTreeMap<String, String>>,
    remote: &BTreeMap<String, BTreeMap<String, String>>,
) -> BTreeMap<String, BTreeMap<String, String>> {
    let mut all_dates: HashSet<&String> = HashSet::new();
    if let Some(b) = base {
        all_dates.extend(b.keys());
    }
    all_dates.extend(local.keys());
    all_dates.extend(remote.keys());

    let mut result: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for date in all_dates {
        let b_day = base.and_then(|m| m.get(date));
        let l_day = local.get(date);
        let r_day = remote.get(date);

        let mut all_slots: HashSet<&String> = HashSet::new();
        if let Some(m) = b_day {
            all_slots.extend(m.keys());
        }
        if let Some(m) = l_day {
            all_slots.extend(m.keys());
        }
        if let Some(m) = r_day {
            all_slots.extend(m.keys());
        }

        let mut merged_day: BTreeMap<String, String> = BTreeMap::new();
        for slot in all_slots {
            let in_base = b_day.and_then(|m| m.get(slot));
            let in_local = l_day.and_then(|m| m.get(slot));
            let in_remote = r_day.and_then(|m| m.get(slot));

            match (in_base, in_local, in_remote) {
                (_, Some(l), Some(_)) => {
                    merged_day.insert(slot.clone(), l.clone());
                }
                (None, Some(l), None) => {
                    merged_day.insert(slot.clone(), l.clone());
                }
                (None, None, Some(r)) => {
                    merged_day.insert(slot.clone(), r.clone());
                }
                // Existed in base, unchecked on one side -> respect uncheck
                (Some(_), Some(_), None) | (Some(_), None, Some(_)) | (_, None, None) => {}
            }
        }
        if !merged_day.is_empty() {
            result.insert(date.clone(), merged_day);
        }
    }
    prune_old_checkins(&mut result);
    result
}

fn todo_fields_changed(current: &TodoItem, base: &TodoItem) -> bool {
    current.title != base.title
        || current.note != base.note
        || current.is_completed != base.is_completed
        || current.is_pinned != base.is_pinned
        || current.sort_order != base.sort_order
        || current.tags != base.tags
        || current.reminder_at != base.reminder_at
        || current.repeat_rule != base.repeat_rule
}

fn pick_newer_todo(base: Option<&TodoItem>, a: &TodoItem, b: &TodoItem) -> TodoItem {
    if let Some(base_item) = base {
        let a_changed = todo_fields_changed(a, base_item);
        let b_changed = todo_fields_changed(b, base_item);
        if a_changed && !b_changed {
            return a.clone();
        }
        if !a_changed && b_changed {
            return b.clone();
        }
    }

    let ta = parse_utc(&a.updated_at);
    let tb = parse_utc(&b.updated_at);

    match (ta, tb) {
        (Some(da), Some(db)) if da != db => {
            if da > db { a.clone() } else { b.clone() }
        }
        _ => {
            if a.updated_at != b.updated_at {
                if a.updated_at > b.updated_at { a.clone() } else { b.clone() }
            } else if a.is_completed != b.is_completed {
                if a.is_completed { a.clone() } else { b.clone() }
            } else if a.note.len() >= b.note.len() {
                a.clone()
            } else {
                b.clone()
            }
        }
    }
}

fn todo_modified_since_base(current: &TodoItem, base: &TodoItem) -> bool {
    if ts_gt(&current.updated_at, &base.updated_at) {
        return true;
    }
    todo_fields_changed(current, base)
}

fn pick_newer_med(base: Option<&MedicationPlan>, a: &MedicationPlan, b: &MedicationPlan) -> MedicationPlan {
    let a_is_newer = if ts_gt(&a.updated_at, &b.updated_at) {
        true
    } else if ts_gt(&b.updated_at, &a.updated_at) {
        false
    } else {
        true
    };

    let mut winner = if a_is_newer { a.clone() } else { b.clone() };
    let other = if a_is_newer { b } else { a };

    if let Some(base_med) = base {
        if a.name != base_med.name && b.name == base_med.name {
            winner.name = a.name.clone();
        } else if b.name != base_med.name && a.name == base_med.name {
            winner.name = b.name.clone();
        }

        if a.dosage != base_med.dosage && b.dosage == base_med.dosage {
            winner.dosage = a.dosage.clone();
        } else if b.dosage != base_med.dosage && a.dosage == base_med.dosage {
            winner.dosage = b.dosage.clone();
        }

        if a.note != base_med.note && b.note == base_med.note {
            winner.note = a.note.clone();
        } else if b.note != base_med.note && a.note == base_med.note {
            winner.note = b.note.clone();
        }

        if a.daily_times != base_med.daily_times && b.daily_times == base_med.daily_times {
            winner.daily_times = a.daily_times.clone();
        } else if b.daily_times != base_med.daily_times && a.daily_times == base_med.daily_times {
            winner.daily_times = b.daily_times.clone();
        }

        if a.enabled != base_med.enabled && b.enabled == base_med.enabled {
            winner.enabled = a.enabled;
        } else if b.enabled != base_med.enabled && a.enabled == base_med.enabled {
            winner.enabled = b.enabled;
        }

        let a_sched_changed =
            a.repeat_rule != base_med.repeat_rule || a.start_date != base_med.start_date;
        let b_sched_changed =
            b.repeat_rule != base_med.repeat_rule || b.start_date != base_med.start_date;
        if a_sched_changed && !b_sched_changed {
            winner.repeat_rule = a.repeat_rule.clone();
            winner.start_date = a.start_date.clone();
        } else if !a_sched_changed && b_sched_changed {
            winner.repeat_rule = b.repeat_rule.clone();
            winner.start_date = b.start_date.clone();
        } else if a_sched_changed && b_sched_changed && a.repeat_rule == b.repeat_rule {
            if a.start_date != base_med.start_date && b.start_date == base_med.start_date {
                winner.start_date = a.start_date.clone();
            } else if b.start_date != base_med.start_date && a.start_date == base_med.start_date {
                winner.start_date = b.start_date.clone();
            } else if winner.start_date.is_none()
                && med_rule_needs_anchor(&winner.repeat_rule)
                && ts_eq(&a.updated_at, &b.updated_at)
                && other.start_date.is_some()
            {
                winner.start_date = other.start_date.clone();
            }
        }

        winner.updated_at = max_ts(&a.updated_at, &b.updated_at);
    } else if a.repeat_rule == b.repeat_rule
        && med_rule_needs_anchor(&winner.repeat_rule)
        && winner.start_date.is_none()
        && other.start_date.is_some()
    {
        winner.start_date = other.start_date.clone();
    }

    winner.checkins = merge_checkins(base.map(|x| &x.checkins), &a.checkins, &b.checkins);
    winner
}

fn med_modified_since_base(current: &MedicationPlan, base: &MedicationPlan) -> bool {
    if ts_gt(&current.updated_at, &base.updated_at) {
        return true;
    }
    current.name != base.name
        || current.dosage != base.dosage
        || current.note != base.note
        || current.daily_times != base.daily_times
        || current.repeat_rule != base.repeat_rule
        || current.start_date != base.start_date
        || current.enabled != base.enabled
        || current.checkins != base.checkins
}

/// Standard Three-Way Merge using local `last_synced.json` as `base`.
/// Cloud `todos.json` stays 100% clean with zero tombstones.
pub fn three_way_merge(
    base: Option<&TodoStoreData>,
    local: &TodoStoreData,
    remote: &TodoStoreData,
) -> TodoStoreData {
    // --- Merge Regular Todos ---
    let mut base_map: HashMap<&str, &TodoItem> = HashMap::new();
    if let Some(b) = base {
        for item in &b.items {
            if !item.is_deleted {
                base_map.insert(item.id.as_str(), item);
            }
        }
    }

    let mut local_map: HashMap<&str, &TodoItem> = HashMap::new();
    for item in &local.items {
        if !item.is_deleted {
            local_map.insert(item.id.as_str(), item);
        }
    }

    let mut remote_map: HashMap<&str, &TodoItem> = HashMap::new();
    for item in &remote.items {
        if !item.is_deleted {
            remote_map.insert(item.id.as_str(), item);
        }
    }

    let mut all_ids: HashSet<&str> = HashSet::new();
    all_ids.extend(base_map.keys().copied());
    all_ids.extend(local_map.keys().copied());
    all_ids.extend(remote_map.keys().copied());

    let mut items: Vec<TodoItem> = Vec::new();
    for id in all_ids {
        match (
            base_map.get(id).copied(),
            local_map.get(id).copied(),
            remote_map.get(id).copied(),
        ) {
            (b_opt, Some(l), Some(r)) => items.push(pick_newer_todo(b_opt, l, r)),
            (None, Some(l), None) => items.push(l.clone()),
            (Some(b), Some(l), None) => {
                if todo_modified_since_base(l, b) {
                    items.push(l.clone());
                }
            }
            (None, None, Some(r)) => items.push(r.clone()),
            (Some(b), None, Some(r)) => {
                if todo_modified_since_base(r, b) {
                    items.push(r.clone());
                }
            }
            (_, None, None) => {}
        }
    }

    items.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| b.created_at.cmp(&a.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });

    // --- Merge Medications ---
    let mut base_meds: HashMap<&str, &MedicationPlan> = HashMap::new();
    if let Some(b) = base {
        for m in &b.medications {
            base_meds.insert(m.id.as_str(), m);
        }
    }
    let mut local_meds: HashMap<&str, &MedicationPlan> = HashMap::new();
    for m in &local.medications {
        local_meds.insert(m.id.as_str(), m);
    }
    let mut remote_meds: HashMap<&str, &MedicationPlan> = HashMap::new();
    for m in &remote.medications {
        remote_meds.insert(m.id.as_str(), m);
    }

    let mut all_med_ids: HashSet<&str> = HashSet::new();
    all_med_ids.extend(base_meds.keys().copied());
    all_med_ids.extend(local_meds.keys().copied());
    all_med_ids.extend(remote_meds.keys().copied());

    let mut medications: Vec<MedicationPlan> = Vec::new();
    for id in all_med_ids {
        match (
            base_meds.get(id).copied(),
            local_meds.get(id).copied(),
            remote_meds.get(id).copied(),
        ) {
            (b_opt, Some(l), Some(r)) => medications.push(pick_newer_med(b_opt, l, r)),
            (None, Some(l), None) => medications.push(l.clone()),
            (Some(b), Some(l), None) => {
                if med_modified_since_base(l, b) {
                    medications.push(l.clone());
                }
            }
            (None, None, Some(r)) => medications.push(r.clone()),
            (Some(b), None, Some(r)) => {
                if med_modified_since_base(r, b) {
                    medications.push(r.clone());
                }
            }
            (_, None, None) => {}
        }
    }

    medications.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    let mut merged = TodoStoreData {
        schema_version: 1,
        last_modified: now_utc_iso(),
        last_md_hash: local.last_md_hash.clone(),
        items,
        medications,
    };
    strip_deleted(&mut merged);
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_item(id: &str, title: &str, updated_at: &str) -> TodoItem {
        TodoItem {
            id: id.to_string(),
            title: title.to_string(),
            note: String::new(),
            is_completed: false,
            is_pinned: false,
            sort_order: 10,
            tags: vec![],
            reminder_at: None,
            repeat_rule: None,
            todo_type: None,
            dosage: String::new(),
            daily_times: vec![],
            checkins: BTreeMap::new(),
            reminder_fired: false,
            created_at: "2026-11-25T01:00:00Z".to_string(),
            updated_at: updated_at.to_string(),
            completed_at: None,
            is_deleted: false,
        }
    }

    fn make_med(id: &str, name: &str, times: Vec<&str>, updated_at: &str) -> MedicationPlan {
        MedicationPlan {
            id: id.to_string(),
            name: name.to_string(),
            dosage: "每次 1 粒".to_string(),
            note: String::new(),
            daily_times: times.into_iter().map(String::from).collect(),
            repeat_rule: "daily".to_string(),
            start_date: None,
            enabled: true,
            checkins: BTreeMap::new(),
            created_at: "2026-11-25T01:00:00Z".to_string(),
            updated_at: updated_at.to_string(),
        }
    }

    #[test]
    fn three_way_merge_handles_deletes_adds_and_edit_conflicts_without_tombstones() {
        let base = TodoStoreData {
            items: vec![
                make_item("keep_edit", "原标题", "2026-11-25T01:00:00Z"),
                make_item("del_local", "本地将删", "2026-11-25T01:00:00Z"),
                make_item("del_remote", "远程将删", "2026-11-25T01:00:00Z"),
                make_item("edit_vs_del", "原内容", "2026-11-25T01:00:00Z"),
            ],
            ..Default::default()
        };

        let local = TodoStoreData {
            items: vec![
                make_item("keep_edit", "本地旧改", "2026-11-25T01:10:00Z"),
                make_item("del_remote", "远程将删", "2026-11-25T01:00:00Z"),
                make_item("edit_vs_del", "本地新编辑", "2026-11-25T02:00:00Z"),
                make_item("new_local", "本地新建", "2026-11-25T01:20:00Z"),
            ],
            ..Default::default()
        };

        let remote = TodoStoreData {
            items: vec![
                make_item("keep_edit", "远程新改", "2026-11-25T01:30:00Z"),
                make_item("del_local", "本地将删", "2026-11-25T01:00:00Z"),
                make_item("new_remote", "远程新建", "2026-11-25T01:25:00Z"),
            ],
            ..Default::default()
        };

        let merged = three_way_merge(Some(&base), &local, &remote);

        assert!(!merged.items.iter().any(|i| i.id == "del_local"));
        assert!(!merged.items.iter().any(|i| i.id == "del_remote"));
        assert_eq!(
            merged.items.iter().find(|i| i.id == "keep_edit").unwrap().title,
            "远程新改"
        );
        assert_eq!(
            merged.items.iter().find(|i| i.id == "edit_vs_del").unwrap().title,
            "本地新编辑"
        );
        assert!(merged.items.iter().any(|i| i.id == "new_local"));
        assert!(merged.items.iter().any(|i| i.id == "new_remote"));

        let json = serde_json::to_string(&merged).unwrap();
        assert!(!json.contains("tombstones"));
        assert!(!json.contains("isDeleted"));
    }

    #[test]
    fn three_way_merge_merges_medications_and_per_slot_checkins() {
        let base_med = make_med("m1", "B药", vec!["08:30", "12:30", "20:00"], "2026-11-25T01:00:00Z");
        let del_med = make_med("m_del", "已停药", vec!["09:00"], "2026-11-25T01:00:00Z");

        let mut local_med = base_med.clone();
        local_med.checkins.entry("2026-11-25".into()).or_default().insert("08:30".into(), "08:32".into());
        local_med.updated_at = "2026-11-25T02:00:00Z".into();

        let mut remote_med = base_med.clone();
        remote_med.checkins.entry("2026-11-25".into()).or_default().insert("12:30".into(), "12:35".into());
        remote_med.updated_at = "2026-11-25T04:35:00Z".into();

        let base = TodoStoreData {
            medications: vec![base_med, del_med.clone()],
            ..Default::default()
        };
        let local = TodoStoreData {
            medications: vec![local_med], // m_del deleted locally
            ..Default::default()
        };
        let remote = TodoStoreData {
            medications: vec![remote_med, del_med],
            ..Default::default()
        };

        let merged = three_way_merge(Some(&base), &local, &remote);
        assert_eq!(merged.medications.len(), 1);
        let m1 = &merged.medications[0];
        let day = m1.checkins.get("2026-11-25").unwrap();
        assert_eq!(day.get("08:30").map(String::as_str), Some("08:32"));
        assert_eq!(day.get("12:30").map(String::as_str), Some("12:35"));
    }

    #[test]
    fn three_way_merge_tracks_every_n_days_and_start_date_updates() {
        let base_med = make_med("m2", "隔天药", vec!["08:30"], "2026-12-06T01:00:00Z");

        let mut local_med = base_med.clone();
        local_med.repeat_rule = "every:2".to_string();
        local_med.start_date = Some("2026-12-06".to_string());
        local_med.updated_at = "2026-12-06T02:00:00Z".to_string();

        let base = TodoStoreData {
            medications: vec![base_med],
            ..Default::default()
        };
        let local = TodoStoreData {
            medications: vec![local_med],
            ..Default::default()
        };
        // Remote deleted it, but local modified repeat_rule/start_date => edit wins over delete
        let remote = TodoStoreData::default();

        let merged = three_way_merge(Some(&base), &local, &remote);
        assert_eq!(merged.medications.len(), 1);
        assert_eq!(merged.medications[0].repeat_rule, "every:2");
        assert_eq!(merged.medications[0].start_date.as_deref(), Some("2026-12-06"));
    }

    #[test]
    fn three_way_merge_preserves_start_date_against_newer_checkin_and_merges_fields() {
        let mut base_med = make_med("m3", "隔天药", vec!["08:30"], "2026-12-06T01:00:00Z");
        base_med.repeat_rule = "every:2".to_string();
        base_med.start_date = Some("2026-12-06".to_string());

        // Remote edited start_date to 2026-12-08 at 02:00
        let mut remote_med = base_med.clone();
        remote_med.start_date = Some("2026-12-08".to_string());
        remote_med.updated_at = "2026-12-07T02:00:00Z".to_string();

        // Local only checked in (and even had a newer updated_at from an older client!) + edited dosage
        let mut local_med = base_med.clone();
        local_med.dosage = "每次 2 片".to_string();
        local_med
            .checkins
            .entry("2026-12-07".into())
            .or_default()
            .insert("08:30".into(), "08:35".into());
        local_med.updated_at = "2026-12-07T04:30:00Z".to_string();

        let base = TodoStoreData {
            medications: vec![base_med],
            ..Default::default()
        };
        let local = TodoStoreData {
            medications: vec![local_med],
            ..Default::default()
        };
        let remote = TodoStoreData {
            medications: vec![remote_med],
            ..Default::default()
        };

        let merged = three_way_merge(Some(&base), &local, &remote);
        assert_eq!(merged.medications.len(), 1);
        let m = &merged.medications[0];
        assert_eq!(m.repeat_rule, "every:2");
        assert_eq!(m.start_date.as_deref(), Some("2026-12-08"));
        assert_eq!(m.dosage, "每次 2 片");
        assert_eq!(
            m.checkins
                .get("2026-12-07")
                .and_then(|d| d.get("08:30"))
                .map(String::as_str),
            Some("08:35")
        );

        // Also test base=None when winner lacks start_date for an every:N rule
        let mut no_start_newer = make_med("m4", "隔天药2", vec!["08:30"], "2026-12-07T05:00:00Z");
        no_start_newer.repeat_rule = "every:3".to_string();
        no_start_newer.start_date = None;

        let mut with_start_older = make_med("m4", "隔天药2", vec!["08:30"], "2026-12-07T03:00:00Z");
        with_start_older.repeat_rule = "every:3".to_string();
        with_start_older.start_date = Some("2026-12-09".to_string());

        let merged_no_base = three_way_merge(
            None,
            &TodoStoreData {
                medications: vec![no_start_newer],
                ..Default::default()
            },
            &TodoStoreData {
                medications: vec![with_start_older],
                ..Default::default()
            },
        );
        assert_eq!(
            merged_no_base.medications[0].start_date.as_deref(),
            Some("2026-12-09")
        );
    }
}
