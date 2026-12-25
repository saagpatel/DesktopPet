use crate::storage::{require_readable, StoreExt};
use crate::AppHandle;
use serde_json::json;
use tauri::Emitter;

use crate::{
    events::{EVENT_PET_STATE_CHANGED, EVENT_SETTINGS_CHANGED},
    models::{Settings, SettingsPatch},
};

const ALLOWED_PRESETS: &[&str] = &["short", "standard", "long"];
const ALLOWED_THEMES: &[&str] = &["sunrise", "dusk", "mint", "mono"];
const ALLOWED_SKINS: &[&str] = &["classic", "neon", "pixel", "plush"];
const ALLOWED_SCENES: &[&str] = &["meadow", "forest", "space", "cozy_room"];
const ALLOWED_ANIMATION_BUDGETS: &[&str] = &["low", "medium", "high"];
const ALLOWED_NOTIFICATION_EVENTS: &[&str] = &[
    "session_start",
    "break_start",
    "session_complete",
    "timer_idle",
];
const MAX_SEASONAL_PACKS: usize = 12;
const MAX_SEASONAL_PACK_ID_CHARS: usize = 64;

fn is_allowed(value: &str, allowed: &[&str]) -> bool {
    allowed.contains(&value)
}

pub(crate) fn sanitize_settings(settings: &mut Settings) {
    if !is_allowed(&settings.timer_preset, ALLOWED_PRESETS) {
        settings.timer_preset = "standard".to_string();
    }
    if !is_allowed(&settings.ui_theme, ALLOWED_THEMES) {
        settings.ui_theme = "sunrise".to_string();
    }
    if !is_allowed(&settings.pet_skin, ALLOWED_SKINS) {
        settings.pet_skin = "classic".to_string();
    }
    if !is_allowed(&settings.pet_scene, ALLOWED_SCENES) {
        settings.pet_scene = "meadow".to_string();
    }
    if !is_allowed(&settings.animation_budget, ALLOWED_ANIMATION_BUDGETS) {
        settings.animation_budget = "medium".to_string();
    }
    settings.sound_volume = if settings.sound_volume.is_finite() {
        settings.sound_volume.clamp(0.0, 1.0)
    } else {
        0.7
    };
    settings.notification_whitelist =
        normalize_notification_whitelist(std::mem::take(&mut settings.notification_whitelist));
    settings.enabled_seasonal_packs =
        normalize_pack_ids(std::mem::take(&mut settings.enabled_seasonal_packs));
    settings.validated_species_packs =
        normalize_pack_ids(std::mem::take(&mut settings.validated_species_packs));
    if settings.validated_species_packs.is_empty() {
        settings.validated_species_packs.push("penguin".to_string());
    }
}

fn normalize_notification_whitelist(input: Vec<String>) -> Vec<String> {
    let mut output = Vec::new();
    for event in input {
        let normalized = event.trim().to_ascii_lowercase();
        if normalized.is_empty() {
            continue;
        }
        if !ALLOWED_NOTIFICATION_EVENTS
            .iter()
            .any(|candidate| *candidate == normalized)
        {
            continue;
        }
        if !output.contains(&normalized) {
            output.push(normalized);
        }
    }

    // An empty list stays empty: adding an event here would start alerts that
    // the user never picked.
    output
}

fn normalize_pack_ids(input: Vec<String>) -> Vec<String> {
    let mut output = Vec::new();
    for id in input {
        if output.len() >= MAX_SEASONAL_PACKS {
            break;
        }
        let normalized = id.trim().to_ascii_lowercase();
        if normalized.is_empty() || normalized.chars().count() > MAX_SEASONAL_PACK_ID_CHARS {
            continue;
        }
        if !normalized
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
        {
            continue;
        }
        if !output.contains(&normalized) {
            output.push(normalized);
        }
    }
    output
}

fn sanitize_patch(mut patch: SettingsPatch) -> Result<SettingsPatch, String> {
    if let Some(preset) = patch.timer_preset.as_deref() {
        if !is_allowed(preset, ALLOWED_PRESETS) {
            return Err(format!("Invalid timer preset: {}", preset));
        }
    }
    if let Some(theme) = patch.ui_theme.as_deref() {
        if !is_allowed(theme, ALLOWED_THEMES) {
            return Err(format!("Invalid UI theme: {}", theme));
        }
    }
    if let Some(animation_budget) = patch.animation_budget.as_deref() {
        if !is_allowed(animation_budget, ALLOWED_ANIMATION_BUDGETS) {
            return Err(format!("Invalid animation budget: {}", animation_budget));
        }
    }
    if let Some(skin) = patch.pet_skin.as_deref() {
        if !is_allowed(skin, ALLOWED_SKINS) {
            return Err(format!("Invalid pet skin: {}", skin));
        }
    }
    if let Some(scene) = patch.pet_scene.as_deref() {
        if !is_allowed(scene, ALLOWED_SCENES) {
            return Err(format!("Invalid pet scene: {}", scene));
        }
    }
    if let Some(volume) = patch.sound_volume {
        patch.sound_volume = Some(if volume.is_finite() {
            volume.clamp(0.0, 1.0)
        } else {
            0.7
        });
    }
    if let Some(choice) = &patch.toast_choice {
        if !ALLOWED_NOTIFICATION_EVENTS.contains(&choice.event.as_str()) {
            return Err("Unknown toast event".to_string());
        }
    }
    if let Some(enabled_seasonal_packs) = patch.enabled_seasonal_packs.take() {
        patch.enabled_seasonal_packs = Some(normalize_pack_ids(enabled_seasonal_packs));
    }
    if let Some(validated_species_packs) = patch.validated_species_packs.take() {
        patch.validated_species_packs = Some(normalize_pack_ids(validated_species_packs));
    }

    Ok(patch)
}

/// For a change. Settings that cannot be read are an error here.
pub fn load_settings(app: &AppHandle) -> Result<Settings, String> {
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    let mut settings = store.read("settings")?.unwrap_or_default();
    sanitize_settings(&mut settings);
    Ok(settings)
}

/// To go by. The timer and the windows run with the default values when they have to.
#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<Settings, String> {
    Ok(load_settings(&app).unwrap_or_default())
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    store_lock: tauri::State<'_, crate::StoreLock>,
    patch: SettingsPatch,
) -> Result<Settings, String> {
    let _guard = store_lock.0.lock().map_err(|e| e.to_string())?;
    let store = app.store("store.json").map_err(|e| e.to_string())?;
    let patch = sanitize_patch(patch)?;
    let patch_copy = patch.clone();
    let mut settings = load_settings(&app)?;
    let new_looks = patch.pet_skin.is_some() || patch.pet_scene.is_some();
    if new_looks {
        require_readable(&store, &["pet"])?;
    }
    patch.apply_to(&mut settings);
    sanitize_settings(&mut settings);

    store.set("settings", json!(settings));
    let _ = app.emit(EVENT_SETTINGS_CHANGED, &settings);

    if new_looks {
        let mut pet: crate::models::PetState = store.read("pet")?.unwrap_or_default();
        if let Some(skin) = patch_copy.pet_skin {
            pet.skin = skin;
        }
        if let Some(scene) = patch_copy.pet_scene {
            pet.scene = scene;
        }
        store.set("pet", json!(pet));
        let _ = app.emit(EVENT_PET_STATE_CHANGED, pet);
    }

    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::{normalize_notification_whitelist, normalize_pack_ids, sanitize_patch};
    use crate::models::{SettingsPatch, ToastChoice};

    #[test]
    fn an_unknown_toast_is_refused() {
        let choice = |event: &str| SettingsPatch {
            toast_choice: Some(ToastChoice {
                event: event.to_string(),
                enabled: true,
            }),
            ..SettingsPatch::default()
        };
        assert!(sanitize_patch(choice("guardrail_alert")).is_err());
        assert!(sanitize_patch(choice("timer_idle")).is_ok());
    }

    #[test]
    fn a_retired_alert_leaves_the_saved_list_but_the_rest_stays() {
        let saved = ["break_start", "guardrail_alert"]
            .map(String::from)
            .to_vec();
        assert_eq!(normalize_notification_whitelist(saved), ["break_start"]);
        let only_retired = vec!["guardrail_alert".to_string()];
        let none = normalize_notification_whitelist(only_retired);
        assert!(none.is_empty(), "nothing else was switched on: {none:?}");
        assert!(normalize_notification_whitelist(none).is_empty());
    }

    #[test]
    fn normalize_pack_ids_deduplicates_and_filters_invalid() {
        let packs = normalize_pack_ids(vec![
            "SPRING-BLOSSOM".to_string(),
            "spring-blossom".to_string(),
            "bad id".to_string(),
        ]);
        assert_eq!(packs, vec!["spring-blossom".to_string()]);
    }
}
