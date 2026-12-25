//! Tells a person why the app does not start. It has no window yet to say so.

use std::{io, process};

/// The message comes in as an argument and is never part of the script. The alert
/// goes away by itself, so that the app does not wait for ever for a click.
#[cfg(target_os = "macos")]
const SCRIPT: [&str; 3] = [
    "on run argv",
    "display alert \"Desktop Pet cannot start\" message (item 1 of argv) as critical giving up after 60",
    "end run",
];

pub fn stop(error: &io::Error) -> ! {
    eprintln!("Desktop Pet cannot start: {error}");
    // Without the alert, the line above has to do.
    #[cfg(target_os = "macos")]
    let _ = alert(&error.to_string()).status();
    process::exit(1);
}

#[cfg(target_os = "macos")]
fn alert(message: &str) -> process::Command {
    let mut command = process::Command::new("/usr/bin/osascript");
    for line in SCRIPT {
        command.args(["-e", line]);
    }
    // What follows this is no option, whatever it begins with.
    command.args(["--", message]);
    command
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// Only looks at the command. It is not run, so no alert opens.
    #[test]
    fn the_message_is_an_argument_and_never_part_of_the_script() {
        let message = "-e \"quoted\" & (do shell script \"x\")";
        let command = alert(message);
        let words: Vec<_> = command
            .get_args()
            .map(|word| word.to_str().unwrap())
            .collect();
        let [a, b, c] = SCRIPT;
        assert_eq!(words, ["-e", a, "-e", b, "-e", c, "--", message]);
        assert_eq!(command.get_program(), "/usr/bin/osascript");
    }
}
