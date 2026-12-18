// Minimal supervisor boundary: start a peer with inherited stdio and mirror its exit status.
// Standard library only. The benchmark compiles this with: rustc --edition=2021 -O supervisor.rs -o <temp>/supervisor-rust
use std::env;
use std::os::unix::process::ExitStatusExt;
use std::process::{Command, Stdio};

fn main() {
    let mut args = env::args_os().skip(1);
    let program = match args.next() {
        Some(program) => program,
        None => {
            eprintln!("usage: supervisor-rust <program> [args...]");
            std::process::exit(64);
        }
    };
    let rest: Vec<_> = args.collect();
    let mut child = match Command::new(&program)
        .args(&rest)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            eprintln!(
                "supervisor-rust: could not start {}: {}",
                program.to_string_lossy(),
                error
            );
            std::process::exit(127);
        }
    };
    match child.wait() {
        Ok(status) => match status.code() {
            Some(code) => std::process::exit(code),
            None => std::process::exit(128 + status.signal().unwrap_or(0)),
        },
        Err(error) => {
            eprintln!("supervisor-rust: wait failed: {}", error);
            std::process::exit(1);
        }
    }
}
