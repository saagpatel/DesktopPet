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
    /// Reads the file. One that is not JSON is copied to another name, and the
    /// store starts empty; the file itself stays until the first save replaces it.
    /// One that cannot be read is an error, so that nothing is written over it.
    fn open(path: PathBuf) -> io::Result<Self> {
        let path = behind_link(path)?;
        let entries = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(entries) => entries,
                Err(error) => {
                    let kept = broken_name(&path);
                    write_new(&kept, &path, |file| file.write_all(&bytes))?;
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
    let time = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let id = uuid::Uuid::new_v4().simple();
    path.with_extension(format!("broken-{time}-{id}.json"))
}

/// Makes a file that was not there before, for the owner only.
fn create_new(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

fn flush(file: &File) -> io::Result<()> {
    match file.sync_all() {
        // Some network drives have no such flush. The data still goes there.
        Err(error) if has_no_flush(&error) => Ok(()),
        flushed => flushed,
    }
}

fn has_no_flush(error: &io::Error) -> bool {
    // On a Mac these are ENOTTY and ENOTSUP, which have no kind of their own.
    error.kind() == ErrorKind::Unsupported
        || cfg!(target_os = "macos") && matches!(error.raw_os_error(), Some(25 | 45))
}

/// Gives the new file the rights of the old one. A file that must not be written
/// stays as it is, although its folder would allow to replace it.
fn take_over_rights(old: &Path, new: &File) -> io::Result<()> {
    let old = match File::options().read(true).write(true).open(old) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        opened => opened?,
    };
    #[cfg(target_os = "macos")]
    return mac_rights::copy(&old, new);
    #[cfg(not(target_os = "macos"))]
    {
        let rights = old.metadata()?;
        #[cfg(unix)]
        std::os::unix::fs::fchown(
            new,
            None,
            Some(std::os::unix::fs::MetadataExt::gid(&rights)),
        )?;
        new.set_permissions(rights.permissions())
    }
}

#[cfg(target_os = "macos")]
mod mac_rights {
    use std::{ffi::c_void, fs::File, io, os::fd::AsRawFd, ptr};

    /// `ACL_TYPE_EXTENDED` in `sys/acl.h`.
    const EXTENDED: i32 = 0x100;

    extern "C" {
        fn acl_get_fd_np(file: i32, kind: i32) -> *mut c_void;
        fn acl_set_fd_np(file: i32, list: *mut c_void, kind: i32) -> i32;
        fn acl_init(count: i32) -> *mut c_void;
        fn acl_free(list: *mut c_void) -> i32;
    }

    /// Takes the whole access list away.
    pub fn clear(file: &File) -> io::Result<()> {
        // SAFETY: the file stays open to the end, and the list is freed once.
        unsafe {
            let list = acl_init(1);
            if list.is_null() {
                return Err(io::Error::last_os_error());
            }
            let set = match acl_set_fd_np(file.as_raw_fd(), list, EXTENDED) {
                0 => Ok(()),
                _ => Err(io::Error::last_os_error()),
            };
            acl_free(list);
            set
        }
    }

    /// Group, mode and access list. A new file has entries of its folder, so the
    /// list is replaced as a whole, also by an empty one.
    pub fn copy(old: &File, new: &File) -> io::Result<()> {
        let (from, to) = (old.as_raw_fd(), new.as_raw_fd());
        // SAFETY: both files stay open to the end, and the list is freed once.
        unsafe {
            if libc::fcopyfile(from, to, ptr::null_mut(), libc::COPYFILE_STAT) != 0 {
                return Err(io::Error::last_os_error());
            }
            let mut list = acl_get_fd_np(from, EXTENDED);
            let had_none = list.is_null();
            if had_none {
                let error = io::Error::last_os_error();
                if !matches!(error.raw_os_error(), Some(libc::ENOENT | libc::ENOTSUP)) {
                    return Err(error);
                }
                list = acl_init(1);
                if list.is_null() {
                    return Err(io::Error::last_os_error());
                }
            }
            let set = match acl_set_fd_np(to, list, EXTENDED) {
                0 => Ok(()),
                _ => Err(io::Error::last_os_error()),
            };
            acl_free(list);
            match set {
                // A disk without access lists, such as a USB stick.
                Err(error) if had_none && error.raw_os_error() == Some(libc::ENOTSUP) => Ok(()),
                set => set,
            }
        }
    }
}

/// Removes a new file again. The rights it took over can forbid that.
fn remove_new(path: &Path) {
    #[cfg(target_os = "macos")]
    let _ = File::options()
        .write(true)
        .open(path)
        .and_then(|file| mac_rights::clear(&file));
    let _ = fs::remove_file(path);
}

/// Makes and fills a new file with the rights of `like`. After an error it is gone.
fn write_new(
    path: &Path,
    like: &Path,
    fill: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let mut file = create_new(path)?;
    let filled = take_over_rights(like, &file)
        .and_then(|()| fill(&mut file))
        .and_then(|()| flush(&file));
    drop(file);
    if filled.is_err() {
        remove_new(path);
    }
    filled
}

/// Fills a file beside `path` and gives it the name only when it is complete. After
/// an error `path` is as it was.
fn write_beside(path: &Path, fill: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let beside = path.with_extension(format!("{}.new", uuid::Uuid::new_v4()));
    write_new(&beside, path, fill)?;
    if let Err(error) = fs::rename(&beside, path) {
        remove_new(&beside);
        return Err(error);
    }
    // The new name has to survive a power cut too. The new version already counts,
    // so a failure here is no failure of the save.
    #[cfg(unix)]
    if let Some(Err(error)) = path.parent().map(|folder| File::open(folder)?.sync_all()) {
        if !has_no_flush(&error) {
            eprintln!("The folder of the saved data could not be flushed: {error}");
        }
    }
    Ok(())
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

    /// Makes the saved file read-only or writable again.
    fn protect(folder: &Folder, protected: bool) {
        let mut rights = fs::metadata(folder.file()).unwrap().permissions();
        rights.set_readonly(protected);
        fs::set_permissions(folder.file(), rights).unwrap();
    }

    #[test]
    fn a_failed_replacement_changes_nothing() {
        let folder = Folder::new();
        let store = folder.open();
        store.replace_all(entries()).unwrap();
        protect(&folder, true);
        let new = Entries::from([("coins".to_string(), json!(0))]);
        store.replace_all(new).unwrap_err();
        assert_eq!(locked(&store.state).entries, entries());
        assert_eq!(folder.names(), ["store.json"]);
        assert_eq!(folder.open().get("coins"), entries().remove("coins"));
        assert_eq!(saved(&folder), entries());
    }

    #[test]
    fn a_failed_save_is_made_up_for_by_the_next_one() {
        let folder = Folder::new();
        let store = folder.open();
        store.replace_all(entries()).unwrap();
        protect(&folder, true);
        store.set("coins", json!(7));
        store.save().unwrap_err();
        assert_eq!(saved(&folder), entries());
        protect(&folder, false);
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
    fn a_new_file_never_goes_through_one_that_is_there() {
        let folder = Folder::new();
        let (other, link) = (folder.0.join("other"), folder.0.join("link"));
        fs::write(&other, b"mine").unwrap();
        std::os::unix::fs::symlink(&other, &link).unwrap();
        for taken in [&other, &link] {
            let error = create_new(taken).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::AlreadyExists);
        }
        assert_eq!(fs::read(&other).unwrap(), b"mine");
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
        let store = folder.open();
        assert_eq!(fs::read(&real).unwrap(), b"{", "it stays until a save");
        store.replace_all(entries()).unwrap();
        assert!(fs::symlink_metadata(folder.file()).unwrap().is_symlink());
        assert_eq!(saved(&folder), entries());
        let names = folder.names();
        assert_eq!(names.len(), 3, "{names:?}");
        assert!(names[0].starts_with("elsewhere.broken-"), "{names:?}");
        assert_eq!(fs::read(folder.0.join(&names[0])).unwrap(), b"{");
    }

    /// The first save after a broken file fails, and the app starts again.
    #[test]
    fn a_broken_file_never_stops_the_next_start() {
        let folder = Folder::new();
        fs::write(folder.file(), b"{").unwrap();
        let store = folder.open();
        protect(&folder, true);
        store.replace_all(entries()).unwrap_err();
        assert_eq!(fs::read(folder.file()).unwrap(), b"{");
        protect(&folder, false);
        folder.open().replace_all(entries()).unwrap();
        assert_eq!(saved(&folder), entries());
    }

    /// What the program says about the file, without its name.
    #[cfg(target_os = "macos")]
    fn run(program: &str, words: &[&str], file: &Path) -> String {
        let done = std::process::Command::new(program)
            .args(words)
            .arg(file)
            .output()
            .unwrap();
        assert!(done.status.success(), "{done:?}");
        String::from_utf8(done.stdout).unwrap()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_access_list_of_the_file_stays() {
        let folder = Folder::new();
        folder.open().replace_all(entries()).unwrap();
        run("/bin/chmod", &["+a", "guest deny read"], &folder.file());
        folder.open().replace_all(entries()).unwrap();
        let list = run("/bin/ls", &["-le"], &folder.file());
        assert!(list.contains("guest deny read"), "{list}");
    }

    /// Such a file cannot be replaced. Every try would leave a new file behind.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_file_that_must_not_be_deleted_leaves_nothing_beside_it() {
        let folder = Folder::new();
        folder.open().replace_all(entries()).unwrap();
        run(
            "/bin/chmod",
            &["+a", "everyone deny delete"],
            &folder.file(),
        );
        let new = Entries::from([("coins".to_string(), json!(0))]);
        folder.open().replace_all(new).unwrap_err();
        let names = folder.names();
        run("/bin/chmod", &["-N"], &folder.file());
        assert_eq!(names, ["store.json"]);
        assert_eq!(saved(&folder), entries());
    }

    /// New files in this folder can be read by everyone. The data could not before.
    #[cfg(target_os = "macos")]
    #[test]
    fn private_data_stays_private_in_a_shared_folder() {
        let folder = Folder::new();
        fs::write(folder.file(), b"{").unwrap();
        let shared = "everyone allow read,file_inherit";
        run("/bin/chmod", &["+a", shared], &folder.0);
        fs::write(folder.0.join("other"), b"").unwrap();
        let other = run("/bin/ls", &["-le"], &folder.0.join("other"));
        assert!(other.contains("everyone"), "the folder shares: {other}");

        folder.open().replace_all(entries()).unwrap();
        let names = folder.names();
        assert_eq!(names.len(), 3, "{names:?}");
        for name in names.iter().filter(|name| *name != "other") {
            let list = run("/bin/ls", &["-le"], &folder.0.join(name));
            assert!(!list.contains("everyone"), "{list}");
        }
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
