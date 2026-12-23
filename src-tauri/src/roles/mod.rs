use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::contracts::MAESTRINHO_DIR_NAME;

pub const ROLES_SCHEMA_VERSION: u32 = 1;
pub const ROLES_DIR_NAME: &str = "roles";
pub const MAX_ROLE_ID_LEN: usize = 64;
pub const MAX_INSTRUCTION_FILE_BYTES: usize = 256 * 1024;
pub const ENV_ROLE_ID: &str = "MAESTRINHO_ROLE_ID";
pub const ENV_ROLE_PATH: &str = "MAESTRINHO_ROLE_PATH";
pub const INSTRUCTION_FILE_NAMES: &[&str] = &["AGENTS.md", "CLAUDE.md"];

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum RoleError {
    #[error("diretório do projeto inválido: {0}")]
    InvalidProjectRoot(String),
    #[error("id de role inválido: {0}")]
    InvalidRoleId(String),
    #[error("caminho inseguro ou inválido: {0}")]
    InvalidPath(String),
    #[error("role não encontrada: {0}")]
    NotFound(String),
    #[error("role.json corrompido ou inválido: {0}")]
    Corrupted(String),
    #[error("versão de schema de role não suportada: {0}")]
    UnsupportedSchemaVersion(String),
    #[error("validação de role falhou: {0}")]
    Validation(String),
    #[error("erro de I/O: {0}")]
    Io(String),
}

fn default_role_schema_version() -> u32 {
    ROLES_SCHEMA_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentRole {
    #[serde(default = "default_role_schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub default_provider: Option<String>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub allowed_tools: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInstructionFile {
    pub file_name: String,
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

/// Validates a portable role identifier: `[a-z0-9_-]`, non-empty, max 64 characters.
pub fn validate_role_id(role_id: &str) -> Result<(), RoleError> {
    if role_id.is_empty() {
        return Err(RoleError::InvalidRoleId("id vazio".to_string()));
    }
    if role_id.len() > MAX_ROLE_ID_LEN {
        return Err(RoleError::InvalidRoleId(format!(
            "id excede o limite de {MAX_ROLE_ID_LEN} caracteres"
        )));
    }
    if !role_id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err(RoleError::InvalidRoleId(format!(
            "id '{role_id}' deve conter apenas [a-z0-9_-]"
        )));
    }
    Ok(())
}

pub fn validate_role(role: &AgentRole) -> Result<(), RoleError> {
    if role.schema_version != ROLES_SCHEMA_VERSION {
        return Err(RoleError::UnsupportedSchemaVersion(format!(
            "recebida {}, esperada {}",
            role.schema_version, ROLES_SCHEMA_VERSION
        )));
    }
    validate_role_id(&role.id)?;

    let name = role.name.trim();
    if name.is_empty() || name.contains('\0') || name.contains('\r') || name.contains('\n') {
        return Err(RoleError::Validation(
            "name deve ser não vazio e de linha única".to_string(),
        ));
    }
    if role.description.contains('\0') || role.system_prompt.contains('\0') {
        return Err(RoleError::Validation(
            "campos de texto não podem conter byte nulo".to_string(),
        ));
    }
    if let Some(ref provider) = role.default_provider {
        if provider.contains('\0') || provider.contains('\r') || provider.contains('\n') {
            return Err(RoleError::Validation(
                "defaultProvider contém caractere inválido".to_string(),
            ));
        }
    }
    if let Some(ref model) = role.default_model {
        if model.contains('\0') || model.contains('\r') || model.contains('\n') {
            return Err(RoleError::Validation(
                "defaultModel contém caractere inválido".to_string(),
            ));
        }
    }
    for tool in &role.allowed_tools {
        if tool.contains('\0') {
            return Err(RoleError::Validation(
                "allowedTools contém byte nulo".to_string(),
            ));
        }
    }
    for tag in &role.tags {
        if tag.contains('\0') {
            return Err(RoleError::Validation("tags contém byte nulo".to_string()));
        }
    }
    Ok(())
}

fn validate_root_dir(root_str: &str, label: &str) -> Result<(PathBuf, PathBuf), RoleError> {
    if root_str.trim().is_empty() || root_str.contains('\0') {
        return Err(RoleError::InvalidProjectRoot(format!(
            "{label} vazio ou contendo byte nulo"
        )));
    }

    let root = PathBuf::from(root_str);
    if !root.is_absolute() {
        return Err(RoleError::InvalidProjectRoot(format!(
            "{label} deve ser um caminho absoluto: {root_str}"
        )));
    }
    if root
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(RoleError::InvalidPath(format!(
            "path traversal não permitido em {label}: {root_str}"
        )));
    }

    let metadata = fs::metadata(&root).map_err(|err| {
        RoleError::InvalidProjectRoot(format!("não foi possível acessar '{root_str}': {err}"))
    })?;
    if !metadata.is_dir() {
        return Err(RoleError::InvalidProjectRoot(format!(
            "{label} não é um diretório: {root_str}"
        )));
    }

    let canonical_root = fs::canonicalize(&root).map_err(|err| {
        RoleError::Io(format!("falha ao resolver caminho '{root_str}': {err}"))
    })?;
    Ok((root, canonical_root))
}

fn ensure_safe_path_component(
    path: &Path,
    canonical_root: &Path,
    expect_dir: bool,
    expect_file: bool,
    label: &str,
) -> Result<(), RoleError> {
    if fs::symlink_metadata(path).is_err() {
        return Ok(());
    }
    let target = fs::canonicalize(path)
        .map_err(|err| RoleError::InvalidPath(format!("{label} inválido ou inacessível: {err}")))?;
    if !target.starts_with(canonical_root) {
        return Err(RoleError::InvalidPath(format!(
            "{label} escapa da raiz via symlink/junction"
        )));
    }
    if expect_dir && !target.is_dir() {
        return Err(RoleError::InvalidPath(format!(
            "{label} existe, mas não é um diretório"
        )));
    }
    if expect_file && !target.is_file() {
        return Err(RoleError::InvalidPath(format!(
            "{label} existe, mas não é um arquivo regular"
        )));
    }
    Ok(())
}

fn resolve_roles_dir(project_root: &str) -> Result<(PathBuf, PathBuf, PathBuf), RoleError> {
    let (root, canonical_root) = validate_root_dir(project_root, "projectRoot")?;
    let maestrinho_dir = root.join(MAESTRINHO_DIR_NAME);
    let roles_dir = maestrinho_dir.join(ROLES_DIR_NAME);

    ensure_safe_path_component(&maestrinho_dir, &canonical_root, true, false, ".maestrinho")?;
    ensure_safe_path_component(
        &roles_dir,
        &canonical_root,
        true,
        false,
        ".maestrinho/roles",
    )?;
    Ok((root, canonical_root, roles_dir))
}

fn read_role_file(path: &Path, expected_id: &str) -> Result<AgentRole, RoleError> {
    let raw = fs::read_to_string(path).map_err(|err| {
        RoleError::Io(format!("falha ao ler '{}': {err}", path.display()))
    })?;
    let role: AgentRole = serde_json::from_str(&raw).map_err(|err| {
        RoleError::Corrupted(format!("JSON inválido em '{}': {err}", path.display()))
    })?;
    validate_role(&role)?;
    if role.id != expected_id {
        return Err(RoleError::Corrupted(format!(
            "id '{}' dentro de '{}' diverge do nome do arquivo '{expected_id}.json'",
            role.id,
            path.display()
        )));
    }
    Ok(role)
}

fn atomic_write_role(target: &Path, role: &AgentRole) -> Result<(), RoleError> {
    let parent = target.parent().ok_or_else(|| {
        RoleError::InvalidPath(format!("caminho sem diretório pai: {}", target.display()))
    })?;

    let mut payload = serde_json::to_vec_pretty(role)
        .map_err(|err| RoleError::Io(format!("falha ao serializar role: {err}")))?;
    payload.push(b'\n');

    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = parent.join(format!(".role.{pid}.{nanos}.{seq}.tmp"));

    let write_res = (|| -> Result<(), RoleError> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|err| {
                RoleError::Io(format!(
                    "falha ao criar arquivo temporário '{}': {err}",
                    temp_path.display()
                ))
            })?;
        file.write_all(&payload)
            .map_err(|err| RoleError::Io(format!("falha ao gravar temp: {err}")))?;
        file.flush()
            .map_err(|err| RoleError::Io(format!("falha ao dar flush: {err}")))?;
        file.sync_all()
            .map_err(|err| RoleError::Io(format!("falha ao sincronizar temp: {err}")))?;
        drop(file);
        fs::rename(&temp_path, target)
            .map_err(|err| RoleError::Io(format!("falha no rename atômico: {err}")))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_res
}

fn normalize_role(role: &AgentRole) -> AgentRole {
    let default_provider = role
        .default_provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let default_model = role
        .default_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let allowed_tools = role
        .allowed_tools
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    let tags = role
        .tags
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect();

    AgentRole {
        schema_version: ROLES_SCHEMA_VERSION,
        id: role.id.clone(),
        name: role.name.trim().to_string(),
        description: role.description.trim().to_string(),
        system_prompt: role.system_prompt.clone(),
        default_provider,
        default_model,
        allowed_tools,
        tags,
    }
}

pub fn role_list(project_root: &str) -> Result<Vec<AgentRole>, RoleError> {
    let (_root, canonical_root, roles_dir) = resolve_roles_dir(project_root)?;
    if fs::symlink_metadata(&roles_dir).is_err() {
        return Ok(Vec::new());
    }

    let mut roles = Vec::new();
    let entries = fs::read_dir(&roles_dir).map_err(|err| {
        RoleError::Io(format!(
            "falha ao listar '{}': {err}",
            roles_dir.display()
        ))
    })?;

    for entry in entries {
        let entry = entry.map_err(|err| RoleError::Io(format!("falha ao ler entrada: {err}")))?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let stem = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) => s,
            None => continue,
        };
        if stem.starts_with('.') {
            continue;
        }
        validate_role_id(stem)?;
        ensure_safe_path_component(
            &path,
            &canonical_root,
            false,
            true,
            &format!(".maestrinho/roles/{stem}.json"),
        )?;
        let role = read_role_file(&path, stem)?;
        roles.push(role);
    }

    roles.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(roles)
}

pub fn role_save(project_root: &str, role: &AgentRole) -> Result<AgentRole, RoleError> {
    validate_role(role)?;
    let normalized = normalize_role(role);
    let (_root, canonical_root, roles_dir) = resolve_roles_dir(project_root)?;

    fs::create_dir_all(&roles_dir).map_err(|err| {
        RoleError::Io(format!(
            "falha ao criar diretório '{}': {err}",
            roles_dir.display()
        ))
    })?;
    let maestrinho_dir = roles_dir
        .parent()
        .ok_or_else(|| RoleError::InvalidPath("caminho .maestrinho inválido".to_string()))?;
    ensure_safe_path_component(maestrinho_dir, &canonical_root, true, false, ".maestrinho")?;
    ensure_safe_path_component(
        &roles_dir,
        &canonical_root,
        true,
        false,
        ".maestrinho/roles",
    )?;

    let target = roles_dir.join(format!("{}.json", normalized.id));
    ensure_safe_path_component(
        &target,
        &canonical_root,
        false,
        true,
        &format!(".maestrinho/roles/{}.json", normalized.id),
    )?;

    if fs::symlink_metadata(&target).is_ok() {
        let _ = read_role_file(&target, &normalized.id)?;
    }

    atomic_write_role(&target, &normalized)?;
    Ok(normalized)
}

pub fn role_delete(project_root: &str, role_id: &str) -> Result<(), RoleError> {
    validate_role_id(role_id)?;
    let (_root, canonical_root, roles_dir) = resolve_roles_dir(project_root)?;
    let target = roles_dir.join(format!("{role_id}.json"));
    let label = format!(".maestrinho/roles/{role_id}.json");
    ensure_safe_path_component(&target, &canonical_root, false, true, &label)?;

    if fs::symlink_metadata(&target).is_err() {
        return Err(RoleError::NotFound(role_id.to_string()));
    }
    fs::remove_file(&target)
        .map_err(|err| RoleError::Io(format!("falha ao remover '{}': {err}", target.display())))?;
    Ok(())
}

/// Validates `role_id`, verifies no symlink/junction escape under `<project_root>/.maestrinho/roles/<id>.json`,
/// checks that the role JSON is valid, and returns the resolved clean path suitable for PTY env injection.
pub fn resolve_role_file_path(project_root: &str, role_id: &str) -> Result<PathBuf, RoleError> {
    validate_role_id(role_id)?;
    let (_root, canonical_root, roles_dir) = resolve_roles_dir(project_root)?;
    let target = roles_dir.join(format!("{role_id}.json"));
    let label = format!(".maestrinho/roles/{role_id}.json");
    ensure_safe_path_component(&target, &canonical_root, false, true, &label)?;

    if fs::symlink_metadata(&target).is_err() {
        return Err(RoleError::NotFound(role_id.to_string()));
    }
    let _ = read_role_file(&target, role_id)?;
    Ok(target)
}

fn decode_utf8_prefix_capped(bytes: &[u8], max_bytes: usize) -> (String, bool) {
    if bytes.len() <= max_bytes {
        return (String::from_utf8_lossy(bytes).into_owned(), false);
    }

    let mut cut = max_bytes;
    // Step back up to 3 bytes if we landed inside a multi-byte UTF-8 character sequence.
    while cut > 0 && (bytes[cut] & 0b1100_0000) == 0b1000_0000 {
        cut -= 1;
    }
    (String::from_utf8_lossy(&bytes[..cut]).into_owned(), true)
}

/// Loads `AGENTS.md` and `CLAUDE.md` from `workdir` (read-only, capped at 256 KiB each,
/// protected against symlink/junction escape, silently skipping missing files).
pub fn role_load_project_instructions(
    workdir: &str,
) -> Result<Vec<ProjectInstructionFile>, RoleError> {
    let (root, canonical_root) = validate_root_dir(workdir, "workdir")?;
    let mut results = Vec::new();

    for file_name in INSTRUCTION_FILE_NAMES {
        let candidate = root.join(file_name);
        if fs::symlink_metadata(&candidate).is_err() {
            continue;
        }
        ensure_safe_path_component(&candidate, &canonical_root, false, true, file_name)?;

        let file = File::open(&candidate).map_err(|err| {
            RoleError::Io(format!("falha ao abrir '{}': {err}", candidate.display()))
        })?;
        let mut bytes = Vec::new();
        file.take((MAX_INSTRUCTION_FILE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|err| {
                RoleError::Io(format!("falha ao ler '{}': {err}", candidate.display()))
            })?;

        let (content, truncated) = decode_utf8_prefix_capped(&bytes, MAX_INSTRUCTION_FILE_BYTES);
        results.push(ProjectInstructionFile {
            file_name: (*file_name).to_string(),
            path: candidate.to_string_lossy().into_owned(),
            content,
            truncated,
        });
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-roles-{label}-{}-{nanos}",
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

    fn sample_role(id: &str, name: &str) -> AgentRole {
        AgentRole {
            schema_version: ROLES_SCHEMA_VERSION,
            id: id.to_string(),
            name: name.to_string(),
            description: "Revisa PRs e escreve testes.".to_string(),
            system_prompt: "Seja rigoroso e objetivo com acentuação: café.".to_string(),
            default_provider: Some("claude".to_string()),
            default_model: Some("sonnet".to_string()),
            allowed_tools: vec!["read_file".to_string(), "  ".to_string(), "run_command".to_string()],
            tags: vec!["qa".to_string(), "review".to_string()],
        }
    }

    #[test]
    fn validates_role_id_strictly() {
        for ok_id in ["qa", "dev_backend", "scrum-master-1", "a"] {
            assert!(validate_role_id(ok_id).is_ok(), "expected ok for {ok_id}");
        }
        let too_long = "a".repeat(MAX_ROLE_ID_LEN + 1);
        for bad_id in [
            "",
            "../evil",
            "a/b",
            "a\\b",
            "QA",
            "dev space",
            "café",
            "role.json",
            "bad\0id",
            too_long.as_str(),
        ] {
            assert!(
                matches!(validate_role_id(bad_id), Err(RoleError::InvalidRoleId(_))),
                "expected InvalidRoleId for {bad_id:?}"
            );
        }
    }

    #[test]
    fn crud_roundtrip_with_windows_spaces_and_accents() {
        let dir = TempDirGuard::new("Área Café");
        let root = dir.path().to_string_lossy().into_owned();

        assert!(role_list(&root).expect("empty list").is_empty());

        let qa = sample_role("qa_reviewer", "QA Reviewer");
        let dev = sample_role("dev-core", "Dev Core");
        let saved_qa = role_save(&root, &qa).expect("save qa");
        assert_eq!(saved_qa.allowed_tools, vec!["read_file", "run_command"]);
        role_save(&root, &dev).expect("save dev");

        let listed = role_list(&root).expect("list");
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "dev-core");
        assert_eq!(listed[1].id, "qa_reviewer");

        let resolved = resolve_role_file_path(&root, "qa_reviewer").expect("resolve path");
        assert!(resolved.is_file());
        assert!(resolved.ends_with(Path::new(".maestrinho").join("roles").join("qa_reviewer.json")));

        role_delete(&root, "dev-core").expect("delete");
        assert!(matches!(
            role_delete(&root, "dev-core"),
            Err(RoleError::NotFound(_))
        ));
        assert_eq!(role_list(&root).expect("list after delete").len(), 1);
    }

    #[test]
    fn detects_corrupted_role_and_id_mismatch_without_overwriting() {
        let dir = TempDirGuard::new("corrupt");
        let root = dir.path().to_string_lossy().into_owned();
        let roles_dir = dir.path().join(".maestrinho").join("roles");
        fs::create_dir_all(&roles_dir).expect("mkdir roles");
        let bad_file = roles_dir.join("broken.json");
        fs::write(&bad_file, "{not-json").expect("write broken");

        assert!(matches!(role_list(&root), Err(RoleError::Corrupted(_))));
        assert_eq!(fs::read_to_string(&bad_file).unwrap(), "{not-json");

        // Mismatched id inside JSON must also fail.
        fs::remove_file(&bad_file).expect("rm broken");
        let mismatched = sample_role("other-id", "Wrong");
        let mismatch_path = roles_dir.join("expected.json");
        fs::write(
            &mismatch_path,
            serde_json::to_string(&mismatched).expect("serialize"),
        )
        .expect("write mismatch");
        assert!(matches!(
            resolve_role_file_path(&root, "expected"),
            Err(RoleError::Corrupted(_))
        ));
    }

    #[test]
    fn role_save_refuses_to_overwrite_corrupted_or_future_schema_file() {
        let dir = TempDirGuard::new("no-overwrite");
        let root = dir.path().to_string_lossy().into_owned();
        let roles_dir = dir.path().join(".maestrinho").join("roles");
        fs::create_dir_all(&roles_dir).expect("mkdir roles");

        // 1. Corrupted JSON must not be overwritten.
        let corrupt_path = roles_dir.join("qa.json");
        let corrupt_raw = "{corrupted";
        fs::write(&corrupt_path, corrupt_raw).expect("write corrupt");
        let save_corrupt = role_save(&root, &sample_role("qa", "QA"));
        assert!(matches!(save_corrupt, Err(RoleError::Corrupted(_))));
        assert_eq!(
            fs::read_to_string(&corrupt_path).expect("read corrupt"),
            corrupt_raw
        );

        // 2. Future schemaVersion must not be overwritten.
        let future_path = roles_dir.join("future.json");
        let future_raw = r#"{
  "schemaVersion": 99,
  "id": "future",
  "name": "Future Role",
  "description": "v99",
  "systemPrompt": "keep me"
}"#;
        fs::write(&future_path, future_raw).expect("write future");
        let save_future = role_save(&root, &sample_role("future", "Overwrite"));
        assert!(matches!(
            save_future,
            Err(RoleError::UnsupportedSchemaVersion(_))
        ));
        assert_eq!(
            fs::read_to_string(&future_path).expect("read future"),
            future_raw
        );
    }

    #[test]
    fn loads_project_instructions_handles_missing_and_truncates_utf8_at_256kib() {
        let dir = TempDirGuard::new("Instr Área");
        let root = dir.path().to_string_lossy().into_owned();

        // Missing files -> empty list, no error.
        assert!(role_load_project_instructions(&root)
            .expect("empty instructions")
            .is_empty());

        // AGENTS.md slightly over 256 KiB ending across a multi-byte char (`é` = 2 bytes).
        let mut big = "a".repeat(MAX_INSTRUCTION_FILE_BYTES - 1);
        big.push_str("é-extra");
        fs::write(dir.path().join("AGENTS.md"), big.as_bytes()).expect("write AGENTS.md");
        fs::write(dir.path().join("CLAUDE.md"), "# Claude Rules\nCafé 🚀\n")
            .expect("write CLAUDE.md");

        let loaded = role_load_project_instructions(&root).expect("load instructions");
        assert_eq!(loaded.len(), 2);

        assert_eq!(loaded[0].file_name, "AGENTS.md");
        assert!(loaded[0].truncated);
        assert!(loaded[0].content.len() <= MAX_INSTRUCTION_FILE_BYTES);
        assert!(!loaded[0].content.contains('\u{FFFD}'));

        assert_eq!(loaded[1].file_name, "CLAUDE.md");
        assert!(!loaded[1].truncated);
        assert!(loaded[1].content.contains("Café 🚀"));
    }

    #[cfg(windows)]
    #[test]
    fn rejects_ntfs_junction_escape_for_roles_and_instructions() {
        use std::process::Command;

        let proj = TempDirGuard::new("junc-proj");
        let ext = TempDirGuard::new("junc-ext");
        let link = proj.path().join(".maestrinho");
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(ext.path())
            .status()
            .expect("mklink /J");
        assert!(status.success());

        let root = proj.path().to_string_lossy().into_owned();
        let res = role_save(&root, &sample_role("qa", "QA"));
        let list_res = role_list(&root);
        let _ = fs::remove_dir(&link);

        assert!(matches!(res, Err(RoleError::InvalidPath(_))));
        assert!(matches!(list_res, Err(RoleError::InvalidPath(_))));
    }
}
