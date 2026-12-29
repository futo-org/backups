use component::Model;
use http_server::schema::Zod;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "UserStatsDto")]
pub struct UserStats {
    pub total: f64,
    pub disabled: f64,
    pub created_last_week: f64,
    pub created_last_month: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "RepositoryTypeStatsDto")]
pub struct RepositoryTypeStats {
    pub connection_type: String,
    pub count: f64,
    pub size_bytes: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "RepositoryStatsDto")]
pub struct RepositoryStats {
    pub total: f64,
    pub size_bytes: f64,
    pub by_connection_type: Vec<RepositoryTypeStats>,
    pub site_codes: Vec<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct StatsResponseDto {
    pub users: UserStats,
    pub repositories: RepositoryStats,
}
