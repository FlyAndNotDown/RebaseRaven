use super::event::Category;
use regex::Regex;
use std::borrow::Cow;
use std::fmt::{self, Write};
use std::process::{Command, ExitStatus, Output};
use std::sync::OnceLock;

pub(super) const OUTPUT_BYTES: usize = 256 * 1024;

#[derive(Clone, Copy, Default)]
pub struct CommandOutput<'a> {
    pub status: Option<ExitStatus>,
    pub stdout: &'a [u8],
    pub stderr: &'a [u8],
}
impl<'a> From<&'a Output> for CommandOutput<'a> {
    fn from(output: &'a Output) -> Self {
        Self {
            status: Some(output.status),
            stdout: &output.stdout,
            stderr: &output.stderr,
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum OutputFormat {
    Text,
    NullTerminated,
    Fields,
}

impl OutputFormat {
    fn from_args(args: &[&str]) -> Self {
        for arg in args.iter().take_while(|arg| **arg != "--") {
            if arg.starts_with("--format=") || arg.starts_with("--pretty=") {
                return Self::Fields;
            }
            if matches!(*arg, "-z" | "--null") {
                return Self::NullTerminated;
            }
        }
        Self::Text
    }
}

#[derive(Clone, Debug)]
pub(super) struct CommandReport {
    invocation: String,
    status: Option<ExitStatus>,
    stdout: Option<String>,
    pub(super) stderr: Option<String>,
    credentials: bool,
    format: OutputFormat,
    cwd: Option<String>,
}
impl CommandReport {
    pub(super) fn new(category: Category, args: &[&str], output: CommandOutput<'_>) -> Self {
        let program = match category {
            Category::Git => "git",
            Category::P4 => "p4",
            _ => unreachable!("VCS command category"),
        };
        Self::with_program(program, args, output)
    }

    fn with_program(program: &str, args: &[&str], output: CommandOutput<'_>) -> Self {
        let credentials = args
            .iter()
            .any(|arg| matches!(*arg, "login" | "passwd" | "tickets" | "credential"));
        let mut report = Self {
            invocation: invocation(program, args),
            status: output.status,
            stdout: None,
            stderr: None,
            credentials,
            format: OutputFormat::from_args(args),
            cwd: None,
        };
        report.set_output(output);
        report
    }
    pub(super) fn for_command(command: &Command) -> Self {
        let arguments: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        let args: Vec<_> = arguments.iter().map(|arg| arg.as_ref()).collect();
        let mut report = Self::with_program(
            &command.get_program().to_string_lossy(),
            &args,
            CommandOutput::default(),
        );
        report.cwd = command
            .get_current_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .or_else(|| {
                std::env::current_dir()
                    .ok()
                    .map(|dir| dir.to_string_lossy().into_owned())
            });
        report
    }
    pub(super) fn set_output(&mut self, output: CommandOutput<'_>) {
        self.status = output.status;
        if self.credentials {
            self.stdout = (!output.stdout.is_empty()).then(|| "[credential output omitted]".into());
            self.stderr = (!output.stderr.is_empty()).then(|| "[credential output omitted]".into());
        } else {
            self.stdout = format_excerpt(output.stdout, self.format);
            self.stderr = excerpt(output.stderr);
        }
    }
    pub(super) fn has_context(&self) -> bool {
        self.cwd.is_some()
    }

    pub(super) fn write_context(&self, log: &mut impl Write) -> fmt::Result {
        write_detail(log, "Command", &self.invocation)?;
        if let Some(cwd) = &self.cwd {
            let path = redact(cwd).replace('\r', "\\r").replace('\n', "\\n");
            write_detail(log, "Working directory", &path)?;
        }
        Ok(())
    }
    pub(super) fn write_exit(&self, line: &mut impl Write) -> fmt::Result {
        if let Some(status) = self.status {
            if let Some(code) = status.code() {
                if code != 0 {
                    write!(line, " (exit code {code})")?;
                }
            } else {
                write!(line, " ({status})")?;
            }
        }
        Ok(())
    }
    pub(super) fn write_output(&self, log: &mut impl Write) -> fmt::Result {
        for (stream, output) in [("Standard error", &self.stderr), ("Output", &self.stdout)] {
            if let Some(output) = output {
                write_detail(log, stream, output)?;
            }
        }
        Ok(())
    }
}

fn write_argument(out: &mut String, value: &str) {
    if value.is_empty()
        || value
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, '"' | '\'' | '\\'))
    {
        write!(out, "{value:?}").expect("writing to a string");
    } else {
        out.push_str(value);
    }
}

fn invocation(program: &str, args: &[&str]) -> String {
    let mut out = String::new();
    write_argument(&mut out, &redact(program));
    let mut secret = false;
    for arg in args {
        let value = if secret {
            "[redacted]".to_owned()
        } else {
            redact(arg)
        };
        out.push(' ');
        write_argument(&mut out, &value);
        secret = matches!(*arg, "-P" | "--password" | "--token" | "--access-token");
        if out.len() > 8 * 1024 {
            out.truncate(out.floor_char_boundary(8 * 1024));
            out.push_str(" [remaining arguments exceed log limit]");
            break;
        }
    }
    out
}

pub(super) fn write_detail(log: &mut impl Write, label: &str, output: &str) -> fmt::Result {
    const MAX_LINES: usize = 4000;
    let count = output.lines().count();
    let mut first = true;
    for (index, line) in output.lines().enumerate() {
        if count > MAX_LINES && index == MAX_LINES / 2 {
            writeln!(log, "        [{} output lines omitted]", count - MAX_LINES)?;
        }
        if count > MAX_LINES && index >= MAX_LINES / 2 && index < count - MAX_LINES / 2 {
            continue;
        }
        let mut rest = line;
        loop {
            let stop = if rest.len() <= 2000 {
                rest.len()
            } else {
                rest.char_indices()
                    .nth(2000)
                    .map_or(rest.len(), |(index, _)| index)
            };
            if first {
                writeln!(log, "    {label}: {}", &rest[..stop])?;
                first = false;
            } else {
                writeln!(log, "        {}", &rest[..stop])?;
            }
            rest = &rest[stop..];
            if rest.is_empty() {
                break;
            }
        }
    }
    Ok(())
}

pub(super) fn excerpt(bytes: &[u8]) -> Option<String> {
    format_excerpt(bytes, OutputFormat::Text)
}

fn format_excerpt(bytes: &[u8], format: OutputFormat) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let has_null = bytes.contains(&0);
    if has_null && std::str::from_utf8(bytes).is_err() {
        return Some(format!("Binary output omitted ({} bytes).", bytes.len()));
    }
    let mut text = if bytes.len() > OUTPUT_BYTES {
        let half = OUTPUT_BYTES / 2;
        Cow::Owned(format!(
            "{}\n[{} output bytes omitted]\n{}",
            String::from_utf8_lossy(&bytes[..half]),
            bytes.len() - OUTPUT_BYTES,
            String::from_utf8_lossy(&bytes[bytes.len() - half..])
        ))
    } else {
        String::from_utf8_lossy(bytes)
    };
    // Translate Git's record and field separators only in the diagnostic copy.
    if has_null {
        let separator = match format {
            OutputFormat::NullTerminated => "\n",
            OutputFormat::Fields => "\t",
            OutputFormat::Text => "\\0",
        };
        text = Cow::Owned(text.replace('\0', separator));
    }
    if matches!(format, OutputFormat::Fields) {
        text = Cow::Owned(text.replace('\x1f', "\t").replace('\x1e', "\n"));
    }
    if text.contains('\r') {
        text = Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"));
    }
    Some(redact(&text))
}

fn clean_terminal_text(value: &str) -> Cow<'_, str> {
    static ESCAPE: OnceLock<Regex> = OnceLock::new();
    static CONTROL: OnceLock<Regex> = OnceLock::new();

    let escape = ESCAPE.get_or_init(|| {
        Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]").expect("valid terminal escape pattern")
    });
    let control = CONTROL.get_or_init(|| {
        Regex::new(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
            .expect("valid control character pattern")
    });
    let cleaned = escape.replace_all(value, "");
    if !control.is_match(&cleaned) {
        return cleaned;
    }
    let mut escaped = String::with_capacity(cleaned.len());
    for character in cleaned.chars() {
        if character.is_control() && !matches!(character, '\n' | '\r' | '\t') {
            write!(escaped, "\\x{:02x}", character as u32).expect("writing to a string");
        } else {
            escaped.push(character);
        }
    }
    Cow::Owned(escaped)
}

pub(super) fn redact(value: &str) -> String {
    static AUTH: OnceLock<Regex> = OnceLock::new();
    static ASSIGNMENT: OnceLock<Regex> = OnceLock::new();
    static TOKEN: OnceLock<Regex> = OnceLock::new();

    let cleaned = clean_terminal_text(value);
    if cleaned.contains("PRIVATE KEY-----") {
        return "[private key output omitted]".to_owned();
    }
    let cleaned = crate::error::redact_credentials(&cleaned);
    let auth = AUTH.get_or_init(|| {
        Regex::new(r#"(?i)\b((?:proxy-)?authorization["']?\s*[:=]\s*|bearer[ \t]+)[^\r\n]+"#)
            .expect("valid authorization pattern")
    });
    let cleaned = auth.replace_all(&cleaned, "${1}[redacted]");
    let assignment = ASSIGNMENT.get_or_init(|| {
        Regex::new(r#"(?i)\b((?:p4passwd|password|passwd|passphrase|(?:access[_-]?|private[_-]?)?token|api[_-]?key|secret|cookie)\b["']?\s*[:=]\s*)[^\r\n]+"#)
            .expect("valid secret assignment pattern")
    });
    let cleaned = assignment.replace_all(&cleaned, "${1}[redacted]");
    let token = TOKEN.get_or_init(|| {
        Regex::new(r"\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+)\b")
            .expect("valid token pattern")
    });
    token.replace_all(&cleaned, "[redacted]").into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "local diagnostic formatting throughput measurement"]
    fn bench_diagnostic_output() {
        for (name, format, row) in [
            (
                "status",
                OutputFormat::NullTerminated,
                " M src/project/feature.rs\0",
            ),
            (
                "history",
                OutputFormat::Fields,
                "abcd1234\x1fExample author\x1fSubject line\x1e",
            ),
            (
                "patch",
                OutputFormat::Text,
                "+    let example = value.to_owned();\n",
            ),
        ] {
            let mut input = row.repeat(OUTPUT_BYTES / row.len() - 1);
            input.push_str("token=sample\n");
            let start = std::time::Instant::now();
            for _ in 0..10 {
                let text = format_excerpt(input.as_bytes(), format).unwrap();
                assert!(text.ends_with("token=[redacted]\n"));
                std::hint::black_box(text);
            }
            eprintln!("Format 10 {name} excerpts: {:?}", start.elapsed());
        }
    }

    #[test]
    fn terminal_formatting_cannot_split_redaction_markers() {
        assert_eq!(
            redact("PRIVATE \x1b[32mKEY-----\x1b[0m\nsample"),
            "[private key output omitted]"
        );
        assert_eq!(redact("to\x1b[32mken\x1b[0m=sample"), "token=[redacted]");
        assert_eq!(redact("name\t\u{0085}🦀\n"), "name\t\\x85🦀\n");
    }

    #[test]
    fn diagnostic_fields_and_crlf_are_normalized_before_redaction() {
        let bytes = b"abcd\x1fsubject\r\nstatus\x1esecret=sample\rnext\0";
        assert_eq!(
            format_excerpt(bytes, OutputFormat::Fields).as_deref(),
            Some("abcd\tsubject\nstatus\nsecret=[redacted]\nnext\t")
        );
    }

    #[test]
    fn reports_paths_arguments_and_text_output_without_hiding_normal_project_details() {
        let report = CommandReport::new(
            Category::Git,
            &["diff", "--", "src/main.rs"],
            CommandOutput {
                stdout: b"+ println!(\"hello\");\n",
                stderr: b"warning: example\n",
                status: None,
            },
        );
        assert!(report.invocation.contains("src/main.rs"));
        assert!(report.stdout.as_deref().unwrap().contains("println!"));
        let mut command = Command::new("git");
        command
            .current_dir("/work/project")
            .args(["remote", "get-url", "origin"]);
        let report = CommandReport::for_command(&command);
        assert_eq!(report.cwd.as_deref(), Some("/work/project"));
        assert!(report.invocation.contains("get-url"));
        assert_eq!(
            redact("https://example.test/repo?ref=main"),
            "https://example.test/repo?ref=main"
        );
        assert_eq!(redact(&"a".repeat(64)), "a".repeat(64));
        assert_eq!(
            redact("commit\u{1f}author\u{1e}body"),
            r"commit\x1fauthor\x1ebody"
        );
    }
    #[test]
    fn structured_git_output_uses_readable_records_and_fields() {
        let render = |args: &[&str], stdout: &[u8]| {
            CommandReport::new(
                Category::Git,
                args,
                CommandOutput {
                    stdout,
                    ..Default::default()
                },
            )
            .stdout
            .unwrap()
        };
        assert_eq!(
            render(&["status", "-z"], b" M first\0?? second\0"),
            " M first\n?? second\n"
        );
        assert_eq!(
            render(
                &["log", "--format=%h%x1f%s"],
                b"abcd\x1fsubject\x1edetails\0token=sample"
            ),
            "abcd\tsubject\ndetails\ttoken=[redacted]"
        );
        assert_eq!(render(&["show", "--", "-z"], b"literal\0"), r"literal\0");
        assert_eq!(
            render(&["show"], b"\xff\0"),
            "Binary output omitted (2 bytes)."
        );
    }

    #[test]
    fn only_credentials_are_masked_in_commands_and_output() {
        let report = CommandReport::new(
            Category::P4,
            &[
                "-p",
                "ssl:example.test:1666",
                "-P",
                "sample-password",
                "info",
            ],
            CommandOutput::default(),
        );
        assert!(report.invocation.contains("ssl:example.test:1666"));
        assert!(!report.invocation.contains("sample-password"));
        let text=redact("https://user:sample-password@example.test/repo?token=sample-token\nAuthorization: Bearer sample-header\nP4PASSWD=sample-secret");
        for secret in [
            "sample-password",
            "sample-token",
            "sample-header",
            "sample-secret",
        ] {
            assert!(!text.contains(secret));
        }
        let report = CommandReport::new(
            Category::P4,
            &["login", "-p"],
            CommandOutput {
                stdout: b"sample-ticket",
                ..Default::default()
            },
        );
        assert!(!report.stdout.unwrap().contains("sample-ticket"));
    }
    #[test]
    fn long_lines_and_oversized_output_remain_explicit_and_exportable() {
        let text = excerpt(&vec![b'x'; OUTPUT_BYTES * 2]).unwrap();
        assert!(text.contains("output bytes omitted"));
        let mut lines = String::new();
        write_detail(&mut lines, "stdout", &"x".repeat(50_000)).unwrap();
        assert!(lines.lines().all(|line| line.len() < 16 * 1024));
        let output = "x\n".repeat(OUTPUT_BYTES / 2) + "final error\n";
        let mut lines = String::new();
        write_detail(&mut lines, "stdout", &output).unwrap();
        assert!(lines.len() < 1024 * 1024);
        assert!(lines.contains("output lines omitted"));
        assert!(lines.ends_with("final error\n"));
    }
}
