//! The real commands on saved data in which one entry cannot be read.

use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{async_runtime::block_on, test::MockRuntime, App, Manager, State};

use super::*;
use crate::{
    copies::{self, tests::Folder},
    models::{AppSnapshot, TimerRuntimeState},
    storage::{self, StoreExt, ENTRIES},
    store::Store,
    AppHandle, StoreLock,
};

/// Fits none of the entries.
const DAMAGED: Value = Value::Bool(true);

/// The app as it is after a start. `folder` has to outlive it.
fn start(folder: &Folder) -> App<MockRuntime> {
    let app = tauri::test::mock_app();
    app.manage(StoreLock(Mutex::new(())));
    storage::open(app.handle(), folder.file()).unwrap();
    app
}

fn store(app: &App<MockRuntime>) -> Store {
    app.handle().store("store.json").unwrap()
}

/// What the commands take.
fn arguments(app: &App<MockRuntime>) -> (AppHandle, State<'_, StoreLock>) {
    (app.handle().clone(), app.state())
}

fn timer_at_work() -> TimerRuntimeState {
    TimerRuntimeState {
        phase: "work".to_string(),
        ..TimerRuntimeState::default()
    }
}

/// Each command fails exactly when it needs the damaged entry. Then it has changed
/// nothing at all, and in no case is the damaged entry another one afterwards.
#[test]
fn no_command_saves_over_an_entry_that_cannot_be_read() {
    for (bad, _) in ENTRIES {
        let folder = Folder::with(b"{}");
        let app = start(&folder);
        let store = store(&app);
        let of = || arguments(&app);
        let ((a, b), (c, d)) = (of(), of());
        let session = pomodoro::start_pomodoro(a, b, 1_500, 300).unwrap().id;
        let task = tasks::add_task(c, d, "one".into()).unwrap().id;
        let loadout = json!({ "name": "one", "uiTheme": "dusk", "petSkin": "neon",
            "petScene": "space", "accessories": [] });
        store.set("customization_loadouts", json!([loadout]));
        store.set("coins", json!({ "total": 100, "spent": 0 }));
        store.set(bad, DAMAGED);
        let before = store.entries();

        let check = |command: &str, worked: bool, needs: &[&str]| {
            let after = store.entries();
            assert_eq!(after[*bad], DAMAGED, "{command} saved over {bad}");
            assert_eq!(!worked, needs.contains(bad), "{command} with a bad {bad}");
            assert!(
                worked || after == before,
                "{command} failed half way: {bad}"
            );
            store.replace(before.clone());
        };
        macro_rules! check {
            ($command:path, ($($more:expr),*), $needs:expr) => {{
                let (app, lock) = of();
                check(stringify!($command), $command(app, lock $(, $more)*).is_ok(), $needs);
            }};
            (wait $command:path, ($($more:expr),*), $needs:expr) => {{
                let (app, lock) = of();
                let done = block_on($command(app, lock $(, $more)*));
                check(stringify!($command), done.is_ok(), $needs);
            }};
        }

        // The timer and the settings the app goes by are there in any case.
        check!(pomodoro::start_pomodoro, (1_500, 300), &[]);
        check(
            "get_timer",
            timer_runtime::get_timer_runtime(of().0).is_ok(),
            &[],
        );
        check("get_settings", settings::get_settings(of().0).is_ok(), &[]);
        check!(
            timer_runtime::save_timer_runtime,
            (timer_at_work()),
            &["timer_runtime"]
        );

        let reward = ["goals", "break_events", "user_progress", "daily_summaries"];
        let session_needs = ["sessions", "coins", "pet", "pet_active_quest", "pet_events"];
        check!(wait pomodoro::complete_pomodoro, (session), &[&session_needs[..], &reward].concat());
        check!(
            tasks::toggle_task,
            (task.clone()),
            &[&["tasks"][..], &reward].concat()
        );
        check!(tasks::add_task, ("two".into()), &["tasks"]);
        check!(tasks::delete_task, (task), &["tasks"]);
        check!(goals::get_daily_goals, (), &reward[..2]);
        check!(goals::record_break_completion, (), &reward[..2]);
        check!(goals::update_goal_progress, ("tasks".into(), 2), &reward);
        check!(progress::get_user_progress, (), &["user_progress"]);

        check!(pet::get_pet_state, (), &["pet"]);
        check!(pet::settle_pet, (String::new()), &["pet"]);
        check!(pet::pet_interact, ("feed".into()), &["pet"]);
        check!(
            pet::set_pet_customization,
            (Some("neon".into()), None),
            &["pet"]
        );
        check!(pet::set_pet_species, ("cat".into(), None), &["pet"]);
        check!(pet::resolve_pet_event, ("one".into()), &["pet_events"]);
        check!(
            pet::roll_pet_event,
            (),
            &[
                "pet",
                "pet_active_quest",
                "pet_events",
                "pet_recent_focus_progress",
                "pet_recent_care_progress",
                "pet_last_quest_kind",
                "pet_last_quest_roll_at"
            ]
        );

        check!(coins::spend_coins, (1), &["coins"]);
        check!(shop::purchase_item, ("apple".into()), &["coins", "pet"]);
        let looks = serde_json::from_value(json!({ "petSkin": "neon" })).unwrap();
        check!(settings::update_settings, (looks), &["settings", "pet"]);
        let loadout = serde_json::from_value(loadout).unwrap();
        check!(
            customization::save_customization_loadout,
            (loadout),
            &["customization_loadouts"]
        );
        check!(
            customization::apply_customization_loadout,
            ("one".into()),
            &["customization_loadouts", "settings", "pet"]
        );

        check!(wait achievements::get_achievements, (), &["achievement_state"]);
        check!(wait achievements::check_time_achievement, (5), &["achievement_state"]);
        check!(wait achievements::check_achievement_progress, (),
            &["achievement_state", "user_progress", "pet", "coins", "daily_summaries"]);
    }
}

#[test]
fn a_damaged_entry_is_still_in_the_file_after_a_start_and_an_exit() {
    let folder = Folder::with(b"{\"pet\": 5, \"timer_runtime\": \"lost\"}");
    let app = start(&folder);
    let (handle, lock) = arguments(&app);
    pomodoro::start_pomodoro(handle, lock, 1_500, 300).unwrap();
    storage::save_at_exit(app.handle(), &tauri::RunEvent::Exit);
    let saved = copies::read(&folder.file()).unwrap();
    assert_eq!(
        (&saved["pet"], &saved["timer_runtime"]),
        (&json!(5), &json!("lost"))
    );
    assert_eq!(saved["sessions"].as_array().unwrap().len(), 1);
}

#[test]
fn a_timer_is_saved_without_a_pet_that_can_be_read() {
    let folder = Folder::with(b"{\"pet\": 5}");
    let app = start(&folder);
    let (handle, lock) = arguments(&app);
    timer_runtime::save_timer_runtime(handle, lock, timer_at_work()).unwrap();
    assert_eq!(store(&app).get("timer_runtime").unwrap()["phase"], "work");
}

#[test]
fn a_reset_of_the_timer_replaces_one_that_cannot_be_read() {
    let folder = Folder::with(b"{\"timer_runtime\": true, \"settings\": true}");
    let app = start(&folder);
    let (handle, lock) = arguments(&app);
    timer_runtime::clear_timer_runtime(handle.clone(), lock.clone()).unwrap();
    assert_eq!(store(&app).get("timer_runtime").unwrap()["phase"], "idle");
    timer_runtime::save_timer_runtime(handle, lock, timer_at_work()).unwrap();
    assert_eq!(store(&app).get("timer_runtime").unwrap()["phase"], "work");
}

#[test]
fn a_quest_is_not_finished_when_its_reward_cannot_be_saved() {
    let quest = json!({ "id": "q", "kind": "care_actions", "title": "t", "description": "d",
        "targetSessions": 1, "completedSessions": 0, "rewardCoins": 9, "createdAt": "" });
    for bad in ["coins", "pet_events"] {
        let folder = Folder::with(b"{}");
        let app = start(&folder);
        let store = store(&app);
        store.set("pet_active_quest", quest.clone());
        store.set(bad, DAMAGED);
        let (handle, lock) = arguments(&app);
        pet::pet_interact(handle, lock, "feed".into()).unwrap();
        assert_eq!(
            store.get("pet_active_quest").as_ref(),
            Some(&quest),
            "{bad}"
        );
        assert_eq!(store.get(bad), Some(DAMAGED));
    }
}

#[test]
fn a_reset_and_an_import_are_the_way_out() {
    for import in [true, false] {
        let folder = Folder::with(b"{}");
        let app = start(&folder);
        for (key, _) in ENTRIES {
            store(&app).set(key, DAMAGED);
        }
        let (handle, lock) = arguments(&app);
        if import {
            maintenance::import_app_snapshot(handle, lock, AppSnapshot::default()).unwrap();
        } else {
            maintenance::reset_app_state(handle, lock).unwrap();
        }
        let saved = copies::read(&folder.file()).unwrap();
        for (key, fits) in ENTRIES {
            assert!(fits(&saved[*key]), "{key}");
        }
    }
}

#[test]
fn the_panel_is_told_what_was_kept_and_which_entries_are_damaged() {
    let folder = Folder::with(b"{\"coins\":");
    let told =
        |app: &App<MockRuntime>| maintenance::get_damaged_data(app.handle().clone()).unwrap();
    let first = told(&start(&folder));
    assert_eq!(first.file, folder.file().display().to_string());
    assert_eq!(first.kept.len(), 1);
    assert_eq!(std::fs::read(&first.kept[0]).unwrap(), b"{\"coins\":");
    assert!(first.entries.is_empty());

    // A later start still knows the file, and finds the entries.
    std::fs::write(folder.file(), b"{\"pet\": 5, \"coins\": []}").unwrap();
    let app = start(&folder);
    assert_eq!(told(&app).kept, first.kept);
    assert_eq!(told(&app).entries, ["pet", "coins"]);
    let (handle, lock) = arguments(&app);
    maintenance::reset_app_state(handle, lock).unwrap();
    assert!(told(&app).entries.is_empty());
}
