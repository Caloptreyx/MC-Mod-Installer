use shared::extensions::settings::{
    ExtensionSettings, SettingsDeserializeExt, SettingsDeserializer, SettingsSerializeExt,
    SettingsSerializer,
};
use std::collections::HashSet;

pub const MAX_POLICY_PROJECTS: usize = 200;
const MAX_PROJECT_REF_LEN: usize = 128;

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct ExtensionSettingsData {
    /// CurseForge Core API key, stored encrypted and never sent to clients.
    /// CurseForge is offered as a mod source only while a key is set.
    pub curseforge_api_key: Option<String>,
    /// Projects administrators prohibit installing (`source:id`, `source:slug`, or bare slug).
    pub blocked_projects: Vec<String>,
    /// Projects administrators highlight at the top of the Browse page (`source:id` or `modrinth:slug`).
    pub recommended_projects: Vec<String>,
}

fn valid_ident(ident: &str) -> bool {
    !ident.is_empty()
        && ident.len() <= MAX_PROJECT_REF_LEN
        && ident
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_' | b'.'))
}

/// Normalizes a single project reference (`modrinth:<id|slug>`, `curseforge:<id|slug>`, or a bare
/// slug when `require_source` is false).
pub fn normalize_project_ref(raw: &str, require_source: bool) -> Result<String, String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Err("project entry cannot be empty".to_string());
    }
    if trimmed.len() > MAX_PROJECT_REF_LEN {
        return Err(format!("project entry '{trimmed}' is too long"));
    }

    if let Some((source, ident)) = trimmed.split_once(':') {
        match source {
            "modrinth" => {
                if !valid_ident(ident) {
                    return Err(format!("invalid Modrinth project identifier '{raw}'"));
                }
                Ok(format!("modrinth:{ident}"))
            }
            "curseforge" => {
                if require_source {
                    // Recommended CurseForge entries must be numeric project IDs for batch lookup.
                    if ident.parse::<i64>().ok().filter(|id| *id > 0).is_none() {
                        return Err(format!(
                            "recommended CurseForge entry '{raw}' must use a numeric project ID (e.g. curseforge:394468)"
                        ));
                    }
                } else if !valid_ident(ident) {
                    return Err(format!("invalid CurseForge project identifier '{raw}'"));
                }
                Ok(format!("curseforge:{ident}"))
            }
            _ => Err(format!(
                "unknown mod source '{source}' in '{raw}' (use modrinth: or curseforge:)"
            )),
        }
    } else if require_source {
        Err(format!(
            "project entry '{raw}' must include a source prefix (e.g. modrinth:lithium or curseforge:394468)"
        ))
    } else if valid_ident(&trimmed) {
        Ok(trimmed)
    } else {
        Err(format!("invalid project identifier '{raw}'"))
    }
}

/// Normalizes and deduplicates a list of project references while preserving order.
pub fn normalize_project_list(
    entries: &[String],
    require_source: bool,
) -> Result<Vec<String>, Vec<String>> {
    if entries.len() > MAX_POLICY_PROJECTS {
        return Err(vec![format!(
            "at most {MAX_POLICY_PROJECTS} projects can be configured"
        )]);
    }

    let mut seen = HashSet::new();
    let mut normalized = Vec::with_capacity(entries.len());
    let mut errors = Vec::new();

    for raw in entries {
        if raw.trim().is_empty() {
            continue;
        }
        match normalize_project_ref(raw, require_source) {
            Ok(value) => {
                if seen.insert(value.clone()) {
                    normalized.push(value);
                }
            }
            Err(err) => errors.push(err),
        }
    }

    if errors.is_empty() {
        Ok(normalized)
    } else {
        Err(errors)
    }
}

/// Returns whether a project matches any normalized blocked-project rule.
#[allow(dead_code)]
pub fn is_project_blocked(blocked: &[String], source: &str, id: &str, slug: Option<&str>) -> bool {
    let source = source.trim().to_ascii_lowercase();
    let id = id.trim().to_ascii_lowercase();
    let slug = slug.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());

    let by_id = format!("{source}:{id}");
    let by_slug = slug.as_ref().map(|s| format!("{source}:{s}"));

    blocked.iter().any(|entry| {
        let rule = entry.trim().to_ascii_lowercase();
        rule == by_id
            || rule == id
            || by_slug.as_deref() == Some(rule.as_str())
            || slug.as_deref() == Some(rule.as_str())
    })
}

#[async_trait::async_trait]
impl SettingsSerializeExt for ExtensionSettingsData {
    async fn serialize(
        &self,
        serializer: SettingsSerializer,
    ) -> Result<SettingsSerializer, anyhow::Error> {
        let serializer = match self.curseforge_api_key.as_deref() {
            Some(key) => {
                serializer
                    .write_raw_encrypted_setting("curseforge_api_key", key)
                    .await?
            }
            None => serializer.write_raw_setting("curseforge_api_key", ""),
        };

        Ok(serializer
            .write_serde_setting("blocked_projects", &self.blocked_projects)?
            .write_serde_setting("recommended_projects", &self.recommended_projects)?)
    }
}

pub struct ExtensionSettingsDataDeserializer;

#[async_trait::async_trait]
impl SettingsDeserializeExt for ExtensionSettingsDataDeserializer {
    async fn deserialize_boxed(
        &self,
        deserializer: SettingsDeserializer<'_>,
    ) -> Result<ExtensionSettings, anyhow::Error> {
        let curseforge_api_key = match deserializer.read_raw_setting("curseforge_api_key") {
            Some(value) if !value.is_empty() => Some(
                deserializer
                    .database
                    .decrypt_base64(value)
                    .await?
                    .to_string(),
            ),
            _ => None,
        };
        let blocked_projects: Vec<String> = deserializer
            .read_serde_setting("blocked_projects")
            .unwrap_or_default();
        let recommended_projects: Vec<String> = deserializer
            .read_serde_setting("recommended_projects")
            .unwrap_or_default();

        Ok(Box::new(ExtensionSettingsData {
            curseforge_api_key,
            blocked_projects: normalize_project_list(&blocked_projects, false).unwrap_or_default(),
            recommended_projects: normalize_project_list(&recommended_projects, true)
                .unwrap_or_default(),
        }))
    }
}

/// Returns a cloned copy of the extension settings.
pub async fn get_settings(state: &shared::State) -> Result<ExtensionSettingsData, anyhow::Error> {
    Ok(state
        .settings
        .get()
        .await?
        .find_extension_settings::<ExtensionSettingsData>()?
        .clone())
}

/// The configured CurseForge API key, if any.
pub async fn curseforge_key(state: &shared::State) -> Result<Option<String>, anyhow::Error> {
    Ok(get_settings(state).await?.curseforge_api_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_deduplicates_project_lists() {
        let blocked = normalize_project_list(
            &[
                " Modrinth:WorldDownloader ".to_string(),
                "modrinth:worlddownloader".to_string(),
                "CurseForge:12345".to_string(),
                "XRay-Ultimate".to_string(),
                "   ".to_string(),
            ],
            false,
        )
        .unwrap();
        assert_eq!(
            blocked,
            vec![
                "modrinth:worlddownloader",
                "curseforge:12345",
                "xray-ultimate"
            ]
        );

        let recommended = normalize_project_list(
            &[
                "MODRINTH:Lithium".to_string(),
                "curseforge:394468".to_string(),
                "modrinth:lithium".to_string(),
            ],
            true,
        )
        .unwrap();
        assert_eq!(recommended, vec!["modrinth:lithium", "curseforge:394468"]);
    }

    #[test]
    fn rejects_invalid_project_refs() {
        assert!(normalize_project_ref("github:foo", false).is_err());
        assert!(normalize_project_ref("modrinth:bad/slug", false).is_err());
        assert!(normalize_project_ref("modrinth:", false).is_err());
        assert!(normalize_project_ref("lithium", true).is_err());
        assert!(normalize_project_ref("curseforge:sodium", true).is_err());
        assert!(normalize_project_ref("curseforge:0", true).is_err());
        assert!(normalize_project_ref("curseforge:sodium", false).is_ok());
    }

    #[test]
    fn policy_check_matches_source_id_and_slug() {
        let blocked = vec![
            "modrinth:worlddownloader".to_string(),
            "curseforge:12345".to_string(),
            "xray".to_string(),
        ];
        assert!(is_project_blocked(
            &blocked,
            "modrinth",
            "abc123",
            Some("WorldDownloader")
        ));
        assert!(is_project_blocked(&blocked, "curseforge", "12345", Some("some-mod")));
        assert!(is_project_blocked(&blocked, "modrinth", "zz", Some("xray")));
        assert!(!is_project_blocked(
            &blocked,
            "curseforge",
            "abc123",
            Some("worlddownloader")
        ));
        assert!(!is_project_blocked(&blocked, "modrinth", "AANobbMI", Some("sodium")));
    }

    #[test]
    fn enforces_max_policy_projects_limit() {
        let too_many: Vec<String> = (0..=MAX_POLICY_PROJECTS)
            .map(|i| format!("modrinth:mod-{i}"))
            .collect();
        assert!(normalize_project_list(&too_many, true).is_err());

        let exact: Vec<String> = (0..MAX_POLICY_PROJECTS)
            .map(|i| format!("modrinth:mod-{i}"))
            .collect();
        assert_eq!(
            normalize_project_list(&exact, true).unwrap().len(),
            MAX_POLICY_PROJECTS
        );
    }
}
