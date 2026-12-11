// Shootermarkt Relay — desktop app for the SIUS operator's laptop (Windows).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod relay;

use relay::{client, error_of, lock, Settings, State};
use serde_json::Value;
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

#[tauri::command]
fn status(state: tauri::State<State>) -> Value {
    lock(&state).status()
}

/// Token left empty in the form = keep the saved one (the UI never receives it back).
#[tauri::command]
fn save_settings(state: tauri::State<State>, server: String, token: String, host: String, port: u16, mqtt_port: u16, siusdata_port: u16, dump: bool) -> Result<(), String> {
    let server = server.trim().trim_end_matches('/').to_string();
    if !server.starts_with("https://") && !server.starts_with("http://localhost") && !server.starts_with("http://127.0.0.1") {
        return Err("Adresa sajta mora počinjati sa https://".into());
    }
    let mut s = lock(&state);
    let mut next = s.settings.clone();
    next.server = server;
    if !token.trim().is_empty() {
        next.token = token.trim().to_string();
    }
    next.host = host.trim().to_string();
    next.port = port;
    next.mqtt_port = mqtt_port;
    next.siusdata_port = siusdata_port;
    next.dump = dump;
    s.update_settings(next)
}

/// The switch on the main screen: SiusData as a second source, on or off at once.
#[tauri::command]
fn set_siusdata(state: tauri::State<State>, on: bool) -> Result<(), String> {
    let mut s = lock(&state);
    let mut next = s.settings.clone();
    next.siusdata = on;
    s.update_settings(next)
}

#[tauri::command]
fn select_competition(state: tauri::State<State>, id: Option<i64>, name: Option<String>, keep: bool) -> Result<(), String> {
    let mut s = lock(&state);
    if !keep {
        s.forget_results();
    }
    let mut next: Settings = s.settings.clone();
    next.competition_id = id;
    next.competition_name = name;
    s.update_settings(next)
}

fn api(state: &State) -> Result<(String, String), String> {
    let s = lock(state);
    if s.settings.token.is_empty() {
        return Err("Unesi token u Podešavanjima".into());
    }
    Ok((format!("{}/api/relay/competitions", s.settings.server.trim_end_matches('/')), s.settings.token.clone()))
}

/// Upcoming/ongoing competitions from the calendar + countries for the "new competition" form.
#[tauri::command]
async fn list_competitions(state: tauri::State<'_, State>) -> Result<Value, String> {
    let (url, token) = api(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let res = client().get(url).bearer_auth(token).send().map_err(|e| format!("nema veze sa sajtom: {e}"))?;
        if !res.status().is_success() {
            return Err(error_of(res));
        }
        res.json::<Value>().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn create_competition(state: tauri::State<'_, State>, competition: Value) -> Result<Value, String> {
    let (url, token) = api(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let res = client().post(url).bearer_auth(token).json(&competition).send().map_err(|e| format!("nema veze sa sajtom: {e}"))?;
        if !res.status().is_success() {
            return Err(error_of(res));
        }
        res.json::<Value>().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Entry list (Excel/CSV) dropped into the app → shooter groups on the site.
#[tauri::command]
async fn upload_start_list(state: tauri::State<'_, State>, name: String, bytes: Vec<u8>) -> Result<Value, String> {
    let (url, token, id) = {
        let s = lock(&state);
        let Some(id) = s.settings.competition_id else { return Err("Prvo izaberi takmičenje".into()) };
        if s.settings.token.is_empty() {
            return Err("Unesi token u Podešavanjima".into());
        }
        (format!("{}/api/relay/start-list", s.settings.server.trim_end_matches('/')), s.settings.token.clone(), id)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let res = client()
            .post(url)
            .query(&[("competitionId", id.to_string()), ("name", name)])
            .bearer_auth(token)
            .header("content-type", "application/octet-stream")
            .body(bytes)
            .send()
            .map_err(|e| format!("nema veze sa sajtom: {}", e.without_url()))?;
        if !res.status().is_success() {
            return Err(error_of(res));
        }
        res.json::<Value>().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Newer signed version on GitHub, if any. Checking never touches the relay; a failure just means "try later".
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(find_update(&app).await?.map(|u| u.version))
}

/// Runs only on the operator's click: downloads, verifies the signature, installs and restarts the app.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let Some(update) = find_update(&app).await? else { return Err("Nema nove verzije".into()) };
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| format!("ažuriranje nije uspelo: {e}"))?;
    app.restart() // Windows never gets here: the installer closes and reopens the app
}

async fn find_update(app: &tauri::AppHandle) -> Result<Option<tauri_plugin_updater::Update>, String> {
    // the limit also covers the download (~3 MB) on slow range Wi-Fi
    let updater = app.updater_builder().timeout(std::time::Duration::from_secs(180)).build().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        // two copies would push the same competition twice at once
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let paths = app.path();
            let state = relay::init(paths.app_config_dir()?, paths.app_data_dir()?);
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![status, save_settings, set_siusdata, select_competition, list_competitions, create_competition, upload_start_list, check_update, install_update])
        .run(tauri::generate_context!())
        .expect("error while running Shootermarkt Relay");
}
