use component::Model;
use http_server::schema::Zod;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AuthDto {
    pub sub: String,
    #[model(optional)]
    pub email: Option<String>,
    #[model(optional)]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct CliTokenRequestDto {
    #[zod(.min(1).describe("One-time code delivered to the loopback redirect"))]
    pub code: String,
    #[zod(.min(1).describe("Plaintext verifier whose S256 hash was sent as code_challenge on /auth/cli/login"))]
    pub code_verifier: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct CliTokenResponseDto {
    #[zod(.describe("Session JWT for Authorization: Bearer"))]
    pub access_token: String,
    #[zod(.describe("Session expiry, ISO 8601"))]
    pub expires_at: String,
    pub sub: String,
}
