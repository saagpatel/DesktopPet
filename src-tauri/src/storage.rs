use std::{io, path::PathBuf};

use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, RunEvent, Runtime};

use crate::{
    copies,
    models::{
        AchievementState, CoinBalance, CustomizationLoadout, DailyGoal, DailySummary, PetEvent,
        PetQuest, PetState, PomodoroSession, Settings, Task, TimerRuntimeState, UserProgress,
        CURRENT_SCHEMA_VERSION,
    },
    store::Store,
};

const UNREADABLE: &str = "The version of your saved data cannot be read. Nothing was changed.";

type Fits = fn(&Value) -> bool;

fn fits<T: DeserializeOwned>(value: &Value) -> bool {
    T::deserialize(value).is_ok()
}

/// The entries that have a type of their own.
pub const ENTRIES: &[(&str, Fits)] = &[
    ("pet", fits::<PetState>),
    ("coins", fits::<CoinBalance>),
    ("tasks", fits::<Vec<Task>>),
    ("goals", fits::<Vec<DailyGoal>>),
    ("sessions", fits::<Vec<PomodoroSession>>),
    ("settings", fits::<Settings>),
    ("timer_runtime", fits::<TimerRuntimeState>),
    ("user_progress", fits::<UserProgress>),
    ("daily_summaries", fits::<Vec<DailySummary>>),
    ("customization_loadouts", fits::<Vec<CustomizationLoadout>>),
    ("pet_events", fits::<Vec<PetEvent>>),
    ("pet_active_quest", fits::<Option<PetQuest>>),
    ("achievement_state", fits::<AchievementState>),
    ("pet_recent_focus_progress", fits::<u32>),
    ("pet_recent_care_progress", fits::<u32>),
    ("pet_last_quest_kind", fits::<Option<String>>),
    ("pet_last_quest_roll_at", fits::<Option<String>>),
    ("break_events", fits::<Vec<String>>),
];

/// What a finished task, goal or session adds to.
pub const REWARD_ENTRIES: &[&str] = &["goals", "break_events", "user_progress", "daily_summaries"];

/// What a finished session adds to besides, with the quest it may complete.
pub const QUEST_ENTRIES: &[&str] = &["coins", "pet", "pet_active_quest", "pet_events"];

/// The entries that are there but do not fit their type.
pub fn unreadable_entries(store: &Store) -> Vec<&'static str> {
    let damaged = |(key, fits): &&(&str, Fits)| store.get(key).is_some_and(|value| !fits(&value));
    ENTRIES
        .iter()
        .filter(damaged)
        .map(|(key, _)| *key)
        .collect()
}

/// For a change to several entries: an error before the first one is written.
pub fn require_readable(store: &Store, keys: &[&str]) -> Result<(), String> {
    for (key, fits) in ENTRIES.iter().filter(|(key, _)| keys.contains(key)) {
        if store.get(key).is_some_and(|value| !fits(&value)) {
            return Err(format!("Stored {key} data is malformed"));
        }
    }
    Ok(())
}

/// Reads what is saved and brings it up to date. From then on the commands find it.
pub fn open<R: Runtime>(app: &AppHandle<R>, file: PathBuf) -> io::Result<()> {
    let entries = copies::read(&file)?;
    let store = Store::new(file, entries);
    ensure_schema_version(&store).map_err(io::Error::other)?;
    app.manage(store);
    Ok(())
}

/// How the commands get the store that was opened at the start.
pub trait StoreExt {
    fn store(&self, name: &str) -> Result<Store, String>;
}

impl<R: Runtime> StoreExt for AppHandle<R> {
    fn store(&self, name: &str) -> Result<Store, String> {
        self.try_state::<Store>()
            .filter(|store| store.is_named(name))
            .map(|store| store.inner().clone())
            .ok_or_else(|| format!("{name} is not open"))
    }
}

/// Most commands leave the saving to the store, which waits a moment. When the app ends
/// in that moment, this is the last chance.
pub fn save_at_exit<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if let (RunEvent::Exit, Some(store)) = (event, app.try_state::<Store>()) {
        store.save_changes();
    }
}

fn normalized_schema(existing: Option<u64>) -> Result<u32, String> {
    match existing {
        None => Ok(4),
        Some(value) => u32::try_from(value).map_err(|_| UNREADABLE.to_string()),
    }
}

fn migrate_store(store: &Store, mut version: u32) -> Result<u32, String> {
    if version > CURRENT_SCHEMA_VERSION {
        return Err("Your saved data is from a newer Desktop Pet. Nothing was changed.".into());
    }
    while version < CURRENT_SCHEMA_VERSION {
        match version {
            4 => {
                if let Some(mut pet) = store.get("pet") {
                    if let Some(object) = pet.as_object_mut() {
                        if !object.contains_key("ownedAccessories") {
                            let existing = object
                                .get("accessories")
                                .cloned()
                                .unwrap_or_else(|| serde_json::json!([]));
                            object.insert("ownedAccessories".to_string(), existing);
                        }
                        store.set("pet", pet);
                    }
                }
                version = 5;
                store.set("schema_version", json!(version));
            }
            _ => {
                return Err(format!(
                    "Your saved data is too old for this app ({version}). Nothing was changed."
                ))
            }
        }
    }
    Ok(version)
}

/// Saves only what it has changed, so an ordinary start writes nothing.
fn ensure_schema_version(store: &Store) -> Result<u32, String> {
    let existing = match store.get("schema_version") {
        Some(value) => Some(value.as_u64().ok_or_else(|| UNREADABLE.to_string())?),
        None => None,
    };
    let not_saved = |error| format!("Your data could not be saved. Is the disk full? ({error})");
    let current = migrate_store(store, normalized_schema(existing)?)?;

    let mut changed = existing != Some(u64::from(current));
    if changed {
        store.set("schema_version", json!(current));
    }
    for (key, value) in [
        ("settings", json!(Settings::default())),
        ("timer_runtime", json!(TimerRuntimeState::default())),
        ("pet", json!(PetState::default())),
        ("coins", json!(CoinBalance::default())),
        ("achievement_state", json!(AchievementState::default())),
    ] {
        if !store.has(key) {
            store.set(key, value);
            changed = true;
        }
    }
    if changed {
        store.save().map_err(not_saved)?;
    }

    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::copies::tests::Folder;
    use std::fs;

    #[test]
    fn a_change_right_before_the_exit_is_saved() {
        let folder = Folder::with(b"{}");
        let app = tauri::test::mock_app();
        open(app.handle(), folder.file()).unwrap();
        let store = app.handle().store("store.json").unwrap();
        assert!(app.handle().store("other.json").is_err());
        store.set("coins", json!(6));
        save_at_exit(app.handle(), &RunEvent::Ready);
        assert_ne!(copies::read(&folder.file()).unwrap()["coins"], 6);
        save_at_exit(app.handle(), &RunEvent::Exit);
        assert_eq!(copies::read(&folder.file()).unwrap()["coins"], 6);
    }

    /// Right after the call, and not only when the store saves by itself.
    #[test]
    fn data_that_was_brought_up_to_date_is_saved_or_the_start_stops() {
        // Nothing is missing, so the version alone has to lead to a save.
        let old = br#"{"schema_version": 4, "pet": {"accessories": ["scarf"]}, "coins": {},
            "settings": {}, "timer_runtime": {}, "achievement_state": {}}"#;

        let folder = Folder::with(old);
        let app = tauri::test::mock_app();
        open(app.handle(), folder.file()).unwrap();
        let saved = copies::read(&folder.file()).unwrap();
        assert_eq!(saved["schema_version"], CURRENT_SCHEMA_VERSION);
        assert_eq!(saved["pet"]["ownedAccessories"], json!(["scarf"]));

        let folder = Folder::with(old);
        folder.block_saving();
        let app = tauri::test::mock_app();
        let error = open(app.handle(), folder.file()).unwrap_err().to_string();
        assert!(error.contains("could not be saved"), "{error}");
        assert_eq!(fs::read(folder.file()).unwrap(), old);
        assert!(app.handle().store("store.json").is_err());
    }

    #[test]
    fn a_start_with_data_that_is_up_to_date_writes_nothing() {
        let folder = Folder::with(b"{\"old\": 1}");
        open(tauri::test::mock_app().handle(), folder.file()).unwrap();
        let mut saved = copies::read(&folder.file()).unwrap();
        assert_eq!(saved["schema_version"], CURRENT_SCHEMA_VERSION);
        assert_eq!(saved["old"], 1);

        // In one line, which is not how the app writes it.
        saved.remove("old");
        let line = serde_json::to_vec(&saved).unwrap();
        fs::write(folder.file(), &line).unwrap();
        let app = tauri::test::mock_app();
        open(app.handle(), folder.file()).unwrap();
        save_at_exit(app.handle(), &RunEvent::Exit);
        assert_eq!(fs::read(folder.file()).unwrap(), line);
    }

    #[test]
    fn normalized_schema_uses_current_when_missing() {
        assert_eq!(normalized_schema(None).unwrap(), 4);
    }

    #[test]
    fn normalized_schema_uses_current_when_invalid() {
        assert!(normalized_schema(Some(u64::MAX)).is_err());
    }

    #[test]
    fn normalized_schema_uses_existing_when_valid() {
        assert_eq!(normalized_schema(Some(3)).unwrap(), 3);
    }
}
