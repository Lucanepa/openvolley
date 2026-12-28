//! Other systems (macOS): Apple gives apps no way to create a Wi-Fi ("There's
//! no supported way to do this", developer.apple.com/forums/thread/759297).
//! "Start" opens the system's Sharing settings, where the scorer switches
//! Internet Sharing on; its network is then found by its bridge (netifs.rs)
//! and shown like any hotspot the system runs (`external`).

use super::{BluetoothStatus, Credentials, HotspotStatus, NetError};
use tauri::{AppHandle, Runtime};

/// System Settings > General > Sharing.
const SHARING_SETTINGS: &str = "x-apple.systempreferences:com.apple.Sharing-Settings.extension";

#[derive(Default)]
pub struct Inner;

impl Inner {
    pub fn running(&self) -> bool {
        false
    }
}

/// Internet Sharing's network, when it is on.
fn sharing(list: Vec<crate::netifs::NetIf>) -> HotspotStatus {
    let on = list.into_iter().find(|n| n.kind == crate::netifs::IfKind::Hotspot);
    HotspotStatus {
        supported: true,
        method: Some("internet-sharing"),
        active: on.is_some(),
        // always: the system's own network, never this run's name / password
        external: true,
        gateway_ip: on.as_ref().map(|n| n.ip.clone()),
        interface: on.map(|n| n.name),
        ..Default::default()
    }
}

pub async fn hotspot_status(_inner: &mut Inner) -> HotspotStatus {
    if cfg!(target_os = "macos") {
        return sharing(crate::netifs::tablet_interfaces());
    }
    HotspotStatus { reason: Some("unsupported-os"), ..Default::default() }
}

/// macOS: open the settings page, the scorer does the rest there.
pub async fn hotspot_start(_inner: &mut Inner, _c: &Credentials) -> Result<(), NetError> {
    if !cfg!(target_os = "macos") {
        return Err(NetError::new("unsupported-os", ""));
    }
    let failed = |e: String| NetError::new("settings-not-opened", e);
    let done = crate::popups::system_open_command(SHARING_SETTINGS).status().map_err(|e| failed(e.to_string()))?;
    if done.success() { Ok(()) } else { Err(failed(done.to_string())) }
}

pub async fn hotspot_stop(_inner: &mut Inner) -> Result<(), NetError> {
    Ok(())
}

pub async fn bluetooth_status(_inner: &mut Inner) -> BluetoothStatus {
    BluetoothStatus { reason: Some("unsupported-os"), ..Default::default() }
}

pub async fn bluetooth_start(_inner: &mut Inner) -> Result<(), NetError> {
    Err(NetError::new("unsupported-os", ""))
}

pub async fn bluetooth_stop(_inner: &mut Inner) -> Result<(), NetError> {
    Ok(())
}

pub fn recover<R: Runtime>(_app: &AppHandle<R>) {}

pub fn recover_now() {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netifs::{IfKind, NetIf};

    #[test]
    fn internet_sharing_shows_as_the_systems_hotspot() {
        let n = |name: &str, ip: &str, kind| NetIf { name: name.into(), ip: ip.into(), kind };
        let off = sharing(vec![n("en0", "192.168.1.5", IfKind::Ethernet)]);
        assert!(off.supported && !off.active && off.gateway_ip.is_none());
        let on = sharing(vec![n("bridge100", "192.168.2.1", IfKind::Hotspot), n("en0", "192.168.1.5", IfKind::Ethernet)]);
        assert!(on.active && on.external);
        assert_eq!(on.gateway_ip.as_deref(), Some("192.168.2.1"));
    }
}
