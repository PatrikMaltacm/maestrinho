use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAESTRINHO_SKILL_NAME: &str = "maestrinho";
pub const MAESTRINHO_SKILL_CONTENT: &str = include_str!("maestrinho_skill.md");

const SKILL_TARGETS: &[&[&str]] = &[
    &[".gemini", "config", "skills", MAESTRINHO_SKILL_NAME, "SKILL.md"],
    &[".claude", "skills", MAESTRINHO_SKILL_NAME, "SKILL.md"],
    &[".agents", "skills", MAESTRINHO_SKILL_NAME, "SKILL.md"],
];

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SkillInstallReport {
    pub written: Vec<PathBuf>,
    pub unchanged: Vec<PathBuf>,
    pub errors: Vec<(PathBuf, String)>,
}

fn target_path(home: &Path, segments: &[&str]) -> PathBuf {
    let mut path = home.to_path_buf();
    for segment in segments {
        path.push(segment);
    }
    path
}

fn write_file_atomic(target: &Path, content: &[u8]) -> io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "caminho da skill sem diretório pai",
        )
    })?;
    fs::create_dir_all(parent)?;

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp_name = format!(
        "{}.{}.{}.tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("SKILL.md"),
        std::process::id(),
        nanos
    );
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(content)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    match fs::rename(&tmp_path, target) {
        Ok(()) => Ok(()),
        Err(first_err)
            if matches!(
                first_err.kind(),
                io::ErrorKind::AlreadyExists | io::ErrorKind::PermissionDenied
            ) && target.exists() =>
        {
            if let Err(remove_err) = fs::remove_file(target) {
                let _ = fs::remove_file(&tmp_path);
                return Err(remove_err);
            }
            if let Err(retry_err) = fs::rename(&tmp_path, target) {
                let _ = fs::remove_file(&tmp_path);
                return Err(retry_err);
            }
            Ok(())
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

/// Installs or updates the embedded `maestrinho` `SKILL.md` in the standard
/// agent skill discovery folders under `home`. Never modifies `maestri` skills.
pub fn install_maestrinho_skill_in_home(home: &Path) -> SkillInstallReport {
    let mut report = SkillInstallReport::default();
    let desired = MAESTRINHO_SKILL_CONTENT.as_bytes();

    for segments in SKILL_TARGETS {
        let path = target_path(home, segments);
        if let Ok(existing) = fs::read(&path) {
            if existing == desired {
                report.unchanged.push(path);
                continue;
            }
        }

        match write_file_atomic(&path, desired) {
            Ok(()) => report.written.push(path),
            Err(err) => report.errors.push((path, err.to_string())),
        }
    }

    report
}

pub fn resolve_user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(profile) = std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(profile));
        }
        if let (Some(drive), Some(path)) = (
            std::env::var_os("HOMEDRIVE").filter(|v| !v.is_empty()),
            std::env::var_os("HOMEPATH").filter(|v| !v.is_empty()),
        ) {
            let mut combined = drive;
            combined.push(path);
            return Some(PathBuf::from(combined));
        }
        std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
}

pub fn install_maestrinho_skill_for_current_user() -> SkillInstallReport {
    let Some(home) = resolve_user_home_dir() else {
        return SkillInstallReport::default();
    };
    install_maestrinho_skill_in_home(&home)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempHomeGuard(PathBuf);

    impl TempHomeGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-skill-{label}-Área Café-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp home");
            Self(dir)
        }
    }

    impl Drop for TempHomeGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn embedded_skill_documents_disambiguation_and_cli_commands() {
        assert!(MAESTRINHO_SKILL_CONTENT.contains("name: maestrinho"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains("MAESTRINHO_IPC_ADDR"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains("MAESTRINHO_ROLE_ID"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains("MAESTRINHO_ROLE_PATH"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains(".maestrinho/sessions/*.log"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains("maestrinho-cli ask"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains("maestrinho-cli peers"));
        assert!(MAESTRINHO_SKILL_CONTENT.contains("maestrinho-cli read <id>"));
    }

    #[test]
    fn installs_idempotently_updates_modified_and_preserves_maestri_skill() {
        let home = TempHomeGuard::new("install");
        let maestri_skill = home
            .0
            .join(".gemini")
            .join("config")
            .join("skills")
            .join("maestri")
            .join("SKILL.md");
        fs::create_dir_all(maestri_skill.parent().unwrap()).expect("mkdir maestri");
        fs::write(&maestri_skill, b"maestri original").expect("write maestri");

        // First install writes all 3 targets.
        let first = install_maestrinho_skill_in_home(&home.0);
        assert_eq!(first.written.len(), 3);
        assert!(first.unchanged.is_empty());
        assert!(first.errors.is_empty());
        for path in &first.written {
            assert_eq!(fs::read_to_string(path).unwrap(), MAESTRINHO_SKILL_CONTENT);
        }

        // Second install is completely idempotent.
        let second = install_maestrinho_skill_in_home(&home.0);
        assert!(second.written.is_empty());
        assert_eq!(second.unchanged.len(), 3);
        assert!(second.errors.is_empty());

        // Modifying one target rewrites only that target.
        let modified = home
            .0
            .join(".claude")
            .join("skills")
            .join("maestrinho")
            .join("SKILL.md");
        fs::write(&modified, b"outdated").expect("corrupt claude skill");

        let third = install_maestrinho_skill_in_home(&home.0);
        assert_eq!(third.written, vec![modified.clone()]);
        assert_eq!(third.unchanged.len(), 2);
        assert!(third.errors.is_empty());
        assert_eq!(
            fs::read_to_string(&modified).unwrap(),
            MAESTRINHO_SKILL_CONTENT
        );

        // Existing `maestri` skill file must remain untouched.
        assert_eq!(
            fs::read_to_string(&maestri_skill).unwrap(),
            "maestri original"
        );
    }
}
