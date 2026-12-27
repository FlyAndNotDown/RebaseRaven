use super::*;

pub(super) const IDENTITY_PATTERN: &str = r"^(user\.name|user\.email)$";

fn read_identity(source: Config<'_>) -> AppResult<GitIdentity> {
    let records = source.matching(&[], IDENTITY_PATTERN)?;
    Ok(GitIdentity {
        name: config::text(&records, "user.name").unwrap_or_default(),
        email: config::text(&records, "user.email").unwrap_or_default(),
    })
}

pub(super) fn identity_configured(repo: &Repository) -> bool {
    read_identity(Config::Repository(repo))
        .is_ok_and(|identity| !identity.name.is_empty() && !identity.email.is_empty())
}

pub fn read_git_identity() -> AppResult<GitIdentity> {
    read_identity(Config::Global)
}

pub fn write_git_identity(name: &str, email: &str) -> AppResult<()> {
    for (key, value) in [("user.name", name.trim()), ("user.email", email.trim())] {
        if value.is_empty() {
            Config::Global.unset(key)?;
        } else {
            Config::Global.set(key, value)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effective_identity_uses_includes_and_the_last_value_of_each_key() {
        let folder = tempfile::tempdir().unwrap();
        run_git_stdout(folder.path(), &["init", "-q"]).unwrap();
        let repo = open_at(folder.path()).unwrap();
        config_set_local(&repo, "user.name", "First").unwrap();
        config_set_local(&repo, "user.email", "first@example.com").unwrap();
        let included = repo.path().join("identity.cfg");
        config_set_local(&repo, "include.path", "identity.cfg").unwrap();
        fs::write(
            &included,
            "[user]\n Name = \" Last \"\n email = next@example.com\n",
        )
        .unwrap();
        let identity = read_identity(Config::Repository(&repo)).unwrap();
        assert_eq!(identity.name, "Last");
        assert_eq!(identity.email, "next@example.com");
        assert!(identity_configured(&repo));
        for reset in ["email", "name = \" \"", "email ="] {
            fs::write(&included, format!("[user]\n {reset}\n")).unwrap();
            assert!(!identity_configured(&repo), "{reset}");
        }
    }

    #[test]
    fn global_settings_honor_an_empty_custom_configuration_file() {
        const CHILD: &str = "REBASERAVEN_TEST_GLOBAL_SETTINGS";
        if let Some(root) = std::env::var_os(CHILD) {
            let root = PathBuf::from(root);
            assert_eq!(std::env::var_os("HOME").unwrap(), root.as_os_str());
            assert_eq!(
                PathBuf::from(std::env::var_os("GIT_CONFIG_GLOBAL").unwrap()),
                root.join("shared settings")
            );
            assert!(read_git_identity().unwrap().name.is_empty());
            let tools = write_tool_config(&ToolConfig {
                diff_tool: "example-compare".into(),
                merge_tool: "example-merge".into(),
            })
            .unwrap();
            assert_eq!(tools.diff_tool, "example-compare");
            assert_eq!(tools.merge_tool, "example-merge");
            write_git_identity(" Example ", "author@example.com").unwrap();
            let identity = read_git_identity().unwrap();
            assert_eq!(identity.name, "Example");
            assert_eq!(identity.email, "author@example.com");
            write_git_identity("", "new@example.com").unwrap();
            assert!(read_git_identity().unwrap().name.is_empty());
            return;
        }

        // Only the child sees the temporary home and Git configuration.
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let global = root.join("shared settings");
        let home_config = root.join(".gitconfig");
        let original = "[user]\n name = Unrelated\n";
        fs::write(&global, "").unwrap();
        fs::write(&home_config, original).unwrap();
        let output = git_command(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "git::identity::tests::global_settings_honor_an_empty_custom_configuration_file",
                "--nocapture",
            ])
            .env(CHILD, root)
            .env("HOME", root)
            .env("USERPROFILE", root)
            .env("XDG_CONFIG_HOME", root)
            .env("GIT_CONFIG_GLOBAL", &global)
            .env("GIT_CONFIG_SYSTEM", root.join("system settings"))
            .env("GIT_CONFIG_COUNT", "0")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .env_remove("GIT_CONFIG")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(fs::read_to_string(home_config).unwrap(), original);
        let saved = Config::File(&global);
        assert_eq!(saved.get("diff.tool").as_deref(), Some("example-compare"));
        assert_eq!(saved.get("merge.tool").as_deref(), Some("example-merge"));
        assert_eq!(saved.get("user.email").as_deref(), Some("new@example.com"));
        assert_eq!(saved.get("user.name"), None);
    }
}
