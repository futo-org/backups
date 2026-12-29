use component::Model;
use http_server::schema::Zod;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SessionDto {
    pub id: String,
    pub user_id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SessionListResponseDto {
    pub items: Vec<SessionDto>,
}
