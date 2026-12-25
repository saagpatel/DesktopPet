use crate::storage::{require_readable, StoreExt};
use crate::AppHandle;
use serde_json::json;
use tauri::{Emitter, Manager, RunEvent, Runtime};

use crate::{
    events::EVENT_TIMER_RUNTIME_CHANGED,
    models::{Settings, TimerRuntimeState},
    store::Store,
};

const MIN_TOTAL_SECONDS: u32 = 60;
const MAX_TOTAL_SECONDS: u32 = 3 * 60 * 60;

fn load_settings(app: &AppHandle) -> Result<Settings, String> {
    crate::commands::settings::get_settings(app.clone())
}

fn work_seconds_for_preset(preset: &str) -> u32 {
    match preset {
        "short" => 15 * 60,
        "long" => 50 * 60,
        _ => 25 * 60,
    }
}

fn default_runtime_for_preset(preset: &str) -> TimerRuntimeState {
    let work_seconds = work_seconds_for_preset(preset);
    TimerRuntimeState {
        preset: preset.to_string(),
        seconds_left: work_seconds,
        total_seconds: work_seconds,
        last_updated_at: chrono::Utc::now().to_rfc3339(),
        ..Default::default()
    }
}

fn normalize_phase(phase: &str) -> String {
    match phase {
        "idle" | "work" | "break" | "celebrating" => phase.to_string(),
        _ => "idle".to_string(),
    }
}

fn normalize_preset(preset: &str, fallback: &str) -> String {
    match preset {
        "short" | "standard" | "long" => preset.to_string(),
        _ => fallback.to_string(),
    }
}

fn sanitize_runtime(mut runtime: TimerRuntimeState, default_preset: &str) -> TimerRuntimeState {
    runtime.phase = normalize_phase(&runtime.phase);
    runtime.preset = normalize_preset(&runtime.preset, default_preset);
    runtime.total_seconds = runtime
        .total_seconds
        .clamp(MIN_TOTAL_SECONDS, MAX_TOTAL_SECONDS);
    runtime.seconds_left = runtime.seconds_left.min(runtime.total_seconds);
    if matches!(runtime.phase.as_str(), "idle" | "celebrating") {
        runtime.session_id = None;
    }
    runtime
}

fn apply_elapsed(mut runtime: TimerRuntimeState) -> TimerRuntimeState {
    if runtime.paused || !matches!(runtime.phase.as_str(), "work" | "break") {
        return runtime;
    }

    let elapsed_secs = chrono::DateTime::parse_from_rfc3339(&runtime.last_updated_at)
        .ok()
        .and_then(|last| {
            let now = chrono::Utc::now();
            let diff = now.signed_duration_since(last.with_timezone(&chrono::Utc));
            u32::try_from(diff.num_seconds()).ok()
        })
        .unwrap_or(0);

    if elapsed_secs > 0 {
        runtime.seconds_left = runtime.seconds_left.saturating_sub(elapsed_secs);
        runtime.last_updated_at = chrono::Utc::now().to_rfc3339();
    }

    runtime
}

#[tauri::command]
pub fn get_timer_runtime(app: AppHandle) -> Result<TimerRuntimeState, String> {
    let settings = load_settings(&app)?;
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    let runtime =
        saved_runtime(&store).unwrap_or_else(|| default_runtime_for_preset(&settings.timer_preset));
    let runtime = sanitize_runtime(runtime, &settings.timer_preset);

    Ok(apply_elapsed(runtime))
}

fn saved_runtime(store: &Store) -> Option<TimerRuntimeState> {
    serde_json::from_value(store.get("timer_runtime")?).ok()
}

/// The panel saves a running timer about once a minute. When the app ends, the time
/// since then is taken off here, for the store to save with everything else.
pub fn save_at_exit<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if !matches!(event, RunEvent::Exit) {
        return;
    }
    // Who holds the lock may be saving the timer right now, and that is newer.
    let lock = app.state::<crate::StoreLock>();
    let (Ok(_guard), Ok(store)) = (lock.0.try_lock(), app.store("store.json")) else {
        return;
    };
    let Some(saved) = saved_runtime(&store) else {
        return;
    };
    let seconds_left = saved.seconds_left;
    let now = apply_elapsed(saved);
    if now.seconds_left != seconds_left {
        store.set("timer_runtime", json!(now));
    }
}

#[tauri::command]
pub fn save_timer_runtime(
    app: AppHandle,
    store_lock: tauri::State<'_, crate::StoreLock>,
    runtime: TimerRuntimeState,
) -> Result<TimerRuntimeState, String> {
    let _guard = store_lock.0.lock().map_err(|e| e.to_string())?;
    let before = get_timer_runtime(app.clone())?.phase;
    let settings = load_settings(&app)?;
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    let runtime = sanitize_runtime(
        TimerRuntimeState {
            last_updated_at: chrono::Utc::now().to_rfc3339(),
            ..runtime
        },
        &settings.timer_preset,
    );
    let runtime = TimerRuntimeState {
        last_updated_at: chrono::Utc::now().to_rfc3339(),
        ..runtime
    };
    require_readable(&store, &["timer_runtime"])?;
    store.set("timer_runtime", json!(runtime));
    let _ = app.emit(EVENT_TIMER_RUNTIME_CHANGED, &runtime);
    if runtime.phase != before {
        crate::commands::pet::follow_timer(&app, &runtime.phase)?;
    }
    Ok(runtime)
}

/// The person resets the timer. That also replaces a saved one that cannot be read.
#[tauri::command]
pub fn clear_timer_runtime(
    app: AppHandle,
    store_lock: tauri::State<'_, crate::StoreLock>,
) -> Result<TimerRuntimeState, String> {
    let _guard = store_lock.0.lock().map_err(|e| e.to_string())?;
    let before = get_timer_runtime(app.clone())?.phase;
    let settings = load_settings(&app)?;
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    let runtime = default_runtime_for_preset(&settings.timer_preset);

    store.set("timer_runtime", json!(runtime));
    let _ = app.emit(EVENT_TIMER_RUNTIME_CHANGED, &runtime);
    if runtime.phase != before {
        crate::commands::pet::follow_timer(&app, &runtime.phase)?;
    }
    Ok(runtime)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{copies, copies::tests::Folder, storage, StoreLock};
    use std::sync::Mutex;

    fn start(folder: &Folder) -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(StoreLock(Mutex::new(())));
        storage::open(app.handle(), folder.file()).unwrap();
        app
    }

    fn timer(app: &tauri::App<tauri::test::MockRuntime>) -> TimerRuntimeState {
        saved_runtime(&app.handle().store("store.json").unwrap()).unwrap()
    }

    /// Starts the app with a timer that was saved so long ago.
    fn with_timer(folder: &Folder, phase: &str, paused: bool, seconds_ago: i64) {
        let store = start(folder).handle().store("store.json").unwrap();
        let saved_at = chrono::Utc::now() - chrono::Duration::seconds(seconds_ago);
        let runtime = TimerRuntimeState {
            phase: phase.to_string(),
            seconds_left: 1_440,
            paused,
            session_id: Some("s1".to_string()),
            last_updated_at: saved_at.to_rfc3339(),
            ..TimerRuntimeState::default()
        };
        store.set("timer_runtime", json!(runtime));
        store.save().unwrap();
    }

    #[test]
    fn a_restart_after_a_crash_goes_on_where_the_timer_would_be() {
        let folder = Folder::with(b"{}");
        with_timer(&folder, "work", false, 59);
        let next = apply_elapsed(timer(&start(&folder)));
        // One second of room for a slow test, here and below.
        assert!((1_380..=1_381).contains(&next.seconds_left), "{next:?}");
        assert_eq!((next.phase.as_str(), next.paused), ("work", false));
        assert_eq!(next.session_id.as_deref(), Some("s1"));
    }

    #[test]
    fn the_end_of_the_app_saves_a_running_timer_as_it_is_then() {
        let exit = |folder: &Folder| {
            let app = start(folder);
            save_at_exit(app.handle(), &RunEvent::Ready);
            assert_eq!(timer(&app).seconds_left, 1_440);
            save_at_exit(app.handle(), &RunEvent::Exit);
            storage::save_at_exit(app.handle(), &RunEvent::Exit);
        };
        let folder = Folder::with(b"{}");
        with_timer(&folder, "work", false, 59);
        exit(&folder);
        let saved = timer(&start(&folder));
        assert!((1_380..=1_381).contains(&saved.seconds_left), "{saved:?}");
        // The time that is off now is not taken off again.
        let next = apply_elapsed(saved);
        assert!((1_379..=1_381).contains(&next.seconds_left), "{next:?}");
        assert_eq!(next.session_id.as_deref(), Some("s1"));

        for (phase, paused) in [("work", true), ("idle", false)] {
            with_timer(&folder, phase, paused, 59);
            let before = copies::read(&folder.file()).unwrap();
            exit(&folder);
            assert_eq!(copies::read(&folder.file()).unwrap(), before, "{phase}");
        }
    }

    #[test]
    fn the_end_of_the_app_leaves_a_timer_that_is_being_saved_alone() {
        let folder = Folder::with(b"{}");
        with_timer(&folder, "work", false, 59);
        let app = start(&folder);
        let lock = app.state::<StoreLock>();
        let _guard = lock.0.lock().unwrap();
        save_at_exit(app.handle(), &RunEvent::Exit);
        assert_eq!(timer(&app).seconds_left, 1_440);
    }

    /// The window saves a running timer about once a minute and relies on this.
    #[test]
    fn the_time_since_the_last_save_is_taken_off_only_while_the_timer_runs() {
        let saved = |phase: &str, paused, seconds_ago| TimerRuntimeState {
            phase: phase.to_string(),
            seconds_left: 1_440,
            paused,
            last_updated_at: (chrono::Utc::now() - chrono::Duration::seconds(seconds_ago))
                .to_rfc3339(),
            ..TimerRuntimeState::default()
        };
        // One second of room for a slow test.
        let left = apply_elapsed(saved("work", false, 59)).seconds_left;
        assert!((1_380..=1_381).contains(&left), "{left}");
        assert_eq!(apply_elapsed(saved("break", false, 9_000)).seconds_left, 0);
        assert_eq!(apply_elapsed(saved("work", true, 59)).seconds_left, 1_440);
        assert_eq!(apply_elapsed(saved("idle", false, 59)).seconds_left, 1_440);
        // The clock was set back.
        assert_eq!(apply_elapsed(saved("work", false, -59)).seconds_left, 1_440);
    }

    #[test]
    fn normalize_phase_falls_back_to_idle() {
        assert_eq!(normalize_phase("work"), "work");
        assert_eq!(normalize_phase("unknown"), "idle");
    }

    #[test]
    fn sanitize_runtime_clamps_seconds() {
        let runtime = TimerRuntimeState {
            phase: "work".to_string(),
            seconds_left: u32::MAX,
            total_seconds: u32::MAX,
            paused: false,
            session_id: Some("s1".to_string()),
            sessions_completed: 0,
            preset: "standard".to_string(),
            last_updated_at: chrono::Utc::now().to_rfc3339(),
        };
        let sanitized = sanitize_runtime(runtime, "standard");
        assert_eq!(sanitized.total_seconds, MAX_TOTAL_SECONDS);
        assert_eq!(sanitized.seconds_left, MAX_TOTAL_SECONDS);
    }

    #[test]
    fn sanitize_runtime_clears_session_when_idle() {
        let runtime = TimerRuntimeState {
            phase: "invalid".to_string(),
            seconds_left: 10,
            total_seconds: 10,
            paused: false,
            session_id: Some("s1".to_string()),
            sessions_completed: 0,
            preset: "invalid".to_string(),
            last_updated_at: chrono::Utc::now().to_rfc3339(),
        };
        let sanitized = sanitize_runtime(runtime, "short");
        assert_eq!(sanitized.phase, "idle");
        assert_eq!(sanitized.preset, "short");
        assert!(sanitized.session_id.is_none());
    }
}
