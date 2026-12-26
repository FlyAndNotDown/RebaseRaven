//! Keep edits with Git's paused interactive rebase. Git removes its state
//! directory on completion or abort. Only message data survives a restart.

use super::*;
use std::io::{BufReader, BufWriter, Write};

const PLAN: &str = "rebase-merge/rebaseraven-messages.json";

#[derive(Default, Serialize, serde::Deserialize)]
struct Messages {
    drafts: Vec<String>,
    commands: HashMap<String, usize>,
}

impl Messages {
    fn from_steps(steps: &[RebaseStep]) -> Self {
        let mut plan = Self::default();
        let mut squash = None;
        for step in steps {
            let action = step.action.trim().to_ascii_lowercase();
            let draft = match action.as_str() {
                "reword" | "squash" => {
                    let index = plan.drafts.len();
                    plan.drafts.push(step.message.trim().to_owned());
                    squash = (action == "squash").then_some(index);
                    index
                }
                // Git may request a combined message at a trailing fixup.
                "fixup" => match squash {
                    Some(index) => index,
                    None => continue,
                },
                "drop" => continue,
                _ => {
                    squash = None;
                    continue;
                }
            };
            plan.commands
                .insert(format!("{action}-{}", step.id.trim()), draft);
        }
        plan
    }
}

pub(super) fn save_on_pause(repo: &Repository, steps: &[RebaseStep]) -> AppResult<()> {
    let dir = repo.path().join("rebase-merge");
    if !dir.join("interactive").is_file() {
        return Ok(());
    }
    let plan = Messages::from_steps(steps);
    if !plan.drafts.is_empty() {
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        {
            let mut writer = BufWriter::new(&mut file);
            serde_json::to_writer(&mut writer, &plan).map_err(std::io::Error::other)?;
            writer.flush()?;
        }
        file.persist_noclobber(repo.path().join(PLAN))
            .map_err(|err| err.error)?;
    }
    Ok(())
}

fn load(repo: &Repository) -> AppResult<Option<Messages>> {
    let path = repo.path().join(PLAN);
    match path.symlink_metadata() {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err.into()),
        Ok(meta) if !meta.is_file() => {
            return Err(AppError::msg("Invalid saved rebase messages"));
        }
        Ok(_) => {}
    }
    serde_json::from_reader(BufReader::new(fs::File::open(path)?))
        .map(Some)
        .map_err(|_| AppError::msg("Could not read the saved rebase messages"))
}

fn stopped_id(repo: &Repository) -> Option<String> {
    let text = fs::read_to_string(repo.path().join("rebase-merge/stopped-sha")).ok()?;
    let id = text.trim();
    is_full_oid(id).then(|| id.to_owned())
}

pub(super) fn paused_message(repo: &Repository) -> Option<String> {
    let id = stopped_id(repo)?;
    let messages = load(repo).ok()??;
    let index = ["reword", "squash", "fixup"]
        .iter()
        .find_map(|action| messages.commands.get(&format!("{action}-{id}")))?;
    messages.drafts.get(*index).cloned()
}

pub(super) fn editor(
    repo: &Repository,
    edited: Option<&str>,
) -> AppResult<Option<(tempfile::TempDir, String)>> {
    let Some(messages) = load(repo)? else {
        return Ok(None);
    };
    let stopped = stopped_id(repo);
    let scratch = tempfile::Builder::new()
        .prefix("rebaseraven-rebase-")
        .tempdir()?;
    let mut originals = HashMap::new();
    for (key, index) in messages.commands {
        let (_, id) = key
            .split_once('-')
            .filter(|(action, id)| {
                matches!(*action, "reword" | "squash" | "fixup") && is_full_oid(id)
            })
            .ok_or_else(|| AppError::msg("Invalid saved rebase command"))?;
        let path = scratch.path().join(&key);
        let message = messages
            .drafts
            .get(index)
            .ok_or_else(|| AppError::msg("Missing a saved rebase message"))?;
        if let Some(manual) = edited.filter(|_| stopped.as_deref() == Some(id)) {
            fs::write(path, format!("{manual}\n"))?;
            continue;
        }
        if let Some(original) = originals.get(&index) {
            if fs::hard_link(original, &path).is_ok() {
                continue;
            }
        }
        fs::write(&path, format!("{message}\n"))?;
        originals.insert(index, path);
    }
    // A continuation can invoke the editor for the stopped commit, whereas
    // a skip never does. Select by the command Git actually put in "done".
    let command = write_editor(
        scratch.path(),
        "resume-editor",
        r#"done_file="$(dirname "$1")/rebase-merge/done"
line=$(tail -n 1 "$done_file")
action=${line%% *}
rest=${line#* }
id=${rest%% *}
case "$action" in reword|squash|fixup) ;; *) exit 0;; esac
case "$id" in ''|*[!0-9a-fA-F]*) exit 0;; esac
if [ -f "$dir/$action-$id" ]; then cp "$dir/$action-$id" "$1"; fi"#,
        r#"$done = Join-Path ([IO.Path]::GetDirectoryName($dest)) 'rebase-merge\done'
$line = Get-Content -LiteralPath $done -Tail 1
if ($line -match '^(reword|squash|fixup) ([0-9a-f]+)( |$)') {
    $src = Join-Path $PSScriptRoot ($Matches[1] + '-' + $Matches[2])
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $dest -Force }
}"#,
    )?;
    Ok(Some((scratch, command)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixups_share_one_squash_draft_until_the_next_commit() {
        let step = |number: usize, action: &str, message: &str| RebaseStep {
            id: format!("{number:040x}"),
            action: action.into(),
            message: message.into(),
        };
        let mut steps = vec![step(0, "pick", ""), step(1, "squash", "combined")];
        steps.extend((2..1002).map(|number| step(number, "fixup", "")));
        steps.push(step(1002, "drop", ""));
        steps.push(step(1003, "fixup", ""));
        steps.push(step(1004, "pick", ""));
        steps.push(step(1005, "fixup", ""));
        let plan = Messages::from_steps(&steps);
        assert_eq!(plan.drafts, ["combined"]);
        assert_eq!(plan.commands.len(), 1002);
        assert_eq!(plan.commands[&format!("fixup-{:040x}", 1003)], 0);
        assert!(!plan.commands.contains_key(&format!("fixup-{:040x}", 1005)));
    }
}
