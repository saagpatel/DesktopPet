use std::{path::Path, sync::Arc};

use serde_json::json;
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::{Store, StoreExt};

use crate::{
    copies::Entries,
    models::{
        AchievementState, CoinBalance, PetState, Settings, TimerRuntimeState,
        CURRENT_SCHEMA_VERSION,
    },
};

const UNREADABLE: &str = "The version of your saved data cannot be read. Nothing was changed.";

/// Opens the store with the entries that were read and checked. By itself the plugin
/// would read the file once more and take an error for no data. Afterwards
/// `app.store` finds this store and reads nothing.
pub fn open_store<R: Runtime>(
    app: &AppHandle<R>,
    path: impl AsRef<Path>,
    entries: Entries,
) -> Result<Arc<Store<R>>, String> {
    app.store_builder(path)
        .create_new()
        .defaults(entries.into_iter().collect())
        .build()
        .map_err(|error| format!("Your saved data cannot be opened. ({error})"))
}

fn normalized_schema(existing: Option<u64>) -> Result<u32, String> {
    match existing {
        None => Ok(4),
        Some(value) => u32::try_from(value).map_err(|_| UNREADABLE.to_string()),
    }
}

fn migrate_store<R: Runtime>(store: &Store<R>, mut version: u32) -> Result<u32, String> {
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
pub fn ensure_schema_version<R: Runtime>(store: &Store<R>) -> Result<u32, String> {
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

    /// The plugin's own read fails here, while a save still works.
    #[cfg(unix)]
    #[test]
    fn the_checked_entries_survive_when_a_second_read_fails() {
        use crate::copies::{self, tests::Folder};
        use std::{fs, os::unix::fs::PermissionsExt};
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let folder = Folder::with(b"{\"coins\": {\"total\": 285, \"spent\": 0}, \"old\": 1}");
        let rights = |mode| {
            fs::set_permissions(folder.file(), fs::Permissions::from_mode(mode)).unwrap();
        };
        let app = mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .build(mock_context(noop_assets()))
            .unwrap();

        let entries = copies::read(&folder.file()).unwrap();
        rights(0o200);
        if fs::read(folder.file()).is_ok() {
            return; // Root may do everything.
        }
        let store = open_store(app.handle(), folder.file(), entries).unwrap();
        ensure_schema_version(&store).unwrap();

        // The commands get this very store, and what is deleted stays deleted.
        let same = app.store(folder.file()).unwrap();
        assert!(Arc::ptr_eq(&store, &same));
        assert!(same.delete("old"));
        assert_eq!(same.get("old"), None);
        same.save().unwrap();

        rights(0o600);
        let saved: Entries = serde_json::from_slice(&fs::read(folder.file()).unwrap()).unwrap();
        assert_eq!(saved["coins"], json!({ "total": 285, "spent": 0 }));
        assert_eq!(saved["schema_version"], CURRENT_SCHEMA_VERSION);
        assert!(!saved.contains_key("old"));
    }

    /// Right after the call, and not only when the plugin saves by itself.
    #[test]
    fn data_that_was_brought_up_to_date_is_saved_or_the_start_stops() {
        use crate::copies::{self, tests::Folder};
        use std::fs;
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .build(mock_context(noop_assets()))
            .unwrap();
        // Nothing is missing, so the version alone has to lead to a save.
        let old = br#"{"schema_version": 4, "pet": {"accessories": ["scarf"]}, "coins": {},
            "settings": {}, "timer_runtime": {}, "achievement_state": {}}"#;

        let folder = Folder::with(old);
        let entries = copies::read(&folder.file()).unwrap();
        let store = open_store(app.handle(), folder.file(), entries).unwrap();
        ensure_schema_version(&store).unwrap();
        let saved: Entries = serde_json::from_slice(&fs::read(folder.file()).unwrap()).unwrap();
        assert_eq!(saved["schema_version"], CURRENT_SCHEMA_VERSION);
        assert_eq!(saved["pet"], store.get("pet").unwrap());
        assert_ne!(saved["pet"], json!({ "accessories": ["scarf"] }));

        let folder = Folder::with(old);
        let entries = copies::read(&folder.file()).unwrap();
        let store = open_store(app.handle(), folder.file(), entries).unwrap();
        let mut rights = fs::metadata(folder.file()).unwrap().permissions();
        rights.set_readonly(true);
        fs::set_permissions(folder.file(), rights).unwrap();
        if fs::File::options().write(true).open(folder.file()).is_ok() {
            return; // Root may do everything.
        }
        let error = ensure_schema_version(&store).unwrap_err();
        assert!(error.contains("could not be saved"), "{error}");
        assert_eq!(fs::read(folder.file()).unwrap(), old);
    }

    #[test]
    fn a_start_with_data_that_is_up_to_date_writes_nothing() {
        use crate::copies::{self, tests::Folder};
        use std::fs;
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let folder = Folder::with(b"{}");
        let start = || {
            let app = mock_builder()
                .plugin(tauri_plugin_store::Builder::default().build())
                .build(mock_context(noop_assets()))
                .unwrap();
            let entries = copies::read(&folder.file()).unwrap();
            (app, entries)
        };
        let (app, entries) = start();
        let store = open_store(app.handle(), folder.file(), entries).unwrap();
        ensure_schema_version(&store).unwrap();
        assert!(fs::read(folder.file()).unwrap().len() > 2);

        // Somebody puts another file there after it was read.
        let (app, entries) = start();
        fs::write(folder.file(), b"restored").unwrap();
        let store = open_store(app.handle(), folder.file(), entries).unwrap();
        ensure_schema_version(&store).unwrap();
        assert_eq!(fs::read(folder.file()).unwrap(), b"restored");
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
