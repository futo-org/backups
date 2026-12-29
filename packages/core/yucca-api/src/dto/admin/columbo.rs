use component::Model;
use http_server::schema::{Zod, uuid};

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ColumboInvestigateRequestDto {
    #[zod(uuid())]
    pub user_id: String,
    #[zod(.max(2000))]
    pub prompt: String,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Zod)]
pub enum ColumboInvestigationStatus {
    Running,
    Done,
    Failed,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct ColumboInvestigationDto {
    pub id: String,
    pub status: ColumboInvestigationStatus,
    pub note: Option<String>,
    pub queries: Vec<String>,
    pub error: Option<String>,
    pub tool_calls: f64,
    pub prompt_tokens: f64,
    pub completion_tokens: f64,
}
