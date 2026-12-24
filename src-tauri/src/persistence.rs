use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::contracts::{
    validate_workspace, CameraState, Floor, FloorKind, Workspace, WorkspaceError,
    MAESTRINHO_DIR_NAME, WORKSPACE_FILE_NAME, WORKSPACE_SCHEMA_VERSION,
};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
struct ResolvedPaths {
    project_root: PathBuf,
    canonical_root: PathBuf,
    maestrinho_dir: PathBuf,
    workspace_file: PathBuf,
}

fn validate_project_root(project_root: &str) -> Result<ResolvedPaths, WorkspaceError> {
    if project_root.trim().is_empty() || project_root.contains('\0') {
        return Err(WorkspaceError::InvalidProjectRoot(
            "caminho vazio ou contendo byte nulo".to_string(),
        ));
    }

    let root = PathBuf::from(project_root);
    if !root.is_absolute() {
        return Err(WorkspaceError::InvalidProjectRoot(format!(
            "o caminho deve ser absoluto: {project_root}"
        )));
    }

    for component in root.components() {
        if matches!(component, Component::ParentDir) {
            return Err(WorkspaceError::InvalidPath(format!(
                "path traversal não permitido em projectRoot: {project_root}"
            )));
        }
    }

    let metadata = fs::metadata(&root).map_err(|err| {
        WorkspaceError::InvalidProjectRoot(format!("não foi possível acessar '{project_root}': {err}"))
    })?;
    if !metadata.is_dir() {
        return Err(WorkspaceError::InvalidProjectRoot(format!(
            "o caminho não é um diretório: {project_root}"
        )));
    }

    let canonical_root = fs::canonicalize(&root).map_err(|err| {
        WorkspaceError::Io(format!("falha ao resolver caminho '{project_root}': {err}"))
    })?;

    let maestrinho_dir = root.join(MAESTRINHO_DIR_NAME);
    let workspace_file = maestrinho_dir.join(WORKSPACE_FILE_NAME);

    let resolved = ResolvedPaths {
        project_root: root,
        canonical_root,
        maestrinho_dir,
        workspace_file,
    };

    ensure_no_symlink_escape(&resolved)?;

    Ok(resolved)
}

fn ensure_no_symlink_escape(paths: &ResolvedPaths) -> Result<(), WorkspaceError> {
    if fs::symlink_metadata(&paths.maestrinho_dir).is_ok() {
        let target = fs::canonicalize(&paths.maestrinho_dir).map_err(|err| {
            WorkspaceError::InvalidPath(format!(
                ".maestrinho inválido ou inacessível: {err}"
            ))
        })?;
        if !target.starts_with(&paths.canonical_root) {
            return Err(WorkspaceError::InvalidPath(
                ".maestrinho aponta para fora de projectRoot".to_string(),
            ));
        }
        if !target.is_dir() {
            return Err(WorkspaceError::InvalidPath(
                ".maestrinho existe, mas não é um diretório".to_string(),
            ));
        }
    }

    if fs::symlink_metadata(&paths.workspace_file).is_ok() {
        let target = fs::canonicalize(&paths.workspace_file).map_err(|err| {
            WorkspaceError::InvalidPath(format!(
                "workspace.json inválido ou inacessível: {err}"
            ))
        })?;
        if !target.starts_with(&paths.canonical_root) {
            return Err(WorkspaceError::InvalidPath(
                "workspace.json aponta para fora de projectRoot".to_string(),
            ));
        }
        if !target.is_file() {
            return Err(WorkspaceError::InvalidPath(
                "workspace.json existe, mas não é um arquivo regular".to_string(),
            ));
        }
    }

    Ok(())
}

pub(crate) fn utc_now_rfc3339() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = duration.as_secs();
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (UTC proleptic Gregorian calendar).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn generate_workspace_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("ws-{}-{nanos}-{seq}", std::process::id())
}

fn project_display_name(root: &Path) -> String {
    root.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| "maestrinho".to_string())
}

pub fn create_default_workspace(project_root: &Path) -> Workspace {
    let now = utc_now_rfc3339();
    let ground_floor_id = "floor-ground".to_string();
    Workspace {
        schema_version: WORKSPACE_SCHEMA_VERSION,
        id: generate_workspace_id(),
        name: project_display_name(project_root),
        project_root: project_root.to_string_lossy().into_owned(),
        active_floor_id: ground_floor_id.clone(),
        floors: vec![Floor {
            id: ground_floor_id,
            name: "Ground Floor".to_string(),
            kind: FloorKind::Ground,
            workdir: ".".to_string(),
            branch: None,
            camera: CameraState::default(),
            nodes: Vec::new(),
            edges: Vec::new(),
            bands: Vec::new(),
        }],
        created_at: now.clone(),
        updated_at: now,
    }
}

fn read_workspace_file(workspace_file: &Path) -> Result<Workspace, WorkspaceError> {
    let raw = fs::read_to_string(workspace_file).map_err(|err| {
        WorkspaceError::Io(format!(
            "falha ao ler '{}': {err}",
            workspace_file.display()
        ))
    })?;

    let workspace: Workspace = serde_json::from_str(&raw).map_err(|err| {
        WorkspaceError::Corrupted(format!(
            "JSON inválido em '{}': {err}",
            workspace_file.display()
        ))
    })?;

    validate_workspace(&workspace)?;
    Ok(workspace)
}

fn create_unique_temp_path(dir: &Path) -> PathBuf {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    dir.join(format!(".workspace.{pid}.{nanos}.{seq}.tmp"))
}

fn atomic_write_json(paths: &ResolvedPaths, workspace: &Workspace) -> Result<(), WorkspaceError> {
    fs::create_dir_all(&paths.maestrinho_dir).map_err(|err| {
        WorkspaceError::Io(format!(
            "falha ao criar diretório '{}': {err}",
            paths.maestrinho_dir.display()
        ))
    })?;
    ensure_no_symlink_escape(paths)?;

    let payload = serde_json::to_vec_pretty(workspace).map_err(|err| {
        WorkspaceError::Io(format!("falha ao serializar workspace: {err}"))
    })?;

    let temp_path = create_unique_temp_path(&paths.maestrinho_dir);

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

        fs::rename(&temp_path, &paths.workspace_file).map_err(|err| {
            WorkspaceError::Io(format!(
                "falha ao substituir '{}' atomicamente: {err}",
                paths.workspace_file.display()
            ))
        })?;

        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }

    write_result
}

/// Opens an existing workspace or initializes `<project_root>/.maestrinho/workspace.json`,
/// optionally applying a validated custom display name.
/// Never overwrites a corrupted or unsupported existing workspace file.
pub fn workspace_open_with_name(
    project_root: &str,
    name: Option<&str>,
) -> Result<Workspace, WorkspaceError> {
    let paths = validate_project_root(project_root)?;
    let custom_name = match name {
        Some(raw) => Some(crate::projects::validate_project_name(raw)?),
        None => None,
    };

    if paths.workspace_file.exists() {
        let mut workspace = read_workspace_file(&paths.workspace_file)?;
        if let Some(custom) = custom_name {
            if workspace.name != custom {
                workspace.name = custom;
                workspace.updated_at = utc_now_rfc3339();
                validate_workspace(&workspace)?;
                atomic_write_json(&paths, &workspace)?;
            }
        }
        return Ok(workspace);
    }

    let mut workspace = create_default_workspace(&paths.project_root);
    if let Some(custom) = custom_name {
        workspace.name = custom;
    }
    validate_workspace(&workspace)?;
    atomic_write_json(&paths, &workspace)?;
    Ok(workspace)
}

/// Opens an existing workspace or initializes `<project_root>/.maestrinho/workspace.json`.
/// Never overwrites a corrupted or unsupported existing workspace file.
pub fn workspace_open(project_root: &str) -> Result<Workspace, WorkspaceError> {
    workspace_open_with_name(project_root, None)
}

/// Loads an existing workspace without modifying the filesystem.
pub fn workspace_load(project_root: &str) -> Result<Workspace, WorkspaceError> {
    let paths = validate_project_root(project_root)?;
    if !paths.workspace_file.exists() {
        return Err(WorkspaceError::NotFound(
            paths.workspace_file.to_string_lossy().into_owned(),
        ));
    }

    read_workspace_file(&paths.workspace_file)
}

/// Validates and atomically persists `workspace` to `<project_root>/.maestrinho/workspace.json`.
/// Refuses to silently overwrite an existing corrupted workspace file.
pub fn workspace_save(project_root: &str, workspace: &Workspace) -> Result<(), WorkspaceError> {
    let paths = validate_project_root(project_root)?;
    validate_workspace(workspace)?;

    if paths.workspace_file.exists() {
        // Protect existing corrupted or unsupported files from silent overwrite.
        let _ = read_workspace_file(&paths.workspace_file)?;
    }

    atomic_write_json(&paths, workspace)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::contracts::{
        Band, CableEdge, CableKind, CanvasNode, NodeKind, ProviderConfig, ProviderKind,
    };

    fn make_temp_dir(label: &str) -> PathBuf {
        let pid = std::process::id();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("maestrinho-test-{label}-{pid}-{nanos}-{seq}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn cleanup_dir(path: &Path) {
        let _ = fs::remove_dir_all(path);
    }

    fn sample_multi_floor_workspace(root: &Path) -> Workspace {
        let mut env = BTreeMap::new();
        env.insert("FOO".to_string(), "bar".to_string());

        let mut metadata = BTreeMap::new();
        metadata.insert("role".to_string(), "dev".to_string());

        Workspace {
            schema_version: WORKSPACE_SCHEMA_VERSION,
            id: "ws-multi".to_string(),
            name: "Projeto Café".to_string(),
            project_root: root.to_string_lossy().into_owned(),
            active_floor_id: "floor-worktree".to_string(),
            created_at: "2026-12-23T00:00:00Z".to_string(),
            updated_at: "2026-12-23T00:01:00Z".to_string(),
            floors: vec![
                Floor {
                    id: "floor-ground".to_string(),
                    name: "Ground Floor".to_string(),
                    kind: FloorKind::Ground,
                    workdir: ".".to_string(),
                    branch: Some("main".to_string()),
                    camera: CameraState {
                        x: 10.5,
                        y: -24.0,
                        zoom: 1.25,
                    },
                    nodes: vec![
                        CanvasNode {
                            id: "node-1".to_string(),
                            title: "Dev Agent".to_string(),
                            kind: NodeKind::Agent,
                            x: 100.0,
                            y: 200.0,
                            width: 480.0,
                            height: 320.0,
                            provider: Some(ProviderConfig {
                                kind: ProviderKind::Agy,
                                label: "Antigravity CLI".to_string(),
                                command: Some("agy".to_string()),
                                args: vec!["--status".to_string()],
                                env,
                            }),
                            content_ref: Some("notes/dev.md".to_string()),
                            role_id: None,
                            metadata,
                        },
                        CanvasNode {
                            id: "node-2".to_string(),
                            title: "PowerShell".to_string(),
                            kind: NodeKind::Terminal,
                            x: 680.0,
                            y: 200.0,
                            width: 460.0,
                            height: 300.0,
                            provider: Some(ProviderConfig {
                                kind: ProviderKind::Shell,
                                label: "PowerShell".to_string(),
                                command: None,
                                args: Vec::new(),
                                env: BTreeMap::new(),
                            }),
                            content_ref: None,
                            role_id: None,
                            metadata: BTreeMap::new(),
                        },
                    ],
                    edges: vec![CableEdge {
                        id: "edge-1".to_string(),
                        source_node_id: "node-1".to_string(),
                        target_node_id: "node-2".to_string(),
                        kind: CableKind::Control,
                        label: Some("delegate".to_string()),
                        enabled: true,
                        bidirectional: false,
                        manual_gate: true,
                    }],
                    bands: vec![Band {
                        id: "band-1".to_string(),
                        title: "Squad Core".to_string(),
                        color: "emerald".to_string(),
                        x: 60.0,
                        y: 140.0,
                        width: 1120.0,
                        height: 440.0,
                        collapsed: false,
                        node_ids: vec!["node-1".to_string(), "node-2".to_string()],
                    }],
                },
                Floor {
                    id: "floor-worktree".to_string(),
                    name: "Feature Ação".to_string(),
                    kind: FloorKind::Worktree,
                    workdir: ".worktrees/feature-acao".to_string(),
                    branch: Some("feat/acao".to_string()),
                    camera: CameraState::default(),
                    nodes: vec![CanvasNode {
                        id: "node-note".to_string(),
                        title: "Notas".to_string(),
                        kind: NodeKind::Note,
                        x: 0.0,
                        y: 0.0,
                        width: 280.0,
                        height: 180.0,
                        provider: None,
                        content_ref: Some("notes/resumo.md".to_string()),
                        role_id: None,
                        metadata: BTreeMap::new(),
                    }],
                    edges: Vec::new(),
                    bands: Vec::new(),
                },
            ],
        }
    }

    #[test]
    fn open_creates_maestrinho_dir_and_roundtrips_multi_floor_workspace() {
        let dir = make_temp_dir("roundtrip");
        let root_str = dir.to_string_lossy().into_owned();

        let opened = workspace_open(&root_str).expect("open creates workspace");
        assert_eq!(opened.schema_version, WORKSPACE_SCHEMA_VERSION);
        assert_eq!(opened.floors.len(), 1);
        assert_eq!(opened.floors[0].kind, FloorKind::Ground);
        assert!(dir.join(MAESTRINHO_DIR_NAME).join(WORKSPACE_FILE_NAME).is_file());

        let updated = sample_multi_floor_workspace(&dir);
        workspace_save(&root_str, &updated).expect("atomic save succeeds");

        let loaded = workspace_load(&root_str).expect("load returns saved workspace");
        assert_eq!(loaded, updated);

        // Ensure no orphan .tmp files remain after atomic overwrite.
        let entries: Vec<String> = fs::read_dir(dir.join(MAESTRINHO_DIR_NAME))
            .expect("read .maestrinho")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![WORKSPACE_FILE_NAME.to_string()]);

        // Verify camelCase JSON keys and explicit error tagging format on disk.
        let raw = fs::read_to_string(dir.join(MAESTRINHO_DIR_NAME).join(WORKSPACE_FILE_NAME))
            .expect("read json");
        let value: serde_json::Value = serde_json::from_str(&raw).expect("parse json");
        assert_eq!(value["schemaVersion"], 1);
        assert_eq!(value["activeFloorId"], "floor-worktree");
        assert_eq!(value["floors"][0]["edges"][0]["sourceNodeId"], "node-1");
        assert_eq!(value["floors"][0]["bands"][0]["nodeIds"][0], "node-1");
        assert_eq!(value["floors"][0]["bands"][0]["collapsed"], false);

        cleanup_dir(&dir);
    }

    #[test]
    fn supports_windows_paths_with_spaces_and_accents() {
        let dir = make_temp_dir("Área de Projetos Café");
        let root_str = dir.to_string_lossy().into_owned();

        let created = workspace_open(&root_str).expect("open with spaces and accents");
        let loaded = workspace_load(&root_str).expect("load with spaces and accents");
        assert_eq!(created, loaded);

        cleanup_dir(&dir);
    }

    #[test]
    fn load_missing_workspace_returns_not_found() {
        let dir = make_temp_dir("missing");
        let root_str = dir.to_string_lossy().into_owned();

        let err = workspace_load(&root_str).expect_err("must return not found");
        assert!(matches!(err, WorkspaceError::NotFound(_)));

        cleanup_dir(&dir);
    }

    #[test]
    fn corrupted_workspace_returns_error_without_overwriting() {
        let dir = make_temp_dir("corrupted");
        let root_str = dir.to_string_lossy().into_owned();
        let maestrinho_dir = dir.join(MAESTRINHO_DIR_NAME);
        fs::create_dir_all(&maestrinho_dir).expect("create .maestrinho");
        let ws_file = maestrinho_dir.join(WORKSPACE_FILE_NAME);
        let corrupted_content = "{ invalid json :::";
        fs::write(&ws_file, corrupted_content).expect("write corrupted file");

        assert!(matches!(
            workspace_load(&root_str),
            Err(WorkspaceError::Corrupted(_))
        ));
        assert!(matches!(
            workspace_open(&root_str),
            Err(WorkspaceError::Corrupted(_))
        ));

        let candidate = sample_multi_floor_workspace(&dir);
        assert!(matches!(
            workspace_save(&root_str, &candidate),
            Err(WorkspaceError::Corrupted(_))
        ));

        // Original corrupted bytes must remain completely intact for manual recovery.
        let after = fs::read_to_string(&ws_file).expect("read corrupted file");
        assert_eq!(after, corrupted_content);

        cleanup_dir(&dir);
    }

    #[test]
    fn rejects_invalid_schema_version_and_path_traversal() {
        let dir = make_temp_dir("validation");
        let root_str = dir.to_string_lossy().into_owned();

        let mut ws = sample_multi_floor_workspace(&dir);
        ws.schema_version = 99;
        assert!(matches!(
            workspace_save(&root_str, &ws),
            Err(WorkspaceError::UnsupportedSchemaVersion(_))
        ));

        let mut ws_bad_ref = sample_multi_floor_workspace(&dir);
        ws_bad_ref.floors[0].nodes[0].content_ref = Some("../secret.md".to_string());
        assert!(matches!(
            workspace_save(&root_str, &ws_bad_ref),
            Err(WorkspaceError::InvalidPath(_))
        ));

        let traversal = format!("{root_str}{}..", std::path::MAIN_SEPARATOR);
        assert!(matches!(
            workspace_open(&traversal),
            Err(WorkspaceError::InvalidPath(_))
        ));

        assert!(matches!(
            workspace_open("relative/path"),
            Err(WorkspaceError::InvalidProjectRoot(_))
        ));

        cleanup_dir(&dir);
    }

    #[test]
    fn unsupported_schema_file_is_not_overwritten() {
        let dir = make_temp_dir("unsupported-schema");
        let root_str = dir.to_string_lossy().into_owned();
        let maestrinho_dir = dir.join(MAESTRINHO_DIR_NAME);
        fs::create_dir_all(&maestrinho_dir).expect("create .maestrinho");
        let ws_file = maestrinho_dir.join(WORKSPACE_FILE_NAME);
        let mut future_ws = sample_multi_floor_workspace(&dir);
        future_ws.schema_version = 99;
        let original = serde_json::to_string_pretty(&future_ws).expect("serialize future ws");
        fs::write(&ws_file, &original).expect("write future schema file");

        let candidate = sample_multi_floor_workspace(&dir);
        assert!(matches!(
            workspace_save(&root_str, &candidate),
            Err(WorkspaceError::UnsupportedSchemaVersion(_))
        ));
        assert_eq!(fs::read_to_string(&ws_file).expect("read back"), original);

        cleanup_dir(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn rejects_ntfs_junction_escape_for_maestrinho_dir() {
        use std::process::Command;

        let project_dir = make_temp_dir("junction-project");
        let external_dir = make_temp_dir("junction-external");
        let junction_path = project_dir.join(MAESTRINHO_DIR_NAME);

        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction_path)
            .arg(&external_dir)
            .status()
            .expect("invoke mklink /J");
        assert!(status.success(), "mklink /J must succeed");

        let root_str = project_dir.to_string_lossy().into_owned();
        let candidate = sample_multi_floor_workspace(&project_dir);

        assert!(matches!(
            workspace_open(&root_str),
            Err(WorkspaceError::InvalidPath(_))
        ));
        assert!(matches!(
            workspace_save(&root_str, &candidate),
            Err(WorkspaceError::InvalidPath(_))
        ));
        assert_eq!(
            fs::read_dir(&external_dir)
                .expect("read external dir")
                .count(),
            0,
            "external target must remain untouched"
        );

        // Remove the junction link itself before deleting directories so the target is never traversed.
        fs::remove_dir(&junction_path).expect("remove junction link");
        cleanup_dir(&project_dir);
        cleanup_dir(&external_dir);
    }

    #[test]
    fn cable_edge_defaults_preserve_backward_compatibility() {
        let legacy_json = r#"{
            "id": "e-legacy",
            "sourceNodeId": "a",
            "targetNodeId": "b",
            "kind": "control",
            "label": null,
            "enabled": true
        }"#;
        let edge: CableEdge = serde_json::from_str(legacy_json).expect("deserialize legacy edge");
        assert!(!edge.bidirectional);
        assert!(!edge.manual_gate);

        let legacy_node_json = r#"{
            "id": "n-legacy",
            "title": "Legacy",
            "kind": "agent",
            "x": 0.0,
            "y": 0.0,
            "width": 300.0,
            "height": 200.0
        }"#;
        let node: CanvasNode =
            serde_json::from_str(legacy_node_json).expect("deserialize legacy node");
        assert!(node.role_id.is_none());
    }

    #[test]
    fn legacy_floor_without_bands_deserializes_and_validates() {
        let dir = make_temp_dir("legacy-floor-no-bands");
        let root_str = dir.to_string_lossy().into_owned();
        let legacy_json = format!(
            r#"{{
                "schemaVersion": 1,
                "id": "ws-legacy",
                "name": "Legacy Repo",
                "projectRoot": {},
                "activeFloorId": "floor-ground",
                "createdAt": "2026-12-23T00:00:00Z",
                "updatedAt": "2026-12-23T00:00:00Z",
                "floors": [
                    {{
                        "id": "floor-ground",
                        "name": "Ground Floor",
                        "kind": "ground",
                        "workdir": ".",
                        "branch": "main",
                        "camera": {{ "x": 0.0, "y": 0.0, "zoom": 1.0 }},
                        "nodes": [],
                        "edges": []
                    }}
                ]
            }}"#,
            serde_json::to_string(&root_str).expect("encode root")
        );

        let maestrinho_dir = dir.join(MAESTRINHO_DIR_NAME);
        fs::create_dir_all(&maestrinho_dir).expect("create .maestrinho");
        fs::write(maestrinho_dir.join(WORKSPACE_FILE_NAME), legacy_json)
            .expect("write legacy workspace");

        let loaded = workspace_load(&root_str).expect("legacy workspace loads cleanly");
        assert_eq!(loaded.schema_version, WORKSPACE_SCHEMA_VERSION);
        assert!(loaded.floors[0].bands.is_empty());

        cleanup_dir(&dir);
    }

    #[test]
    fn validate_workspace_enforces_band_invariants() {
        let dir = make_temp_dir("band-validation");
        let base = sample_multi_floor_workspace(&dir);
        validate_workspace(&base).expect("base workspace with band is valid");

        // Hex color #RRGGBB is accepted.
        let mut hex_ws = base.clone();
        hex_ws.floors[0].bands[0].color = "#34D399".to_string();
        validate_workspace(&hex_ws).expect("hex color is valid");

        // Empty band id rejected.
        let mut empty_id = base.clone();
        empty_id.floors[0].bands[0].id = "   ".to_string();
        assert!(matches!(
            validate_workspace(&empty_id),
            Err(WorkspaceError::Validation(_))
        ));

        // Duplicate band id rejected.
        let mut dup_id = base.clone();
        dup_id.floors[0].bands.push(Band {
            id: "band-1".to_string(),
            title: "Outro".to_string(),
            color: "sky".to_string(),
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 200.0,
            collapsed: false,
            node_ids: Vec::new(),
        });
        assert!(matches!(
            validate_workspace(&dup_id),
            Err(WorkspaceError::Validation(_))
        ));

        // Empty and control-char title rejected.
        let mut empty_title = base.clone();
        empty_title.floors[0].bands[0].title = "  ".to_string();
        assert!(matches!(
            validate_workspace(&empty_title),
            Err(WorkspaceError::Validation(_))
        ));
        let mut ctrl_title = base.clone();
        ctrl_title.floors[0].bands[0].title = "Bad\nTitle".to_string();
        assert!(matches!(
            validate_workspace(&ctrl_title),
            Err(WorkspaceError::Validation(_))
        ));

        // Invalid colors rejected (unknown preset, shorthand hex, CSS injection, null byte).
        for bad_color in [
            "",
            "purple",
            "#fff",
            "#GGGGGG",
            "red;background:url(x)",
            "zinc\0",
        ] {
            let mut ws = base.clone();
            ws.floors[0].bands[0].color = bad_color.to_string();
            assert!(
                matches!(validate_workspace(&ws), Err(WorkspaceError::Validation(_))),
                "expected color {bad_color:?} to be rejected"
            );
        }

        // Invalid geometry rejected.
        for (x, y, width, height) in [
            (f64::NAN, 0.0, 100.0, 100.0),
            (0.0, f64::INFINITY, 100.0, 100.0),
            (0.0, 0.0, 0.0, 100.0),
            (0.0, 0.0, 100.0, -10.0),
            (0.0, 0.0, f64::NAN, 100.0),
        ] {
            let mut ws = base.clone();
            let band = &mut ws.floors[0].bands[0];
            band.x = x;
            band.y = y;
            band.width = width;
            band.height = height;
            assert!(matches!(
                validate_workspace(&ws),
                Err(WorkspaceError::Validation(_))
            ));
        }

        // Non-existent nodeId rejected.
        let mut missing_node = base.clone();
        missing_node.floors[0].bands[0]
            .node_ids
            .push("node-does-not-exist".to_string());
        assert!(matches!(
            validate_workspace(&missing_node),
            Err(WorkspaceError::Validation(_))
        ));

        // Duplicate nodeId inside same band rejected.
        let mut dup_node_same = base.clone();
        dup_node_same.floors[0].bands[0]
            .node_ids
            .push("node-1".to_string());
        assert!(matches!(
            validate_workspace(&dup_node_same),
            Err(WorkspaceError::Validation(_))
        ));

        // Same nodeId in two different bands rejected.
        let mut shared_node = base.clone();
        shared_node.floors[0].bands.push(Band {
            id: "band-2".to_string(),
            title: "Conflito".to_string(),
            color: "rose".to_string(),
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 200.0,
            collapsed: false,
            node_ids: vec!["node-1".to_string()],
        });
        assert!(matches!(
            validate_workspace(&shared_node),
            Err(WorkspaceError::Validation(_))
        ));

        cleanup_dir(&dir);
    }

    #[test]
    fn workspace_error_serializes_with_explicit_tag_and_content() {
        let err = WorkspaceError::Corrupted("boom".to_string());
        let json = serde_json::to_value(&err).expect("serialize error");
        assert_eq!(json["code"], "corrupted");
        assert_eq!(json["message"], "boom");
    }

    #[test]
    fn workspace_open_with_name_creates_and_updates_display_name() {
        let dir = make_temp_dir("custom-name Café");
        let root_str = dir.to_string_lossy().into_owned();

        let created = workspace_open_with_name(&root_str, Some("  Meu App Café  "))
            .expect("create with custom name");
        assert_eq!(created.name, "Meu App Café");

        let loaded = workspace_load(&root_str).expect("load back");
        assert_eq!(loaded.name, "Meu App Café");

        let renamed = workspace_open_with_name(&root_str, Some("Nome Novo"))
            .expect("rename existing workspace");
        assert_eq!(renamed.name, "Nome Novo");
        assert_eq!(renamed.id, created.id);

        let persisted = workspace_load(&root_str).expect("load renamed");
        assert_eq!(persisted.name, "Nome Novo");

        let kept = workspace_open_with_name(&root_str, None).expect("reopen without name");
        assert_eq!(kept.name, "Nome Novo");

        assert!(matches!(
            workspace_open_with_name(&root_str, Some("   ")),
            Err(WorkspaceError::Validation(_))
        ));
        assert!(matches!(
            workspace_open_with_name(&root_str, Some("bad\0name")),
            Err(WorkspaceError::Validation(_))
        ));

        cleanup_dir(&dir);
    }
}
