//! The private folder `store.copies` beside the app's saved data. What cannot be
//! read is kept there. A lock on the saved file lets only one copy of the app
//! have the data open.

use std::{
    collections::BTreeMap,
    fs::{self, File, TryLockError},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

use serde_json::Value;

/// How long a start waits for another copy of the app that is about to end.
const LOCK_WAIT: Duration = Duration::from_secs(2);

const CANNOT_BE_READ: &str = "Your saved data cannot be read or must not be changed";
const CANNOT_BE_STORED: &str = "Your data cannot be stored";

/// Sorted, so that the file always has the same order.
pub type Entries = BTreeMap<String, Value>;

/// Waits until what was written is on the disk itself. The path says of what.
pub type Flush = Box<dyn Fn(&Path, &File) -> io::Result<()> + Send + Sync>;

pub struct Copies {
    file: PathBuf,
    folder: PathBuf,
    /// The folder that was opened and closed to others. Copies are made in it.
    #[cfg(unix)]
    copies_dir: File,
    flush: Flush,
    /// Whether the names beside the file are on the disk.
    names_are_flushed: AtomicBool,
    /// Held as long as the app has the data open. A second one gets an error.
    _only_one: File,
}

impl Copies {
    /// Everything that has to be right before the app may write into `file`, and what
    /// is in it. It has to be readable and writable, and what is not a JSON object is
    /// copied first. A file that is not there is made. After an error no data changed.
    pub fn check(file: PathBuf) -> io::Result<(Self, Entries)> {
        Self::check_with(file, Box::new(|_, file| flush(file)))
    }

    fn check_with(file: PathBuf, flush: Flush) -> io::Result<(Self, Entries)> {
        let copies = Self::open(file, flush)?;
        let bytes =
            fs::read(&copies.file).map_err(|error| explain(error, CANNOT_BE_READ, &copies.file))?;
        // Just made, or cut short to nothing. Only the one that has the lock can tell,
        // because another start may have made the file a moment ago.
        let entries = if bytes.is_empty() {
            copies.write_first()?;
            Entries::new()
        } else {
            copies.entries_of(&bytes)?
        };
        Ok((copies, entries))
    }

    fn open(file: PathBuf, flush: Flush) -> io::Result<Self> {
        let folder = file.with_extension("copies");
        let unusable = |error| explain(error, "The folder for copies cannot be used", &folder);
        #[cfg(unix)]
        let copies_dir = make_private(&folder).map_err(unusable)?;
        #[cfg(not(unix))]
        make_private(&folder).map_err(unusable)?;
        let closed = |error| explain(error, CANNOT_BE_READ, &file);
        let store = match open_store(&file).map_err(closed)? {
            Some(store) => store,
            None => match create_new(&file) {
                Ok(store) => store,
                // Not over a file that got the name in the meantime.
                Err(error) if error.kind() == ErrorKind::AlreadyExists => open_store(&file)
                    .and_then(|store| store.ok_or(ErrorKind::NotFound.into()))
                    .map_err(closed)?,
                Err(error) => return Err(explain(error, CANNOT_BE_STORED, &file)),
            },
        };
        // On Windows a lock keeps everyone from reading and writing the file, the app
        // itself included. So there it is on a file of its own.
        #[cfg(not(unix))]
        let store = {
            drop(store);
            let mut options = File::options();
            options.write(true).create(true).truncate(false);
            options.open(folder.join("lock")).map_err(unusable)?
        };
        let only_one = lock(store).map_err(|error| match error.kind() {
            ErrorKind::WouldBlock => error,
            _ => closed(error),
        })?;
        Ok(Self {
            _only_one: only_one,
            file,
            folder,
            #[cfg(unix)]
            copies_dir,
            flush,
            names_are_flushed: AtomicBool::new(false),
        })
    }

    /// The first content of an empty file. If this fails, the next start finds it empty
    /// or, at worst, keeps a copy of half of it.
    fn write_first(&self) -> io::Result<()> {
        File::options()
            .write(true)
            .open(&self.file)
            .and_then(|mut file| {
                file.write_all(b"{}")?;
                (self.flush)(&self.file, &file)
            })
            .map_err(|error| explain(error, CANNOT_BE_STORED, &self.file))
    }

    /// Without any entries when the bytes are not a JSON object. Then they are kept.
    fn entries_of(&self, bytes: &[u8]) -> io::Result<Entries> {
        serde_json::from_slice(bytes).or_else(|error| {
            let kept = self.keep("damaged", bytes).map_err(|error| {
                let text = "Your saved data is damaged, and a copy of it could not be stored";
                explain(error, text, &self.file)
            })?;
            eprintln!("The saved data could not be read ({error}). It was kept as {kept:?}");
            Ok(Entries::new())
        })
    }

    /// Stores the bytes under a new name. After an error there is no new file.
    fn keep(&self, kind: &str, bytes: &[u8]) -> io::Result<PathBuf> {
        let time = chrono::Utc::now().format("%Y%m%d-%H%M%S");
        let id = uuid::Uuid::new_v4().simple();
        let name = format!("{kind}-{time}-{id}.json");
        let kept = self.folder.join(&name);
        self.create_kept(&name, &kept, bytes)?;
        self.flush_names()
            .inspect_err(|_| self.drop_kept(&name, &kept))?;
        Ok(kept)
    }

    /// Makes a complete new file, or none.
    fn create_kept(&self, name: &str, path: &Path, bytes: &[u8]) -> io::Result<()> {
        #[cfg(unix)]
        let mut file = create_in(&self.copies_dir, name)?;
        #[cfg(not(unix))]
        let mut file = create_new(path)?;
        file.write_all(bytes)
            .and_then(|()| (self.flush)(path, &file))
            .inspect_err(|_| self.drop_kept(name, path))
    }

    #[cfg(unix)]
    fn drop_kept(&self, name: &str, _path: &Path) {
        let _ = unlink_in(&self.copies_dir, name);
    }

    #[cfg(not(unix))]
    fn drop_kept(&self, _name: &str, path: &Path) {
        let _ = fs::remove_file(path);
    }

    /// A new name survives a power cut only after its folder is flushed: the one of
    /// the copies each time, and the one it is in after the start.
    fn flush_names(&self) -> io::Result<()> {
        self.flush_names_beside_file()?;
        self.flush_copies_folder()
    }

    fn flush_names_beside_file(&self) -> io::Result<()> {
        if self.names_are_flushed.load(Ordering::Relaxed) {
            return Ok(());
        }
        if let Some(folder) = self.file.parent() {
            self.flush_folder(folder)?;
        }
        self.names_are_flushed.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn flush_folder(&self, folder: &Path) -> io::Result<()> {
        if cfg!(unix) {
            (self.flush)(folder, &File::open(folder)?)
        } else {
            Ok(())
        }
    }

    /// Flushes the folder that was opened, not whatever is at its path now.
    #[cfg(unix)]
    fn flush_copies_folder(&self) -> io::Result<()> {
        (self.flush)(&self.folder, &self.copies_dir)
    }

    #[cfg(not(unix))]
    fn flush_copies_folder(&self) -> io::Result<()> {
        Ok(())
    }
}

/// In plain words, because a person gets to see it when the app does not start.
fn explain(error: io::Error, text: &str, path: &Path) -> io::Error {
    let path = path.display();
    io::Error::new(
        error.kind(),
        format!("{text}. Nothing was changed. Look here: {path}\n\n({error})"),
    )
}

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_symlink())
}

/// The saved file, if it is there. A pipe or a device is refused, and opening one
/// does not wait. A link is followed, so that two names of one file share the lock.
fn open_store(path: &Path) -> io::Result<Option<File>> {
    let mut options = File::options();
    options.read(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK);
    match options.open(path) {
        // A link that leads nowhere is an error: its disk may only be away.
        Err(error) if error.kind() == ErrorKind::NotFound && !is_link(path) => Ok(None),
        Err(error) => Err(error),
        Ok(file) if file.metadata()?.is_file() => Ok(Some(file)),
        Ok(_) => Err(io::Error::new(
            ErrorKind::InvalidInput,
            "not a regular file",
        )),
    }
}

/// Makes a file that was not there before, for the owner only.
fn create_new(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// A new file in the opened folder, not through a name that was put in its place.
#[cfg(unix)]
fn create_in(folder: &File, name: &str) -> io::Result<File> {
    use std::os::fd::{AsRawFd, FromRawFd};
    let name = std::ffi::CString::new(name)
        .map_err(|_| io::Error::new(ErrorKind::InvalidInput, "bad name"))?;
    let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: the folder stays open, the name is one component, and the mode is
    // used with O_CREAT. A good descriptor is owned from here on.
    let fd = unsafe { libc::openat(folder.as_raw_fd(), name.as_ptr(), flags, 0o600) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the call above just made this descriptor, and nothing else has it.
    Ok(unsafe { File::from_raw_fd(fd) })
}

#[cfg(unix)]
fn unlink_in(folder: &File, name: &str) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let name = std::ffi::CString::new(name)
        .map_err(|_| io::Error::new(ErrorKind::InvalidInput, "bad name"))?;
    // SAFETY: the folder stays open, and the name is one component.
    match unsafe { libc::unlinkat(folder.as_raw_fd(), name.as_ptr(), 0) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

/// The lock ends with the app, also after a crash.
fn lock(file: File) -> io::Result<File> {
    let end = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::Error(error)) if has_no_locks(&error) => {
                eprintln!("This drive has no locks. Do not open the app twice: {error}");
                return Ok(file);
            }
            Err(TryLockError::Error(error)) => return Err(error),
            Err(TryLockError::WouldBlock) if Instant::now() >= end => {
                return Err(io::Error::new(
                    ErrorKind::WouldBlock,
                    "Desktop Pet is already open.",
                ))
            }
            Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(50)),
        }
    }
}

fn has_no_locks(error: &io::Error) -> bool {
    #[cfg(unix)]
    if [libc::ENOTSUP, libc::EOPNOTSUPP]
        .map(Some)
        .contains(&error.raw_os_error())
    {
        return true;
    }
    error.kind() == ErrorKind::Unsupported
}

/// Makes the folder if it is not there, and closes it to everybody else before
/// anything is put into it.
#[cfg(unix)]
fn make_private(folder: &Path) -> io::Result<File> {
    if let Some(outer) = folder.parent() {
        fs::create_dir_all(outer)?;
    }
    let mut maker = fs::DirBuilder::new();
    std::os::unix::fs::DirBuilderExt::mode(&mut maker, 0o700);
    match maker.create(folder) {
        Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    close_to_others(folder)
}

#[cfg(not(unix))]
fn make_private(folder: &Path) -> io::Result<()> {
    if let Some(outer) = folder.parent() {
        fs::create_dir_all(outer)?;
    }
    match fs::DirBuilder::new().create(folder) {
        Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    close_to_others(folder)
}

/// Opened once and not through a link, so that all of it is done to one folder.
#[cfg(unix)]
fn close_to_others(folder: &Path) -> io::Result<File> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let open = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(folder)?;
    open.set_permissions(fs::Permissions::from_mode(0o700))?;
    #[cfg(target_os = "macos")]
    access_list::clear(&open)?;
    Ok(open)
}

#[cfg(not(unix))]
fn close_to_others(folder: &Path) -> io::Result<()> {
    if fs::symlink_metadata(folder)?.is_dir() {
        Ok(())
    } else {
        Err(io::Error::other(format!("{folder:?} is not a folder")))
    }
}

#[cfg(target_os = "macos")]
mod access_list {
    use std::{ffi::c_void, fs::File, io, os::fd::AsRawFd};

    /// `ACL_TYPE_EXTENDED` in `sys/acl.h`.
    const EXTENDED: i32 = 0x100;

    extern "C" {
        fn acl_set_fd_np(file: i32, list: *mut c_void, kind: i32) -> i32;
        fn acl_init(count: i32) -> *mut c_void;
        fn acl_free(list: *mut c_void) -> i32;
    }

    /// Takes away what a new folder got from the folder it is in.
    pub fn clear(file: &File) -> io::Result<()> {
        // SAFETY: the file stays open to the end, and the list is freed once.
        let set = unsafe {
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
        };
        match set {
            // A disk without access lists.
            Err(error) if error.raw_os_error() == Some(libc::ENOTSUP) => Ok(()),
            set => set,
        }
    }
}

fn flush(file: &File) -> io::Result<()> {
    or_plain_flush(file.sync_all(), file)
}

/// On a Mac the full flush also empties the memory of the drive itself. Some network
/// drives do not know it and say so with one of these. Then the plain one counts.
#[cfg(target_os = "macos")]
fn or_plain_flush(full: io::Result<()>, file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    match full {
        Err(error) if matches!(error.raw_os_error(), Some(libc::ENOTTY | libc::ENOTSUP)) => {
            // SAFETY: the file stays open through the call.
            match unsafe { libc::fsync(file.as_raw_fd()) } {
                0 => Ok(()),
                _ => Err(io::Error::last_os_error()),
            }
        }
        full => full,
    }
}

#[cfg(not(target_os = "macos"))]
fn or_plain_flush(full: io::Result<()>, _file: &File) -> io::Result<()> {
    full
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A folder of its own for one test, removed at the end.
    pub struct Folder(PathBuf);

    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("desktop-pet-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        /// With these bytes in the file.
        pub fn with(bytes: &[u8]) -> Self {
            let folder = Self::new();
            fs::write(folder.file(), bytes).unwrap();
            folder
        }

        pub fn file(&self) -> PathBuf {
            self.0.join("store.json")
        }

        fn copies(&self) -> PathBuf {
            self.0.join("store.copies")
        }

        fn check(&self) -> io::Result<Copies> {
            Copies::check(self.file()).map(|(copies, _)| copies)
        }

        /// What is in the folder with the copies.
        fn copy_names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(self.copies())
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .filter(|name| name != "lock")
                .collect();
            names.sort();
            names
        }

        /// The one copy that is kept under a name of this kind.
        fn kept(&self, kind: &str) -> PathBuf {
            let names = self.copy_names();
            assert_eq!(names.len(), 1, "{names:?}");
            assert!(names[0].starts_with(kind), "{names:?}");
            self.copies().join(&names[0])
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const NONE: [&str; 0] = [];

    #[test]
    fn what_is_not_an_object_is_kept_and_the_file_stays() {
        for bytes in [&b"{\"coins\":"[..], b" ", b"[1]"] {
            let folder = Folder::with(bytes);
            folder.check().unwrap();
            assert_eq!(fs::read(folder.kept("damaged")).unwrap(), bytes);
            assert_eq!(fs::read(folder.file()).unwrap(), bytes);
        }
    }

    #[test]
    fn good_data_and_no_data_need_no_copy() {
        let folder = Folder::with(b"{\"coins\": 5}");
        let (_copies, entries) = Copies::check(folder.file()).unwrap();
        assert_eq!(entries["coins"], 5);
        assert_eq!(folder.copy_names(), NONE);

        let folder = Folder::new();
        let file = folder.0.join("not there yet/store.json");
        let (_copies, entries) = Copies::check(file.clone()).unwrap();
        assert!(entries.is_empty());
        assert_eq!(fs::read(&file).unwrap(), b"{}");
    }

    /// Another start has made the file and ended before it wrote anything.
    #[test]
    fn an_empty_file_is_a_new_one() {
        let folder = Folder::with(b"");
        let (_copies, entries) = Copies::check(folder.file()).unwrap();
        assert!(entries.is_empty());
        assert_eq!(folder.copy_names(), NONE);
        assert_eq!(fs::read(folder.file()).unwrap(), b"{}");
    }

    /// The first content does not get to the disk. The next start makes up for it.
    #[test]
    fn a_first_write_that_fails_stops_only_this_start() {
        let folder = Folder::new();
        let flush = |_: &Path, _: &File| Err(io::Error::other("no flush"));
        let error = Copies::check_with(folder.file(), Box::new(flush))
            .err()
            .unwrap();
        assert!(error.to_string().contains(CANNOT_BE_STORED), "{error}");
        folder.check().unwrap();
        assert_eq!(folder.copy_names(), NONE);
    }

    /// The folder of the copies is there, but nothing new can be made beside it.
    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_made_stops_the_start() {
        use std::os::unix::fs::PermissionsExt;
        let folder = Folder::new();
        fs::create_dir(folder.copies()).unwrap();
        let rights = |mode| fs::set_permissions(&folder.0, fs::Permissions::from_mode(mode));
        rights(0o555).unwrap();
        let checked = folder.check();
        rights(0o755).unwrap();
        let error = checked.err().unwrap();
        assert_eq!(error.kind(), ErrorKind::PermissionDenied);
        assert!(error.to_string().contains("cannot be stored"), "{error}");
        assert!(!folder.file().exists());
    }

    #[test]
    fn a_new_file_never_replaces_one_that_is_there() {
        let folder = Folder::with(b"{\"coins\": 5}");
        let error = create_new(&folder.file()).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::AlreadyExists);
        assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");
    }

    /// The copy, its name and the name of its folder are on the disk, or the start
    /// stops and leaves nothing behind.
    #[test]
    fn a_copy_counts_only_when_all_of_it_is_flushed() {
        let folder = Folder::with(b"{");
        let outer = folder.0.file_name().unwrap().to_str().unwrap().to_string();
        let check = |failing: usize| {
            let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
            let seen = std::sync::Arc::clone(&log);
            let flush = move |path: &Path, _: &File| {
                let mut seen = seen.lock().unwrap();
                seen.push(path.file_name().unwrap().to_str().unwrap().to_string());
                match seen.len() == failing {
                    true => Err(io::Error::other("no flush")),
                    false => Ok(()),
                }
            };
            let checked = Copies::check_with(folder.file(), Box::new(flush));
            let names = log.lock().unwrap().clone();
            (checked.err().map(|error| error.to_string()), names)
        };
        // Folders are flushed on Unix only.
        let folders = if cfg!(unix) {
            vec![outer.as_str(), "store.copies"]
        } else {
            vec![]
        };
        for failing in 1..=1 + folders.len() {
            let error = check(failing).0.unwrap();
            assert!(
                error.contains("a copy of it could not be stored"),
                "{error}"
            );
            assert_eq!(folder.copy_names(), NONE);
        }
        let (error, names) = check(0);
        assert!(
            error.is_none() && names[0].starts_with("damaged-"),
            "{names:?}"
        );
        assert_eq!(names[1..], folders);
    }

    #[test]
    fn what_cannot_be_read_or_written_stops_the_start() {
        let folder = Folder::new();
        fs::create_dir(folder.file()).unwrap();
        assert!(folder.check().is_err());
        assert!(folder.file().is_dir());

        let folder = Folder::with(b"{");
        let mut rights = fs::metadata(folder.file()).unwrap().permissions();
        rights.set_readonly(true);
        fs::set_permissions(folder.file(), rights).unwrap();
        let error = folder.check().err().unwrap();
        assert_eq!(error.kind(), ErrorKind::PermissionDenied);
        let path = folder.file().display().to_string();
        assert!(error.to_string().contains(&path), "{error}");
        assert_eq!(folder.copy_names(), NONE);
    }

    #[test]
    fn only_one_at_a_time() {
        let folder = Folder::new();
        let first = folder.check().unwrap();
        let error = folder.check().err().unwrap();
        assert_eq!(error.kind(), ErrorKind::WouldBlock);
        // It is about to end: the next one waits a moment.
        let ending = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(first);
        });
        folder.check().unwrap();
        ending.join().unwrap();
    }

    /// Two names of one file are one store, so the second open is refused.
    #[cfg(unix)]
    #[test]
    fn two_links_to_one_file_share_the_lock() {
        let shared = Folder::with(b"{\"coins\": 5}");
        let one = Folder::new();
        let two = Folder::new();
        std::os::unix::fs::symlink(shared.file(), one.file()).unwrap();
        std::os::unix::fs::symlink(shared.file(), two.file()).unwrap();
        let _first = Copies::check(one.file()).unwrap();
        let error = Copies::check(two.file()).err().unwrap();
        assert_eq!(error.kind(), ErrorKind::WouldBlock);
    }

    #[cfg(unix)]
    #[test]
    fn only_a_drive_without_locks_does_without_one() {
        for code in [libc::ENOTSUP, libc::EOPNOTSUPP] {
            assert!(has_no_locks(&io::Error::from_raw_os_error(code)));
        }
        assert!(has_no_locks(&ErrorKind::Unsupported.into()));
        for code in [libc::EIO, libc::EACCES] {
            assert!(!has_no_locks(&io::Error::from_raw_os_error(code)));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leads_nowhere_stops_the_start_and_stays() {
        let folder = Folder::new();
        let away = folder.0.join("disk/store.json");
        std::os::unix::fs::symlink(&away, folder.file()).unwrap();
        assert!(folder.check().is_err());
        assert_eq!(fs::read_link(folder.file()).unwrap(), away);
    }

    /// Opening a pipe waits for the other end. The start must not.
    #[cfg(unix)]
    #[test]
    fn a_pipe_in_place_of_the_data_stops_the_start() {
        use std::os::unix::ffi::OsStrExt;
        let folder = Folder::new();
        let path = std::ffi::CString::new(folder.file().as_os_str().as_bytes()).unwrap();
        // SAFETY: the path is a name in a folder of this test.
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        let (send, recv) = std::sync::mpsc::channel();
        let file = folder.file();
        thread::spawn(move || {
            let _ = send.send(Copies::check(file));
        });
        let checked = recv
            .recv_timeout(Duration::from_secs(2))
            .expect("the start waited on a pipe");
        let error = checked.err().unwrap();
        assert!(error.to_string().contains("cannot be read"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn copies_go_into_a_folder_of_its_own_or_nowhere() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let folder = Folder::with(b"{");
        let other = folder.0.join("other");
        fs::create_dir(&other).unwrap();
        fs::set_permissions(&other, fs::Permissions::from_mode(0o755)).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;

        symlink(&other, folder.copies()).unwrap();
        assert!(folder.check().is_err());
        let inside = fs::read_dir(&other).unwrap().count();
        assert_eq!((mode(&other), inside), (0o755, 0));
        fs::remove_file(folder.copies()).unwrap();

        fs::write(folder.copies(), b"mine").unwrap();
        let before = mode(&folder.copies());
        assert!(folder.check().is_err());
        assert_eq!(fs::read(folder.copies()).unwrap(), b"mine");
        assert_eq!(mode(&folder.copies()), before);
        fs::remove_file(folder.copies()).unwrap();

        fs::rename(&other, folder.copies()).unwrap();
        folder.check().unwrap();
        assert_eq!(mode(&folder.copies()), 0o700);
        assert_eq!(mode(&folder.kept("damaged")), 0o600);
    }

    /// After the check, a new folder at the old path gets nothing.
    #[cfg(unix)]
    #[test]
    fn a_replaced_copies_folder_gets_nothing() {
        let folder = Folder::with(b"{\"coins\": 5}");
        let copies = folder.check().unwrap();
        let moved = folder.0.join("moved");
        fs::rename(folder.copies(), &moved).unwrap();
        fs::create_dir(folder.copies()).unwrap();
        copies.keep("damaged", b"{").unwrap();
        assert_eq!(fs::read_dir(folder.copies()).unwrap().count(), 0);
        assert_eq!(fs::read_dir(&moved).unwrap().count(), 1);
    }

    /// Everything new in this folder can be read by everyone. The copies cannot.
    #[cfg(target_os = "macos")]
    #[test]
    fn copies_stay_private_in_a_shared_folder() {
        let run = |program: &str, words: &[&str], file: &Path| {
            let done = std::process::Command::new(program)
                .args(words)
                .arg(file)
                .output()
                .unwrap();
            assert!(done.status.success(), "{done:?}");
            String::from_utf8(done.stdout).unwrap()
        };
        let folder = Folder::with(b"{");
        let shared = "everyone allow read,list,search,file_inherit,directory_inherit";
        run("/bin/chmod", &["+a", shared], &folder.0);
        fs::create_dir(folder.0.join("other")).unwrap();
        let other = run("/bin/ls", &["-led"], &folder.0.join("other"));
        assert!(other.contains("everyone"), "the folder shares: {other}");
        folder.check().unwrap();
        for path in [folder.copies(), folder.kept("damaged")] {
            let list = run("/bin/ls", &["-led"], &path);
            assert!(!list.contains("everyone"), "{list}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_a_missing_full_flush_is_made_up_for_by_a_plain_one() {
        let folder = Folder::new();
        let good = create_new(&folder.file()).unwrap();
        let (end, _other) = std::io::pipe().unwrap();
        let bad = File::from(std::os::fd::OwnedFd::from(end));
        for code in [libc::ENOTTY, libc::ENOTSUP] {
            let missing = || Err(io::Error::from_raw_os_error(code));
            or_plain_flush(missing(), &good).unwrap();
            or_plain_flush(missing(), &bad).unwrap_err();
        }
        for code in [libc::EIO, libc::ENOSPC] {
            let failed = or_plain_flush(Err(io::Error::from_raw_os_error(code)), &good);
            assert_eq!(failed.unwrap_err().raw_os_error(), Some(code));
        }
    }
}
