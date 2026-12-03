//! `POST /api/client/servers/{server}/mod-installer/verify`: compares the hash of one file in
//! `mods/` with what the mod's source published, after the browser pulled or uploaded it.

use super::State;
use utoipa_axum::{router::OpenApiRouter, routes};

mod post {
    use axum::http::StatusCode;
    use garde::Validate;
    use serde::{Deserialize, Serialize};
    use shared::{
        ApiError, GetState,
        models::{
            server::{GetServer, GetServerActivityLogger},
            user::{GetPermissionManager, GetUser},
        },
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    const MODS_DIRECTORY: &str = "mods";
    const LIMIT: u64 = 30;
    /// Jars above this size are not hashed (matches `GET /mods` and protects Wings).
    const MAX_HASH_SIZE: u64 = 256 * 1024 * 1024;
    const MAX_FILENAME_BYTES: usize = 255;

    #[derive(ToSchema, Deserialize, Clone, Copy)]
    #[serde(rename_all = "lowercase")]
    pub enum Algorithm {
        Sha1,
        Sha256,
        Sha512,
        /// CurseForge's murmur2 fingerprint, as a decimal number.
        Curseforge,
    }

    #[derive(ToSchema, Validate, Deserialize)]
    pub struct Payload {
        /// A file directly inside `mods/`.
        #[garde(length(chars, min = 1, max = 255))]
        file: String,
        #[garde(skip)]
        algorithm: Algorithm,
        /// The expected hash (hex) or CurseForge fingerprint (decimal).
        #[garde(length(chars, min = 1, max = 128))]
        expected: String,
    }

    #[derive(ToSchema, Serialize)]
    struct Response {
        matches: bool,
    }

    /// A single path segment without traversal, separators or control characters.
    pub fn single_segment(name: &str) -> bool {
        !name.is_empty()
            && name.len() <= MAX_FILENAME_BYTES
            && name != "."
            && name != ".."
            && !name.contains(['/', '\\'])
            && !name.chars().any(char::is_control)
    }

    /// Restricts verification to mod jars (`.jar` / `.jar.disabled`) and temporary upload files
    /// (`.mcmi-upload-*.tmp`) within filesystem byte-length limits.
    pub fn valid_mod_file(name: &str) -> bool {
        if !single_segment(name) {
            return false;
        }
        if let Some(rest) = name
            .strip_prefix(".mcmi-upload-")
            .and_then(|s| s.strip_suffix(".tmp"))
        {
            return !rest.is_empty()
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        }
        if name.starts_with('.') {
            return false;
        }
        let lower = name.to_ascii_lowercase();
        (lower.ends_with(".jar") && lower.len() > ".jar".len())
            || (lower.ends_with(".jar.disabled") && lower.len() > ".jar.disabled".len())
    }

    /// Validates that `expected` has the exact format and length required for `algorithm`.
    pub fn valid_expected(algorithm: Algorithm, expected: &str) -> bool {
        let trimmed = expected.trim();
        let hex_len =
            |len: usize| trimmed.len() == len && trimmed.bytes().all(|b| b.is_ascii_hexdigit());
        match algorithm {
            Algorithm::Sha1 => hex_len(40),
            Algorithm::Sha256 => hex_len(64),
            Algorithm::Sha512 => hex_len(128),
            Algorithm::Curseforge => {
                !trimmed.is_empty()
                    && trimmed.bytes().all(|b| b.is_ascii_digit())
                    && trimmed.parse::<u64>().is_ok()
            }
        }
    }

    pub fn within_hash_limit(size: u64) -> bool {
        size <= MAX_HASH_SIZE
    }

    fn same(algorithm: Algorithm, actual: &str, expected: &str) -> bool {
        match algorithm {
            Algorithm::Curseforge => matches!(
                (actual.trim().parse::<u64>(), expected.trim().parse::<u64>()),
                (Ok(actual), Ok(expected)) if actual == expected
            ),
            _ => actual.trim().eq_ignore_ascii_case(expected.trim()),
        }
    }

    #[utoipa::path(post, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = BAD_REQUEST, body = ApiError),
        (status = UNAUTHORIZED, body = ApiError),
        (status = NOT_FOUND, body = ApiError),
        (status = PAYLOAD_TOO_LARGE, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), params(
        (
            "server" = uuid::Uuid,
            description = "The server ID",
            example = "123e4567-e89b-12d3-a456-426614174000",
        ),
    ), request_body = inline(Payload))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        user: GetUser,
        mut server: GetServer,
        activity_logger: GetServerActivityLogger,
        shared::Payload(data): shared::Payload<Payload>,
    ) -> ApiResponseResult {
        // Only someone who can place files in mods/ needs to check one.
        super::super::authorize(&state, &permissions, &user, "files.create", "verify", LIMIT)
            .await?;

        if let Err(errors) = shared::utils::validate_data(&data) {
            return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }
        if !valid_mod_file(&data.file) {
            return ApiResponse::error(
                "the file must be a mod jar or upload temp file directly inside mods/",
            )
            .with_status(StatusCode::BAD_REQUEST)
            .ok();
        }
        if !valid_expected(data.algorithm, &data.expected) {
            return ApiResponse::error("expected hash does not match the selected algorithm")
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }

        if server.is_ignored(MODS_DIRECTORY, true) {
            return ApiResponse::error("file not found")
                .with_status(StatusCode::NOT_FOUND)
                .ok();
        }

        let path = format!("{MODS_DIRECTORY}/{}", data.file);
        if server.is_ignored(&path, false) {
            return ApiResponse::error("file not found")
                .with_status(StatusCode::NOT_FOUND)
                .ok();
        }

        let ignored = server.0.subuser_ignored_files.clone();
        let client = server
            .node
            .fetch_cached(&state.database)
            .await?
            .api_client(&state.database)
            .await?
            .ignoring(ignored.clone().unwrap_or_default());

        let stat = match client
            .post_servers_server_files_stat(
                server.uuid,
                &wings_api::servers_server_files_stat::post::RequestBody {
                    root: MODS_DIRECTORY.into(),
                    files: vec![data.file.as_str().into()],
                },
            )
            .await
        {
            Ok(response) => response.entries,
            Err(wings_api::client::ApiHttpError::Http(StatusCode::NOT_FOUND, _)) => {
                return ApiResponse::error("file not found")
                    .with_status(StatusCode::NOT_FOUND)
                    .ok();
            }
            Err(err) => return Err(err.into()),
        };

        let Some(entry) = stat
            .into_iter()
            .find(|entry| entry.name == data.file && entry.file && !entry.directory)
        else {
            return ApiResponse::error("file not found")
                .with_status(StatusCode::NOT_FOUND)
                .ok();
        };
        if !within_hash_limit(entry.size) {
            return ApiResponse::error("file is too large to verify")
                .with_status(StatusCode::PAYLOAD_TOO_LARGE)
                .ok();
        }

        let algorithm = match data.algorithm {
            Algorithm::Sha1 => wings_api::Algorithm::Sha1,
            Algorithm::Sha256 => wings_api::Algorithm::Sha256,
            Algorithm::Sha512 => wings_api::Algorithm::Sha512,
            Algorithm::Curseforge => wings_api::Algorithm::Curseforge,
        };
        let fingerprints = match client
            .get_servers_server_files_fingerprints(
                server.uuid,
                &wings_api::servers_server_files_fingerprints::get::Query {
                    algorithm: Some(algorithm),
                    files: Some(vec![path.as_str().into()]),
                    ignored,
                    ..Default::default()
                },
            )
            .await
        {
            Ok(response) => response.fingerprints,
            Err(wings_api::client::ApiHttpError::Http(StatusCode::NOT_FOUND, _)) => {
                return ApiResponse::error("file not found")
                    .with_status(StatusCode::NOT_FOUND)
                    .ok();
            }
            Err(err) => return Err(err.into()),
        };

        let Some(actual) = fingerprints
            .get(path.as_str())
            .or_else(|| fingerprints.values().next())
        else {
            return ApiResponse::error("file not found")
                .with_status(StatusCode::NOT_FOUND)
                .ok();
        };

        let matches = same(data.algorithm, actual, &data.expected);
        let algorithm_name = match data.algorithm {
            Algorithm::Sha1 => "sha1",
            Algorithm::Sha256 => "sha256",
            Algorithm::Sha512 => "sha512",
            Algorithm::Curseforge => "curseforge",
        };
        activity_logger
            .log(
                "server:modinstaller.verify",
                serde_json::json!({
                    "file": data.file,
                    "algorithm": algorithm_name,
                    "matches": matches,
                }),
            )
            .await;

        ApiResponse::new_serialized(Response { matches }).ok()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn names_and_hashes() {
            assert!(valid_mod_file("sodium-fabric-0.6.13+mc1.21.1.jar"));
            assert!(valid_mod_file("sodium.jar.disabled"));
            assert!(valid_mod_file(".mcmi-upload-0123abcd.tmp"));
            for bad in [
                "",
                ".",
                "..",
                "../server.jar",
                "sub/a.jar",
                "a\\b.jar",
                "a\nb.jar",
                ".jar",
                ".jar.disabled",
                ".hidden.jar",
                "server.properties",
                "world.tar.gz",
                ".mcmi-upload-.tmp",
                ".mcmi-upload-../a.tmp",
                &format!("{}.jar", "ä".repeat(130)),
            ] {
                assert!(!valid_mod_file(bad), "{bad:?} should be rejected");
            }

            let sha1 = "0123456789abcdef0123456789abcdef01234567";
            let sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
            let sha512 = format!("{sha256}{sha256}");
            assert!(valid_expected(Algorithm::Sha1, sha1));
            assert!(valid_expected(Algorithm::Sha1, &sha1.to_uppercase()));
            assert!(!valid_expected(Algorithm::Sha1, "abcdef"));
            assert!(!valid_expected(Algorithm::Sha1, &sha1.replace('0', "z")));
            assert!(valid_expected(Algorithm::Sha256, sha256));
            assert!(!valid_expected(Algorithm::Sha256, sha1));
            assert!(valid_expected(Algorithm::Sha512, &sha512));
            assert!(!valid_expected(Algorithm::Sha512, sha256));
            assert!(valid_expected(Algorithm::Curseforge, "3000000000"));
            assert!(!valid_expected(Algorithm::Curseforge, "+3000000000"));
            assert!(!valid_expected(Algorithm::Curseforge, "not-a-number"));

            assert!(within_hash_limit(MAX_HASH_SIZE));
            assert!(!within_hash_limit(MAX_HASH_SIZE + 1));

            assert!(same(Algorithm::Sha1, "ABCDEF", " abcdef"));
            assert!(!same(Algorithm::Sha512, "abc", "abd"));
            assert!(same(Algorithm::Curseforge, "3000000000", "3000000000"));
            assert!(!same(Algorithm::Curseforge, "3000000000", "x"));
        }
    }
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(post::route))
        .with_state(state.clone())
}
