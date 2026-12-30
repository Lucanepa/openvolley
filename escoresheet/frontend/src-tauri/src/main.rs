// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod activity;
mod backup;
mod bench_requests;
mod diagnostics;
mod display_code;
mod firewall;
mod flavour;
mod global_live;
mod lifecycle;
mod netifs;
mod netshare;
mod pair;
mod popups;
mod relay;
mod sign;
mod stick;
mod updater;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

// OpenVolley 5173 / 8080, OpenBeach 5174 / 8081 (flavour.rs)
const DEFAULT_HTTP_PORT: u16 = flavour::CURRENT.http_port;
const DEFAULT_WS_PORT: u16 = flavour::CURRENT.ws_port;

fn http_port() -> u16 {
    std::env::var("OPENVOLLEY_HTTP_PORT").ok().and_then(|s| s.parse().ok()).unwrap_or(DEFAULT_HTTP_PORT)
}
fn ws_port() -> u16 {
    std::env::var("OPENVOLLEY_WS_PORT").ok().and_then(|s| s.parse().ok()).unwrap_or(DEFAULT_WS_PORT)
}

/// OPENVOLLEY_ZOOM (pointhub-screen, on a board's bigger screen run at its own
/// resolution): the webview enlarges the scoretable's pages itself. A compositor
/// scale of 1.5 has GTK 3 draw at 2 and the compositor shrink that: soft, and
/// 78 % more pixels to copy for every frame. Not the pop-up windows: the
/// scoresheet fits at 100 % there, and its FitText shrank the team names to the
/// minimum under the webview's zoom (and the PDF is captured from that window).
pub(crate) fn page_zoom() -> Option<f64> {
    parse_zoom(&std::env::var("OPENVOLLEY_ZOOM").ok()?)
}

fn parse_zoom(value: &str) -> Option<f64> {
    value.trim().parse::<f64>().ok().filter(|z| (0.5..=3.0).contains(z))
}

fn main() {
    let http = http_port();
    let ws = ws_port();

    // Headless server-only mode (no window / no display) — used for testing and
    // as a plain "server for tablets" runtime.
    if std::env::args().any(|a| a == "--server-only") {
        run_server_only(http, ws);
        return;
    }

    // The cloud backend's CORS trusts the desktop window on its default port
    // only (5173; OpenBeach 5174):
    // on another port the app runs the venue as usual and says "Cloud sync
    // unavailable on port N" (isCloudBlockedOnThisPort in backendConfig.js).
    if http != DEFAULT_HTTP_PORT {
        eprintln!("OPENVOLLEY_HTTP_PORT={http}: cloud sync needs port {DEFAULT_HTTP_PORT}; the tablets keep working");
    }

    let state = relay::new_state(http, ws);

    // One app per computer: a second launch (the app is in the tray, the
    // scorer clicks its icon again) shows the running one and exits, before
    // it would fail on the relay's ports. Registered first, so it runs before
    // anything else.
    //
    // `--quit` (the Windows installer and uninstaller, windows/installer-hooks.nsh,
    // after they asked the user): the running app quits cleanly, so the
    // tablets' Wi-Fi is switched off and the user's hotspot settings come
    // back. Without it the installer ended the app with TerminateProcess.
    // The desktop log first (<data dir>/<OpenVolley|OpenBeach>/logs/desktop.log, rotated;
    // activity.rs keeps the activity log's daily files in the same folder).
    let mut builder = tauri::Builder::default().plugin(log_plugin());
    if single_instance_available() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|a| a == lifecycle::QUIT_ARG) {
                lifecycle::os_exit(app, "the installer asked (--quit)");
                return;
            }
            log::info!("[app] started again: showing the running app");
            lifecycle::show_windows(app);
        }));
    }

    // Started by pointhub-screen on a Point Hub board: the board's own LED panel follows the match
    // over the local relay, easy matches too (relayMatchKey in serverDataSync.js). Before the page
    // loads, because that check is synchronous. No command, so nothing to grant a window.
    if std::env::var_os("OPENVOLLEY_POINTHUB_BOARD").is_some() {
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("pointhub-board")
                .js_init_script("window.__OV_POINTHUB_BOARD__ = true".to_string())
                .build(),
        );
    }

    let builder = with_app_commands(builder.plugin(tauri_plugin_dialog::init()))
        // No camera, microphone or screen for any page of the app: it has no
        // feature that needs them (the desktop shows QR codes, it never scans
        // one), and WKWebView would grant them without asking (delta-infra-2).
        .on_permission_request(|_, kind| media_permission(kind));
    // No native menu bar on Linux / Windows: it held only Help > Connect a
    // Tablet and rendered in the GTK system theme (dark on a dark desktop).
    // The app's own header menu has Connect tablets (LAN addresses + QR),
    // help and the version. macOS has an app menu (copy / paste, hide), with
    // a Quit (Cmd+Q) that asks first, as the tray's does (lifecycle.rs).
    #[cfg(target_os = "macos")]
    let builder = builder.menu(lifecycle::app_menu).on_menu_event(|app, event| {
        if event.id() == lifecycle::MENU_APP_QUIT {
            lifecycle::request_quit(app);
        }
    });
    builder
        .setup(move |app| {
            // `--quit` and no running app to hand it to: only undo a tablet
            // Wi-Fi a crashed run left on (Windows), then exit, before the
            // ports are bound or a window opens.
            if std::env::args().any(|a| a == lifecycle::QUIT_ARG) {
                log::info!("[app] --quit: {} is not running", flavour::CURRENT.name);
                netshare::recover_now();
                std::process::exit(0);
            }

            // Bind the ports synchronously so the window can't race ahead of
            // the server (a queued connection is fine; a refused one would
            // blank the window). Here, after the single-instance check: a
            // second launch never gets this far.
            let http_listener = std::net::TcpListener::bind(("0.0.0.0", http)).unwrap_or_else(|e| {
                log::error!("Cannot bind HTTP port {http}: {e}");
                std::process::exit(1);
            });
            let ws_listener = std::net::TcpListener::bind(("0.0.0.0", ws)).unwrap_or_else(|e| {
                log::error!("Cannot bind WebSocket port {ws}: {e}");
                std::process::exit(1);
            });
            // and the same ports on [::1], where http://localhost goes first
            // (bind_loopback_v6): taken by another program, the app exits too
            let http_v6 = bind_loopback_v6(http).unwrap_or_else(|e| {
                log::error!("Cannot bind HTTP port {http} on [::1]: {e}");
                std::process::exit(1);
            });
            let ws_v6 = bind_loopback_v6(ws).unwrap_or_else(|e| {
                log::error!("Cannot bind WebSocket port {ws} on [::1]: {e}");
                std::process::exit(1);
            });

            log::info!("[app] OpenVolley {} starting (http :{http}, ws :{ws})", app.package_info().version);
            if http != DEFAULT_HTTP_PORT {
                log::warn!("[app] OPENVOLLEY_HTTP_PORT={http}: cloud sync needs port {DEFAULT_HTTP_PORT}");
            }

            #[cfg(target_os = "linux")]
            force_light_gtk_theme();

            // Diagnostics mode (off unless OPENVOLLEY_DIAGNOSTICS=1 or the
            // page's Options turn it on): diagnostics-<date>.jsonl
            diagnostics::init(app.handle());

            // A tablet Wi-Fi a crashed run left on (Windows) goes off.
            netshare::recover(app.handle());

            // Start the LAN relay on Tauri's async runtime.
            let st = state.clone();
            tauri::async_runtime::spawn(async move {
                let http_all = std::iter::once(http_listener).chain(http_v6).collect();
                let ws_all = std::iter::once(ws_listener).chain(ws_v6).collect();
                relay::serve_all(st, http_all, ws_all).await;
            });

            // Closing the window hides it to the tray (lifecycle.rs); its
            // status line counts the tablets, and so does the update gate
            // (updater.rs: no restart while a tablet is connected), with or
            // without a tray.
            lifecycle::create_tray(app.handle());
            {
                let st = state.clone();
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    // The log gets the tablet count when it changes (a summary
                    // of the relay's connections, never a line per message)
                    let mut logged = 0;
                    loop {
                        let tablets = relay::tablet_count(&st).await;
                        if tablets != logged {
                            log::info!("[relay] {tablets} tablet(s) connected (was {logged})");
                            logged = tablets;
                        }
                        lifecycle::set_tablet_count(&handle, tablets);
                        // the tray's "Restart to update" follows the gate
                        updater::push(&handle);
                        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    }
                });
            }
            lifecycle::quit_on_signals(app.handle());
            // automatic updates: the first check a minute after the page
            // loaded, never during a match (updater.rs)
            updater::start(app.handle().clone());

            // The app's commands for its own origin only, http://localhost:<this
            // port> (grant_own_origin): never a page on another local port.
            grant_own_origin(app.handle(), http)?;

            // Load the desktop window from the local relay so window.location is
            // a real http origin (the existing LAN client code + the scoresheet
            // popups resolve correctly). The origin stays http://localhost:<port>:
            // the match data (IndexedDB) and the sign-in live under it.
            let mut main = WebviewWindowBuilder::new(
                app,
                lifecycle::MAIN,
                WebviewUrl::External(format!("http://localhost:{http}/").parse().unwrap()),
            );
            // OPENVOLLEY_DIAGNOSTICS=1: the page records from its first script
            // (window.__OV_DIAGNOSTICS__, src/diagnostics/switch.js)
            if diagnostics::env_enabled() {
                main = main.initialization_script(diagnostics::INIT_SCRIPT);
            }
            // No minimum on a Point Hub board: its on-screen keyboard leaves
            // less than this, and a window that stays taller keeps its bottom
            // part, and the fields there, behind the keyboard.
            if std::env::var_os("OPENVOLLEY_POINTHUB_BOARD").is_none() {
                main = main.min_inner_size(1200.0, 700.0);
            }
            let main = main
            .title(flavour::CURRENT.window_title)
            .inner_size(1400.0, 900.0)
            // Light only (volleyui): a dark OS theme must not darken the
            // native title bar, pickers or scrollbars of the scoretable.
            .theme(Some(tauri::Theme::Light))
            // window.open(): the scoresheet etc. as app windows, web links in
            // the system browser (popups.rs); "Save PDF" into Downloads.
            .on_new_window(popups::new_window_handler(app.handle().clone(), http))
            // and it stays on the app's own pages (popups.rs navigation_allowed)
            .on_navigation(popups::navigation_handler(http))
            .on_download(popups::on_download)
            // a (re)loading page cannot answer "close" / "quit" until it has
            // called app_page_state again
            .on_page_load(|window, payload| {
                let started = payload.event() == tauri::webview::PageLoadEvent::Started;
                diagnostics::page_load(started, payload.url());
                if started {
                    lifecycle::page_load_started(window.app_handle());
                }
            })
            .build()?;
            if let Some(zoom) = page_zoom() {
                let _ = main.set_zoom(zoom);
            }
            popups::let_scripts_open_windows(&main);
            diagnostics::window_snapshot(&main, "created");
            // The close button / Alt+F4 hides the scoretable (and its
            // scoresheet windows) to the tray: the relay and the tablets'
            // network keep running. Quitting is "Quit OpenVolley…" and a
            // confirmation (lifecycle.rs).
            //
            // Should the window still be destroyed (by the OS), its scoresheet
            // windows go with it and the app quits: Tauri only exits when the
            // last window is gone, so a scoresheet left open kept the process,
            // the LAN relay and ports 5173 / 8080 alive, and the next launch
            // then failed with "Cannot bind HTTP port".
            let handle = app.handle().clone();
            main.on_window_event(move |event| {
                diagnostics::window_event(event);
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if lifecycle::on_close_requested(&handle) {
                            api.prevent_close();
                        }
                    }
                    tauri::WindowEvent::Destroyed => {
                        popups::close_app_windows(&handle);
                        handle.exit(0);
                    }
                    _ => {}
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // Only a confirmed quit, the OS or a scoretable window that is
            // gone ends the app; any other exit becomes the question.
            // A restart into an update (updater.rs) is never asked: the
            // gate was checked before.
            tauri::RunEvent::ExitRequested { code: Some(tauri::RESTART_EXIT_CODE), .. } => {}
            tauri::RunEvent::ExitRequested { api, .. } => {
                if lifecycle::on_exit_requested(app) {
                    api.prevent_exit();
                }
            }
            // Quitting: the tablets' Wi-Fi / Bluetooth network goes down with
            // the app (and the user's own hotspot settings come back).
            tauri::RunEvent::Exit => netshare::shutdown(app),
            // macOS: a click on the Dock icon brings back the window the
            // close button hid (the app runs on in the menu bar).
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => lifecycle::show_windows(app),
            _ => {}
        });
}

/// The answer to a page's permission request: no to every capture device,
/// the webview's default (Linux: no) for the rest.
fn media_permission(kind: tauri::webview::PermissionKind) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone | PermissionKind::DisplayCapture => {
            log::warn!("[app] refused a page's request for {kind:?}");
            PermissionResponse::Deny
        }
        _ => PermissionResponse::Default,
    }
}

/// The relay's `port` on [::1] as well. The scoretable window loads
/// http://localhost:<port>, and `localhost` resolves to ::1 first: with the
/// relay on IPv4 only, any other local program (another Windows / macOS /
/// Linux account, a sandboxed app) could listen on [::1]:<port> and the window
/// would load its page, as the app's own origin with all of the app's
/// commands. Holding the port there too closes that. Ok(None): this machine
/// has no IPv6 loopback, so no program can listen there either. Err: another
/// program has it already (the app then exits, as when the IPv4 port is taken).
fn bind_loopback_v6(port: u16) -> std::io::Result<Option<std::net::TcpListener>> {
    match std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, port)) {
        Ok(listener) => Ok(Some(listener)),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => Err(e),
        Err(e) => {
            log::info!("[app] no IPv6 loopback for port {port} ({e}): IPv4 only");
            Ok(None)
        }
    }
}

/// The capabilities that grant the app's commands to a page (capabilities/,
/// all but `default`). tauri.conf.json activates only `default` from that
/// folder; these are added at start for the relay's actual port
/// (grant_own_origin), so a page on any other localhost port (another
/// program's server) gets none of the commands.
const OWN_ORIGIN_CAPABILITIES: &[(&str, &str)] = &[
    ("activity", include_str!("../capabilities/activity.json")),
    ("app", include_str!("../capabilities/app.json")),
    ("backup", include_str!("../capabilities/backup.json")),
    ("diagnostics", include_str!("../capabilities/diagnostics.json")),
    ("downloads", include_str!("../capabilities/downloads.json")),
    ("netshare", include_str!("../capabilities/netshare.json")),
    ("stick", include_str!("../capabilities/stick.json")),
    ("update", include_str!("../capabilities/update.json")),
];

/// The origin pattern the capability files name ("any port"), replaced by
/// the relay's port when they are granted.
const ANY_LOCALHOST_PORT: &str = "\"http://localhost:*\"";

/// A capability file for `http://localhost:<http_port>` only.
fn own_origin_capability(json: &str, http_port: u16) -> String {
    json.replace(ANY_LOCALHOST_PORT, &format!("\"http://localhost:{http_port}\""))
}

/// Grants the app's commands to its own origin, http://localhost:<http_port>.
fn grant_own_origin<R: tauri::Runtime, M: Manager<R>>(app: &M, http_port: u16) -> tauri::Result<()> {
    for (_, json) in OWN_ORIGIN_CAPABILITIES {
        app.add_capability(own_origin_capability(json, http_port))?;
    }
    Ok(())
}

/// tauri-plugin-single-instance needs the session bus on Linux (it unwraps
/// a malformed DBUS_SESSION_BUS_ADDRESS). Without one the app still starts;
/// a second launch then fails on the busy ports as before.
fn single_instance_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Err(e) = zbus::Address::session() {
            eprintln!("[app] no session bus ({e}): a second launch is not redirected to this one");
            return false;
        }
    }
    true
}

/// The light variant of a GTK theme name, or None when it is not a dark one:
/// "Yaru-dark" -> "Yaru", "Yaru-blue-dark" -> "Yaru-blue", "Adwaita-dark" ->
/// "Adwaita". Ubuntu's dark style switches the GTK 3 theme itself (not just
/// gtk-application-prefer-dark-theme), so Theme::Light alone left the title
/// bar, menus and scrollbars dark.
pub fn light_gtk_theme_name(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    for suffix in ["-dark", "_dark", ":dark"] {
        if lower.ends_with(suffix) && name.len() > suffix.len() {
            return Some(name[..name.len() - suffix.len()].to_string());
        }
    }
    None
}

/// Light only (volleyui): no dark variant and no dark GTK theme for the
/// window's title bar, pickers and scrollbars. GTK_THEME set by the user
/// still wins (GTK reads it before these settings).
///
/// Applied at startup and again whenever the desktop pushes a new style while
/// the app runs (XSETTINGS / the settings portal reset gtk-theme-name to
/// "Yaru-dark" when the user flips Ubuntu's style). Each handler only writes
/// when the value is dark, so its own write (now light) ends the loop.
#[cfg(target_os = "linux")]
fn force_light_gtk_theme() {
    use gtk::prelude::GtkSettingsExt;
    let Some(settings) = gtk::Settings::default() else { return };
    apply_light_gtk_settings(&settings);
    settings.connect_gtk_theme_name_notify(apply_light_gtk_settings);
    settings.connect_gtk_application_prefer_dark_theme_notify(apply_light_gtk_settings);
}

#[cfg(target_os = "linux")]
fn apply_light_gtk_settings(settings: &gtk::Settings) {
    use gtk::prelude::GtkSettingsExt;
    if settings.is_gtk_application_prefer_dark_theme() {
        settings.set_gtk_application_prefer_dark_theme(false);
    }
    if let Some(dark) = settings.gtk_theme_name() {
        if let Some(light) = light_gtk_theme_name(dark.as_str()) {
            log::info!("[theme] GTK theme {dark} -> {light} (the scoretable is light only)");
            settings.set_gtk_theme_name(Some(&light));
        }
    }
}

/// The scoretable window's native commands: automatic match backups
/// (backup.rs; ACL in capabilities/backup.json) and their copies on USB
/// sticks (stick.rs; capabilities/stick.json), the networks the laptop
/// creates for the tablets (netshare/; capabilities/netshare.json) and the
/// check of the installer's firewall rule (firewall.rs; same capability), the
/// diagnostics mode's files (diagnostics.rs; capabilities/diagnostics.json) and
/// the close-to-tray / quit handshake (lifecycle.rs, and the list of the
/// scoresheet windows a quit closes, popups.rs; capabilities/app.json) and
/// the automatic updates (updater.rs; capabilities/update.json; the updater
/// plugin's own commands are granted to no window) and opening / showing a
/// file the app downloaded (popups.rs; capabilities/downloads.json, also for the
/// scoresheet windows). One invoke handler: a second call would replace the first.
fn with_app_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(netshare::NetShare::new())
        .manage(lifecycle::Lifecycle::new())
        .manage(updater::Updates::new())
        .manage(stick::Sticks::new())
        .invoke_handler(tauri::generate_handler![
        backup::backup_info,
        backup::backup_write,
        backup::backup_list,
        backup::backup_remove,
        backup::backup_open_dir,
        backup::backup_pick_file,
        backup::backup_choose_dir,
        backup::backup_read,
        stick::stick_list,
        stick::stick_mirror,
        stick::stick_list_backups,
        stick::stick_read,
        stick::stick_remove,
        activity::activity_append,
        activity::activity_open_dir,
        diagnostics::diagnostics_append,
        diagnostics::diagnostics_read,
        diagnostics::diagnostics_native,
        netshare::hotspot_status,
        netshare::hotspot_start,
        netshare::hotspot_stop,
        netshare::bluetooth_status,
        netshare::bluetooth_start,
        netshare::bluetooth_stop,
        firewall::firewall_status,
        lifecycle::app_page_state,
        lifecycle::app_page_gone,
        lifecycle::app_hide,
        lifecycle::app_quit,
        lifecycle::app_quit_ack,
        lifecycle::app_flush_done,
        lifecycle::app_close_ack,
        lifecycle::app_quit_cancel,
        popups::app_windows,
        updater::update_status,
        updater::update_check_now,
        updater::update_install_now,
        updater::update_set_prefs,
        popups::download_open,
        popups::download_reveal
    ])
}

/// tauri-plugin-log: stdout and `desktop.log` in the log folder, 5 MB per
/// file, the last 5 kept, local time; this app's lines from Info (Debug with
/// OV_DEBUG=1), other crates' only from Warn: their Info lines (zbus logs
/// every D-Bus handshake, with raw bytes) are noise in the file and could
/// carry what the app hands them (NetworkManager calls carry the tablet
/// Wi-Fi password). None of
/// the plugin's JS commands is granted to a window (no capability names
/// `log:`), so the page cannot write to it. Never log a PIN, token or the
/// tablet Wi-Fi password: URLs are logged without their query (popups.rs).
fn log_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_log::{Builder, RotationStrategy, Target, TargetKind, TimezoneStrategy};
    let level = if std::env::var("OV_DEBUG").ok().as_deref() == Some("1") {
        log::LevelFilter::Debug
    } else {
        log::LevelFilter::Info
    };
    let mut targets = vec![Target::new(TargetKind::Stdout)];
    if let Some(dir) = activity::default_log_root() {
        // created private (0700 on unix), like the backups
        if backup::create_private_dir(&dir).is_ok() {
            targets.push(Target::new(TargetKind::Folder { path: dir, file_name: Some("desktop".into()) }));
        }
    }
    Builder::new()
        .targets(targets)
        .max_file_size(5_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(5))
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .level(log::LevelFilter::Warn)
        .level_for(env!("CARGO_CRATE_NAME"), level)
        .build()
}

fn run_server_only(http: u16, ws: u16) {
    let http_listener = std::net::TcpListener::bind(("0.0.0.0", http)).expect("bind http");
    let ws_listener = std::net::TcpListener::bind(("0.0.0.0", ws)).expect("bind ws");
    let state = relay::new_state(http, ws);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    println!("relay listening: http :{http}  ws :{ws}  (server-only)");
    rt.block_on(relay::serve(state, http_listener, ws_listener));
}

#[cfg(test)]
mod tests {
    use super::{light_gtk_theme_name, parse_zoom};

    #[test]
    fn page_zoom_takes_a_sane_factor_only() {
        assert_eq!(parse_zoom("1.5"), Some(1.5));
        assert_eq!(parse_zoom(" 1.25 "), Some(1.25));
        assert_eq!(parse_zoom(""), None);
        assert_eq!(parse_zoom("big"), None);
        assert_eq!(parse_zoom("0.1"), None);
        assert_eq!(parse_zoom("10"), None);
    }

    #[test]
    fn strips_the_dark_variant_of_a_gtk_theme() {
        assert_eq!(light_gtk_theme_name("Yaru-dark").as_deref(), Some("Yaru"));
        assert_eq!(light_gtk_theme_name("Yaru-blue-dark").as_deref(), Some("Yaru-blue"));
        assert_eq!(light_gtk_theme_name("Adwaita-dark").as_deref(), Some("Adwaita"));
        assert_eq!(light_gtk_theme_name("Pop-Dark").as_deref(), Some("Pop"));
        assert_eq!(light_gtk_theme_name("Adwaita:dark").as_deref(), Some("Adwaita"));
    }

    /// The log plugin's JS command (plugin:log|log) is granted to no window:
    /// the page cannot write into desktop.log.
    #[test]
    fn no_capability_grants_the_log_plugin() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let text = std::fs::read_to_string(&path).unwrap();
            assert!(!text.contains("\"log:"), "{} grants the log plugin", path.display());
        }
    }

    /// tauri-shell-1: with the relay on IPv4 only, another program could
    /// listen on [::1]:<port> (where http://localhost goes first) and serve
    /// the scoretable window its own page. The app now holds [::1] too, and a
    /// [::1] port another program holds stops it.
    #[test]
    fn the_relay_ports_are_held_on_ipv6_loopback_too() {
        let v4 = std::net::TcpListener::bind(("0.0.0.0", 0)).unwrap();
        let port = v4.local_addr().unwrap().port();
        let Ok(Some(v6)) = super::bind_loopback_v6(port) else {
            eprintln!("no IPv6 loopback here: nothing to hold");
            return;
        };
        assert_eq!(v6.local_addr().unwrap().ip(), std::net::Ipv6Addr::LOCALHOST);
        // nobody else gets [::1]:<port> now
        assert!(std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, port)).is_err());
        drop(v6);
        // taken by another program first: an error, the app exits
        let squatter = std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, port)).unwrap();
        let err = super::bind_loopback_v6(port).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AddrInUse);
        drop(squatter);
    }

    /// delta-infra-2: no page gets the camera, microphone or screen.
    #[test]
    fn capture_devices_are_refused() {
        use tauri::webview::{PermissionKind, PermissionResponse};
        for kind in [PermissionKind::Camera, PermissionKind::Microphone, PermissionKind::DisplayCapture] {
            assert!(matches!(super::media_permission(kind), PermissionResponse::Deny));
        }
        assert!(matches!(super::media_permission(PermissionKind::ClipboardRead), PermissionResponse::Default));
    }

    /// Only `default` is active from the capabilities folder; every file that
    /// grants a page commands is granted at start for the relay's port
    /// (grant_own_origin), never for any localhost port.
    #[test]
    fn page_capabilities_are_granted_for_the_own_port_only() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["app"]["security"]["capabilities"], serde_json::json!(["default"]));
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut with_remote = Vec::new();
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let text = std::fs::read_to_string(&path).unwrap();
            let json: serde_json::Value = serde_json::from_str(&text).unwrap();
            if json.get("remote").is_some() {
                assert_eq!(json["remote"]["urls"], serde_json::json!(["http://localhost:*"]), "{}", path.display());
                with_remote.push(json["identifier"].as_str().unwrap().to_string());
            }
        }
        with_remote.sort();
        let mut granted: Vec<String> = super::OWN_ORIGIN_CAPABILITIES.iter().map(|(id, _)| id.to_string()).collect();
        granted.sort();
        assert_eq!(granted, with_remote, "a capability with a page origin is not in OWN_ORIGIN_CAPABILITIES");
        for (id, json) in super::OWN_ORIGIN_CAPABILITIES {
            let own: serde_json::Value = serde_json::from_str(&super::own_origin_capability(json, 5174)).unwrap();
            assert_eq!(own["remote"]["urls"], serde_json::json!(["http://localhost:5174"]), "{id}");
            assert_eq!(own["identifier"].as_str(), Some(*id));
        }
    }

    #[test]
    fn keeps_a_light_theme() {
        assert_eq!(light_gtk_theme_name("Yaru"), None);
        assert_eq!(light_gtk_theme_name("Adwaita"), None);
        assert_eq!(light_gtk_theme_name("Darkmode"), None);
        assert_eq!(light_gtk_theme_name("-dark"), None);
    }
}

/// The backup commands through the real IPC path and the app's real ACL
/// (build.rs app manifest + capabilities/*.json, from generate_context!), on
/// Tauri's mock runtime: what the scoretable page at http://localhost:<port>
/// may call, and what any other origin may not.
#[cfg(test)]
mod ipc_acl_tests {
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    /// The tests that point OPENVOLLEY_LOG_DIR (process-wide) at their own
    /// folder run one at a time.
    static LOG_DIR_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    /// Likewise OPENVOLLEY_BACKUP_DIR (the backup and the stick tests).
    static BACKUP_DIR_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn request(cmd: &str, url: &str, body: serde_json::Value) -> InvokeRequest {
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: url.parse().unwrap(),
            body: InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        }
    }

    #[test]
    fn scoretable_page_may_back_up_other_origins_may_not() {
        let _env = BACKUP_DIR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("ov-backup-ipc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::env::set_var("OPENVOLLEY_BACKUP_DIR", &root);

        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let write = serde_json::json!({
            "matchDir": "game7-match_1759740000000_ab12cd",
            "fileName": "20261006T100000.000Z-00001.json",
            "contents": "{\"version\":1}",
            "latest": true
        });

        // the scoretable page (served by the built-in server)
        let res = get_ipc_response(&window, request("backup_write", "http://localhost:5173/", write.clone()));
        assert!(res.is_ok(), "localhost refused: {res:?}");
        let dir = root.join("game7-match_1759740000000_ab12cd");
        assert_eq!(std::fs::read_to_string(dir.join("20261006T100000.000Z-00001.json")).unwrap(), "{\"version\":1}");
        assert!(dir.join("latest.json").is_file());
        let listed = get_ipc_response(&window, request("backup_list", "http://localhost:5173/?match=1", serde_json::json!({})))
            .expect("list")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(listed[0]["dir"], "game7-match_1759740000000_ab12cd");

        // anything else: a LAN address, another site, a look-alike host
        for url in ["http://192.168.1.20:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in ["backup_write", "backup_list", "backup_remove", "backup_info"] {
                let err = get_ipc_response(&window, request(cmd, url, write.clone()))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// USB sticks: the scoretable page lists the sticks (OPENVOLLEY_STICK_ROOTS:
    /// a folder stands in for one) by id and copies one of its backup files
    /// there; a wrong name or an unknown stick is refused by the command, any
    /// other origin by the ACL.
    #[test]
    fn scoretable_page_may_copy_to_a_stick_other_origins_may_not() {
        let _env = BACKUP_DIR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = std::env::temp_dir();
        let root = tmp.join(format!("ov-stick-ipc-backups-{}", std::process::id()));
        let stick = tmp.join(format!("ov-stick-ipc-STICK-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&stick);
        std::fs::create_dir_all(&stick).unwrap();
        std::env::set_var("OPENVOLLEY_BACKUP_DIR", &root);
        std::env::set_var("OPENVOLLEY_STICK_ROOTS", &stick);

        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let local = "http://localhost:5173/";
        let dir = "game7-match_1759740000000_ab12cd";
        let source = "20261006T100000.000Z-00001.json";
        let backup = serde_json::json!({ "matchDir": dir, "fileName": source, "contents": "{\"version\":1}", "latest": true });
        get_ipc_response(&window, request("backup_write", local, backup)).expect("backup_write");

        let sticks = get_ipc_response(&window, request("stick_list", local, serde_json::json!({})))
            .expect("stick_list")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(sticks.as_array().unwrap().len(), 1, "{sticks}");
        assert_eq!(sticks[0]["label"], stick.file_name().unwrap().to_string_lossy().as_ref());
        assert_eq!(sticks[0]["hasFolder"], false);
        assert!(sticks[0].get("path").is_none(), "the page never gets a path: {sticks}");
        let id = sticks[0]["id"].as_str().unwrap().to_string();

        let mirror = |ids: serde_json::Value, dest: &str| {
            serde_json::json!({ "stickIds": ids, "matchDir": dir, "sourceFile": source, "destFile": dest, "verify": true })
        };
        let out = get_ipc_response(&window, request("stick_mirror", local, mirror(serde_json::json!([id]), "a1b2c3d4-latest.json")))
            .expect("stick_mirror")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(out[0]["ok"], true, "{out}");
        assert_eq!(out[0]["verified"], true, "{out}");
        let app_dir = stick.join(crate::flavour::CURRENT.data_folder);
        assert_eq!(std::fs::read_to_string(app_dir.join(dir).join("a1b2c3d4-latest.json")).unwrap(), "{\"version\":1}");
        assert!(app_dir.join("README.txt").is_file());
        // no stick named: every stick present
        let all = get_ipc_response(&window, request("stick_mirror", local, mirror(serde_json::Value::Null, "a1b2c3d4-manual-20261006T100000Z.json")))
            .expect("stick_mirror to all")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(all.as_array().unwrap().len(), 1, "{all}");
        let gone = get_ipc_response(&window, request("stick_mirror", local, mirror(serde_json::json!(["0123456789abcdef"]), "a1b2c3d4-latest.json")))
            .expect("an unknown stick is a result, not a failure")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(gone[0]["error"], "removed", "{gone}");
        for bad in ["../a1b2c3d4-latest.json", "a1b2c3d4-latest.json.", "x.txt"] {
            assert!(get_ipc_response(&window, request("stick_mirror", local, mirror(serde_json::json!([id]), bad))).is_err(), "{bad}");
        }
        let listed = get_ipc_response(&window, request("stick_list_backups", local, serde_json::json!({ "stickId": id })))
            .expect("stick_list_backups")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(listed[0]["dir"], dir, "{listed}");
        let text = get_ipc_response(&window, request("stick_read", local, serde_json::json!({ "stickId": id, "matchDir": dir, "fileName": "a1b2c3d4-latest.json" })))
            .expect("stick_read")
            .deserialize::<String>()
            .unwrap();
        assert_eq!(text, "{\"version\":1}");
        let removed = get_ipc_response(&window, request("stick_remove", local, serde_json::json!({ "stickId": id, "matchDir": dir, "fileNames": ["a1b2c3d4-manual-20261006T100000Z.json"] })))
            .expect("stick_remove")
            .deserialize::<u32>()
            .unwrap();
        assert_eq!(removed, 1);

        let any = serde_json::json!({ "stickId": id, "stickIds": [id], "matchDir": dir, "sourceFile": source, "destFile": "a1b2c3d4-latest.json", "fileName": "a1b2c3d4-latest.json", "fileNames": [], "verify": true });
        for url in ["http://192.168.1.20:5173/", "http://10.42.0.1:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in ["stick_list", "stick_mirror", "stick_list_backups", "stick_read", "stick_remove"] {
                let err = get_ipc_response(&window, request(cmd, url, any.clone()))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
        std::env::remove_var("OPENVOLLEY_STICK_ROOTS");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&stick);
    }

    /// The activity log files: the scoretable page appends JSON lines to
    /// today's file in the log folder; other origins may not.
    #[test]
    fn scoretable_page_may_append_activity_other_origins_may_not() {
        let _env = LOG_DIR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("ov-activity-ipc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::env::set_var("OPENVOLLEY_LOG_DIR", &root);

        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let body = serde_json::json!({ "lines": ["{\"kind\":\"app.start\"}"] });
        let res = get_ipc_response(&window, request("activity_append", "http://localhost:5173/", body.clone()));
        assert!(res.is_ok(), "localhost refused: {res:?}");
        let files: Vec<_> = std::fs::read_dir(&root).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert_eq!(files.len(), 1);
        assert!(files[0].starts_with("activity-") && files[0].ends_with(".jsonl"), "{files:?}");
        let bad = get_ipc_response(&window, request("activity_append", "http://localhost:5173/", serde_json::json!({ "lines": ["not json"] })));
        assert!(bad.is_err(), "an invalid line is refused");

        for url in ["http://192.168.1.20:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in ["activity_append", "activity_open_dir"] {
                let err = get_ipc_response(&window, request(cmd, url, body.clone()))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Diagnostics mode: the scoretable page appends JSON lines to
    /// diagnostics-<date>.jsonl in the log folder, reads them back and switches
    /// the native events; other origins may not.
    #[test]
    fn scoretable_page_may_write_diagnostics_other_origins_may_not() {
        let _env = LOG_DIR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("ov-diag-ipc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::env::set_var("OPENVOLLEY_LOG_DIR", &root);

        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let body = serde_json::json!({ "lines": ["{\"k\":\"page.load\",\"src\":\"page\"}"] });
        let n = get_ipc_response(&window, request("diagnostics_append", "http://localhost:5173/", body.clone()))
            .expect("localhost may append")
            .deserialize::<u32>()
            .unwrap();
        assert_eq!(n, 1);
        let files: Vec<_> = std::fs::read_dir(&root).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert!(files.iter().any(|f| f.starts_with("diagnostics-") && f.ends_with(".jsonl")), "{files:?}");
        let bad = get_ipc_response(&window, request("diagnostics_append", "http://localhost:5173/", serde_json::json!({ "lines": ["not json"] })));
        assert!(bad.is_err(), "an invalid line is refused");
        let text = get_ipc_response(&window, request("diagnostics_read", "http://localhost:5173/", serde_json::json!({})))
            .expect("localhost may read them back")
            .deserialize::<String>()
            .unwrap();
        assert!(text.contains("{\"k\":\"page.load\",\"src\":\"page\"}\n"), "{text}");
        let on = get_ipc_response(&window, request("diagnostics_native", "http://localhost:5173/", serde_json::json!({ "on": false })))
            .expect("localhost may switch the native events")
            .deserialize::<bool>()
            .unwrap();
        assert_eq!(on, crate::diagnostics::env_enabled());

        for url in ["http://192.168.1.20:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in ["diagnostics_append", "diagnostics_read", "diagnostics_native"] {
                let err = get_ipc_response(&window, request(cmd, url, serde_json::json!({ "lines": [], "on": true })))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A scoresheet window (window.open of /scoresheet/, label "popup-<n>",
    /// popups.rs) loads the same http://localhost origin as the scoretable,
    /// so only the capabilities naming "main" keep the backup and tablet-network
    /// commands from it. A later `"windows": ["*"]` or a new capability must fail here.
    #[test]
    fn scoresheet_windows_may_not_back_up() {
        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let label = crate::popups::next_popup_label();
        let popup = WebviewWindowBuilder::new(&app, label.as_str(), WebviewUrl::External("http://localhost:5173/scoresheet/".parse().unwrap()))
            .build()
            .unwrap();
        let body = serde_json::json!({
            "matchDir": "game7-match_1759740000000_ab12cd",
            "fileName": "20261006T100000.000Z-00001.json",
            "contents": "{}",
            "latest": true
        });
        for cmd in ["backup_info", "backup_write", "backup_list", "backup_remove", "backup_open_dir", "backup_pick_file", "backup_choose_dir", "backup_read",
                    "stick_list", "stick_mirror", "stick_list_backups", "stick_read", "stick_remove",
                    "activity_append", "activity_open_dir",
                    "diagnostics_append", "diagnostics_read", "diagnostics_native",
                    "hotspot_status", "hotspot_start", "hotspot_stop", "bluetooth_status", "bluetooth_start", "bluetooth_stop",
                    "firewall_status",
                    "app_page_state", "app_page_gone", "app_hide", "app_quit", "app_quit_ack",
                    "app_flush_done", "app_close_ack", "app_quit_cancel", "app_windows",
                    "update_status", "update_check_now", "update_install_now", "update_set_prefs"] {
            let err = get_ipc_response(&popup, request(cmd, "http://localhost:5173/scoresheet/?matchId=7", body.clone()))
                .expect_err(&format!("{cmd} from {label} must be refused"));
            assert!(err.to_string().contains("not allowed"), "{cmd} from {label}: refused by the ACL, got {err}");
        }
    }

    /// "Open file" / "Show in folder" after the scoresheet's Save PDF: the
    /// scoresheet window (popup-<n>) and the scoretable may ask for a download
    /// the app recorded, by its id; never another origin, and never a path.
    #[test]
    fn scoresheet_windows_may_open_their_downloads_only() {
        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let label = crate::popups::next_popup_label();
        let popup = WebviewWindowBuilder::new(&app, label.as_str(), WebviewUrl::External("http://localhost:5173/scoresheet/".parse().unwrap()))
            .build()
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let unknown = serde_json::json!({ "id": u64::MAX });
        for (window, url) in [(&popup, "http://localhost:5173/scoresheet/?matchId=7&action=save"), (&main, "http://localhost:5173/")] {
            for cmd in ["download_open", "download_reveal"] {
                // through the ACL into the command, which knows no such download
                let err = get_ipc_response(window, request(cmd, url, unknown.clone()))
                    .expect_err(&format!("{cmd}: an unknown id is refused"));
                assert!(err.to_string().contains("unknown download"), "{cmd} from {url}: refused by the command, got {err}");
            }
        }
        // a path instead of an id never reaches a file
        let err = get_ipc_response(&popup, request("download_open", "http://localhost:5173/scoresheet/", serde_json::json!({ "path": "/etc/passwd" })))
            .expect_err("a path is not an id");
        assert!(!err.to_string().contains("not allowed"), "reached the command (bad arguments): {err}");
        // a tablet on the LAN, another site, a look-alike host: the ACL refuses
        for url in ["http://192.168.1.20:5173/scoresheet/", "https://example.com/", "http://localhost.evil.com:5173/"] {
            for cmd in ["download_open", "download_reveal"] {
                let err = get_ipc_response(&popup, request(cmd, url, unknown.clone()))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
        // a window that is neither the scoretable nor a scoresheet window
        let other = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let err = get_ipc_response(&other, request("download_open", "http://localhost:5173/", unknown.clone()))
            .expect_err("download_open from an unnamed window must be refused");
        assert!(err.to_string().contains("not allowed"), "got {err}");
    }

    /// Close to tray / quit: the scoretable page reports its state; a tablet,
    /// another site or a look-alike host may not hide or quit the app.
    #[test]
    fn only_the_scoretable_page_may_hide_or_quit_the_app() {
        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();

        let state = serde_json::json!({ "handler": "h1", "labels": { "show": "OpenVolley anzeigen" }, "live": "official" });
        let info = get_ipc_response(&window, request("app_page_state", "http://localhost:5173/", state.clone()))
            .expect("the scoretable page reports its state")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(info["tray"], false, "no tray icon in the mock app");
        // the page's handler goes away (error screen) and takes a quit request
        get_ipc_response(&window, request("app_quit_ack", "http://localhost:5173/", serde_json::json!({})))
            .expect("the scoretable page acknowledges a quit request");
        // the OS ends the app: the page says its last files are written
        get_ipc_response(&window, request("app_flush_done", "http://localhost:5173/", serde_json::json!({})))
            .expect("the scoretable page says its last files are written");
        get_ipc_response(&window, request("app_page_gone", "http://localhost:5173/", serde_json::json!({ "handler": "h1" })))
            .expect("the scoretable page says its handler is gone");
        // Keep running: the scoresheet windows hidden with it come back
        get_ipc_response(&window, request("app_quit_cancel", "http://localhost:5173/", serde_json::json!({})))
            .expect("the scoretable page says the quit was cancelled");

        // the quit question lists the other app windows (the scoresheets), hidden ones too
        let none = get_ipc_response(&window, request("app_windows", "http://localhost:5173/", serde_json::json!({})))
            .expect("app_windows from the scoretable page")
            .deserialize::<Vec<String>>()
            .unwrap();
        assert!(none.is_empty(), "no scoresheet window yet: {none:?}");
        for _ in 0..2 {
            let label = crate::popups::next_popup_label();
            let popup = WebviewWindowBuilder::new(&app, label.as_str(), WebviewUrl::External("http://localhost:5173/scoresheet/".parse().unwrap()))
                .build()
                .unwrap();
            let _ = popup.hide();
        }
        let windows = get_ipc_response(&window, request("app_windows", "http://localhost:5173/", serde_json::json!({})))
            .expect("app_windows from the scoretable page")
            .deserialize::<Vec<String>>()
            .unwrap();
        assert_eq!(windows.len(), 2, "both scoresheet windows, not the scoretable: {windows:?}");

        for url in ["http://192.168.1.20:5173/", "http://10.42.0.1:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in ["app_page_state", "app_page_gone", "app_hide", "app_quit", "app_quit_ack", "app_flush_done", "app_close_ack", "app_quit_cancel", "app_windows"] {
                let err = get_ipc_response(&window, request(cmd, url, state.clone()))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
    }

    /// Updates: the scoretable page reads the status, asks for a check,
    /// changes the settings and asks to restart (refused by the Rust gate
    /// while the page has not reported itself); the updater plugin's own
    /// commands (download, install) are granted to no window at all.
    #[test]
    fn only_the_scoretable_page_may_ask_for_updates_and_never_through_the_plugin() {
        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();
        let local = "http://localhost:5173/";
        let status = get_ipc_response(&window, request("update_status", local, serde_json::json!({})))
            .expect("update_status from the scoretable page")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(status["kind"], "unsupported", "a test build has no bundle type: got {status}");
        // the app's version (tauri config "version": OpenVolley's package.json,
        // OpenBeach's own), not the crate's
        assert_eq!(status["current"], app.package_info().version.to_string());
        assert_eq!(status["autoCheck"], true);
        get_ipc_response(&window, request("update_check_now", local, serde_json::json!({ "reason": "manual" })))
            .expect("update_check_now from the scoretable page");
        let prefs = get_ipc_response(&window, request("update_set_prefs", local, serde_json::json!({ "autoInstall": false })))
            .expect("update_set_prefs from the scoretable page")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!((prefs["autoCheck"].as_bool(), prefs["autoInstall"].as_bool()), (Some(true), Some(false)));
        // reaches the command; its gate refuses (the page never reported itself)
        let err = get_ipc_response(&window, request("update_install_now", local, serde_json::json!({})))
            .expect_err("no restart while the page is not ready");
        assert_eq!(err["code"], "blocked", "got {err}");
        assert_eq!(err["blockers"][0]["kind"], "pageNotReady", "got {err}");

        let plugin = ["plugin:updater|check", "plugin:updater|download", "plugin:updater|install", "plugin:updater|download_and_install"];
        for cmd in plugin {
            let err = get_ipc_response(&window, request(cmd, local, serde_json::json!({})))
                .expect_err(&format!("{cmd} must be refused even to the scoretable page"));
            assert!(err.to_string().contains("not allowed"), "{cmd}: refused by the ACL, got {err}");
        }
        let ours = ["update_status", "update_check_now", "update_install_now", "update_set_prefs"];
        for url in ["http://192.168.1.20:5173/", "http://10.42.0.1:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in ours.iter().chain(plugin.iter()) {
                let err = get_ipc_response(&window, request(cmd, url, serde_json::json!({})))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
    }

    #[test]
    fn only_the_scoretable_page_may_start_a_tablet_network() {
        let app = super::with_app_commands(mock_builder())
            .build(tauri::generate_context!())
            .expect("mock app");
        super::grant_own_origin(&app, 5173).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External("http://localhost:5173/".parse().unwrap()))
            .build()
            .unwrap();

        // the scoretable page reaches the command; bad input is refused by the
        // command itself (strict checks), before any system call
        let pass = "x".repeat(8);
        let bad = serde_json::json!({ "ssid": "x;$(reboot)", "password": pass });
        let err = get_ipc_response(&window, request("hotspot_start", "http://localhost:5173/", bad.clone()))
            .expect_err("invalid name refused");
        assert_eq!(err["code"], "invalid-credentials", "got {err}");
        let half = serde_json::json!({ "ssid": "OpenVolley-AB12" });
        let err = get_ipc_response(&window, request("hotspot_start", "http://localhost:5173/", half))
            .expect_err("name without password refused");
        assert_eq!(err["code"], "invalid-credentials", "got {err}");

        // the firewall check answers the scoretable page (off Windows: nothing to check)
        let fw = get_ipc_response(&window, request("firewall_status", "http://localhost:5173/", serde_json::json!({})))
            .expect("firewall_status from the scoretable page")
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(fw["supported"], cfg!(windows), "got {fw}");
        assert!(fw.get("ready").is_some(), "got {fw}");

        // a tablet on the LAN, another site, a look-alike host: the ACL refuses
        let cmds = ["hotspot_status", "hotspot_start", "hotspot_stop", "bluetooth_status", "bluetooth_start", "bluetooth_stop", "firewall_status"];
        for url in ["http://192.168.1.20:5173/", "http://10.42.0.1:5173/", "https://example.com/", "http://localhost.evil.com:5173/", "http://localhost:5174/", "http://localhost:3000/"] {
            for cmd in cmds {
                let err = get_ipc_response(&window, request(cmd, url, bad.clone()))
                    .expect_err(&format!("{cmd} from {url} must be refused"));
                assert!(err.to_string().contains("not allowed"), "{cmd} from {url}: refused by the ACL, got {err}");
            }
        }
    }
}
