use crate::AppHandle;
use crate::{
    copies,
    storage::{unreadable_entries, StoreExt},
    store::Store,
};
use serde::de::DeserializeOwned;
use serde_json::json;
use std::path::Path;
use tauri::Emitter;

use crate::{
    events::{
        EVENT_ANALYTICS_CHANGED, EVENT_COINS_CHANGED, EVENT_GOALS_CHANGED, EVENT_PET_STATE_CHANGED,
        EVENT_PROFILE_CHANGED, EVENT_SETTINGS_CHANGED, EVENT_TIMER_RUNTIME_CHANGED,
    },
    models::{AppDiagnostics, AppSnapshot, DamagedData, CURRENT_SCHEMA_VERSION},
};

fn sanitize_snapshot(mut snapshot: AppSnapshot) -> AppSnapshot {
    // Backups preserve domain values exactly; validation belongs at mutation boundaries.
    snapshot.schema_version = CURRENT_SCHEMA_VERSION;
    snapshot.focus_guardrail_events.clear();
    snapshot
}

fn validate_snapshot(snapshot: &AppSnapshot) -> Result<(), String> {
    if snapshot.schema_version > CURRENT_SCHEMA_VERSION {
        return Err(format!(
            "Backup schema {} is newer than supported schema {}",
            snapshot.schema_version, CURRENT_SCHEMA_VERSION
        ));
    }
    if snapshot.schema_version < CURRENT_SCHEMA_VERSION.saturating_sub(1) {
        return Err(format!(
            "Unsupported backup schema {}; expected {} or {}",
            snapshot.schema_version,
            CURRENT_SCHEMA_VERSION - 1,
            CURRENT_SCHEMA_VERSION
        ));
    }
    if snapshot.schema_version == CURRENT_SCHEMA_VERSION && snapshot.format != "desktop-pet-backup"
    {
        return Err("Backup format identity is invalid".to_string());
    }
    if snapshot.schema_version == CURRENT_SCHEMA_VERSION - 1
        && !snapshot.format.is_empty()
        && snapshot.format != "desktop-pet-backup"
    {
        return Err("Backup format identity is invalid".to_string());
    }
    chrono::DateTime::parse_from_rfc3339(&snapshot.exported_at)
        .map_err(|_| "Backup exportedAt must be an RFC 3339 timestamp".to_string())?;
    Ok(())
}

fn decode_store_value<T: DeserializeOwned + Default>(
    value: Option<serde_json::Value>,
    key: &str,
) -> Result<T, String> {
    value
        .map(|value| {
            serde_json::from_value(value)
                .map_err(|error| format!("Stored {key} data is malformed: {error}"))
        })
        .unwrap_or_else(|| Ok(T::default()))
}

/// For what the app only notes for the next quest. A backup goes without it.
fn value_or_default<T: DeserializeOwned + Default>(value: Option<serde_json::Value>) -> T {
    value
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

fn load_snapshot(app: &AppHandle) -> Result<AppSnapshot, String> {
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    snapshot_from_store(|key| store.get(key))
}

fn snapshot_from_store(
    get: impl Fn(&str) -> Option<serde_json::Value>,
) -> Result<AppSnapshot, String> {
    let schema_version = match get("schema_version") {
        None => CURRENT_SCHEMA_VERSION,
        Some(value) => u32::try_from(
            value
                .as_u64()
                .ok_or_else(|| "Stored schema version is malformed".to_string())?,
        )
        .map_err(|_| "Stored schema version is out of range".to_string())?,
    };

    Ok(AppSnapshot {
        format: "desktop-pet-backup".to_string(),
        schema_version,
        exported_at: chrono::Utc::now().to_rfc3339(),
        pet: decode_store_value(get("pet"), "pet")?,
        coins: decode_store_value(get("coins"), "coins")?,
        tasks: decode_store_value(get("tasks"), "tasks")?,
        goals: decode_store_value(get("goals"), "goals")?,
        sessions: decode_store_value(get("sessions"), "sessions")?,
        settings: decode_store_value(get("settings"), "settings")?,
        timer_runtime: decode_store_value(get("timer_runtime"), "timer_runtime")?,
        progress: decode_store_value(get("user_progress"), "user_progress")?,
        summaries: decode_store_value(get("daily_summaries"), "daily_summaries")?,
        customization_loadouts: decode_store_value(
            get("customization_loadouts"),
            "customization_loadouts",
        )?,
        pet_events: decode_store_value(get("pet_events"), "pet_events")?,
        pet_active_quest: decode_store_value(get("pet_active_quest"), "pet_active_quest")?,
        focus_guardrail_events: vec![],
        achievement_state: decode_store_value(get("achievement_state"), "achievement_state")?,
        quest_recent_focus: value_or_default(get("pet_recent_focus_progress")),
        quest_recent_care: value_or_default(get("pet_recent_care_progress")),
        quest_last_kind: value_or_default(get("pet_last_quest_kind")),
        quest_last_roll_at: value_or_default(get("pet_last_quest_roll_at")),
        break_events: decode_store_value(get("break_events"), "break_events")?,
    })
}

type Entry = (String, serde_json::Value);

/// The two things an import or a reset needs from the store, so that a test can make one of them fail.
trait Entries {
    fn all(&self) -> Vec<Entry>;
    fn replace_all(&self, entries: Vec<Entry>) -> Result<(), String>;
}

impl Entries for Store {
    fn all(&self) -> Vec<Entry> {
        self.entries().into_iter().collect()
    }

    fn replace_all(&self, entries: Vec<Entry>) -> Result<(), String> {
        self.replace(entries.into_iter().collect());
        // Flush at once: an import or a reset is over only when it is on disk.
        self.save().map_err(|e| e.to_string())
    }
}

fn snapshot_entries(snapshot: AppSnapshot) -> Vec<Entry> {
    let snapshot = sanitize_snapshot(snapshot);
    [
        ("schema_version", json!(CURRENT_SCHEMA_VERSION)),
        ("pet", json!(snapshot.pet)),
        ("coins", json!(snapshot.coins)),
        ("tasks", json!(snapshot.tasks)),
        ("goals", json!(snapshot.goals)),
        ("sessions", json!(snapshot.sessions)),
        ("settings", json!(snapshot.settings)),
        ("timer_runtime", json!(snapshot.timer_runtime)),
        ("user_progress", json!(snapshot.progress)),
        ("daily_summaries", json!(snapshot.summaries)),
        (
            "customization_loadouts",
            json!(snapshot.customization_loadouts),
        ),
        ("pet_events", json!(snapshot.pet_events)),
        ("pet_active_quest", json!(snapshot.pet_active_quest)),
        (
            "focus_guardrail_events",
            json!(snapshot.focus_guardrail_events),
        ),
        ("achievement_state", json!(snapshot.achievement_state)),
        (
            "pet_recent_focus_progress",
            json!(snapshot.quest_recent_focus),
        ),
        (
            "pet_recent_care_progress",
            json!(snapshot.quest_recent_care),
        ),
        ("pet_last_quest_kind", json!(snapshot.quest_last_kind)),
        ("pet_last_quest_roll_at", json!(snapshot.quest_last_roll_at)),
        ("break_events", json!(snapshot.break_events)),
    ]
    .map(|(key, value)| (key.to_string(), value))
    .into()
}

/// Replaces the whole store, or puts back exactly what was in it, with entries that this version
/// no longer knows.
fn replace_or_restore(store: &impl Entries, snapshot: AppSnapshot) -> Result<(), String> {
    let previous = store.all();
    let Err(error) = store.replace_all(snapshot_entries(snapshot)) else {
        return Ok(());
    };
    match store.replace_all(previous) {
        Ok(()) => Err(format!("Could not save, previous data restored: {error}")),
        Err(rollback_error) => Err(format!(
            "Could not save: {error}; rollback also failed: {rollback_error}"
        )),
    }
}

fn emit_snapshot_refresh_events(app: &AppHandle, snapshot: &AppSnapshot) {
    let _ = app.emit(EVENT_PET_STATE_CHANGED, &snapshot.pet);
    let _ = app.emit(EVENT_COINS_CHANGED, &snapshot.coins);
    let _ = app.emit(EVENT_GOALS_CHANGED, &snapshot.goals);
    // As `get_settings` answers: a backup can hold any word.
    let mut settings = snapshot.settings.clone();
    crate::commands::settings::sanitize_settings(&mut settings);
    let _ = app.emit(EVENT_SETTINGS_CHANGED, &settings);
    let _ = app.emit(EVENT_TIMER_RUNTIME_CHANGED, &snapshot.timer_runtime);
    let _ = app.emit(EVENT_PROFILE_CHANGED, &snapshot.progress);
    let _ = app.emit(EVENT_ANALYTICS_CHANGED, &snapshot.summaries);
}

#[tauri::command]
pub fn export_app_snapshot(app: AppHandle) -> Result<AppSnapshot, String> {
    load_snapshot(&app)
}

#[tauri::command]
pub fn import_app_snapshot(
    app: AppHandle,
    store_lock: tauri::State<'_, crate::StoreLock>,
    snapshot: AppSnapshot,
) -> Result<String, String> {
    let _guard = store_lock.0.lock().map_err(|e| e.to_string())?;
    validate_snapshot(&snapshot)?;
    let mut snapshot = snapshot;
    if snapshot.schema_version == CURRENT_SCHEMA_VERSION - 1 {
        if snapshot.pet.owned_accessories.is_empty() {
            snapshot.pet.owned_accessories = snapshot.pet.accessories.clone();
        }
        snapshot.format = "desktop-pet-backup".to_string();
    }
    let snapshot = sanitize_snapshot(snapshot);
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    replace_or_restore(&store, snapshot.clone())?;
    emit_snapshot_refresh_events(&app, &snapshot);
    Ok("Import complete".to_string())
}

#[tauri::command]
pub fn reset_app_state(
    app: AppHandle,
    store_lock: tauri::State<'_, crate::StoreLock>,
) -> Result<String, String> {
    let _guard = store_lock.0.lock().map_err(|e| e.to_string())?;
    let snapshot = AppSnapshot::default();
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    replace_or_restore(&store, snapshot.clone())?;
    emit_snapshot_refresh_events(&app, &snapshot);
    Ok("App data reset to defaults".to_string())
}

#[tauri::command]
pub fn get_damaged_data(app: AppHandle) -> Result<DamagedData, String> {
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    let text = |path: &Path| path.display().to_string();
    // Without the folder, the entries are still worth telling.
    let kept = copies::moved_away(store.file()).unwrap_or_default();
    Ok(DamagedData {
        file: text(store.file()),
        kept: kept.iter().map(|path| text(path)).collect(),
        entries: unreadable_entries(&store),
    })
}

#[tauri::command]
pub fn get_app_diagnostics(app: AppHandle) -> Result<AppDiagnostics, String> {
    let snapshot = load_snapshot(&app)?;

    Ok(AppDiagnostics {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        schema_version: snapshot.schema_version,
        current_schema_version: CURRENT_SCHEMA_VERSION,
        exported_at: snapshot.exported_at,
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        tasks_count: u32::try_from(snapshot.tasks.len()).unwrap_or(u32::MAX),
        sessions_count: u32::try_from(snapshot.sessions.len()).unwrap_or(u32::MAX),
        summaries_count: u32::try_from(snapshot.summaries.len()).unwrap_or(u32::MAX),
        has_active_quest: snapshot.pet_active_quest.is_some(),
    })
}

#[cfg(test)]
mod tests {
    use super::{
        replace_or_restore, sanitize_snapshot, snapshot_entries, snapshot_from_store,
        validate_snapshot, Entries, Entry,
    };
    use crate::models::{AchievementState, AppSnapshot, Task, CURRENT_SCHEMA_VERSION};
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;

    #[test]
    fn snapshot_round_trip_preserves_persisted_state_and_long_collections() {
        let snapshot = AppSnapshot {
            tasks: (0..2_100)
                .map(|index| Task {
                    id: index.to_string(),
                    title: format!(" task {index} "),
                    completed: false,
                    reward_claimed: false,
                    created_at: "2026-01-01T00:00:00Z".to_string(),
                })
                .collect(),
            quest_recent_focus: 7,
            achievement_state: AchievementState {
                total_unlocked: 3,
                ..AchievementState::default()
            },
            ..AppSnapshot::default()
        };
        let serialized = serde_json::to_value(&snapshot).unwrap();
        let restored: AppSnapshot = serde_json::from_value(serialized.clone()).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), serialized);
        assert_eq!(sanitize_snapshot(snapshot.clone()).tasks.len(), 2_100);
    }

    #[test]
    fn rejects_empty_malformed_and_future_schema_backups() {
        assert!(serde_json::from_str::<AppSnapshot>("{}").is_err());
        assert!(serde_json::from_str::<AppSnapshot>("not json").is_err());
        let future = AppSnapshot {
            schema_version: CURRENT_SCHEMA_VERSION + 1,
            ..AppSnapshot::default()
        };
        assert!(validate_snapshot(&future).is_err());
    }

    #[test]
    fn validates_backup_identity_and_supported_schema() {
        assert!(validate_snapshot(&AppSnapshot::default()).is_ok());
        let snapshot = AppSnapshot {
            exported_at: "invalid".to_string(),
            ..AppSnapshot::default()
        };
        assert!(validate_snapshot(&snapshot).is_err());
        let invalid_identity = AppSnapshot {
            format: "another-app".to_string(),
            ..AppSnapshot::default()
        };
        assert!(validate_snapshot(&invalid_identity).is_err());
    }

    /// A store that fails to save as often as it is told to.
    struct Fake {
        entries: RefCell<Vec<Entry>>,
        failures: Cell<u32>,
    }

    impl Entries for Fake {
        fn all(&self) -> Vec<Entry> {
            self.entries.borrow().clone()
        }

        fn replace_all(&self, entries: Vec<Entry>) -> Result<(), String> {
            *self.entries.borrow_mut() = entries;
            match self.failures.get() {
                0 => Ok(()),
                left => {
                    self.failures.set(left - 1);
                    Err("the disk is full".to_string())
                }
            }
        }
    }

    fn old_store(failures: u32) -> Fake {
        let entries: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(OLD_STORE).unwrap();
        assert!(!entries["focus_guardrail_events"]
            .as_array()
            .unwrap()
            .is_empty());
        Fake {
            entries: RefCell::new(entries.into_iter().collect()),
            failures: Cell::new(failures),
        }
    }

    #[test]
    fn a_failed_import_puts_back_everything_even_what_is_no_longer_used() {
        let store = old_store(1);
        let before = store.all();
        let error = replace_or_restore(&store, AppSnapshot::default()).unwrap_err();
        assert!(error.contains("previous data restored"), "{error}");
        assert_eq!(store.all(), before);
    }

    #[test]
    fn a_failed_import_says_when_the_way_back_failed_too() {
        let error = replace_or_restore(&old_store(2), AppSnapshot::default()).unwrap_err();
        assert!(error.contains("rollback also failed"), "{error}");
    }

    /// With the real store, whose file cannot be replaced.
    #[test]
    fn an_import_that_cannot_be_saved_says_so_and_changes_nothing() {
        use crate::{copies::tests::Folder, store::Store};
        let folder = Folder::with(b"{\"old\": 1}");
        let before = crate::copies::read(&folder.file()).unwrap();
        let store = Store::new(folder.file(), before.clone());
        folder.block_saving();
        let error = replace_or_restore(&store, AppSnapshot::default()).unwrap_err();
        assert!(error.starts_with("Could not save"), "{error}");
        assert_eq!(store.entries(), before);
        assert_eq!(std::fs::read(folder.file()).unwrap(), b"{\"old\": 1}");
    }

    #[test]
    fn an_import_replaces_everything() {
        let store = old_store(0);
        let snapshot: AppSnapshot = serde_json::from_str(OLD_BACKUP).unwrap();
        replace_or_restore(&store, snapshot.clone()).unwrap();
        let saved: HashMap<String, serde_json::Value> = store.all().into_iter().collect();
        assert_eq!(saved.len(), store.all().len(), "a key stands twice");
        let mut loaded = snapshot_from_store(|key| saved.get(key).cloned()).unwrap();
        loaded.exported_at.clone_from(&snapshot.exported_at);
        assert_eq!(
            serde_json::to_value(loaded).unwrap(),
            serde_json::to_value(sanitize_snapshot(snapshot)).unwrap()
        );
    }

    /// A new entry has to be added to the ones that are checked.
    #[test]
    fn every_saved_entry_is_checked() {
        let saved = snapshot_entries(AppSnapshot::default());
        let mut saved: Vec<_> = saved.iter().map(|(key, _)| key.as_str()).collect();
        saved.retain(|key| !["schema_version", "focus_guardrail_events"].contains(key));
        saved.retain(|key| !key.starts_with("pet_last_") && !key.starts_with("pet_recent_"));
        let mut checked: Vec<_> = crate::storage::ENTRIES
            .iter()
            .map(|(key, _)| *key)
            .collect();
        saved.sort_unstable();
        checked.sort_unstable();
        assert_eq!(checked, saved);
    }

    const OLD_BACKUP: &str = include_str!("../../tests/fixtures/backup-v5-with-guard.json");
    const OLD_STORE: &str = include_str!("../../tests/fixtures/store-v5-with-guard.json");

    /// What this version does not write back from an old backup, as JSON
    /// pointers: the detectors that were removed. Everything else, coins,
    /// streaks and outfits included, has to survive exactly.
    const DROPPED: &[&str] = &[
        "/settings/contextAwareChillEnabled",
        "/settings/chillOnFullscreen",
        "/settings/chillOnMeetings",
        "/settings/chillOnHeavyTyping",
        "/settings/meetingHosts",
        "/settings/heavyTypingThresholdCpm",
        "/settings/focusGuardrailsEnabled",
        "/settings/focusGuardrailsWorkOnly",
        "/settings/focusAllowlist",
        "/settings/focusBlocklist",
        "/summaries/0/guardrailsInterventions",
        "/summaries/0/highNudges",
        "/focusGuardrailEvents/0",
    ];

    fn as_written_today(mut value: serde_json::Value) -> serde_json::Value {
        for pointer in DROPPED {
            let (parent, key) = pointer.rsplit_once('/').unwrap();
            let gone = match value.pointer_mut(parent) {
                Some(serde_json::Value::Object(parent)) => parent.remove(key),
                Some(serde_json::Value::Array(parent)) => parent.pop(),
                _ => None,
            };
            assert!(gone.is_some(), "the fixture has no {pointer}");
        }
        // What is newer than the old backup, and the value it starts with.
        for (part, key, start) in [
            ("settings", "alwaysCalm", serde_json::json!(false)),
            ("pet", "poseId", serde_json::json!("")),
            ("pet", "poseIsNew", serde_json::json!(false)),
        ] {
            let before = value[part]
                .as_object_mut()
                .unwrap()
                .insert(key.to_string(), start);
            assert!(before.is_none(), "the fixture already has {key}");
        }
        value
    }

    #[test]
    fn an_old_backup_comes_back_unchanged() {
        let snapshot: AppSnapshot = serde_json::from_str(OLD_BACKUP).unwrap();
        validate_snapshot(&snapshot).unwrap();
        assert_eq!(snapshot.coins.available(), 285);
        assert_eq!(snapshot.progress.streak_days, 12);
        assert_eq!(snapshot.pet.accessories, ["party_hat", "scarf"]);

        let old = serde_json::from_str(OLD_BACKUP).unwrap();
        let written = serde_json::to_value(sanitize_snapshot(snapshot)).unwrap();
        assert_eq!(written, as_written_today(old));
    }

    #[test]
    fn an_old_saved_store_loads_the_same_as_its_backup() {
        let store: serde_json::Value = serde_json::from_str(OLD_STORE).unwrap();
        let mut loaded = snapshot_from_store(|key| store.get(key).cloned()).unwrap();
        let backup: AppSnapshot = serde_json::from_str(OLD_BACKUP).unwrap();
        loaded.exported_at.clone_from(&backup.exported_at);
        assert_eq!(
            serde_json::to_value(loaded).unwrap(),
            serde_json::to_value(sanitize_snapshot(backup)).unwrap()
        );
    }
}
