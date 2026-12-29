use backups_shared::jwt::{JwtRepository, JwtSignOptions};
use component::{Error, Maybe, Model, Result, component};
use js_compat::JsObject;
use telemetry::WideContextRepository;

use crate::dto::api::auth::AuthDto;
use crate::dto::api::repository::{
    RepositoryCreateRequestDto, RepositoryCreateResticUrlDto, RepositoryUpdateRequestDto,
};
use crate::dto::api::repository_schedule::{BackupScheduleDto, RepositoryScheduleRequestDto};
use crate::repositories::connection::{ConnectionRepository, NewAuditEntry};
use crate::repositories::repository::{NewRepository, RepositoryDetails, RepositoryRepository, RepositoryUpdate};
use crate::repositories::repository_schedule::{ReportedSchedule, RepositoryScheduleRepository};
use crate::repositories::topology::TopologyRepository;
use crate::schema::enums::AuditAction;
use crate::services::billing::BillingService;
use crate::types::ticket::SpentTicket;
use crate::utils::backup_schedule::{BackupSchedule, normalize_schedules};
use crate::utils::js::parse_url;
use crate::utils::repository::ensure_owned;

#[derive(Clone, Debug, Model)]
pub struct RepositoryListResponse {
    pub repositories: Vec<RepositoryDetails>,
}

#[derive(Clone, Debug, Model)]
pub struct RepositoryUpdateResponse {
    pub repository: RepositoryDetails,
}

#[component]
pub struct RepositoryService {
    jwt: JwtRepository,
    repository_repository: RepositoryRepository,
    wide_context: WideContextRepository,
    connection: ConnectionRepository,
    topology: TopologyRepository,
    billing: BillingService,
    repository_schedules: RepositoryScheduleRepository,
}

#[component]
impl RepositoryService {
    pub fn new(
        jwt: JwtRepository,
        repository_repository: RepositoryRepository,
        wide_context: WideContextRepository,
        connection: ConnectionRepository,
        topology: TopologyRepository,
        billing: BillingService,
        repository_schedules: RepositoryScheduleRepository,
    ) -> Self {
        Self { jwt, repository_repository, wide_context, connection, topology, billing, repository_schedules }
    }

    pub async fn create(&self, auth: &AuthDto, dto: RepositoryCreateRequestDto) -> Result<RepositoryDetails> {
        self.billing.ensure_backup_allowed(auth).await?;

        let site = self.topology.get_site(dto.site.as_deref())?;
        let cluster = self.topology.get_active_cluster(&site)?;

        let connection_id = match auth.connection_id.as_ref().filter(|id| !id.is_empty()) {
            Some(id) => id.clone(),
            None => self.connection.get_or_create_default(&auth.id).await?.id,
        };

        let repository = NewRepository {
            user_id: auth.id.clone(),
            connection_id,
            name: dto.name,
            worm: dto.worm.into(),
            site_code: site.code.clone().into(),
            storage_cluster_code: cluster.code.clone().into(),
            ..NewRepository::default()
        };
        self.repository_repository.create(repository).await
    }

    pub async fn get(&self, auth: &AuthDto, id: &str) -> Result<RepositoryDetails> {
        self.get_owned(&auth.id, id).await
    }

    async fn get_owned(&self, user_id: &str, id: &str) -> Result<RepositoryDetails> {
        ensure_owned(self.repository_repository.find(id).await?, user_id, id)
    }

    pub async fn get_all(&self, auth: &AuthDto) -> Result<RepositoryListResponse> {
        Ok(RepositoryListResponse { repositories: self.repository_repository.get_by_user(&auth.id).await? })
    }

    pub async fn update(
        &self,
        auth: &AuthDto,
        id: &str,
        dto: RepositoryUpdateRequestDto,
    ) -> Result<RepositoryUpdateResponse> {
        let repository = self.get(auth, id).await?;

        if repository.worm && dto.worm == Some(false) {
            return Err(Error::bad_request(
                "Refusing to disable write-only on repository, use DELETE /repository/:id/worm",
            ));
        }

        let changes = RepositoryUpdate { name: Maybe::or_absent(dto.name), worm: Maybe::or_absent(dto.worm) };
        Ok(RepositoryUpdateResponse { repository: self.repository_repository.update(id, changes).await? })
    }

    pub async fn update_schedule(&self, auth: &AuthDto, id: &str, dto: RepositoryScheduleRequestDto) -> Result<()> {
        self.get_owned(&auth.id, id).await?;
        let schedules =
            dto.schedules.into_iter().map(|BackupScheduleDto { cron, timezone }| BackupSchedule { cron, timezone });
        let reported = ReportedSchedule {
            schedules: normalize_schedules(&schedules.collect::<Vec<_>>()),
            paused: dto.paused,
            grace_seconds: dto.grace_seconds,
        };
        self.repository_schedules.save(id, reported).await
    }

    pub async fn disable_worm(&self, ticket: &SpentTicket, id: &str) -> Result<()> {
        let repository = self.get_owned(&ticket.user_id, id).await?;
        if !repository.worm {
            return Err(Error::bad_request("Repository is not write-only"));
        }

        self.repository_repository.disable_worm(id, audit(AuditAction::DisableWorm, ticket, repository)).await
    }

    pub async fn create_url(&self, auth: &AuthDto, id: &str) -> Result<RepositoryCreateResticUrlDto> {
        let repository = self.get(auth, id).await?;
        self.billing.ensure_backup_allowed(auth).await?;

        let site = self.topology.get_site(Some(&repository.site_code))?;

        let claims = JsObject::new()
            .with("user", auth.id.as_str())
            .with("repository", repository.id.as_str())
            .with("writeOnce", repository.worm)
            .with("storageCluster", repository.storage_cluster_code)
            .with("connection", repository.connection_type);
        let token = self.jwt.sign(claims, JwtSignOptions::default())?;

        self.wide_context.add_context("repositoryId", repository.id.as_str().into());

        let mut url = parse_url(&site.rest_url)?;
        url.set_username("restic");
        url.set_password(&token);
        url.set_pathname(&repository.id);

        Ok(RepositoryCreateResticUrlDto { url: format!("rest:{}", url.href()) })
    }

    pub async fn delete(&self, ticket: &SpentTicket, id: &str) -> Result<()> {
        let repository = self.get_owned(&ticket.user_id, id).await?;
        self.repository_repository.delete(id, audit(AuditAction::DeleteRepository, ticket, repository)).await
    }
}

fn audit(action: AuditAction, ticket: &SpentTicket, repository: RepositoryDetails) -> NewAuditEntry {
    NewAuditEntry {
        action: action.as_str().into(),
        user_id: Some(ticket.user_id.clone()),
        detail: ticket.audit_detail(repository),
    }
}
