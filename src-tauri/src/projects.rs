use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::contracts::WorkspaceError;
use crate::persistence::utc_now_rfc3339;

pub const PROJECTS_SCHEMA_VERSION: u32 = 1;
pub const PROJECTS_FILE_NAME: &str = "projects.json";
pub const MAX_PROJECT_NAME_CHARS: usize = 120;

static PROJECT_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    pub id: String,
    pub name: String,
    pub project_root: String,
    pub last_opened_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRegistry {
    pub schema_version: u32,
    #[serde(default)]
    pub active_project_id: Option<String>,
    #[serde(default)]
    pub projects: Vec<ProjectEntry>,
}

impl Default for ProjectRegistry {
    fn default() -> Self {
        Self {
            schema_version: PROJECTS_SCHEMA_VERSION,
            active_project_id: None,
            projects: Vec::new(),
        }
    }
}

/// Validates and trims a project display name.
pub fn validate_project_name(name: &str) -> Result<String, WorkspaceError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(WorkspaceError::Validation(
            "nome do projeto não pode ser vazio".to_string(),
        ));
    }
    if trimmed.chars().any(|ch| ch == '\0' || ch.is_control()) {
        return Err(WorkspaceError::Validation(
            "nome do projeto contém caracteres de controle inválidos".to_string(),
        ));
    }
    if trimmed.chars().count() > MAX_PROJECT_NAME_CHARS {
        return Err(WorkspaceError::Validation(format!(
            "nome do projeto excede o limite de {MAX_PROJECT_NAME_CHARS} caracteres"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_project_root_value(project_root: &str) -> Result<String, WorkspaceError> {
    if project_root.trim().is_empty() || project_root.contains('\0') {
        return Err(WorkspaceError::InvalidProjectRoot(
            "caminho vazio ou contendo byte nulo".to_string(),
        ));
    }

    let path = Path::new(project_root);
    if !path.is_absolute() {
        return Err(WorkspaceError::InvalidProjectRoot(format!(
            "o caminho deve ser absoluto: {project_root}"
        )));
    }

    for component in path.components() {
        if matches!(component, Component::ParentDir) {
            return Err(WorkspaceError::InvalidPath(format!(
                "path traversal não permitido em projectRoot: {project_root}"
            )));
        }
    }

    Ok(project_root.to_string())
}

fn strip_windows_verbatim_prefix(path_str: &str) -> String {
    if let Some(rest) = path_str.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path_str.strip_prefix(r"\\?\") {
        rest.to_string()
    } else if let Some(rest) = path_str.strip_prefix("//?/UNC/") {
        format!("//{rest}")
    } else if let Some(rest) = path_str.strip_prefix("//?/") {
        rest.to_string()
    } else {
        path_str.to_string()
    }
}

/// Normalizes a project root path for deduplication across separator styles and casing on Windows.
pub fn normalize_project_key(project_root: &str) -> String {
    let raw = Path::new(project_root);
    let resolved = fs::canonicalize(raw)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| project_root.to_string());

    let stripped = strip_windows_verbatim_prefix(&resolved);
    let mut normalized = stripped.replace('\\', "/");

    // Preserve root slash ("/" or "C:/") while stripping trailing separators on deeper paths.
    while normalized.len() > 1 && normalized.ends_with('/') {
        let bytes = normalized.as_bytes();
        if bytes.len() == 3 && bytes[1] == b':' && bytes[2] == b'/' {
            break;
        }
        normalized.pop();
    }

    #[cfg(windows)]
    {
        normalized.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        normalized
    }
}

fn generate_project_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = PROJECT_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("proj-{}-{nanos}-{seq}", std::process::id())
}

fn validate_registry(registry: &ProjectRegistry) -> Result<(), WorkspaceError> {
    if registry.schema_version != PROJECTS_SCHEMA_VERSION {
        return Err(WorkspaceError::UnsupportedSchemaVersion(format!(
            "versão de projects.json recebida {}, esperada {}",
            registry.schema_version, PROJECTS_SCHEMA_VERSION
        )));
    }

    let mut seen_ids = HashSet::with_capacity(registry.projects.len());
    for entry in &registry.projects {
        if entry.id.trim().is_empty() {
            return Err(WorkspaceError::Corrupted(
                "projects.json contém entrada com id vazio".to_string(),
            ));
        }
        if !seen_ids.insert(entry.id.as_str()) {
            return Err(WorkspaceError::Corrupted(format!(
                "projects.json contém id duplicado: {}",
                entry.id
            )));
        }
        validate_project_name(&entry.name)?;
        validate_project_root_value(&entry.project_root)?;
    }

    Ok(())
}

fn registry_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(PROJECTS_FILE_NAME)
}

fn read_registry_file(file_path: &Path) -> Result<ProjectRegistry, WorkspaceError> {
    let meta = fs::symlink_metadata(file_path).map_err(|err| {
        WorkspaceError::Io(format!("falha ao inspecionar '{}': {err}", file_path.display()))
    })?;
    if !meta.file_type().is_file() {
        return Err(WorkspaceError::InvalidPath(format!(
            "'{}' não é um arquivo regular",
            file_path.display()
        )));
    }

    let raw = fs::read_to_string(file_path).map_err(|err| {
        WorkspaceError::Io(format!("falha ao ler '{}': {err}", file_path.display()))
    })?;

    let registry: ProjectRegistry = serde_json::from_str(&raw).map_err(|err| {
        WorkspaceError::Corrupted(format!(
            "JSON inválido em '{}': {err}",
            file_path.display()
        ))
    })?;

    validate_registry(&registry)?;
    Ok(registry)
}

fn create_unique_temp_path(dir: &Path) -> PathBuf {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = PROJECT_COUNTER.fetch_add(1, Ordering::Relaxed);
    dir.join(format!(".projects.{pid}.{nanos}.{seq}.tmp"))
}

fn atomic_write_registry(
    config_dir: &Path,
    registry: &ProjectRegistry,
) -> Result<(), WorkspaceError> {
    fs::create_dir_all(config_dir).map_err(|err| {
        WorkspaceError::Io(format!(
            "falha ao criar diretório de configuração '{}': {err}",
            config_dir.display()
        ))
    })?;

    let file_path = registry_file_path(config_dir);
    if fs::symlink_metadata(&file_path).is_ok() {
        let meta = fs::symlink_metadata(&file_path).map_err(|err| {
            WorkspaceError::Io(format!("falha ao inspecionar '{}': {err}", file_path.display()))
        })?;
        if !meta.file_type().is_file() {
            return Err(WorkspaceError::InvalidPath(format!(
                "'{}' não é um arquivo regular",
                file_path.display()
            )));
        }
    }

    let payload = serde_json::to_vec_pretty(registry).map_err(|err| {
        WorkspaceError::Io(format!("falha ao serializar projects.json: {err}"))
    })?;

    let temp_path = create_unique_temp_path(config_dir);
    let write_result = (|| -> Result<(), WorkspaceError> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|err| {
                WorkspaceError::Io(format!(
                    "falha ao criar arquivo temporário '{}': {err}",
                    temp_path.display()
                ))
            })?;

        file.write_all(&payload).map_err(|err| {
            WorkspaceError::Io(format!(
                "falha ao gravar arquivo temporário '{}': {err}",
                temp_path.display()
            ))
        })?;
        file.write_all(b"\n").map_err(|err| {
            WorkspaceError::Io(format!(
                "falha ao finalizar arquivo temporário '{}': {err}",
                temp_path.display()
            ))
        })?;
        file.flush().map_err(|err| {
            WorkspaceError::Io(format!(
                "falha ao executar flush em '{}': {err}",
                temp_path.display()
            ))
        })?;
        file.sync_all().map_err(|err| {
            WorkspaceError::Io(format!(
                "falha ao sincronizar '{}' em disco: {err}",
                temp_path.display()
            ))
        })?;
        drop(file);

        fs::rename(&temp_path, &file_path).map_err(|err| {
            WorkspaceError::Io(format!(
                "falha ao substituir '{}' atomicamente: {err}",
                file_path.display()
            ))
        })?;

        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }

    write_result
}

/// Lists all persisted projects from `<config_dir>/projects.json`.
/// Returns an empty registry when the file does not exist yet.
pub fn projects_list_in_dir(config_dir: &Path) -> Result<ProjectRegistry, WorkspaceError> {
    let file_path = registry_file_path(config_dir);
    if !file_path.exists() {
        return Ok(ProjectRegistry::default());
    }
    read_registry_file(&file_path)
}

/// Adds or updates a project entry (deduplicated by normalized path) and marks it active.
/// Never overwrites a corrupted or unsupported `projects.json`.
pub fn projects_upsert_in_dir(
    config_dir: &Path,
    project_root: &str,
    name: &str,
) -> Result<ProjectRegistry, WorkspaceError> {
    let validated_name = validate_project_name(name)?;
    let validated_root = validate_project_root_value(project_root)?;

    let mut registry = projects_list_in_dir(config_dir)?;
    let key = normalize_project_key(&validated_root);
    let now = utc_now_rfc3339();

    if let Some(existing) = registry
        .projects
        .iter_mut()
        .find(|entry| normalize_project_key(&entry.project_root) == key)
    {
        existing.name = validated_name;
        existing.last_opened_at = now;
        registry.active_project_id = Some(existing.id.clone());
    } else {
        let entry = ProjectEntry {
            id: generate_project_id(),
            name: validated_name,
            project_root: validated_root,
            last_opened_at: now,
        };
        registry.active_project_id = Some(entry.id.clone());
        registry.projects.push(entry);
    }

    validate_registry(&registry)?;
    atomic_write_registry(config_dir, &registry)?;
    Ok(registry)
}

/// Sets the active project id in `<config_dir>/projects.json`.
pub fn projects_set_active_in_dir(
    config_dir: &Path,
    project_id: Option<&str>,
) -> Result<ProjectRegistry, WorkspaceError> {
    let mut registry = projects_list_in_dir(config_dir)?;

    if let Some(id) = project_id {
        let now = utc_now_rfc3339();
        let entry = registry
            .projects
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| WorkspaceError::NotFound(format!("projeto não encontrado: {id}")))?;
        entry.last_opened_at = now;
        registry.active_project_id = Some(entry.id.clone());
    } else {
        registry.active_project_id = None;
    }

    atomic_write_registry(config_dir, &registry)?;
    Ok(registry)
}

/// Removes a project entry from `<config_dir>/projects.json` without touching project files on disk.
pub fn projects_remove_in_dir(
    config_dir: &Path,
    project_id: &str,
) -> Result<ProjectRegistry, WorkspaceError> {
    let mut registry = projects_list_in_dir(config_dir)?;
    let initial_len = registry.projects.len();
    registry.projects.retain(|entry| entry.id != project_id);

    if registry.projects.len() == initial_len {
        return Err(WorkspaceError::NotFound(format!(
            "projeto não encontrado: {project_id}"
        )));
    }

    if registry.active_project_id.as_deref() == Some(project_id) {
        registry.active_project_id = registry.projects.first().map(|entry| entry.id.clone());
    }

    atomic_write_registry(config_dir, &registry)?;
    Ok(registry)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let pid = std::process::id();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let seq = PROJECT_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("maestrinho-projects-{label}-{pid}-{nanos}-{seq}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn cleanup_dir(path: &Path) {
        let _ = fs::remove_dir_all(path);
    }

    #[test]
    fn list_missing_returns_empty_registry() {
        let dir = make_temp_dir("missing");
        let reg = projects_list_in_dir(&dir).expect("missing file returns empty");
        assert_eq!(reg.schema_version, PROJECTS_SCHEMA_VERSION);
        assert_eq!(reg.active_project_id, None);
        assert!(reg.projects.is_empty());
        cleanup_dir(&dir);
    }

    #[test]
    fn upsert_roundtrips_atomically_with_camel_case() {
        let config_dir = make_temp_dir("roundtrip-cfg");
        let project_dir = make_temp_dir("Área Café");
        let root_str = project_dir.to_string_lossy().into_owned();

        let reg = projects_upsert_in_dir(&config_dir, &root_str, "  Projeto Café  ")
            .expect("upsert succeeds");
        assert_eq!(reg.projects.len(), 1);
        assert_eq!(reg.projects[0].name, "Projeto Café");
        assert_eq!(reg.active_project_id.as_deref(), Some(reg.projects[0].id.as_str()));

        let loaded = projects_list_in_dir(&config_dir).expect("list succeeds");
        assert_eq!(loaded, reg);

        // No orphan .tmp files remain.
        let entries: Vec<String> = fs::read_dir(&config_dir)
            .expect("read config dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![PROJECTS_FILE_NAME.to_string()]);

        // Verify camelCase keys on disk.
        let raw = fs::read_to_string(config_dir.join(PROJECTS_FILE_NAME)).expect("read json");
        let value: serde_json::Value = serde_json::from_str(&raw).expect("parse json");
        assert_eq!(value["schemaVersion"], 1);
        assert_eq!(value["activeProjectId"], reg.projects[0].id);
        assert_eq!(value["projects"][0]["projectRoot"], root_str);
        assert!(value["projects"][0]["lastOpenedAt"].is_string());

        cleanup_dir(&config_dir);
        cleanup_dir(&project_dir);
    }

    #[test]
    fn upsert_deduplicates_windows_case_and_separators() {
        let config_dir = make_temp_dir("dedup-cfg");
        let project_dir = make_temp_dir("MyProject");
        let original = project_dir.to_string_lossy().into_owned();
        let slash_variant = format!("{}/", original.replace('\\', "/"));

        let first = projects_upsert_in_dir(&config_dir, &original, "Nome Inicial")
            .expect("first upsert");
        assert_eq!(first.projects.len(), 1);
        let first_id = first.projects[0].id.clone();

        #[cfg(windows)]
        let variant = slash_variant.to_lowercase();
        #[cfg(not(windows))]
        let variant = slash_variant;

        let second = projects_upsert_in_dir(&config_dir, &variant, "Nome Atualizado")
            .expect("second upsert deduplicates");
        assert_eq!(second.projects.len(), 1);
        assert_eq!(second.projects[0].id, first_id);
        assert_eq!(second.projects[0].name, "Nome Atualizado");
        assert_eq!(second.active_project_id.as_deref(), Some(first_id.as_str()));

        cleanup_dir(&config_dir);
        cleanup_dir(&project_dir);
    }

    #[test]
    fn remove_updates_active_project_without_deleting_project_dir() {
        let config_dir = make_temp_dir("remove-cfg");
        let proj_a = make_temp_dir("proj-a");
        let proj_b = make_temp_dir("proj-b");
        let marker = proj_a.join("keep-me.txt");
        fs::write(&marker, "dados").expect("write marker");

        let reg = projects_upsert_in_dir(&config_dir, &proj_a.to_string_lossy(), "A")
            .expect("upsert A");
        let id_a = reg.projects[0].id.clone();
        let reg = projects_upsert_in_dir(&config_dir, &proj_b.to_string_lossy(), "B")
            .expect("upsert B");
        let id_b = reg.projects[1].id.clone();
        assert_eq!(reg.active_project_id.as_deref(), Some(id_b.as_str()));

        let after_remove_b = projects_remove_in_dir(&config_dir, &id_b).expect("remove B");
        assert_eq!(after_remove_b.projects.len(), 1);
        assert_eq!(after_remove_b.active_project_id.as_deref(), Some(id_a.as_str()));
        assert!(proj_b.is_dir(), "project B folder must never be deleted");

        let after_remove_a = projects_remove_in_dir(&config_dir, &id_a).expect("remove A");
        assert!(after_remove_a.projects.is_empty());
        assert_eq!(after_remove_a.active_project_id, None);
        assert!(marker.is_file(), "project A files must remain intact");

        assert!(matches!(
            projects_remove_in_dir(&config_dir, "missing-id"),
            Err(WorkspaceError::NotFound(_))
        ));

        cleanup_dir(&config_dir);
        cleanup_dir(&proj_a);
        cleanup_dir(&proj_b);
    }

    #[test]
    fn rejects_invalid_names_and_path_traversal() {
        let config_dir = make_temp_dir("invalid-cfg");
        let proj = make_temp_dir("invalid-proj");
        let root_str = proj.to_string_lossy().into_owned();

        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &root_str, "   "),
            Err(WorkspaceError::Validation(_))
        ));
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &root_str, "bad\0name"),
            Err(WorkspaceError::Validation(_))
        ));
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &root_str, "bad\nname"),
            Err(WorkspaceError::Validation(_))
        ));
        let too_long = "a".repeat(MAX_PROJECT_NAME_CHARS + 1);
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &root_str, &too_long),
            Err(WorkspaceError::Validation(_))
        ));

        assert!(matches!(
            projects_upsert_in_dir(&config_dir, "relative/path", "Valid"),
            Err(WorkspaceError::InvalidProjectRoot(_))
        ));
        let traversal = format!("{root_str}{}..", std::path::MAIN_SEPARATOR);
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &traversal, "Valid"),
            Err(WorkspaceError::InvalidPath(_))
        ));
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &format!("{root_str}\0"), "Valid"),
            Err(WorkspaceError::InvalidProjectRoot(_))
        ));

        cleanup_dir(&config_dir);
        cleanup_dir(&proj);
    }

    #[test]
    fn corrupted_and_unsupported_registry_are_not_overwritten() {
        let config_dir = make_temp_dir("corrupted-cfg");
        let proj = make_temp_dir("corrupted-proj");
        let root_str = proj.to_string_lossy().into_owned();
        let file = config_dir.join(PROJECTS_FILE_NAME);

        let corrupted = "{ invalid json";
        fs::write(&file, corrupted).expect("write corrupted");

        assert!(matches!(
            projects_list_in_dir(&config_dir),
            Err(WorkspaceError::Corrupted(_))
        ));
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &root_str, "Teste"),
            Err(WorkspaceError::Corrupted(_))
        ));
        assert!(matches!(
            projects_remove_in_dir(&config_dir, "id-1"),
            Err(WorkspaceError::Corrupted(_))
        ));
        assert_eq!(fs::read_to_string(&file).expect("read back"), corrupted);

        let future = serde_json::json!({
            "schemaVersion": 99,
            "activeProjectId": null,
            "projects": []
        })
        .to_string();
        fs::write(&file, &future).expect("write future schema");
        assert!(matches!(
            projects_list_in_dir(&config_dir),
            Err(WorkspaceError::UnsupportedSchemaVersion(_))
        ));
        assert!(matches!(
            projects_upsert_in_dir(&config_dir, &root_str, "Teste"),
            Err(WorkspaceError::UnsupportedSchemaVersion(_))
        ));
        assert_eq!(fs::read_to_string(&file).expect("read back"), future);

        cleanup_dir(&config_dir);
        cleanup_dir(&proj);
    }
}
