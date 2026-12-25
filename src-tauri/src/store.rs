//! The saved data in memory, and the only way it gets into its file.

use std::{
    fs::{self, File},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, Weak},
    thread,
    time::{Duration, Instant},
};

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::copies::{self, Entries};

/// A change is saved by itself when nothing else has changed for this long.
const QUIET: Duration = Duration::from_millis(100);

/// The new file until it takes the place of the old one. Always the same name, so that
/// what a crash leaves behind is replaced by the next save and never piles up.
pub const UNFINISHED: &str = "desktop-pet-unfinished-save.json";

/// All clones are the same store.
#[derive(Clone)]
pub struct Store(Arc<Shared>);

struct Shared {
    file: PathBuf,
    /// Never held while the disk is busy, so that a command does not wait for it.
    data: Mutex<Data>,
    /// Held for a whole save. Whoever needs both takes this one first.
    saving: Mutex<()>,
}

struct Data {
    entries: Entries,
    /// Counts the changes, and how many of them are in the file.
    changes: u64,
    saved: u64,
    last_change: Instant,
    /// A thread is waiting to save.
    waiting: bool,
}

impl Store {
    /// With the entries that were read from the file. Neither reads nor writes.
    pub fn new(file: PathBuf, entries: Entries) -> Self {
        Self(Arc::new(Shared {
            file,
            data: Mutex::new(Data {
                entries,
                changes: 0,
                saved: 0,
                last_change: Instant::now(),
                waiting: false,
            }),
            saving: Mutex::new(()),
        }))
    }

    pub fn file(&self) -> &Path {
        &self.0.file
    }

    pub fn is_named(&self, name: &str) -> bool {
        self.0.file.ends_with(name)
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        self.0.data().entries.get(key).cloned()
    }

    /// Nothing when there is no such entry. One that is there and does not fit is an
    /// error, so that nobody saves a default over it.
    pub fn read<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>, String> {
        self.get(key)
            .map(|value| {
                serde_json::from_value(value)
                    .map_err(|error| format!("Stored {key} data is malformed: {error}"))
            })
            .transpose()
    }

    /// For what nobody would miss: a value that does not fit counts as none, and the
    /// next one takes its place.
    pub fn read_if_it_fits<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        self.read(key).ok().flatten()
    }

    pub fn has(&self, key: &str) -> bool {
        self.0.data().entries.contains_key(key)
    }

    pub fn entries(&self) -> Entries {
        self.0.data().entries.clone()
    }

    pub fn set(&self, key: &str, value: Value) {
        self.change(|entries| {
            entries.insert(key.to_string(), value);
        });
    }

    /// Everything at once, so that no save can fall between the old and the new.
    pub fn replace(&self, new: Entries) {
        self.change(|entries| *entries = new);
    }

    fn change(&self, change: impl FnOnce(&mut Entries)) {
        let mut data = self.0.data();
        change(&mut data.entries);
        data.changes += 1;
        data.last_change = Instant::now();
        if !data.waiting {
            let store = Arc::downgrade(&self.0);
            // Without a thread, the next save or the exit takes this change along.
            data.waiting = thread::Builder::new()
                .spawn(move || save_when_quiet(&store))
                .is_ok();
        }
    }

    /// Now, and the caller hears about it when it fails.
    pub fn save(&self) -> io::Result<()> {
        self.0.save(true, write_all)
    }

    /// What is not in the file yet, before the app ends.
    pub fn save_changes(&self) {
        self.0.save_changes();
    }
}

fn write_all(file: &mut File, bytes: &[u8]) -> io::Result<()> {
    file.write_all(bytes)
}

impl Shared {
    fn data(&self) -> MutexGuard<'_, Data> {
        self.data.lock().unwrap()
    }

    /// What changes while the file is being written stays unsaved, and so does
    /// everything after an error. The next save takes it along.
    fn save(
        &self,
        always: bool,
        write: impl FnOnce(&mut File, &[u8]) -> io::Result<()>,
    ) -> io::Result<()> {
        let _saving = self.saving.lock().unwrap();
        let (bytes, changes) = {
            let data = self.data();
            if !always && data.changes == data.saved {
                return Ok(());
            }
            (serde_json::to_vec_pretty(&data.entries)?, data.changes)
        };
        replace_file(&self.file, |file| write(file, &bytes))?;
        self.data().saved = changes;
        Ok(())
    }

    fn save_changes(&self) {
        if let Err(error) = self.save(false, write_all) {
            // `eprintln!` would panic when the log is on the same full disk.
            let _ = writeln!(
                io::stderr(),
                "The latest changes could not be saved: {error}"
            );
        }
    }
}

/// Does not keep the store: when a start fails and gives it up, nothing is written later.
fn save_when_quiet(store: &Weak<Shared>) {
    loop {
        thread::sleep(QUIET);
        let Some(store) = store.upgrade() else {
            return;
        };
        let mut data = store.data();
        if data.changes != data.saved && data.last_change.elapsed() < QUIET {
            continue;
        }
        data.waiting = false;
        drop(data);
        return store.save_changes();
    }
}

/// Writes a whole new file beside the old one and gives it the old one's name in one
/// step. Whatever happens on the way, `path` holds all of the old or all of the new.
/// A link stays, and the file it leads to now is replaced, in that file's folder.
fn replace_file(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
    // Changing a name does not ask whether the old file may be written, so this does.
    let target = match copies::open_store(path)? {
        Some(_) => fs::canonicalize(path)?,
        None => {
            fs::create_dir_all(path.parent().unwrap_or(Path::new("")))?;
            path.to_path_buf()
        }
    };
    let unfinished = target.with_file_name(UNFINISHED);
    match fs::remove_file(&unfinished) {
        Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut file = create_private(&unfinished)?;
    let written = write(&mut file).and_then(|()| flush(&file));
    // Windows does not rename a file that is open.
    drop(file);
    written
        .and_then(|()| fs::rename(&unfinished, &target))
        .inspect_err(|_| {
            let _ = fs::remove_file(&unfinished);
        })
}

/// The bytes have to be on the disk before the new name is, or a power cut could leave
/// an empty file under it.
fn flush(file: &File) -> io::Result<()> {
    let flushed = file.sync_all();
    // Some disks, such as network drives, only know the ordinary flush.
    #[cfg(target_os = "macos")]
    if let Err(Some(libc::ENOTSUP | libc::ENOTTY | libc::EINVAL)) =
        flushed.as_ref().map_err(io::Error::raw_os_error)
    {
        // SAFETY: the file is open.
        return match unsafe { libc::fsync(std::os::fd::AsRawFd::as_raw_fd(file)) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        };
    }
    flushed
}

/// A new file that only its owner can open, from the moment it is there. What is there
/// by now is never touched. On Windows the folder decides who can open it.
pub fn create_private(path: &Path) -> io::Result<File> {
    #[cfg(target_os = "macos")]
    if knows_access_lists(path.parent().unwrap_or(Path::new(""))) {
        return create_without_inherited_list(path);
    }
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// Some disks do not, such as exFAT and FAT, and refuse a new file that comes with a
/// list. Only a clear no counts as one.
#[cfg(target_os = "macos")]
fn knows_access_lists(folder: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(folder) = std::ffi::CString::new(folder.as_os_str().as_bytes()) else {
        return true;
    };
    // SAFETY: the path ends with a zero and outlives the call.
    unsafe { libc::pathconf(folder.as_ptr(), libc::_PC_EXTENDED_SECURITY_NP) != 0 }
}

/// On a Mac a folder can also hand its access list down to new files, whatever their
/// mode. Taking the list away afterwards would be too late: who has opened the empty
/// file can go on reading. So the file is made with a list that takes nothing over.
#[cfg(target_os = "macos")]
fn create_without_inherited_list(path: &Path) -> io::Result<File> {
    use std::{
        ffi::{c_int, c_void, CString},
        os::{fd::FromRawFd, unix::ffi::OsStrExt},
        ptr::null_mut,
    };
    // From sys/fcntl.h and sys/acl.h.
    const FILESEC_MODE: c_int = 4;
    const FILESEC_ACL: c_int = 5;
    const ACL_FLAG_NO_INHERIT: c_int = 1 << 17;
    extern "C" {
        fn acl_init(count: c_int) -> *mut c_void;
        fn acl_free(acl: *mut c_void) -> c_int;
        fn acl_get_flagset_np(acl: *mut c_void, flags: *mut *mut c_void) -> c_int;
        fn acl_add_flag_np(flags: *mut c_void, flag: c_int) -> c_int;
        fn filesec_init() -> *mut c_void;
        fn filesec_free(security: *mut c_void);
        fn filesec_set_property(
            security: *mut c_void,
            property: c_int,
            value: *const c_void,
        ) -> c_int;
        fn openx_np(path: *const libc::c_char, flags: c_int, security: *mut c_void) -> c_int;
    }

    let path = CString::new(path.as_os_str().as_bytes())?;
    let mode: libc::mode_t = 0o600;
    let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC;
    // SAFETY: both objects are checked before they are used, and freed once. The values
    // outlive the calls that copy them. The descriptor is new and has no other owner.
    unsafe {
        let (mut acl, security) = (acl_init(0), filesec_init());
        let mut inherit = null_mut();
        let ready = !acl.is_null()
            && !security.is_null()
            && acl_get_flagset_np(acl, &mut inherit) == 0
            && acl_add_flag_np(inherit, ACL_FLAG_NO_INHERIT) == 0
            && filesec_set_property(security, FILESEC_MODE, (&raw const mode).cast()) == 0
            && filesec_set_property(security, FILESEC_ACL, (&raw mut acl).cast()) == 0;
        let made = match ready.then(|| openx_np(path.as_ptr(), flags, security)) {
            Some(file) if file >= 0 => Ok(File::from_raw_fd(file)),
            _ => Err(io::Error::last_os_error()),
        };
        if !security.is_null() {
            filesec_free(security);
        }
        if !acl.is_null() {
            acl_free(acl);
        }
        made
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::copies::tests::Folder;
    use serde_json::json;

    fn store(folder: &Folder) -> Store {
        Store::new(folder.file(), copies::read(&folder.file()).unwrap())
    }

    fn names(folder: &Folder) -> Vec<String> {
        let entries = fs::read_dir(folder.file().parent().unwrap()).unwrap();
        let mut names: Vec<_> = entries
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    /// Until something is in the file, for at most ten seconds.
    fn wait_for(folder: &Folder, key: &str) {
        let start = Instant::now();
        while !copies::read(&folder.file()).unwrap().contains_key(key) {
            assert!(start.elapsed().as_secs() < 10, "{key} was never saved");
            thread::sleep(QUIET / 10);
        }
    }

    #[test]
    fn a_write_that_stops_in_the_middle_leaves_the_old_data_whole() {
        let folder = Folder::with(b"{\"coins\": 5}");
        let error = replace_file(&folder.file(), |file| {
            file.write_all(b"{\"coins\":")?;
            // A crash here would leave this.
            assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");
            Err(io::Error::from(ErrorKind::StorageFull))
        })
        .unwrap_err();
        assert_eq!(error.kind(), ErrorKind::StorageFull);
        assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");
        assert_eq!(names(&folder), ["store.json"]);
    }

    #[test]
    fn what_is_saved_is_there_at_the_next_start_and_what_is_gone_stays_gone() {
        let folder = Folder::with(b"{\"old\": 1, \"coins\": 5}");
        let first = store(&folder);
        first.replace(Entries::from([("coins".into(), json!(6))]));
        first.set("pet", json!({ "skin": "dusk" }));
        first.save().unwrap();

        let next = store(&folder);
        assert_eq!(next.get("coins"), Some(json!(6)));
        assert_eq!(next.get("pet"), Some(json!({ "skin": "dusk" })));
        assert!(!next.has("old"));
        assert_eq!(names(&folder), ["store.json"]);
    }

    #[test]
    fn a_failed_save_is_reported_and_tried_again() {
        let folder = Folder::with(b"{\"coins\": 5}");
        let store = store(&folder);
        folder.block_saving();
        store.set("coins", json!(7));
        assert!(store.save().is_err());
        assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");
        assert_eq!(store.get("coins"), Some(json!(7)));

        fs::remove_dir(folder.file().with_file_name(UNFINISHED)).unwrap();
        store.save_changes();
        assert_eq!(copies::read(&folder.file()).unwrap()["coins"], 7);
    }

    /// A left-over is never read, and there is never more than one.
    #[test]
    fn what_a_crash_left_behind_is_replaced() {
        let folder = Folder::with(b"{\"coins\": 5}");
        let unfinished = folder.file().with_file_name(UNFINISHED);
        fs::write(&unfinished, b"{\"coins\": 999, \"a long left-over\": 1").unwrap();
        let store = store(&folder);
        assert_eq!(store.get("coins"), Some(json!(5)));
        store.set("coins", json!(6));
        store.save().unwrap();
        assert_eq!(copies::read(&folder.file()).unwrap()["coins"], 6);
        assert_eq!(names(&folder), ["store.json"]);
    }

    /// The disk may take its time. Commands go on, and what they change is not lost.
    #[test]
    fn a_change_during_a_save_does_not_wait_and_is_saved_later() {
        let folder = Folder::with(b"{}");
        let store = store(&folder);
        store.set("coins", json!(1));
        let (send, recv) = std::sync::mpsc::channel();
        let same = store.clone();
        thread::spawn(move || {
            let saved = same.0.save(true, |file, bytes| {
                assert_eq!(same.get("coins"), Some(json!(1)));
                same.set("coins", json!(2));
                file.write_all(bytes)
            });
            let _ = send.send(saved);
        });
        let saved = recv.recv_timeout(Duration::from_secs(10));
        saved.expect("a command waited for the disk").unwrap();
        store.save_changes();
        assert_eq!(copies::read(&folder.file()).unwrap()["coins"], 2);
    }

    /// A save that had to wait writes what is there when its turn comes, not what was.
    #[test]
    fn an_older_version_never_lands_after_a_newer_one() {
        let folder = Folder::with(b"{}");
        let store = store(&folder);
        store.set("coins", json!(1));
        let (writing, is_writing) = std::sync::mpsc::channel();
        let (go_on, may_go_on) = std::sync::mpsc::channel();
        let same = store.clone();
        thread::scope(|scope| {
            let first = scope.spawn(move || {
                same.0.save(true, |file, bytes| {
                    writing.send(()).unwrap();
                    may_go_on.recv().unwrap();
                    file.write_all(bytes)
                })
            });
            is_writing.recv().unwrap();
            let second = scope.spawn(|| store.save());
            // Time for the second save to begin and wait.
            thread::sleep(QUIET / 2);
            store.set("coins", json!(2));
            go_on.send(()).unwrap();
            first.join().unwrap().unwrap();
            second.join().unwrap().unwrap();
        });
        assert_eq!(copies::read(&folder.file()).unwrap()["coins"], 2);
    }

    #[test]
    fn saves_at_the_same_time_lose_nothing() {
        let folder = Folder::with(b"{}");
        let store = store(&folder);
        thread::scope(|scope| {
            for writer in 0..4 {
                let store = &store;
                scope.spawn(move || {
                    for turn in 0..10 {
                        store.set(&format!("{writer}-{turn}"), json!(turn));
                        store.save().unwrap();
                    }
                });
            }
        });
        assert_eq!(copies::read(&folder.file()).unwrap().len(), 40);
        assert_eq!(names(&folder), ["store.json"]);
    }

    #[test]
    fn a_store_that_was_given_up_writes_nothing_later() {
        let folder = Folder::with(b"{}");
        store(&folder).set("coins", json!(1));
        thread::sleep(QUIET * 3);
        assert_eq!(fs::read(folder.file()).unwrap(), b"{}");
    }

    /// Most commands only change something and leave the saving to the store.
    #[test]
    fn a_change_is_saved_by_itself_once_it_is_quiet() {
        let folder = Folder::with(b"{}");
        let store = store(&folder);
        for turn in 0..2 {
            let key = format!("turn {turn}");
            store.set(&key, json!(turn));
            wait_for(&folder, &key);
        }
        // With nothing new, the end of the app writes nothing.
        fs::write(folder.file(), b"{\"restored\": 1}").unwrap();
        store.save_changes();
        assert_eq!(fs::read(folder.file()).unwrap(), b"{\"restored\": 1}");
    }

    #[test]
    fn nothing_is_saved_by_itself_while_changes_keep_coming() {
        let folder = Folder::with(b"{}");
        let store = store(&folder);
        for turn in 0..6 {
            store.set("turn", json!(turn));
            let last = Instant::now();
            thread::sleep(QUIET * 2 / 5);
            let saved = fs::read(folder.file()).unwrap();
            if last.elapsed() >= QUIET {
                return; // This Mac is too busy now to say anything about it.
            }
            assert_eq!(saved, b"{}", "turn {turn}");
        }
    }

    /// `/dev` stands in for a disk such as exFAT.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_disk_without_access_lists_is_known() {
        assert!(knows_access_lists(&std::env::temp_dir()));
        assert!(!knows_access_lists(Path::new("/dev")));
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

        /// Another file means that the old one was not written to.
        #[test]
        fn no_way_of_saving_writes_into_the_old_file() {
            type Save = fn(&Store);
            let ways: [(&str, Save); 3] = [
                ("save", |store| store.save().unwrap()),
                ("exit", Store::save_changes),
                ("by itself", |_| {}),
            ];
            for (way, save) in ways {
                let folder = Folder::with(b"{}");
                // Keeps the old file, so that its number is not used again.
                let old = File::open(folder.file()).unwrap();
                let store = store(&folder);
                store.set("coins", json!(1));
                save(&store);
                wait_for(&folder, "coins");
                let new = fs::metadata(folder.file()).unwrap();
                assert_ne!(new.ino(), old.metadata().unwrap().ino(), "{way}");
                assert_eq!(io::read_to_string(old).unwrap(), "{}", "{way}");
            }
        }

        #[test]
        fn the_new_file_is_for_the_owner_only_from_the_start() {
            let folder = Folder::with(b"{}");
            fs::set_permissions(folder.file(), fs::Permissions::from_mode(0o644)).unwrap();
            let check = |path: &Path| {
                assert_eq!(fs::metadata(path).unwrap().mode() & 0o777, 0o600);
                #[cfg(target_os = "macos")]
                {
                    let listed = run("/bin/ls", &["-le"], path);
                    assert_eq!(listed.lines().count(), 1, "{listed}");
                }
            };
            #[cfg(target_os = "macos")]
            {
                let shared = folder.file().with_file_name("");
                run(
                    "/bin/chmod",
                    &["+a", "everyone allow read,file_inherit"],
                    &shared,
                );
                // An ordinary file does take the list over here.
                let plain = folder.file().with_file_name("plain");
                fs::write(&plain, b"").unwrap();
                assert!(run("/bin/ls", &["-le"], &plain).contains("everyone"));
            }
            replace_file(&folder.file(), |file| {
                check(&folder.file().with_file_name(UNFINISHED));
                file.write_all(b"{}")
            })
            .unwrap();
            check(&folder.file());
        }

        #[cfg(target_os = "macos")]
        fn run(program: &str, options: &[&str], path: &Path) -> String {
            let mut command = std::process::Command::new(program);
            let output = command.args(options).arg(path).output().unwrap();
            assert!(output.status.success(), "{output:?}");
            String::from_utf8(output.stdout).unwrap()
        }

        /// Also when the link leads somewhere else than at the start.
        #[test]
        fn a_link_stays_and_the_file_it_leads_to_is_replaced() {
            let (folder, first, second) = (
                Folder::with(b""),
                Folder::with(b"{\"coins\": 1}"),
                Folder::with(b"{\"coins\": 2}"),
            );
            let lead_to = |target: &Folder| {
                fs::remove_file(folder.file()).unwrap();
                symlink(target.file(), folder.file()).unwrap();
            };
            lead_to(&first);
            let store = store(&folder);
            store.set("coins", json!(3));
            store.save().unwrap();
            assert_eq!(copies::read(&first.file()).unwrap()["coins"], 3);

            lead_to(&second);
            store.set("coins", json!(4));
            store.save().unwrap();
            assert_eq!(copies::read(&first.file()).unwrap()["coins"], 3);
            assert_eq!(copies::read(&second.file()).unwrap()["coins"], 4);
            assert_eq!(fs::read_link(folder.file()).unwrap(), second.file());
            for folder in [&folder, &first, &second] {
                assert_eq!(names(folder), ["store.json"]);
            }

            // Its disk may only be away, so nothing is put in its place.
            fs::remove_file(second.file()).unwrap();
            assert!(store.save().is_err());
            assert_eq!(fs::read_link(folder.file()).unwrap(), second.file());
        }

        #[test]
        fn a_file_that_must_not_be_written_is_not_replaced() {
            let folder = Folder::with(b"{\"coins\": 5}");
            let store = store(&folder);
            fs::set_permissions(folder.file(), fs::Permissions::from_mode(0o400)).unwrap();
            if File::options().write(true).open(folder.file()).is_ok() {
                return; // Root may do everything.
            }
            store.set("coins", json!(6));
            assert!(store.save().is_err());
            assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");
        }
    }
}
