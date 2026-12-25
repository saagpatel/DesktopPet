//! The app's saved data: one JSON file in the app's data folder.
//!
//! The file is never written in place. A new version goes into a file beside it
//! and takes its name only when it is complete, so a full disk or a crash leaves
//! the last good version.

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    thread,
    time::Duration,
};

use serde_json::Value;
use tauri::{AppHandle, Manager};

/// How long a change may wait for others before it is written.
const SAVE_DELAY: Duration = Duration::from_millis(100);

type Entries = HashMap<String, Value>;

pub struct Store {
    path: PathBuf,
    state: Mutex<State>,
    /// Held during a write, so that an older version never replaces a newer one.
    writing: Mutex<()>,
}

#[derive(Default)]
struct State {
    entries: Entries,
    /// Something changed since the last write.
    unsaved: bool,
    /// A write is due after `SAVE_DELAY`.
    scheduled: bool,
}

impl Store {
    /// Reads the file. One that is not JSON is kept under another name, and the
    /// store starts empty. One that cannot be read is an error, so that nothing is
    /// written over it.
    fn open(path: PathBuf) -> io::Result<Self> {
        let path = behind_link(path)?;
        let entries = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(entries) => entries,
                Err(error) => {
                    let kept = broken_name(&path);
                    fs::rename(&path, &kept)?;
                    eprintln!(
                        "The saved data could not be read ({error}). It was kept as {kept:?}"
                    );
                    Entries::new()
                }
            },
            Err(error) if error.kind() == ErrorKind::NotFound => Entries::new(),
            Err(error) => return Err(error),
        };
        Ok(Self {
            path,
            state: Mutex::new(State {
                entries,
                ..State::default()
            }),
            writing: Mutex::new(()),
        })
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        locked(&self.state).entries.get(key).cloned()
    }

    /// Changes one entry. It is written soon after, or by `save`.
    pub fn set(self: &Arc<Self>, key: &str, value: Value) {
        let mut state = locked(&self.state);
        state.entries.insert(key.to_string(), value);
        state.unsaved = true;
        if state.scheduled {
            return;
        }
        state.scheduled = true;
        drop(state);
        let store = Arc::clone(self);
        thread::spawn(move || {
            thread::sleep(SAVE_DELAY);
            locked(&store.state).scheduled = false;
            if let Err(error) = store.save() {
                eprintln!("The data could not be saved: {error}");
            }
        });
    }

    /// Writes what is not on disk yet. After a failure it stays marked as unsaved.
    pub fn save(&self) -> io::Result<()> {
        let _writing = locked(&self.writing);
        let mut state = locked(&self.state);
        if !state.unsaved {
            return Ok(());
        }
        let bytes = serde_json::to_vec_pretty(&state.entries)?;
        state.unsaved = false;
        drop(state);
        write_beside(&self.path, |file| file.write_all(&bytes))
            .inspect_err(|_| locked(&self.state).unsaved = true)
    }

    /// Puts `entries` in place of everything. When that cannot be written, nothing
    /// changes, neither on disk nor in the running app.
    pub fn replace_all(&self, entries: Entries) -> io::Result<()> {
        let bytes = serde_json::to_vec_pretty(&entries)?;
        let _writing = locked(&self.writing);
        write_beside(&self.path, |file| file.write_all(&bytes))?;
        let mut state = locked(&self.state);
        state.entries = entries;
        state.unsaved = false;
        Ok(())
    }
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The file itself when `path` is a link, so that the link stays. A link that leads
/// nowhere is an error: the disk with the data may only be away.
fn behind_link(path: PathBuf) -> io::Result<PathBuf> {
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_symlink() => fs::canonicalize(&path),
        _ => Ok(path),
    }
}

fn broken_name(path: &Path) -> PathBuf {
    let time = chrono::Utc::now().format("%Y%m%d-%H%M%S%3f");
    path.with_extension(format!("broken-{time}.json"))
}

/// Two running copies of the app must not fill the same file.
fn beside_name(path: &Path) -> PathBuf {
    path.with_extension(format!("{}.new", std::process::id()))
}

/// Fills a file beside `path` and gives it the name only when it is complete.
fn write_beside(path: &Path, fill: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let beside = beside_name(path);
    let written = File::create(&beside).and_then(|mut file| {
        if let Ok(old) = fs::metadata(path) {
            file.set_permissions(old.permissions())?;
        }
        fill(&mut file)?;
        match file.sync_all() {
            // Some network drives have no such flush. The data still goes there.
            Err(error) if error.kind() == ErrorKind::Unsupported => {}
            flushed => flushed?,
        }
        drop(file);
        fs::rename(&beside, path)
    });
    if written.is_err() {
        let _ = fs::remove_file(&beside);
    }
    written
}

/// The stores that are open, by file name.
#[derive(Default)]
pub struct OpenStores(Mutex<HashMap<String, Arc<Store>>>);

impl OpenStores {
    /// Writes what is not on disk yet, for when the app ends.
    pub fn save_all(&self) {
        for store in locked(&self.0).values() {
            if let Err(error) = store.save() {
                eprintln!("The data could not be saved at the end: {error}");
            }
        }
    }
}

pub trait StoreExt {
    /// The store in this file of the app's data folder. It is read once.
    fn store(&self, name: &str) -> io::Result<Arc<Store>>;
}

impl StoreExt for AppHandle {
    fn store(&self, name: &str) -> io::Result<Arc<Store>> {
        let stores = self.state::<OpenStores>();
        let mut stores = locked(&stores.0);
        if let Some(store) = stores.get(name) {
            return Ok(Arc::clone(store));
        }
        let folder = self.path().app_data_dir().map_err(io::Error::other)?;
        let store = Arc::new(Store::open(folder.join(name))?);
        stores.insert(name.to_string(), Arc::clone(&store));
        Ok(store)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A folder of its own for one test, removed at the end.
    struct Folder(PathBuf);

    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("desktop-pet-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn file(&self) -> PathBuf {
            self.0.join("store.json")
        }

        fn open(&self) -> Arc<Store> {
            Arc::new(Store::open(self.file()).unwrap())
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn saved(folder: &Folder) -> Entries {
        serde_json::from_slice(&fs::read(folder.file()).unwrap()).unwrap()
    }

    fn entries() -> Entries {
        [
            ("coins".to_string(), json!({ "total": 285 })),
            ("of_an_older_version".to_string(), json!([1, 2])),
        ]
        .into()
    }

    #[test]
    fn a_change_is_written_without_being_asked() {
        let folder = Folder::new();
        let store = folder.open();
        store.set("coins", json!(1));
        store.set("coins", json!(2));
        for _ in 0..100 {
            if folder.file().exists() && saved(&folder)["coins"] == json!(2) {
                break;
            }
            thread::sleep(SAVE_DELAY);
        }
        assert_eq!(saved(&folder)["coins"], json!(2));
        assert_eq!(folder.open().get("coins"), Some(json!(2)));
        assert_eq!(folder.names(), ["store.json"]);
    }

    #[test]
    fn a_write_that_stops_halfway_leaves_the_old_file() {
        let folder = Folder::new();
        folder.open().replace_all(entries()).unwrap();
        let error = write_beside(&folder.file(), |file| {
            file.write_all(b"{\"coins\":")?;
            Err(io::Error::other("the disk is full"))
        })
        .unwrap_err();
        assert_eq!(error.to_string(), "the disk is full");
        assert_eq!(saved(&folder), entries());
        assert_eq!(folder.names(), ["store.json"]);
    }

    /// A folder where the new version should go makes every write fail.
    fn block_writes(folder: &Folder) -> PathBuf {
        let beside = beside_name(&folder.file());
        fs::create_dir(&beside).unwrap();
        beside
    }

    #[test]
    fn a_failed_replacement_changes_nothing() {
        let folder = Folder::new();
        let store = folder.open();
        store.replace_all(entries()).unwrap();
        block_writes(&folder);
        let new = Entries::from([("coins".to_string(), json!(0))]);
        store.replace_all(new).unwrap_err();
        assert_eq!(locked(&store.state).entries, entries());
        assert_eq!(folder.open().get("coins"), entries().remove("coins"));
        assert_eq!(saved(&folder), entries());
    }

    #[test]
    fn a_failed_save_is_made_up_for_by_the_next_one() {
        let folder = Folder::new();
        let store = folder.open();
        store.replace_all(entries()).unwrap();
        let blocked = block_writes(&folder);
        store.set("coins", json!(7));
        store.save().unwrap_err();
        assert_eq!(saved(&folder), entries());
        fs::remove_dir(blocked).unwrap();
        store.save().unwrap();
        assert_eq!(saved(&folder)["coins"], json!(7));
    }

    #[test]
    fn a_change_from_before_a_replacement_does_not_come_back() {
        let folder = Folder::new();
        let store = folder.open();
        store.set("coins", json!(7));
        store.replace_all(entries()).unwrap();
        thread::sleep(SAVE_DELAY * 3);
        assert_eq!(saved(&folder), entries());
    }

    #[test]
    fn a_broken_file_is_kept() {
        let folder = Folder::new();
        fs::write(folder.file(), b"{\"coins\":").unwrap();
        let store = folder.open();
        assert_eq!(store.get("coins"), None);
        store.set("coins", json!(1));
        store.save().unwrap();
        let names = folder.names();
        assert_eq!(names.len(), 2, "{names:?}");
        assert!(names[0].starts_with("store.broken-"), "{names:?}");
        assert_eq!(fs::read(folder.0.join(&names[0])).unwrap(), b"{\"coins\":");
    }

    #[test]
    fn what_cannot_be_read_stops_the_start() {
        let folder = Folder::new();
        fs::create_dir(folder.file()).unwrap();
        assert!(Store::open(folder.file()).is_err());
        assert!(folder.file().is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leads_nowhere_stops_the_start_and_stays() {
        let folder = Folder::new();
        let away = folder.0.join("disk/store.json");
        std::os::unix::fs::symlink(&away, folder.file()).unwrap();
        assert!(Store::open(folder.file()).is_err());
        assert_eq!(fs::read_link(folder.file()).unwrap(), away);
    }

    #[cfg(unix)]
    #[test]
    fn behind_a_link_a_broken_file_is_kept_and_the_link_stays() {
        let folder = Folder::new();
        let real = folder.0.join("elsewhere.json");
        fs::write(&real, b"{").unwrap();
        std::os::unix::fs::symlink(&real, folder.file()).unwrap();
        folder.open().replace_all(entries()).unwrap();
        assert!(fs::symlink_metadata(folder.file()).unwrap().is_symlink());
        assert_eq!(saved(&folder), entries());
        let names = folder.names();
        assert_eq!(names.len(), 3, "{names:?}");
        assert!(names[0].starts_with("elsewhere.broken-"), "{names:?}");
        assert_eq!(fs::read(folder.0.join(&names[0])).unwrap(), b"{");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_and_the_rights_of_the_file_stay() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let folder = Folder::new();
        let real = folder.0.join("elsewhere.json");
        fs::write(&real, b"{}").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&real, folder.file()).unwrap();
        folder.open().replace_all(entries()).unwrap();
        assert!(fs::symlink_metadata(folder.file()).unwrap().is_symlink());
        assert_eq!(
            fs::metadata(&real).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(saved(&folder), entries());
    }
}
