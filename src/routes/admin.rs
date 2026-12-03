//! `/api/admin/extensions/dev.caloptreyx.modinstaller/...`: settings and CurseForge key checks.

use shared::State;
use utoipa_axum::{router::OpenApiRouter, routes};

/// Settings as shown to administrators; the CurseForge API key is write-only.
#[derive(utoipa::ToSchema, serde::Serialize)]
pub struct AdminSettings {
    curseforge_configured: bool,
    blocked_projects: Vec<String>,
    recommended_projects: Vec<String>,
}

impl From<&crate::settings::ExtensionSettingsData> for AdminSettings {
    fn from(settings: &crate::settings::ExtensionSettingsData) -> Self {
        Self {
            curseforge_configured: settings.curseforge_api_key.is_some(),
            blocked_projects: settings.blocked_projects.clone(),
            recommended_projects: settings.recommended_projects.clone(),
        }
    }
}

mod get_settings {
    use super::AdminSettings;
    use crate::settings::ExtensionSettingsData;
    use serde::Serialize;
    use shared::{
        ApiError, GetState,
        models::user::GetPermissionManager,
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        settings: AdminSettings,
    }

    #[utoipa::path(get, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = UNAUTHORIZED, body = ApiError),
    ))]
    pub async fn route(state: GetState, permissions: GetPermissionManager) -> ApiResponseResult {
        permissions.has_admin_permission("modinstaller.read")?;

        let settings = state.settings.get().await?;
        let settings =
            AdminSettings::from(settings.find_extension_settings::<ExtensionSettingsData>()?);

        ApiResponse::new_serialized(Response { settings }).ok()
    }
}

mod put_settings {
    use super::AdminSettings;
    use crate::settings::ExtensionSettingsData;
    use axum::http::StatusCode;
    use garde::Validate;
    use serde::{Deserialize, Serialize};
    use shared::{
        ApiError, GetState,
        models::{
            admin_activity::GetAdminActivityLogger,
            user::{GetPermissionManager, GetUser},
        },
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    const LIMIT: u64 = 20;

    #[derive(ToSchema, Validate, Deserialize)]
    pub struct Payload {
        /// The new key; an empty string removes the stored key; omit to keep unchanged.
        #[garde(length(chars, max = 255))]
        #[schema(max_length = 255)]
        curseforge_api_key: Option<String>,
        /// Projects blocked from installation (`source:id`, `source:slug`, or bare slug).
        #[garde(inner(length(max = 200), inner(length(chars, max = 128))))]
        blocked_projects: Option<Vec<String>>,
        /// Projects recommended on the Browse page (`modrinth:slug` or `curseforge:id`).
        #[garde(inner(length(max = 200), inner(length(chars, max = 128))))]
        recommended_projects: Option<Vec<String>>,
    }

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        settings: AdminSettings,
    }

    #[utoipa::path(put, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = BAD_REQUEST, body = ApiError),
        (status = UNAUTHORIZED, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), request_body = inline(Payload))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        user: GetUser,
        activity_logger: GetAdminActivityLogger,
        shared::Payload(data): shared::Payload<Payload>,
    ) -> ApiResponseResult {
        permissions.has_admin_permission("modinstaller.manage")?;
        state
            .cache
            .ratelimit(
                "modinstaller/admin_settings",
                LIMIT,
                60,
                user.uuid.to_string(),
            )
            .await?;

        if let Err(errors) = shared::utils::validate_data(&data) {
            return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }

        // a pasted key with a trailing newline is not a valid header value
        let new_key = match data.curseforge_api_key.as_deref() {
            Some(raw) => {
                let key = raw.trim();
                if !key.is_empty() {
                    crate::curseforge::validate_api_key(key)?;
                }
                Some((!key.is_empty()).then(|| key.to_string()))
            }
            None => None,
        };

        let new_blocked = match data.blocked_projects.as_deref() {
            Some(list) => match crate::settings::normalize_project_list(list, false) {
                Ok(normalized) => Some(normalized),
                Err(errors) => {
                    return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                        .with_status(StatusCode::BAD_REQUEST)
                        .ok();
                }
            },
            None => None,
        };

        let new_recommended = match data.recommended_projects.as_deref() {
            Some(list) => match crate::settings::normalize_project_list(list, true) {
                Ok(normalized) => Some(normalized),
                Err(errors) => {
                    return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                        .with_status(StatusCode::BAD_REQUEST)
                        .ok();
                }
            },
            None => None,
        };

        let mut settings = state.settings.get_mut().await?;
        let extension = settings.find_mut_extension_settings::<ExtensionSettingsData>()?;
        let key_changed = match new_key {
            Some(key) => {
                let changed = extension.curseforge_api_key != key;
                extension.curseforge_api_key = key;
                changed
            }
            None => false,
        };
        if let Some(blocked) = new_blocked {
            extension.blocked_projects = blocked;
        }
        if let Some(recommended) = new_recommended {
            extension.recommended_projects = recommended;
        }
        let response = AdminSettings::from(&*extension);
        settings.save().await?;

        // The key itself is never logged.
        activity_logger
            .log(
                "modinstaller:settings.update",
                serde_json::json!({
                    "curseforge_configured": response.curseforge_configured,
                    "curseforge_api_key_changed": key_changed,
                    "blocked_projects_count": response.blocked_projects.len(),
                    "recommended_projects_count": response.recommended_projects.len(),
                }),
            )
            .await;

        ApiResponse::new_serialized(Response { settings: response }).ok()
    }
}

mod verify {
    use axum::http::StatusCode;
    use garde::Validate;
    use serde::{Deserialize, Serialize};
    use shared::{
        ApiError, GetState,
        models::user::{GetPermissionManager, GetUser},
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    const LIMIT: u64 = 20;

    #[derive(ToSchema, Validate, Deserialize)]
    pub struct Payload {
        /// The key to check; omit it to check the stored key.
        #[garde(length(chars, max = 255))]
        #[schema(max_length = 255)]
        api_key: Option<String>,
    }

    #[derive(ToSchema, Serialize)]
    struct Response {}

    #[utoipa::path(post, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = BAD_REQUEST, body = ApiError),
        (status = UNAUTHORIZED, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
        (status = BAD_GATEWAY, body = ApiError),
    ), request_body = inline(Payload))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        user: GetUser,
        shared::Payload(data): shared::Payload<Payload>,
    ) -> ApiResponseResult {
        permissions.has_admin_permission("modinstaller.manage")?;
        state
            .cache
            .ratelimit(
                "modinstaller/admin_verify",
                LIMIT,
                60,
                user.uuid.to_string(),
            )
            .await?;

        if let Err(errors) = shared::utils::validate_data(&data) {
            return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }

        let key = match data
            .api_key
            .map(|key| key.trim().to_string())
            .filter(|key| !key.is_empty())
        {
            Some(key) => key,
            None => match crate::settings::curseforge_key(&state).await? {
                Some(key) => key,
                None => {
                    return ApiResponse::error("no CurseForge API key is configured")
                        .with_status(StatusCode::BAD_REQUEST)
                        .ok();
                }
            },
        };

        crate::curseforge::validate_api_key(&key)?;
        crate::curseforge::verify_key(&key).await?;

        ApiResponse::new_serialized(Response {}).ok()
    }
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .nest(
            "/settings",
            OpenApiRouter::new()
                .routes(routes!(get_settings::route))
                .routes(routes!(put_settings::route))
                .with_state(state.clone()),
        )
        .nest(
            "/curseforge/verify",
            OpenApiRouter::new()
                .routes(routes!(verify::route))
                .with_state(state.clone()),
        )
        .with_state(state.clone())
}
