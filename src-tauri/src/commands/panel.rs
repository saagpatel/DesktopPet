use crate::AppHandle;
use tauri::{Manager, RunEvent, Runtime, Window, WindowEvent};

const PANEL: &str = "panel";

pub fn show<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(PANEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn show_panel(app: AppHandle) {
    show(&app);
}

/// A click on the icon in the Dock, which only a Mac has.
pub fn show_from_the_dock<R: Runtime>(_app: &AppHandle<R>, _event: &RunEvent) {
    #[cfg(target_os = "macos")]
    if let RunEvent::Reopen { .. } = _event {
        show(_app);
    }
}

/// The timer runs in the panel, and a closed window cannot be opened again. So
/// closing the panel or the pet only hides it. Quitting does not ask the windows.
pub fn hide_instead_of_close<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        // Hiding a full screen window on a Mac leaves an empty black space. This
        // close only leaves full screen, and the next one hides.
        if cfg!(target_os = "macos") && window.is_fullscreen().unwrap_or(false) {
            let _ = window.set_fullscreen(false);
        } else {
            let _ = window.hide();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tauri::{test::mock_app, WebviewWindowBuilder};

    /// The stand-in for the system ends the app as soon as its only window is closed.
    #[test]
    fn a_window_that_was_closed_is_still_there() {
        for label in [PANEL, "pet"] {
            let app = mock_app();
            let window = WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .unwrap();
            let stayed = Arc::new(AtomicBool::new(false));
            let seen = stayed.clone();
            app.run(move |_, event| match event {
                // A window that is closed before this would be gone without a request.
                RunEvent::Ready => window.close().unwrap(),
                RunEvent::WindowEvent { event, .. } => {
                    hide_instead_of_close(&window.as_ref().window(), &event);
                }
                RunEvent::MainEventsCleared => {
                    seen.store(true, Ordering::Relaxed);
                    window.destroy().unwrap();
                }
                _ => {}
            });
            assert!(stayed.load(Ordering::Relaxed), "{label}");
        }
    }

    /// macOS pauses the page of a hidden window after some minutes, and the timer in it.
    #[test]
    fn the_hidden_panel_is_not_paused() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let windows = config["app"]["windows"].as_array().unwrap();
        let panel = windows.iter().find(|window| window["label"] == PANEL);
        assert_eq!(panel.unwrap()["backgroundThrottling"], "disabled");
    }
}
