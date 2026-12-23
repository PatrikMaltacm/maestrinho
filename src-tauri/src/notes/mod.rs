pub mod watcher;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::contracts::MAESTRINHO_DIR_NAME;

pub const NOTES_DIR_NAME: &str = "notes";
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum NoteError {
    #[error("diretório base do Floor inválido: {0}")]
    InvalidRoot(String),
    #[error("caminho de nota inseguro ou inválido: {0}")]
    InvalidPath(String),
    #[error("nota não encontrada: {0}")]
    NotFound(String),
    #[error("nota já existe: {0}")]
    AlreadyExists(String),
    #[error("falha no file watcher da nota: {0}")]
    WatcherFailed(String),
    #[error("erro de I/O: {0}")]
    Io(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    pub content_ref: String,
    pub absolute_path: String,
    pub content: String,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteUpdatedEvent {
    pub watch_id: String,
    pub floor_id: String,
    pub content_ref: String,
    pub content: String,
    pub hash: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedNotePath {
    pub canonical_root: PathBuf,
    pub path: PathBuf,
    pub content_ref: String,
}

/// Computes a fast deterministic content fingerprint for self-write suppression and change detection.
pub fn compute_content_hash(content: &str) -> String {
    let bytes = content.as_bytes();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}-{}", bytes.len())
}

pub fn slugify_note_title(title: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in title.chars() {
        let mapped = match ch {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'Á' | 'À' | 'Â' | 'Ã' | 'Ä' => Some('a'),
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => Some('e'),
            'í' | 'ì' | 'î' | 'ï' | 'Í' | 'Ì' | 'Î' | 'Ï' => Some('i'),
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ö' => Some('o'),
            'ú' | 'ù' | 'û' | 'ü' | 'Ú' | 'Ù' | 'Û' | 'Ü' => Some('u'),
            'ç' | 'Ç' => Some('c'),
            c if c.is_ascii_alphanumeric() => Some(c.to_ascii_lowercase()),
            _ => None,
        };
        if let Some(c) = mapped {
            slug.push(c);
            last_dash = false;
        } else if !slug.is_empty() && !last_dash {
            slug.push('-');
            last_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "nota".to_string()
    } else {
        trimmed
    }
}

fn validate_floor_root(floor_root: &str) -> Result<(PathBuf, PathBuf), NoteError> {
    if floor_root.trim().is_empty() || floor_root.contains('\0') {
        return Err(NoteError::InvalidRoot(
            "floorRoot vazio ou contendo byte nulo".to_string(),
        ));
    }

    let root = PathBuf::from(floor_root);
    if !root.is_absolute() {
        return Err(NoteError::InvalidRoot(format!(
            "floorRoot deve ser absoluto: {floor_root}"
        )));
    }
    if root.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(NoteError::InvalidPath(format!(
            "path traversal não permitido em floorRoot: {floor_root}"
        )));
    }

    let meta = fs::metadata(&root).map_err(|err| {
        NoteError::InvalidRoot(format!("não foi possível acessar '{floor_root}': {err}"))
    })?;
    if !meta.is_dir() {
        return Err(NoteError::InvalidRoot(format!(
            "floorRoot não é um diretório: {floor_root}"
        )));
    }

    let canonical = fs::canonicalize(&root).map_err(|err| {
        NoteError::Io(format!("falha ao resolver '{floor_root}': {err}"))
    })?;
    Ok((root, canonical))
}

/// Validates that `content_ref` is a safe relative path and that no existing prefix
/// (symlink or Windows NTFS directory junction) escapes `floor_root`.
pub fn resolve_safe_note_path(
    floor_root: &str,
    content_ref: &str,
    must_exist: bool,
) -> Result<ResolvedNotePath, NoteError> {
    if content_ref.trim().is_empty() || content_ref.contains('\0') {
        return Err(NoteError::InvalidPath(
            "contentRef vazio ou contendo byte nulo".to_string(),
        ));
    }

    let (root, canonical_root) = validate_floor_root(floor_root)?;
    let normalized_ref = content_ref.replace('\\', "/");
    let rel_path = Path::new(&normalized_ref);
    if rel_path.is_absolute() {
        return Err(NoteError::InvalidPath(format!(
            "contentRef deve ser relativo: {content_ref}"
        )));
    }

    let mut cursor = root;
    let mut clean_segments: Vec<String> = Vec::new();
    for component in rel_path.components() {
        match component {
            Component::CurDir => continue,
            Component::Normal(seg) => {
                cursor.push(seg);
                if fs::symlink_metadata(&cursor).is_ok() {
                    let canonical = fs::canonicalize(&cursor).map_err(|err| {
                        NoteError::InvalidPath(format!(
                            "caminho inválido ou inacessível '{}': {err}",
                            cursor.display()
                        ))
                    })?;
                    if !canonical.starts_with(&canonical_root) {
                        return Err(NoteError::InvalidPath(format!(
                            "caminho escapa de floorRoot via symlink/junction: {content_ref}"
                        )));
                    }
                }
                clean_segments.push(seg.to_string_lossy().into_owned());
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(NoteError::InvalidPath(format!(
                    "componente proibido em contentRef: {content_ref}"
                )));
            }
        }
    }

    if clean_segments.is_empty() {
        return Err(NoteError::InvalidPath(format!(
            "contentRef inválido: {content_ref}"
        )));
    }

    if must_exist {
        if fs::symlink_metadata(&cursor).is_err() {
            return Err(NoteError::NotFound(content_ref.to_string()));
        }
        let canonical = fs::canonicalize(&cursor).map_err(|err| {
            NoteError::InvalidPath(format!("nota inacessível '{}': {err}", cursor.display()))
        })?;
        if !canonical.starts_with(&canonical_root) || !canonical.is_file() {
            return Err(NoteError::InvalidPath(format!(
                "nota inválida ou fora de floorRoot: {content_ref}"
            )));
        }
    }

    Ok(ResolvedNotePath {
        canonical_root,
        path: cursor,
        content_ref: clean_segments.join("/"),
    })
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), NoteError> {
    let parent = target.parent().ok_or_else(|| {
        NoteError::InvalidPath(format!("nota sem diretório pai: {}", target.display()))
    })?;
    fs::create_dir_all(parent).map_err(|err| {
        NoteError::Io(format!(
            "falha ao criar diretório '{}': {err}",
            parent.display()
        ))
    })?;

    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = parent.join(format!(".note.{pid}.{nanos}.{seq}.tmp"));

    let write_res = (|| -> Result<(), NoteError> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|err| {
                NoteError::Io(format!(
                    "falha ao criar arquivo temporário '{}': {err}",
                    temp_path.display()
                ))
            })?;
        file.write_all(bytes).map_err(|err| {
            NoteError::Io(format!("falha ao gravar nota temporária: {err}"))
        })?;
        file.flush().map_err(|err| {
            NoteError::Io(format!("falha ao dar flush na nota temporária: {err}"))
        })?;
        file.sync_all().map_err(|err| {
            NoteError::Io(format!("falha ao sincronizar nota em disco: {err}"))
        })?;
        drop(file);

        fs::rename(&temp_path, target).map_err(|err| {
            NoteError::Io(format!(
                "falha ao substituir nota '{}' atomicamente: {err}",
                target.display()
            ))
        })?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_res
}

pub fn note_read(floor_root: &str, content_ref: &str) -> Result<NoteDocument, NoteError> {
    let resolved = resolve_safe_note_path(floor_root, content_ref, true)?;
    let content = fs::read_to_string(&resolved.path).map_err(|err| {
        NoteError::Io(format!("falha ao ler nota '{}': {err}", resolved.content_ref))
    })?;
    let hash = compute_content_hash(&content);
    Ok(NoteDocument {
        content_ref: resolved.content_ref,
        absolute_path: resolved.path.to_string_lossy().into_owned(),
        content,
        hash,
    })
}

pub fn note_write(
    floor_root: &str,
    content_ref: &str,
    content: &str,
    watcher: Option<&watcher::NoteWatcherManager>,
) -> Result<NoteDocument, NoteError> {
    let resolved = resolve_safe_note_path(floor_root, content_ref, false)?;

    // Record expected hash BEFORE atomic rename so rapid ReadDirectoryChangesW echoes are suppressed.
    let hash = compute_content_hash(content);
    let canonical_parent_check = resolved.path.parent().and_then(|p| {
        if fs::symlink_metadata(p).is_ok() {
            fs::canonicalize(p).ok()
        } else {
            None
        }
    });
    if let Some(parent_canon) = canonical_parent_check {
        if !parent_canon.starts_with(&resolved.canonical_root) {
            return Err(NoteError::InvalidPath(format!(
                "diretório pai escapa de floorRoot: {content_ref}"
            )));
        }
    }

    if let Some(mgr) = watcher {
        if let Ok(existing_canon) = fs::canonicalize(&resolved.path) {
            mgr.record_self_write(&existing_canon, &hash);
        }
    }

    atomic_write_bytes(&resolved.path, content.as_bytes())?;

    if let Some(mgr) = watcher {
        if let Ok(canon) = fs::canonicalize(&resolved.path) {
            mgr.record_self_write(&canon, &hash);
        }
    }

    Ok(NoteDocument {
        content_ref: resolved.content_ref,
        absolute_path: resolved.path.to_string_lossy().into_owned(),
        content: content.to_string(),
        hash,
    })
}

pub fn note_create(
    floor_root: &str,
    title: &str,
    initial_content: Option<&str>,
) -> Result<NoteDocument, NoteError> {
    let safe_title = if title.trim().is_empty() {
        "Nota"
    } else {
        title.trim()
    };
    let slug = slugify_note_title(safe_title);

    let mut attempt = 1usize;
    let content_ref = loop {
        let candidate = if attempt == 1 {
            format!("{MAESTRINHO_DIR_NAME}/{NOTES_DIR_NAME}/{slug}.md")
        } else {
            format!("{MAESTRINHO_DIR_NAME}/{NOTES_DIR_NAME}/{slug}-{attempt}.md")
        };
        let resolved = resolve_safe_note_path(floor_root, &candidate, false)?;
        if fs::symlink_metadata(&resolved.path).is_err() {
            break candidate;
        }
        attempt += 1;
        if attempt > 500 {
            return Err(NoteError::AlreadyExists(slug));
        }
    };

    let body = initial_content
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("# {safe_title}\n\n"));
    note_write(floor_root, &content_ref, &body, None)
}

pub use watcher::{NoteEventSink, NoteWatcherManager, NotesFloorCleanup};
