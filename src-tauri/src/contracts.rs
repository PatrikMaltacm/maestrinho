use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const WORKSPACE_SCHEMA_VERSION: u32 = 1;
pub const MAESTRINHO_DIR_NAME: &str = ".maestrinho";
pub const WORKSPACE_FILE_NAME: &str = "workspace.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum WorkspaceError {
    #[error("diretório do projeto inválido: {0}")]
    InvalidProjectRoot(String),
    #[error("caminho inseguro ou inválido: {0}")]
    InvalidPath(String),
    #[error("workspace não encontrado: {0}")]
    NotFound(String),
    #[error("workspace.json corrompido ou inválido: {0}")]
    Corrupted(String),
    #[error("versão de schema não suportada: {0}")]
    UnsupportedSchemaVersion(String),
    #[error("validação do workspace falhou: {0}")]
    Validation(String),
    #[error("erro de I/O: {0}")]
    Io(String),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Agy,
    ClaudeCode,
    Codex,
    GeminiCli,
    OpenCode,
    Shell,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub kind: ProviderKind,
    pub label: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Terminal,
    Agent,
    Note,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasNode {
    pub id: String,
    pub title: String,
    pub kind: NodeKind,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub provider: Option<ProviderConfig>,
    #[serde(default)]
    pub content_ref: Option<String>,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub metadata: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CableKind {
    Data,
    Control,
}

fn default_cable_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CableEdge {
    pub id: String,
    pub source_node_id: String,
    pub target_node_id: String,
    pub kind: CableKind,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default = "default_cable_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub bidirectional: bool,
    #[serde(default)]
    pub manual_gate: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CameraState {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

impl Default for CameraState {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FloorKind {
    Ground,
    Worktree,
}

pub const BAND_COLOR_PRESETS: &[&str] = &["zinc", "emerald", "sky", "amber", "violet", "rose"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Band {
    pub id: String,
    pub title: String,
    pub color: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub node_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Floor {
    pub id: String,
    pub name: String,
    pub kind: FloorKind,
    pub workdir: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub camera: CameraState,
    #[serde(default)]
    pub nodes: Vec<CanvasNode>,
    #[serde(default)]
    pub edges: Vec<CableEdge>,
    #[serde(default)]
    pub bands: Vec<Band>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub project_root: String,
    pub active_floor_id: String,
    pub floors: Vec<Floor>,
    pub created_at: String,
    pub updated_at: String,
}

/// Validates a relative reference path so it cannot escape the project directory.
fn validate_relative_ref(reference: &str) -> Result<(), WorkspaceError> {
    if reference.trim().is_empty() || reference.contains('\0') {
        return Err(WorkspaceError::InvalidPath(
            "contentRef não pode ser vazio ou conter byte nulo".to_string(),
        ));
    }

    let path = Path::new(reference);
    if path.is_absolute() {
        return Err(WorkspaceError::InvalidPath(format!(
            "contentRef deve ser relativo: {reference}"
        )));
    }

    for component in path.components() {
        if matches!(
            component,
            Component::ParentDir | Component::Prefix(_) | Component::RootDir
        ) {
            return Err(WorkspaceError::InvalidPath(format!(
                "contentRef contém componente proibido: {reference}"
            )));
        }
    }

    Ok(())
}

/// Validates a band color against safe presets or strict `#RRGGBB` hex format.
pub fn validate_band_color(color: &str) -> Result<(), WorkspaceError> {
    if color.is_empty() || color.contains('\0') || color.chars().any(|c| c.is_control()) {
        return Err(WorkspaceError::Validation(
            "band.color inválido: vazio ou contendo caracteres de controle".to_string(),
        ));
    }

    if BAND_COLOR_PRESETS.contains(&color) {
        return Ok(());
    }

    if let Some(hex) = color.strip_prefix('#') {
        if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(());
        }
    }

    Err(WorkspaceError::Validation(format!(
        "band.color inválido: {color}"
    )))
}

/// Validates workspace invariants before returning or persisting to disk.
pub fn validate_workspace(workspace: &Workspace) -> Result<(), WorkspaceError> {
    if workspace.schema_version != WORKSPACE_SCHEMA_VERSION {
        return Err(WorkspaceError::UnsupportedSchemaVersion(format!(
            "recebida {}, esperada {}",
            workspace.schema_version, WORKSPACE_SCHEMA_VERSION
        )));
    }

    if workspace.id.trim().is_empty() {
        return Err(WorkspaceError::Validation("workspace.id vazio".to_string()));
    }
    if workspace.name.trim().is_empty() {
        return Err(WorkspaceError::Validation(
            "workspace.name vazio".to_string(),
        ));
    }
    if workspace.project_root.trim().is_empty() || workspace.project_root.contains('\0') {
        return Err(WorkspaceError::Validation(
            "workspace.projectRoot inválido".to_string(),
        ));
    }
    if workspace.floors.is_empty() {
        return Err(WorkspaceError::Validation(
            "workspace deve possuir ao menos um Floor".to_string(),
        ));
    }

    let mut floor_ids = HashSet::with_capacity(workspace.floors.len());
    for floor in &workspace.floors {
        if floor.id.trim().is_empty() {
            return Err(WorkspaceError::Validation("floor.id vazio".to_string()));
        }
        if !floor_ids.insert(floor.id.as_str()) {
            return Err(WorkspaceError::Validation(format!(
                "floor.id duplicado: {}",
                floor.id
            )));
        }
        if floor.name.trim().is_empty() {
            return Err(WorkspaceError::Validation(format!(
                "floor.name vazio no floor {}",
                floor.id
            )));
        }
        if floor.workdir.trim().is_empty() || floor.workdir.contains('\0') {
            return Err(WorkspaceError::Validation(format!(
                "floor.workdir inválido no floor {}",
                floor.id
            )));
        }
        if !floor.camera.x.is_finite()
            || !floor.camera.y.is_finite()
            || !floor.camera.zoom.is_finite()
            || floor.camera.zoom <= 0.0
        {
            return Err(WorkspaceError::Validation(format!(
                "camera inválida no floor {}",
                floor.id
            )));
        }

        let mut node_ids = HashSet::with_capacity(floor.nodes.len());
        for node in &floor.nodes {
            if node.id.trim().is_empty() {
                return Err(WorkspaceError::Validation(format!(
                    "node.id vazio no floor {}",
                    floor.id
                )));
            }
            if !node_ids.insert(node.id.as_str()) {
                return Err(WorkspaceError::Validation(format!(
                    "node.id duplicado no floor {}: {}",
                    floor.id, node.id
                )));
            }
            if !node.x.is_finite()
                || !node.y.is_finite()
                || !node.width.is_finite()
                || !node.height.is_finite()
                || node.width <= 0.0
                || node.height <= 0.0
            {
                return Err(WorkspaceError::Validation(format!(
                    "geometria inválida no node {}",
                    node.id
                )));
            }
            if let Some(ref content_ref) = node.content_ref {
                validate_relative_ref(content_ref)?;
            }
            if let Some(ref role_id) = node.role_id {
                crate::roles::validate_role_id(role_id).map_err(|err| {
                    WorkspaceError::Validation(format!(
                        "roleId inválido no node {}: {err}",
                        node.id
                    ))
                })?;
            }
            if let Some(ref provider) = node.provider {
                if provider.label.trim().is_empty() {
                    return Err(WorkspaceError::Validation(format!(
                        "provider.label vazio no node {}",
                        node.id
                    )));
                }
            }
        }

        let mut edge_ids = HashSet::with_capacity(floor.edges.len());
        for edge in &floor.edges {
            if edge.id.trim().is_empty() {
                return Err(WorkspaceError::Validation(format!(
                    "edge.id vazio no floor {}",
                    floor.id
                )));
            }
            if !edge_ids.insert(edge.id.as_str()) {
                return Err(WorkspaceError::Validation(format!(
                    "edge.id duplicado no floor {}: {}",
                    floor.id, edge.id
                )));
            }
            if !node_ids.contains(edge.source_node_id.as_str()) {
                return Err(WorkspaceError::Validation(format!(
                    "edge {} referencia sourceNodeId inexistente: {}",
                    edge.id, edge.source_node_id
                )));
            }
            if !node_ids.contains(edge.target_node_id.as_str()) {
                return Err(WorkspaceError::Validation(format!(
                    "edge {} referencia targetNodeId inexistente: {}",
                    edge.id, edge.target_node_id
                )));
            }
        }

        let mut band_ids = HashSet::with_capacity(floor.bands.len());
        let mut claimed_node_ids = HashSet::new();
        for band in &floor.bands {
            if band.id.trim().is_empty() {
                return Err(WorkspaceError::Validation(format!(
                    "band.id vazio no floor {}",
                    floor.id
                )));
            }
            if !band_ids.insert(band.id.as_str()) {
                return Err(WorkspaceError::Validation(format!(
                    "band.id duplicado no floor {}: {}",
                    floor.id, band.id
                )));
            }
            if band.title.trim().is_empty() || band.title.chars().any(|c| c.is_control()) {
                return Err(WorkspaceError::Validation(format!(
                    "band.title inválido no band {}",
                    band.id
                )));
            }
            if !band.x.is_finite()
                || !band.y.is_finite()
                || !band.width.is_finite()
                || !band.height.is_finite()
                || band.width <= 0.0
                || band.height <= 0.0
            {
                return Err(WorkspaceError::Validation(format!(
                    "geometria inválida no band {}",
                    band.id
                )));
            }
            validate_band_color(&band.color)?;

            let mut local_node_ids = HashSet::with_capacity(band.node_ids.len());
            for node_id in &band.node_ids {
                if !node_ids.contains(node_id.as_str()) {
                    return Err(WorkspaceError::Validation(format!(
                        "band {} referencia nodeId inexistente: {}",
                        band.id, node_id
                    )));
                }
                if !local_node_ids.insert(node_id.as_str()) {
                    return Err(WorkspaceError::Validation(format!(
                        "band {} contém nodeId duplicado: {}",
                        band.id, node_id
                    )));
                }
                if !claimed_node_ids.insert(node_id.as_str()) {
                    return Err(WorkspaceError::Validation(format!(
                        "nodeId {} pertence a mais de um band no floor {}",
                        node_id, floor.id
                    )));
                }
            }
        }
    }

    if !floor_ids.contains(workspace.active_floor_id.as_str()) {
        return Err(WorkspaceError::Validation(format!(
            "activeFloorId inexistente: {}",
            workspace.active_floor_id
        )));
    }

    Ok(())
}
