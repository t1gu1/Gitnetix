//! The phone app's way to its computer from anywhere, through the Gitnetix relay, encrypted end to end
//! (gitnetix-relay). On the computer's own network the page talks to its companion API itself.

use gitnetix_relay::{phone::Phone, Error};
use serde_json::Value;
use tauri::{Emitter, Manager, State};

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    // The computer's events reach the page the way the desktop window gets its own.
    let phone = Phone::new(&app.path().app_data_dir()?, move |ev| {
        let _ = handle.emit("gitnetix://event", ev);
    });
    app.manage(phone);
    Ok(())
}

/// Pairs with the computer whose QR code is `link`; `{signIn}` first when the phone isn't signed in to the account, and
/// `{full}` when the computer has its 5 phones: then again with `remove`, the phone picked to make room.
#[tauri::command]
pub async fn relay_pair(phone: State<'_, Phone>, link: String, name: String, remove: Option<String>) -> Result<Value, Error> {
    phone.pair(&link, &name, remove.as_deref()).await
}

#[tauri::command]
pub async fn relay_sign_in_poll(phone: State<'_, Phone>, device_code: String) -> Result<Value, Error> {
    phone.sign_in_poll(&device_code).await
}

#[tauri::command]
pub async fn relay_rpc(phone: State<'_, Phone>, method: String, params: Value) -> Result<Value, Error> {
    phone.call(&method, params).await
}

/// Forgets the computer in use; answers the computers left, the next in use first.
#[tauri::command]
pub fn relay_forget(phone: State<'_, Phone>) -> Result<Value, Error> {
    phone.forget()
}

/// The computers this phone paired with, `[{host, name}]`, the one in use first.
#[tauri::command]
pub fn relay_list(phone: State<'_, Phone>) -> Value {
    phone.list()
}

/// Calls reach the paired computer `host` from now on: `{name}`.
#[tauri::command]
pub fn relay_switch(phone: State<'_, Phone>, host: String) -> Result<Value, Error> {
    phone.switch(&host)
}

/// Builds what `run` registers on a phone, so a desktop test build checks the commands as Tauri calls them.
#[test]
fn the_phone_commands_build_as_tauri_calls_them() {
    let _: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(tauri::generate_handler![relay_pair, relay_sign_in_poll, relay_rpc, relay_forget, relay_list, relay_switch]);
    let _ = setup;
}
