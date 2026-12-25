/// True when a Mac is running from its battery. Asked once a minute.
#[tauri::command]
pub fn is_on_battery() -> bool {
    on_battery()
}

#[cfg(target_os = "macos")]
fn on_battery() -> bool {
    use std::ffi::{c_char, c_void, CStr};

    type CFTypeRef = *const c_void;
    const UTF8: u32 = 0x0800_0100;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
        fn IOPSGetProvidingPowerSourceType(snapshot: CFTypeRef) -> CFTypeRef;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringGetCString(
            string: CFTypeRef,
            buffer: *mut c_char,
            size: isize,
            encoding: u32,
        ) -> u8;
        fn CFRelease(value: CFTypeRef);
    }

    // SAFETY: the snapshot is ours to release (it comes from a Copy function)
    // and is checked for null first. The type is borrowed from the snapshot, so
    // it is read before the release and never released itself. The buffer's real
    // size is passed, and the text is used only when the copy reports success.
    unsafe {
        let snapshot = IOPSCopyPowerSourcesInfo();
        if snapshot.is_null() {
            return false;
        }
        let source = IOPSGetProvidingPowerSourceType(snapshot);
        let mut buffer = [0 as c_char; 64];
        let copied = !source.is_null()
            && CFStringGetCString(source, buffer.as_mut_ptr(), buffer.len() as isize, UTF8) != 0;
        CFRelease(snapshot);
        copied && CStr::from_ptr(buffer.as_ptr()).to_bytes() == b"Battery Power"
    }
}

#[cfg(not(target_os = "macos"))]
fn on_battery() -> bool {
    false
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn agrees_with_the_system_tool() {
        let output = std::process::Command::new("/usr/bin/pmset")
            .args(["-g", "batt"])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        assert_eq!(super::on_battery(), text.contains("'Battery Power'"));
    }
}
