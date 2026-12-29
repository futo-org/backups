use component::{Error, Result, component};

use crate::dto::admin::columbo::{ColumboInvestigateRequestDto, ColumboInvestigationDto, ColumboInvestigationStatus};
use crate::repositories::columbo::{ColumboJob, ColumboRepository};
use crate::repositories::user::UserRepository;

impl From<ColumboJob> for ColumboInvestigationDto {
    fn from(job: ColumboJob) -> Self {
        Self {
            id: job.id,
            status: job.status,
            note: job.note,
            queries: job.queries.unwrap_or_default(),
            error: job.error,
            tool_calls: job.tool_calls.unwrap_or_default(),
            prompt_tokens: job.prompt_tokens.unwrap_or_default(),
            completion_tokens: job.completion_tokens.unwrap_or_default(),
        }
    }
}

#[component]
pub struct ColumboService {
    columbo: ColumboRepository,
    users: UserRepository,
}

#[component]
impl ColumboService {
    pub fn new(columbo: ColumboRepository, users: UserRepository) -> Self {
        Self { columbo, users }
    }

    pub async fn start_investigation(&self, dto: &ColumboInvestigateRequestDto) -> Result<ColumboInvestigationDto> {
        self.require_configuration()?;
        let unknown_user = |_| Error::not_found(format!("No user with id {}", dto.user_id));
        self.users.get(&dto.user_id).await.map_err(unknown_user)?;
        let id = self.columbo.start_investigation(&dto.user_id, &dto.prompt).await?;
        Ok(ColumboInvestigationDto {
            id,
            status: ColumboInvestigationStatus::Running,
            note: None,
            queries: Vec::new(),
            error: None,
            tool_calls: 0.0,
            prompt_tokens: 0.0,
            completion_tokens: 0.0,
        })
    }

    pub async fn get_investigation(&self, id: &str) -> Result<ColumboInvestigationDto> {
        self.require_configuration()?;
        let job = self.columbo.get_investigation(id).await?;
        job.map(Into::into).ok_or_else(|| Error::not_found(format!("No investigation with id {id}")))
    }

    fn require_configuration(&self) -> Result<()> {
        match self.columbo.enabled() {
            true => Ok(()),
            false => Err(Error::not_implemented("COLUMBO_URL is not configured")),
        }
    }
}
