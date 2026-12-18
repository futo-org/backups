use std::process::{Command, Stdio};

use crate::constants::TOOL_PATH;

pub fn run<S: AsRef<std::ffi::OsStr>>(program: &str, args: &[S]) -> Result<String, String> {
    let output = crate::reaper::spawn(
        Command::new(program)
            .args(args)
            .env_clear()
            .env("PATH", TOOL_PATH)
            .env("LC_ALL", "C")
            .env("LVM_SUPPRESS_FD_WARNINGS", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )
    .and_then(|(child, _registration)| child.wait_with_output())
    .map_err(|error| format!("{program}: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("{program} failed ({}): {}", output.status, stderr.trim()));
    }
    String::from_utf8(output.stdout).map_err(|_| format!("{program} printed invalid UTF-8"))
}
