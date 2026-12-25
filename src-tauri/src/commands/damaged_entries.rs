//! The real commands on saved data in which one entry cannot be read.

use std::{collections::BTreeSet, sync::Mutex};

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

/// These do not touch the saved data.
const WITHOUT_STORE: &[&str] = &[
    "panel::show_panel",
    "power::is_on_battery",
    "shop::get_shop_items",
    "tray::set_tray_badge",
];

/// These replace damaged entries on purpose, and have tests of their own below.
const REPAIRS: &[&str] = &[
    "maintenance::import_app_snapshot",
    "maintenance::reset_app_state",
    "timer_runtime::clear_timer_runtime",
];

/// All commands the windows can call, as `lib.rs` lists them.
fn registered() -> BTreeSet<&'static str> {
    let (_, list) = include_str!("../lib.rs")
        .split_once("generate_handler![")
        .unwrap();
    let (list, _) = list.split_once(']').unwrap();
    let names = list
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty());
    names
        .map(|name| name.strip_prefix("commands::").unwrap())
        .collect()
}

/// Each command fails exactly when it needs the damaged entry. Then it has changed
/// nothing at all, and in no case is the damaged entry another one afterwards.
#[test]
fn no_command_saves_over_an_entry_that_cannot_be_read() {
    let mut checked: BTreeSet<_> = WITHOUT_STORE.iter().chain(REPAIRS).copied().collect();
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

        let mut check = |command: &'static str, worked: bool, needs: &[&str]| {
            let after = store.entries();
            assert_eq!(after[*bad], DAMAGED, "{command} saved over {bad}");
            assert_eq!(!worked, needs.contains(bad), "{command} with a bad {bad}");
            let whole = worked || after == before;
            assert!(whole, "{command} failed half way: {bad}");
            store.replace(before.clone());
            checked.insert(command);
        };
        macro_rules! check {
            ($command:path, [$($needs:expr),*] $(, $more:expr)*) => {{
                let (app, lock) = of();
                let done = $command(app, lock $(, $more)*);
                check(stringify!($command), done.is_ok(), &[$($needs),*]);
            }};
            (wait $command:path, [$($needs:expr),*] $(, $more:expr)*) => {{
                let (app, lock) = of();
                let done = block_on($command(app, lock $(, $more)*));
                check(stringify!($command), done.is_ok(), &[$($needs),*]);
            }};
            (read $command:path, $needs:expr $(, $more:expr)*) => {{
                let done = $command(of().0 $(, $more)*);
                check(stringify!($command), done.is_ok(), $needs);
            }};
        }

        // The timer and the settings the app goes by are there in any case.
        check!(pomodoro::start_pomodoro, [], 1_500, 300);
        check!(read timer_runtime::get_timer_runtime, &[]);
        check!(read settings::get_settings, &[]);
        check!(read maintenance::get_damaged_data, &[]);
        check!(
            timer_runtime::save_timer_runtime,
            ["timer_runtime"],
            timer_at_work()
        );

        let [goals, breaks, level, days] =
            ["goals", "break_events", "user_progress", "daily_summaries"];
        let [quest, events] = ["pet_active_quest", "pet_events"];
        check!(wait pomodoro::complete_pomodoro,
            ["sessions", "coins", "pet", quest, events, goals, breaks, level, days], session);
        let one = task.clone();
        check!(
            tasks::toggle_task,
            ["tasks", goals, breaks, level, days],
            one
        );
        check!(tasks::add_task, ["tasks"], "two".into());
        check!(tasks::delete_task, ["tasks"], task);
        check!(read tasks::get_tasks, &["tasks"]);
        check!(goals::get_daily_goals, [goals, breaks]);
        check!(goals::record_break_completion, [goals, breaks]);
        check!(
            goals::update_goal_progress,
            [goals, breaks, level, days],
            "tasks".into(),
            2
        );
        check!(progress::get_user_progress, [level]);
        check!(read progress::get_daily_summaries, &[days], None);

        check!(pet::get_pet_state, ["pet"]);
        check!(pet::settle_pet, ["pet"], String::new());
        check!(pet::pet_interact, ["pet"], "feed".into());
        check!(
            pet::set_pet_customization,
            ["pet"],
            Some("neon".into()),
            None
        );
        check!(pet::set_pet_species, ["pet"], "cat".into(), None);
        check!(read pet::get_pet_events, &[events]);
        check!(read pet::get_pet_active_quest, &[quest]);
        check!(pet::resolve_pet_event, [events], "one".into());
        check!(pet::roll_pet_event, ["pet", quest, events]);

        check!(read coins::get_coin_balance, &["coins"]);
        check!(coins::spend_coins, ["coins"], 1);
        check!(shop::purchase_item, ["coins", "pet"], "apple".into());
        let looks = serde_json::from_value(json!({ "petSkin": "neon" })).unwrap();
        check!(settings::update_settings, ["settings", "pet"], looks);
        let saved = "customization_loadouts";
        let loadout = serde_json::from_value(loadout).unwrap();
        check!(read customization::get_customization_loadouts, &[saved]);
        check!(customization::save_customization_loadout, [saved], loadout);
        let name = "one".to_string();
        check!(
            customization::apply_customization_loadout,
            [saved, "settings", "pet"],
            name
        );

        let unlocked = "achievement_state";
        check!(wait achievements::get_achievements, [unlocked]);
        check!(wait achievements::get_achievement_stats, [unlocked]);
        check!(wait achievements::check_time_achievement, [unlocked], 5);
        check!(wait achievements::check_achievement_progress,
            [unlocked, level, "pet", "coins", days]);

        let all: Vec<_> = ENTRIES.iter().map(|(key, _)| *key).collect();
        check!(read maintenance::export_app_snapshot, &all);
        check!(read maintenance::get_app_diagnostics, &all);
    }
    assert_eq!(checked, registered(), "a command is missing here");
}

/// Nobody would miss these, so they must not cost a quest, a backup or a reset.
#[test]
fn notes_for_the_next_quest_that_cannot_be_read_heal_by_themselves() {
    for bad in [
        "pet_last_quest_kind",
        "pet_last_quest_roll_at",
        "pet_recent_focus_progress",
        "pet_recent_care_progress",
    ] {
        let folder = Folder::with(b"{\"coins\": {\"total\": 7, \"spent\": 0}}");
        let app = start(&folder);
        let store = store(&app);
        store.set(bad, DAMAGED);
        let backup = maintenance::export_app_snapshot(app.handle().clone()).unwrap();
        assert_eq!(backup.coins.total, 7);
        assert_eq!(store.get(bad), Some(DAMAGED), "an export changes nothing");

        let (handle, lock) = arguments(&app);
        let quest = pet::roll_pet_event(handle.clone(), lock.clone()).unwrap();
        assert!(quest.description.starts_with("Quest started"), "{bad}");
        // The first step of a quest notes what the person did lately.
        let mut quest = store.get("pet_active_quest").unwrap();
        quest["kind"] = json!("care_actions");
        store.set("pet_active_quest", quest);
        pet::pet_interact(handle, lock, "feed".into()).unwrap();
        let healed = store.get(bad).unwrap();
        assert!(healed.is_string() || healed.is_u64(), "{bad}: {healed}");
    }
}

#[test]
fn a_damaged_entry_is_still_in_the_file_after_a_start_and_an_exit() {
    let folder = Folder::with(b"{\"pet\": 5, \"timer_runtime\": \"lost\"}");
    let app = start(&folder);
    let (handle, lock) = arguments(&app);
    pomodoro::start_pomodoro(handle, lock, 1_500, 300).unwrap();
    timer_runtime::save_at_exit(app.handle(), &tauri::RunEvent::Exit);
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

    // A later start still knows the file, and finds the entries a person would miss.
    std::fs::write(
        folder.file(),
        b"{\"pet\": 5, \"coins\": [], \"pet_last_quest_kind\": 5}",
    )
    .unwrap();
    let app = start(&folder);
    assert_eq!(told(&app).kept, first.kept);
    assert_eq!(told(&app).entries, ["pet", "coins"]);
    let (handle, lock) = arguments(&app);
    maintenance::reset_app_state(handle, lock).unwrap();
    assert!(told(&app).entries.is_empty());
}
