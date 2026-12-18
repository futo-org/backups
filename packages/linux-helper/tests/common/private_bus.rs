use std::io::{BufRead, BufReader};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::Notify;

pub static CHILD_PROCESSES: Mutex<()> = Mutex::new(());

#[derive(Default)]
pub struct TestAuthority {
    pub action: &'static str,
    pub authorized: bool,
    pub wait_for_reply: Option<(Arc<Notify>, Arc<Notify>)>,
    pub checks: Arc<Mutex<Vec<String>>>,
    pub cancellations: Arc<Mutex<Vec<String>>>,
}

#[zbus::interface(name = "org.freedesktop.PolicyKit1.Authority")]
impl TestAuthority {
    async fn check_authorization(
        &self,
        _subject: (&str, std::collections::HashMap<&str, zbus::Variant<'_>>),
        action: &str,
        _details: std::collections::HashMap<&str, &str>,
        _flags: u32,
        cancellation_id: &str,
    ) -> (bool, bool, std::collections::HashMap<String, String>) {
        self.checks.lock().unwrap_or_else(|error| error.into_inner()).push(cancellation_id.to_owned());
        if let Some((entered, reply)) = &self.wait_for_reply {
            entered.notify_one();
            reply.notified().await;
        }
        (self.authorized && action == self.action, false, Default::default())
    }

    fn cancel_check_authorization(&self, cancellation_id: &str) {
        self.cancellations.lock().unwrap_or_else(|error| error.into_inner()).push(cancellation_id.to_owned());
    }
}

pub struct PrivateBus {
    root: PathBuf,
    daemon: Option<Child>,
    address: String,
    _children: MutexGuard<'static, ()>,
}

impl PrivateBus {
    pub fn start() -> Self {
        let id = crate::journal::new_job_id().unwrap();
        let root = std::env::temp_dir().join(format!("futo-helper-bus-{id}"));
        std::fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let children = CHILD_PROCESSES.lock().unwrap_or_else(|error| error.into_inner());
        let mut bus = Self { root, daemon: None, address: String::new(), _children: children };
        let config = bus.path("bus.conf");
        std::fs::write(
            &config,
            format!(
                r#"<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
  "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:abstract=futo-helper-bus-{id}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow user="*"/>
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
  <limit name="max_message_unix_fds">3</limit>
</busconfig>"#
            ),
        )
        .unwrap();
        bus.daemon = Some(
            Command::new("dbus-daemon")
                .arg(format!("--config-file={}", config.display()))
                .args(["--nofork", "--print-address"])
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let stdout = bus.daemon.as_mut().unwrap().stdout.take().unwrap();
        bus.address = BufReader::new(stdout).lines().next().expect("private bus address").unwrap();
        bus
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    pub fn address(&self) -> &str {
        &self.address
    }
}

impl Drop for PrivateBus {
    fn drop(&mut self) {
        if let Some(daemon) = &mut self.daemon {
            let _ = daemon.kill();
            let _ = daemon.wait();
        }
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
