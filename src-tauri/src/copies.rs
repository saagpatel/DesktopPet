//! Reads the app's saved data at the start. What is damaged gets another name, before
//! the app starts fresh.

use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, ErrorKind, Read},
    path::{Path, PathBuf},
};

use serde_json::Value;

use crate::store::create_private;

const CANNOT_BE_READ: &str =
    "Your saved data cannot be read or must not be changed. It is as it was";

/// How the names of damaged data begin.
const KEPT: &str = "store.damaged-";

/// Sorted, so that the file always has the same order.
pub type Entries = BTreeMap<String, Value>;

/// What is saved in `file`. It has to be readable and writable. A file that is not
/// there or empty has nothing yet. What is not a JSON object is kept under another
/// name. As long as the file is good, nothing is touched.
pub fn read(file: &Path) -> io::Result<Entries> {
    read_or_start_fresh(file, make_empty)
}

fn read_or_start_fresh(
    file: &Path,
    make_fresh: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<Entries> {
    let closed = |error| explain(error, CANNOT_BE_READ, file);
    let Some(mut store) = open_store(file).map_err(closed)? else {
        return Ok(Entries::new());
    };
    let mut bytes = Vec::new();
    store.read_to_end(&mut bytes).map_err(closed)?;
    // Windows does not rename a file that is open.
    drop(store);
    if bytes.is_empty() {
        return Ok(Entries::new());
    }
    serde_json::from_slice(&bytes).or_else(|error| {
        let kept = move_away(file).map_err(|error| {
            let text = "Your saved data is damaged, and it could not be moved out of the way. It is as it was";
            explain(error, text, file)
        })?;
        make_fresh(file).map_err(|error| {
            // Back under its own name, so that the next start does not take it for a first
            // one. Not when something else is there by now.
            if error.kind() != ErrorKind::AlreadyExists && fs::rename(&kept, file).is_ok() {
                let text = "Your saved data is damaged, and the app cannot start fresh. It is as it was";
                return explain(error, text, file);
            }
            let text = "Your saved data is damaged. It was kept, but the app cannot start fresh";
            explain(error, text, &kept)
        })?;
        eprintln!("The saved data could not be read ({error}). It was kept as {kept:?}");
        Ok(Entries::new())
    })
}

/// Gives the file a new name in its folder, in one step: it is whole under one of the
/// two names, with the rights it had, and needs no space. If the file is a link, only
/// the link is renamed.
fn move_away(file: &Path) -> io::Result<PathBuf> {
    let time = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let id = uuid::Uuid::new_v4().simple();
    let kept = file.with_file_name(format!("{KEPT}{time}-{id}.json"));
    fs::rename(file, &kept)?;
    Ok(kept)
}

/// What was moved away at this start and at earlier ones, oldest first.
pub fn moved_away(file: &Path) -> io::Result<Vec<PathBuf>> {
    let mut kept = Vec::new();
    for entry in fs::read_dir(file.parent().unwrap_or(Path::new("")))? {
        let name = entry?.file_name();
        if name.to_string_lossy().starts_with(KEPT) {
            kept.push(file.with_file_name(name));
        }
    }
    kept.sort();
    Ok(kept)
}

/// An empty file for the fresh start, which only the owner can open. What is there by
/// now is never touched.
fn make_empty(file: &Path) -> io::Result<()> {
    create_private(file).map(drop)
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
pub fn open_store(path: &Path) -> io::Result<Option<File>> {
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

        /// No new file can be made here from now on.
        pub fn block_saving(&self) {
            fs::create_dir(self.0.join(crate::store::UNFINISHED)).unwrap();
        }

        fn check(&self) -> io::Result<Entries> {
            read(&self.file())
        }

        /// What was moved out of the way.
        fn moved(&self) -> Vec<PathBuf> {
            fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path != &self.file())
                .collect()
        }

        /// The one file that was.
        fn kept(&self) -> PathBuf {
            let moved = self.moved();
            assert_eq!(moved.len(), 1, "{moved:?}");
            moved[0].clone()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn what_is_not_an_object_is_kept_under_another_name() {
        for bytes in [&b"{\"coins\":"[..], b" ", b"[1]"] {
            let folder = Folder::with(bytes);
            folder.check().unwrap();
            assert_eq!(fs::read(folder.kept()).unwrap(), bytes);
            assert_eq!(fs::read(folder.file()).unwrap(), b"");
            // The next start finds no data, and leaves what was kept alone.
            assert!(folder.check().unwrap().is_empty());
            assert_eq!(fs::read(folder.kept()).unwrap(), bytes);
        }
    }

    #[test]
    fn data_that_is_damaged_twice_is_kept_twice() {
        let folder = Folder::new();
        for bytes in [b"{", b"["] {
            fs::write(folder.file(), bytes).unwrap();
            folder.check().unwrap();
        }
        let kept = folder
            .moved()
            .into_iter()
            .map(|path| fs::read(path).unwrap());
        assert_eq!(kept.collect::<std::collections::BTreeSet<_>>().len(), 2);
    }

    #[test]
    fn a_fresh_file_that_cannot_be_made_stops_the_start() {
        // Another program puts a file there at the last moment. It is not touched.
        let folder = Folder::with(b"{");
        let checked = read_or_start_fresh(&folder.file(), |file| {
            fs::write(file, b"other").unwrap();
            make_empty(file)
        });
        let error = checked.err().unwrap().to_string();
        assert!(error.contains("It was kept"), "{error}");
        assert_eq!(fs::read(folder.file()).unwrap(), b"other");
        assert_eq!(fs::read(folder.kept()).unwrap(), b"{");

        // The disk is full. The damaged file is back, and the next start sees it again.
        let folder = Folder::with(b"{");
        let checked = read_or_start_fresh(&folder.file(), |_| Err(ErrorKind::StorageFull.into()));
        let error = checked.err().unwrap().to_string();
        assert!(error.contains("It is as it was"), "{error}");
        assert_eq!(fs::read(folder.file()).unwrap(), b"{");
        assert!(folder.moved().is_empty());
    }

    /// Nothing is made or changed, so a start is what it always was.
    #[test]
    fn good_data_and_no_data_need_nothing() {
        let folder = Folder::with(b"{\"coins\": 5}");
        assert_eq!(folder.check().unwrap()["coins"], 5);
        assert_eq!(fs::read(folder.file()).unwrap(), b"{\"coins\": 5}");
        assert!(folder.moved().is_empty());

        let folder = Folder::with(b"");
        assert!(folder.check().unwrap().is_empty());
        assert!(folder.moved().is_empty());

        let folder = Folder::new();
        assert!(folder.check().unwrap().is_empty());
        assert!(read(&folder.0.join("not there yet/store.json"))
            .unwrap()
            .is_empty());
        assert_eq!(fs::read_dir(&folder.0).unwrap().count(), 0);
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
        if File::options().write(true).open(folder.file()).is_ok() {
            return; // Root may do everything.
        }
        let error = folder.check().err().unwrap();
        assert_eq!(error.kind(), ErrorKind::PermissionDenied);
        let path = folder.file().display().to_string();
        assert!(error.to_string().contains(&path), "{error}");
        assert!(folder.moved().is_empty());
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

    /// It keeps its rights, and a link only gets another name.
    #[cfg(unix)]
    #[test]
    fn what_is_damaged_is_moved_and_not_copied() {
        use std::os::unix::fs::MetadataExt;
        let folder = Folder::with(b"{");
        let before = fs::metadata(folder.file()).unwrap();
        folder.check().unwrap();
        let after = fs::metadata(folder.kept()).unwrap();
        assert_eq!((before.ino(), before.mode()), (after.ino(), after.mode()));

        let (folder, elsewhere) = (Folder::new(), Folder::with(b"{"));
        std::os::unix::fs::symlink(elsewhere.file(), folder.file()).unwrap();
        folder.check().unwrap();
        assert_eq!(fs::read_link(folder.kept()).unwrap(), elsewhere.file());
        assert_eq!(fs::read(elsewhere.file()).unwrap(), b"{");
        assert!(!is_link(&folder.file()));
        // The fresh file is for the owner only, and one that is there is left alone.
        assert_eq!(fs::metadata(folder.file()).unwrap().mode() & 0o777, 0o600);
        assert!(make_empty(&folder.kept()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn what_cannot_be_moved_stops_the_start_and_stays() {
        use std::os::unix::fs::PermissionsExt;
        let folder = Folder::with(b"{");
        fs::write(folder.0.join("other"), b"").unwrap();
        let rights =
            |mode| fs::set_permissions(&folder.0, fs::Permissions::from_mode(mode)).unwrap();
        rights(0o500);
        // Root may do everything, and then there is nothing to see here.
        let may_rename = fs::rename(folder.0.join("other"), folder.0.join("moved")).is_ok();
        let checked = folder.check();
        rights(0o700);
        if !may_rename {
            let error = checked.err().unwrap().to_string();
            assert!(error.contains("could not be moved"), "{error}");
            assert_eq!(fs::read(folder.file()).unwrap(), b"{");
            assert_eq!(folder.moved(), [folder.0.join("other")]);
        }
    }
}
