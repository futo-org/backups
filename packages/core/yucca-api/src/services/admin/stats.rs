use component::{Ctx, Result, component};
use js_compat::luxon::{DateTime, Units};
use js_compat::to_number;

use crate::dto::admin::stats::{RepositoryStats, RepositoryTypeStats, StatsResponseDto, UserStats};
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::user::{UserRepository, UserStatsPeriods};
use crate::utils::backup_schedule::system_zone;

#[component]
pub struct StatsService {
    ctx: Ctx,
    users: UserRepository,
    repositories: RepositoryRepository,
}

#[component]
impl StatsService {
    pub fn new(ctx: Ctx, users: UserRepository, repositories: RepositoryRepository) -> Self {
        Self { ctx, users, repositories }
    }

    pub async fn get(&self) -> Result<StatsResponseDto> {
        let zone = system_zone(&self.ctx);
        let now = DateTime::new(self.ctx.now(), &zone);
        let week = now.minus(Units { weeks: 1, ..Units::default() }).to_date();
        let month = now.minus(Units { months: 1, ..Units::default() }).to_date();
        let (users, types, sites) = futures::try_join!(
            self.users.stats(UserStatsPeriods { week, month }),
            self.repositories.stats_by_connection_type(),
            self.repositories.site_codes(),
        )?;

        let by_connection_type: Vec<RepositoryTypeStats> = types
            .into_iter()
            .map(|row| RepositoryTypeStats {
                connection_type: row.connection_type,
                count: to_number(&row.count),
                size_bytes: to_number(&row.size_bytes),
            })
            .collect();
        Ok(StatsResponseDto {
            users: UserStats {
                total: to_number(&users.total),
                disabled: to_number(&users.disabled),
                created_last_week: to_number(&users.created_last_week),
                created_last_month: to_number(&users.created_last_month),
            },
            repositories: RepositoryStats {
                total: by_connection_type.iter().fold(0.0, |sum, row| sum + row.count),
                size_bytes: by_connection_type.iter().fold(0.0, |sum, row| sum + row.size_bytes),
                by_connection_type,
                site_codes: sites.into_iter().map(|row| row.site_code).collect(),
            },
        })
    }
}
