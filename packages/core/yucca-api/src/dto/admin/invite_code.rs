use component::Model;
use http_server::schema::{Zod, int, single_line_text, string};
use js_compat::JsDate;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct InviteCodeDto {
    pub id: String,
    pub name: String,
    pub code: String,
    pub invite_url: String,
    pub max_uses: Option<f64>,
    pub uses: f64,
    pub expires_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "InviteCodeRedemptionDto")]
pub struct InviteCodeRedemption {
    #[zod(.describe("Null once the account is deleted; the use still counts"))]
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct InviteCodeListResponseDto {
    pub items: Vec<InviteCodeDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct InviteCodeCreateRequestDto {
    #[zod(single_line_text().min(1).max(100))]
    pub name: String,
    #[model(optional)]
    #[zod(string()
        .trim()
        .to_upper_case()
        .regex("^[A-Z0-9-]{6,32}$", "")
        .optional()
        .describe("Custom code (6–32 letters, digits or dashes); generated when omitted"))]
    pub code: Option<String>,
    #[model(optional)]
    #[zod(int().min(1).max(2_147_483_647).optional().describe("Unlimited when omitted"))]
    pub max_uses: Option<f64>,
    #[model(optional)]
    #[zod(.describe("Never expires when omitted"))]
    pub expires_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct InviteCodeResponseDto {
    pub invite_code: InviteCodeDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct InviteCodeGetResponseDto {
    pub invite_code: InviteCodeDto,
    pub redemptions: Vec<InviteCodeRedemption>,
}
