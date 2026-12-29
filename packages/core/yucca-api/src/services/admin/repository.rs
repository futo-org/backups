use component::{Error, Maybe, Model, Result, component};
use js_compat::JsObject;

use crate::dto::admin::repository::{
    RepositoryCreateRequestDto, RepositoryListQueryDto, RepositoryUpdateRequestDto, RepositoryUrlResponseDto,
};
use crate::dto::pagination::SortOrder;
use crate::repositories::connection::ConnectionRepository;
use crate::repositories::repository::{
    NewRepository, RepositoryListOptions, RepositoryRepository, RepositorySortField, RepositoryUpdate,
    RepositoryWithOwner,
};
use crate::repositories::restic_jwt::ResticJwtRepository;
use crate::repositories::topology::TopologyRepository;
use crate::repositories::user::{NewUser, UserRepository};
use crate::utils::js::parse_url;
use crate::utils::pagination::{CursorPage, resolve_limit};

const SERVICE_SUB: &str = "yucca-admin-service";

fn service_user() -> NewUser {
    NewUser {
        id: Maybe::Absent,
        sub: SERVICE_SUB.into(),
        name: "Admin service".into(),
        email: "admin-service@yucca.invalid".into(),
        disabled: Maybe::Absent,
        created_at: Maybe::Absent,
        deletion_requested_at: Maybe::Absent,
    }
}

fn connection_name(kind: &str) -> &str {
    match kind {
        "restic" => "Manual restic",
        "immich" => "Immich",
        kind => kind,
    }
}

fn non_empty(text: Option<&String>) -> Option<String> {
    text.filter(|text| !text.is_empty()).cloned()
}

#[derive(Clone, Debug, Model)]
pub struct RepositoryResponse {
    pub repository: RepositoryWithOwner,
}

#[component]
pub struct RepositoryService {
    repositories: RepositoryRepository,
    users: UserRepository,
    connections: ConnectionRepository,
    restic_jwt: ResticJwtRepository,
    topology: TopologyRepository,
}

#[component]
impl RepositoryService {
    pub fn new(
        repositories: RepositoryRepository,
        users: UserRepository,
        connections: ConnectionRepository,
        restic_jwt: ResticJwtRepository,
        topology: TopologyRepository,
    ) -> Self {
        Self { repositories, users, connections, restic_jwt, topology }
    }

    pub async fn list(&self, query: &RepositoryListQueryDto) -> Result<CursorPage<RepositoryWithOwner>> {
        let options = RepositoryListOptions {
            cursor: query.cursor.clone(),
            limit: resolve_limit(query.limit.as_deref()),
            sort: query.sort.as_deref().and_then(RepositorySortField::parse).unwrap_or(RepositorySortField::Name),
            order: query.order.unwrap_or(SortOrder::Asc),
            user_id: query.user_id.clone(),
            q: non_empty(query.q.as_ref()),
            connection_type: query.connection_type.clone(),
            site_code: non_empty(query.site_code.as_ref()),
            worm: query.worm.as_deref().map(|worm| worm == "true"),
            status: query.status.clone(),
        };
        self.repositories.list(options).await
    }

    pub async fn get(&self, id: &str) -> Result<RepositoryResponse> {
        self.read(id).await
    }

    async fn read(&self, id: &str) -> Result<RepositoryResponse> {
        Ok(RepositoryResponse { repository: self.repositories.get_with_owner(id).await? })
    }

    pub async fn create(&self, dto: RepositoryCreateRequestDto) -> Result<RepositoryResponse> {
        let site = self.topology.get_site(dto.site.as_deref())?;
        let cluster = self.topology.get_active_cluster(&site)?;

        let (user_id, kind, name) = match dto.user_id.filter(|user_id| !user_id.is_empty()) {
            Some(user_id) => {
                let kind = dto.connection_type.unwrap_or_else(|| "restic".into());
                let name = connection_name(&kind).to_owned();
                (user_id, kind, name)
            }
            None => (self.service_user_id().await?, "restic".into(), "admin".into()),
        };
        let connection = self.connections.get_or_create_by_type(&user_id, &kind, &name).await?;
        let repository = NewRepository {
            id: Maybe::Absent,
            user_id,
            connection_id: connection.id,
            name: dto.name,
            worm: dto.worm.unwrap_or_default().into(),
            site_code: site.code.clone().into(),
            storage_cluster_code: cluster.code.clone().into(),
        };
        let id = self.repositories.create(repository).await?.id;
        self.read(&id).await
    }

    async fn service_user_id(&self) -> Result<String> {
        match self.users.get_by_sub(SERVICE_SUB).await? {
            Some(user) => Ok(user.into_inner().id),
            None => Ok(self.users.create(service_user()).await?.into_inner().id),
        }
    }

    pub async fn url(&self, id: &str) -> Result<RepositoryUrlResponseDto> {
        if !self.restic_jwt.is_configured() {
            return Err(Error::not_implemented(
                "RESTIC_JWT_HYBRID_PRIVATE_KEY or RESTIC_JWT_PRIVATE_KEY is not configured",
            ));
        }
        let repository = self.repositories.get_with_owner(id).await?;
        let site = self.topology.get_site(Some(&repository.site_code))?;
        let payload = JsObject::new()
            .with("user", repository.user.id)
            .with("repository", repository.id.as_str())
            .with("writeOnce", repository.worm)
            .with("storageCluster", repository.storage_cluster_code)
            .with("connection", repository.connection_type);
        let token = self.restic_jwt.sign(payload, None)?;

        let mut url = parse_url(&site.rest_url)?;
        url.set_username("restic");
        url.set_password(&token);
        url.set_pathname(&repository.id);
        Ok(RepositoryUrlResponseDto { url: format!("rest:{}", url.href()) })
    }

    pub async fn update(&self, id: &str, dto: RepositoryUpdateRequestDto) -> Result<RepositoryResponse> {
        let change = RepositoryUpdate { name: Maybe::or_absent(dto.name), worm: Maybe::or_absent(dto.worm) };
        self.repositories.update(id, change).await?;
        self.read(id).await
    }

    pub async fn delete(&self, _id: &str) -> Result<()> {
        Err(Error::internal_server_error("unimplemented - must talk to S3"))
    }
}
