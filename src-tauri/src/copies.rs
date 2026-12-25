//! Reads the app's saved data at the start. What is damaged is kept in the private
//! folder `store.copies` beside it, before the app starts fresh.

use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

use serde_json::Value;

const CANNOT_BE_READ: &str =
    "Your saved data cannot be read or must not be changed. It is as it was";
/// Sorted, so that the file always has the same order.
pub type Entries = BTreeMap<String, Value>;

/// Waits until what was written is on the disk itself. The path says of what.
pub type Flush = Box<dyn Fn(&Path, &File) -> io::Result<()> + Send + Sync>;

/// What is saved in `file`. It has to be readable and writable. A file that is not
/// there or empty has nothing yet. What is not a JSON object is kept first. The file
/// itself is never changed, and nothing else is touched as long as it is good.
pub fn read(file: &Path) -> io::Result<Entries> {
    read_with(file, Box::new(|_, file| flush(file)))
}

fn read_with(file: &Path, flush: Flush) -> io::Result<Entries> {
    let closed = |error| explain(error, CANNOT_BE_READ, file);
    let Some(mut store) = open_store(file).map_err(closed)? else {
        return Ok(Entries::new());
    };
    let mut bytes = Vec::new();
    store.read_to_end(&mut bytes).map_err(closed)?;
    if bytes.is_empty() {
        return Ok(Entries::new());
    }
    serde_json::from_slice(&bytes).or_else(|error| {
        let kept = Copies::beside(file, flush)
            .and_then(|copies| copies.keep("damaged", &bytes))
            .map_err(|error| {
                let text = "Your saved data is damaged, and a copy of it could not be stored. It is as it was";
                explain(error, text, file)
            })?;
        eprintln!("The saved data could not be read ({error}). It was kept as {kept:?}");
        Ok(Entries::new())
    })
}

struct Copies {
    folder: PathBuf,
    /// The folder that was opened and closed to others. Copies are made in it.
    #[cfg(unix)]
    copies_dir: File,
    flush: Flush,
}

impl Copies {
    fn beside(file: &Path, flush: Flush) -> io::Result<Self> {
        let folder = file.with_extension("copies");
        #[cfg(unix)]
        let copies_dir = make_private(&folder)?;
        #[cfg(not(unix))]
        make_private(&folder)?;
        Ok(Self {
            folder,
            #[cfg(unix)]
            copies_dir,
            flush,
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

    /// A new name survives a power cut only after its folder is flushed: the one of the
    /// copy, and the one of the folder it is in.
    fn flush_names(&self) -> io::Result<()> {
        if let Some(outer) = self.folder.parent() {
            self.flush_folder(outer)?;
        }
        self.flush_copies_folder()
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
        format!("{text}. Look here: {path}\n\n({error})"),
    )
}

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_symlink())
}

/// The saved file, if it is there. A pipe or a device is refused, and opening one
/// does not wait.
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

/// Makes a file that was not there before.
#[cfg(not(unix))]
fn create_new(path: &Path) -> io::Result<File> {
    File::options().write(true).create_new(true).open(path)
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

        fn check(&self) -> io::Result<Entries> {
            read(&self.file())
        }

        /// What is in the folder with the copies.
        fn copy_names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(self.copies())
                .into_iter()
                .flatten()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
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

    /// Nothing is made or changed, so a start is what it always was.
    #[test]
    fn good_data_and_no_data_need_nothing() {
        let folder = Folder::with(b"{\"coins\": 5}");
        // Not a folder. It is in nobody's way as long as no copy is needed.
        fs::write(folder.copies(), b"mine").unwrap();
        assert_eq!(folder.check().unwrap()["coins"], 5);
        assert_eq!(fs::read(folder.copies()).unwrap(), b"mine");
        assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");

        let folder = Folder::with(b"");
        assert!(folder.check().unwrap().is_empty());
        assert!(!folder.copies().exists());

        let folder = Folder::new();
        assert!(folder.check().unwrap().is_empty());
        assert!(read(&folder.0.join("not there yet/store.json"))
            .unwrap()
            .is_empty());
        assert_eq!(fs::read_dir(&folder.0).unwrap().count(), 0);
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
            let checked = read_with(&folder.file(), Box::new(flush));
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
        std::thread::spawn(move || {
            let _ = send.send(read(&file));
        });
        let checked = recv
            .recv_timeout(std::time::Duration::from_secs(2))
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
        let folder = Folder::new();
        let copies = Copies::beside(&folder.file(), Box::new(|_, _| Ok(()))).unwrap();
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
        let good = File::create(folder.file()).unwrap();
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
