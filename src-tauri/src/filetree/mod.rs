pub mod watcher;

use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Maximum preview payload read from disk (128 KiB).
pub const MAX_PREVIEW_BYTES: usize = 128 * 1024;
const HAS_CHILDREN_SCAN_LIMIT: usize = 64;

const ALWAYS_IGNORED_SEGMENTS: &[&str] = &[".git", "node_modules", "target", "dist"];
const ALWAYS_IGNORED_PREFIXES: &[&str] = &[".maestrinho/sessions"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum FileTreeError {
    #[error("caminho inválido ou inseguro: {0}")]
    InvalidPath(String),
    #[error("arquivo ou diretório não encontrado: {0}")]
    NotFound(String),
    #[error("falha no file watcher da árvore de arquivos: {0}")]
    WatcherFailed(String),
    #[error("erro de I/O: {0}")]
    Io(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileTreeEntry {
    pub name: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub extension: Option<String>,
    pub has_children: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub relative_path: String,
    pub content: String,
    pub truncated: bool,
    pub is_binary: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileTreeChangedEvent {
    pub watch_id: String,
    pub floor_id: String,
    pub changed_paths: Vec<String>,
}

pub(crate) fn validate_floor_root(floor_root: &str) -> Result<(PathBuf, PathBuf), FileTreeError> {
    if floor_root.trim().is_empty() || floor_root.contains('\0') {
        return Err(FileTreeError::InvalidPath(
            "floorRoot vazio ou contendo byte nulo".to_string(),
        ));
    }

    let root = PathBuf::from(floor_root);
    if !root.is_absolute() {
        return Err(FileTreeError::InvalidPath(format!(
            "floorRoot deve ser absoluto: {floor_root}"
        )));
    }
    if root.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(FileTreeError::InvalidPath(format!(
            "path traversal não permitido em floorRoot: {floor_root}"
        )));
    }

    let meta = fs::metadata(&root).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            FileTreeError::NotFound(format!("diretório do Floor não encontrado: {floor_root}"))
        } else {
            FileTreeError::InvalidPath(format!("não foi possível acessar '{floor_root}': {err}"))
        }
    })?;
    if !meta.is_dir() {
        return Err(FileTreeError::InvalidPath(format!(
            "floorRoot não é um diretório: {floor_root}"
        )));
    }

    let canonical = fs::canonicalize(&root).map_err(|err| {
        FileTreeError::Io(format!("falha ao resolver '{floor_root}': {err}"))
    })?;
    Ok((root, canonical))
}

fn resolve_safe_path(
    floor_root: &str,
    relative_path: Option<&str>,
    expect_dir: bool,
) -> Result<(PathBuf, PathBuf, String), FileTreeError> {
    let (root, canonical_root) = validate_floor_root(floor_root)?;
    let raw_rel = relative_path.unwrap_or("").trim();

    if raw_rel.contains('\0') {
        return Err(FileTreeError::InvalidPath(
            "relativePath contendo byte nulo".to_string(),
        ));
    }

    if raw_rel.is_empty() || raw_rel == "." {
        if !expect_dir {
            return Err(FileTreeError::InvalidPath(
                "informe o caminho relativo de um arquivo".to_string(),
            ));
        }
        return Ok((canonical_root.clone(), canonical_root, String::new()));
    }

    let normalized_rel = raw_rel.replace('\\', "/");
    if normalized_rel.starts_with('/') {
        return Err(FileTreeError::InvalidPath(format!(
            "relativePath deve ser relativo: {raw_rel}"
        )));
    }
    // Reject Windows drive prefixes like `C:` or `C:/foo` on any platform.
    let bytes = normalized_rel.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(FileTreeError::InvalidPath(format!(
            "prefixo de drive não permitido em relativePath: {raw_rel}"
        )));
    }

    let rel_path = Path::new(&normalized_rel);
    if rel_path.is_absolute() {
        return Err(FileTreeError::InvalidPath(format!(
            "relativePath deve ser relativo: {raw_rel}"
        )));
    }

    let mut cursor = root;
    let mut clean_segments: Vec<String> = Vec::new();
    for component in rel_path.components() {
        match component {
            Component::CurDir => continue,
            Component::Normal(seg) => {
                cursor.push(seg);
                if fs::symlink_metadata(&cursor).is_err() {
                    return Err(FileTreeError::NotFound(raw_rel.to_string()));
                }
                let canonical = fs::canonicalize(&cursor).map_err(|err| {
                    FileTreeError::InvalidPath(format!(
                        "caminho inválido ou inacessível '{}': {err}",
                        cursor.display()
                    ))
                })?;
                if !canonical.starts_with(&canonical_root) {
                    return Err(FileTreeError::InvalidPath(format!(
                        "caminho escapa de floorRoot via symlink/junction: {raw_rel}"
                    )));
                }
                clean_segments.push(seg.to_string_lossy().into_owned());
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(FileTreeError::InvalidPath(format!(
                    "componente proibido em relativePath: {raw_rel}"
                )));
            }
        }
    }

    let canonical_target = fs::canonicalize(&cursor).map_err(|err| {
        FileTreeError::InvalidPath(format!("caminho inacessível '{}': {err}", cursor.display()))
    })?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(FileTreeError::InvalidPath(format!(
            "caminho escapa de floorRoot via symlink/junction: {raw_rel}"
        )));
    }
    if expect_dir && !canonical_target.is_dir() {
        return Err(FileTreeError::InvalidPath(format!(
            "o caminho informado não é um diretório: {raw_rel}"
        )));
    }
    if !expect_dir && !canonical_target.is_file() {
        return Err(FileTreeError::InvalidPath(format!(
            "o caminho informado não é um arquivo regular: {raw_rel}"
        )));
    }

    Ok((canonical_root, canonical_target, clean_segments.join("/")))
}

/// Returns `true` when `rel_path` (normalized with `/`) is noisy and should be ignored by watchers.
pub fn is_always_ignored_rel_path(rel_path: &str) -> bool {
    let normalized = rel_path.replace('\\', "/");
    let trimmed = normalized.trim_matches('/');
    if trimmed.is_empty() {
        return false;
    }

    for segment in trimmed.split('/') {
        if ALWAYS_IGNORED_SEGMENTS
            .iter()
            .any(|ignored| segment.eq_ignore_ascii_case(ignored))
        {
            return true;
        }
    }

    let lower = trimmed.to_lowercase();
    for prefix in ALWAYS_IGNORED_PREFIXES {
        let p_lower = prefix.to_lowercase();
        if lower == p_lower || lower.starts_with(&format!("{p_lower}/")) {
            return true;
        }
    }
    false
}

fn should_skip_entry(name: &str, rel_path: &str, show_hidden: bool) -> bool {
    if is_always_ignored_rel_path(rel_path) {
        return true;
    }
    if !show_hidden && name.starts_with('.') {
        return true;
    }
    false
}

fn dir_has_visible_children(dir: &Path, dir_rel: &str, show_hidden: bool) -> bool {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return false;
    };

    for entry in read_dir.take(HAS_CHILDREN_SCAN_LIMIT).flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let child_rel = if dir_rel.is_empty() {
            name.clone()
        } else {
            format!("{dir_rel}/{name}")
        };
        if !should_skip_entry(&name, &child_rel, show_hidden) {
            return true;
        }
    }
    false
}

pub fn filetree_list_dir(
    floor_root: &str,
    relative_path: Option<&str>,
    show_hidden: Option<bool>,
) -> Result<Vec<FileTreeEntry>, FileTreeError> {
    let show_hidden = show_hidden.unwrap_or(false);
    let (canonical_root, target_dir, clean_dir_rel) =
        resolve_safe_path(floor_root, relative_path, true)?;

    let read_dir = fs::read_dir(&target_dir).map_err(|err| {
        FileTreeError::Io(format!(
            "falha ao listar diretório '{}': {err}",
            clean_dir_rel
        ))
    })?;

    let mut entries = Vec::new();
    for dir_entry in read_dir {
        let Ok(entry) = dir_entry else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel_path = if clean_dir_rel.is_empty() {
            name.clone()
        } else {
            format!("{clean_dir_rel}/{name}")
        };
        if should_skip_entry(&name, &rel_path, show_hidden) {
            continue;
        }

        let entry_path = entry.path();
        let Ok(sym_meta) = fs::symlink_metadata(&entry_path) else {
            continue;
        };

        // Never follow symlinks/junctions pointing outside canonical_root.
        let (is_dir, size, has_children) = if sym_meta.file_type().is_symlink() {
            let Ok(canon) = fs::canonicalize(&entry_path) else {
                continue;
            };
            if !canon.starts_with(&canonical_root) {
                continue;
            }
            let Ok(meta) = fs::metadata(&canon) else {
                continue;
            };
            let is_dir = meta.is_dir();
            let has_children = is_dir && dir_has_visible_children(&canon, &rel_path, show_hidden);
            (is_dir, if is_dir { 0 } else { meta.len() }, has_children)
        } else {
            let is_dir = sym_meta.is_dir();
            // On Windows, NTFS directory junctions may not report `is_symlink()` in all Rust versions.
            // Validate canonical containment BEFORE calling `read_dir` on the child directory.
            #[cfg(windows)]
            {
                if is_dir {
                    let Ok(canon) = fs::canonicalize(&entry_path) else {
                        continue;
                    };
                    if !canon.starts_with(&canonical_root) {
                        continue;
                    }
                }
            }
            let has_children =
                is_dir && dir_has_visible_children(&entry_path, &rel_path, show_hidden);
            (is_dir, if is_dir { 0 } else { sym_meta.len() }, has_children)
        };

        let extension = if is_dir {
            None
        } else {
            Path::new(&name)
                .extension()
                .map(|ext| ext.to_string_lossy().to_lowercase())
                .filter(|ext| !ext.is_empty())
        };

        entries.push(FileTreeEntry {
            name,
            relative_path: rel_path,
            is_dir,
            size,
            extension,
            has_children,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(entries)
}

pub fn filetree_read_preview(
    floor_root: &str,
    relative_path: &str,
) -> Result<FilePreview, FileTreeError> {
    let (_, target_file, clean_rel) =
        resolve_safe_path(floor_root, Some(relative_path), false)?;

    let meta = fs::metadata(&target_file).map_err(|err| {
        FileTreeError::Io(format!("falha ao ler metadados de '{clean_rel}': {err}"))
    })?;
    let total_size = meta.len();

    let file = File::open(&target_file).map_err(|err| {
        FileTreeError::Io(format!("falha ao abrir '{clean_rel}': {err}"))
    })?;

    let mut buffer = Vec::new();
    file.take((MAX_PREVIEW_BYTES as u64) + 1)
        .read_to_end(&mut buffer)
        .map_err(|err| FileTreeError::Io(format!("falha ao ler '{clean_rel}': {err}")))?;

    let truncated = buffer.len() > MAX_PREVIEW_BYTES;
    let slice = if truncated {
        &buffer[..MAX_PREVIEW_BYTES]
    } else {
        &buffer[..]
    };

    if slice.contains(&0) {
        return Ok(FilePreview {
            relative_path: clean_rel,
            content: String::new(),
            truncated: false,
            is_binary: true,
            size: total_size,
        });
    }

    let content = match std::str::from_utf8(slice) {
        Ok(valid) => valid.to_string(),
        Err(err) if truncated && err.error_len().is_none() => {
            // Incomplete multibyte char right at the 128 KiB boundary: cut cleanly.
            let valid_up_to = err.valid_up_to();
            std::str::from_utf8(&slice[..valid_up_to])
                .unwrap_or("")
                .to_string()
        }
        Err(_) => {
            return Ok(FilePreview {
                relative_path: clean_rel,
                content: String::new(),
                truncated: false,
                is_binary: true,
                size: total_size,
            });
        }
    };

    Ok(FilePreview {
        relative_path: clean_rel,
        content,
        truncated,
        is_binary: false,
        size: total_size,
    })
}

pub use watcher::{FileTreeEventSink, FileTreeFloorCleanup, FileTreeWatcherManager};

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-filetree-{label}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_dirs_first_case_insensitively_filters_noise_and_toggles_hidden() {
        let dir = TempDirGuard::new("Área Café");
        let root = dir.path();
        let root_str = root.to_string_lossy().into_owned();

        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join("target/debug")).unwrap();
        fs::create_dir_all(root.join("dist")).unwrap();
        fs::create_dir_all(root.join(".maestrinho/sessions")).unwrap();
        fs::create_dir_all(root.join(".maestrinho/notes")).unwrap();
        fs::create_dir_all(root.join("zeta")).unwrap();
        fs::create_dir_all(root.join("Alpha")).unwrap();
        fs::write(root.join("Alpha/index.ts"), "export {};").unwrap();
        fs::write(root.join(".env"), "LOCAL=1").unwrap();
        fs::write(root.join("README.md"), "# Café").unwrap();
        fs::write(root.join("beta.rs"), "fn main() {}").unwrap();

        let visible = filetree_list_dir(&root_str, None, Some(false)).expect("list default");
        let names: Vec<&str> = visible.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "zeta", "beta.rs", "README.md"]);
        assert!(visible[0].is_dir);
        assert!(visible[0].has_children);
        assert!(!visible[1].has_children);
        assert_eq!(visible[2].extension.as_deref(), Some("rs"));

        let with_hidden = filetree_list_dir(&root_str, None, Some(true)).expect("list hidden");
        let hidden_names: Vec<&str> = with_hidden.iter().map(|e| e.name.as_str()).collect();
        assert!(hidden_names.contains(&".env"));
        assert!(hidden_names.contains(&".maestrinho"));
        assert!(!hidden_names.contains(&".git"));
        assert!(!hidden_names.contains(&"node_modules"));
        assert!(!hidden_names.contains(&"target"));
        assert!(!hidden_names.contains(&"dist"));

        let maestrinho_children =
            filetree_list_dir(&root_str, Some(".maestrinho"), Some(true)).expect("list .maestrinho");
        let m_names: Vec<&str> = maestrinho_children.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(m_names, vec!["notes"]);
    }

    #[test]
    fn rejects_path_traversal_absolute_drive_and_ntfs_junction_escape() {
        let project = TempDirGuard::new("junc-proj");
        let external = TempDirGuard::new("junc-ext");
        fs::write(external.path().join("secret.txt"), "top secret").unwrap();
        let root = project.path().to_string_lossy().into_owned();

        assert!(matches!(
            filetree_list_dir(&root, Some("../"), None),
            Err(FileTreeError::InvalidPath(_))
        ));
        assert!(matches!(
            filetree_read_preview(&root, "../secret.txt"),
            Err(FileTreeError::InvalidPath(_))
        ));
        assert!(matches!(
            filetree_read_preview(&root, "C:\\Windows\\win.ini"),
            Err(FileTreeError::InvalidPath(_))
        ));
        assert!(matches!(
            filetree_read_preview(&root, "/etc/passwd"),
            Err(FileTreeError::InvalidPath(_))
        ));

        #[cfg(windows)]
        {
            use std::process::Command;

            let junction = project.path().join("escape_link");
            let status = Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&junction)
                .arg(external.path())
                .status()
                .expect("mklink /J");
            assert!(status.success());

            let listed = filetree_list_dir(&root, None, Some(true)).expect("list root");
            assert!(
                !listed.iter().any(|e| e.name == "escape_link"),
                "junction pointing outside root must be hidden"
            );
            let list_err = filetree_list_dir(&root, Some("escape_link"), Some(true));
            let read_err = filetree_read_preview(&root, "escape_link/secret.txt");
            let _ = fs::remove_dir(&junction);
            assert!(matches!(list_err, Err(FileTreeError::InvalidPath(_))));
            assert!(matches!(read_err, Err(FileTreeError::InvalidPath(_))));
        }
    }

    #[test]
    fn previews_text_truncates_utf8_at_128kib_and_detects_binary() {
        let dir = TempDirGuard::new("preview Café");
        let root = dir.path();
        let root_str = root.to_string_lossy().into_owned();

        fs::write(root.join("nota ação.md"), "Olá 🚀 Café\n").unwrap();
        let ok = filetree_read_preview(&root_str, "nota ação.md").expect("preview text");
        assert!(!ok.is_binary);
        assert!(!ok.truncated);
        assert_eq!(ok.content, "Olá 🚀 Café\n");

        // Large UTF-8 file with multibyte char straddling 128 KiB boundary.
        let mut big = "a".repeat(MAX_PREVIEW_BYTES - 1);
        big.push('é'); // 2 bytes: crosses 128 KiB
        big.push_str("tail");
        fs::write(root.join("big.txt"), big.as_bytes()).unwrap();
        let truncated = filetree_read_preview(&root_str, "big.txt").expect("preview truncated");
        assert!(!truncated.is_binary);
        assert!(truncated.truncated);
        assert_eq!(truncated.content.len(), MAX_PREVIEW_BYTES - 1);

        // Null byte -> binary
        fs::write(root.join("bin.dat"), b"abc\0def").unwrap();
        let bin = filetree_read_preview(&root_str, "bin.dat").expect("preview bin");
        assert!(bin.is_binary);
        assert!(bin.content.is_empty());

        // Invalid UTF-8 -> binary
        fs::write(root.join("latin.bin"), [0xff_u8, 0xfe, 0xfd]).unwrap();
        let invalid = filetree_read_preview(&root_str, "latin.bin").expect("preview invalid");
        assert!(invalid.is_binary);
        assert!(invalid.content.is_empty());
    }
}
