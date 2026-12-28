#![allow(clippy::disallowed_methods)]

mod support;

use emails::*;
use serde_json::Value;
use support::{cases, digest, fixture, optional_text, report, text};

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap()
}

fn flag(value: &Value) -> bool {
    value.as_bool().unwrap()
}

fn optional<T>(value: &Value, convert: impl Fn(&Value) -> T) -> Option<T> {
    (!value.is_null()).then(|| convert(value))
}

fn retention(value: &Value) -> BillingRetention {
    BillingRetention { kept_until: text(&value["keptUntil"]), deleted_by: text(&value["deletedBy"]) }
}

fn usage(value: &Value) -> BillingUsage {
    BillingUsage {
        stored_data: text(&value["storedData"]),
        backups: number(&value["backups"]),
        monthly_cost: text(&value["monthlyCost"]),
    }
}

fn cause(value: &Value) -> OverdueCause {
    match value["kind"].as_str().unwrap() {
        "silent" => OverdueCause::Silent { last_seen: optional_text(&value["lastSeen"]) },
        "running" => OverdueCause::Running { started_at: text(&value["startedAt"]) },
        "failing" => OverdueCause::Failing { failures: number(&value["failures"]) },
        "cancelled" => OverdueCause::Cancelled,
        "skipped" => OverdueCause::Skipped { skips: number(&value["skips"]) },
        kind => panic!("unknown cause {kind}"),
    }
}

fn repository(value: &Value) -> OverdueRepository {
    OverdueRepository {
        name: text(&value["name"]),
        last_successful_backup: optional_text(&value["lastSuccessfulBackup"]),
        cause: cause(&value["cause"]),
    }
}

fn payment(value: &Value) -> BillingPaymentDetails {
    BillingPaymentDetails {
        amount_due: text(&value["amountDue"]),
        card: optional_text(&value["card"]),
        reason: optional_text(&value["reason"]),
        payment_url: optional_text(&value["paymentUrl"]),
        needs_authentication: flag(&value["needsAuthentication"]),
    }
}

fn render(name: &str, props: &Value) -> RenderedEmail {
    let string = |key: &str| text(&props[key]);
    match name {
        "renderInviteEmail" => render_invite_email(&InviteEmailProps {
            invite_code: string("inviteCode"),
            invite_url: string("inviteUrl"),
        }),
        "renderFamilyInviteEmail" => render_family_invite_email(&FamilyInviteEmailProps {
            owner_name: string("ownerName"),
            invite_url: string("inviteUrl"),
        }),
        "renderTestingGroupAddedEmail" => render_testing_group_added_email(&TestingGroupAddedEmailProps {
            group_name: string("groupName"),
            dashboard_url: string("dashboardUrl"),
        }),
        "renderBackupStatusEmail" => render_backup_status_email(&BackupStatusEmailProps {
            outcome: match props["outcome"].as_str().unwrap() {
                "success" => BackupOutcome::Success,
                "warning" => BackupOutcome::Warning,
                _ => BackupOutcome::Failure,
            },
            recovered: flag(&props["recovered"]),
            repository_name: string("repositoryName"),
            connection_name: string("connectionName"),
            finished_at: string("finishedAt"),
            duration: string("duration"),
            dashboard_url: string("dashboardUrl"),
            settings_url: string("settingsUrl"),
        }),
        "renderBackupOverdueEmail" => render_backup_overdue_email(&BackupOverdueEmailProps {
            connection_name: string("connectionName"),
            repositories: props["repositories"].as_array().unwrap().iter().map(repository).collect(),
            dashboard_url: string("dashboardUrl"),
            settings_url: string("settingsUrl"),
        }),
        "renderStorageGrantEmail" => render_storage_grant_email(&StorageGrantEmailProps {
            subject: string("subject"),
            intro: string("intro"),
            allowance: string("allowance"),
            terms: string("terms"),
            expires: string("expires"),
            family_notice: optional_text(&props["familyNotice"]),
            note: string("note"),
            action: StorageGrantAction { href: text(&props["action"]["href"]), label: text(&props["action"]["label"]) },
        }),
        "renderBillingEnabledEmail" => render_billing_enabled_email(&BillingEnabledEmailProps {
            exceeded_gigabytes: props["exceededGigabytes"].as_f64(),
            starts_at: string("startsAt"),
            started: flag(&props["started"]),
            usage: optional(&props["usage"], usage),
            retention: retention(&props["retention"]),
            billing_url: string("billingUrl"),
            backups_url: string("backupsUrl"),
        }),
        "renderBillingReminderEmail" => render_billing_reminder_email(&BillingReminderEmailProps {
            days_left: number(&props["daysLeft"]),
            starts_at: string("startsAt"),
            usage: usage(&props["usage"]),
            retention: retention(&props["retention"]),
            billing_url: string("billingUrl"),
            backups_url: string("backupsUrl"),
        }),
        "renderBillingPaymentEmail" => render_billing_payment_email(&BillingPaymentEmailProps {
            stage: if props["stage"] == "failed" { BillingPaymentStage::Failed } else { BillingPaymentStage::Paused },
            pauses_on: string("pausesOn"),
            payment: optional(&props["payment"], payment),
            retention: retention(&props["retention"]),
            billing_url: string("billingUrl"),
        }),
        "renderBillingCancelledEmail" => render_billing_cancelled_email(&BillingCancelledEmailProps {
            stage: if props["stage"] == "scheduled" {
                BillingCancellationStage::Scheduled
            } else {
                BillingCancellationStage::Ended
            },
            ends_at: string("endsAt"),
            access_ends_at: optional_text(&props["accessEndsAt"]),
            stopped: flag(&props["stopped"]),
            backups: number(&props["backups"]),
            billable_data: string("billableData"),
            retention: optional(&props["retention"], retention),
            billing_url: string("billingUrl"),
        }),
        name => panic!("unknown template {name}"),
    }
}

#[test]
fn sample_emails_equal_the_originals() {
    let mut samples = 0;
    for entry in std::fs::read_dir(fixture("templates")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|extension| extension == "json") {
            let case: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let email = render(case[0].as_str().unwrap(), &case[1]);
            assert_eq!(email.subject, case[2].as_str().unwrap());
            assert_eq!(email.html_body, std::fs::read_to_string(path.with_extension("html")).unwrap());
            assert_eq!(email.text_body, std::fs::read_to_string(path.with_extension("txt")).unwrap());
            samples += 1;
        }
    }
    assert_eq!(samples, 10);
}

#[test]
fn generated_emails_equal_the_originals() {
    let cases = cases("templates.jsonl", "EMAIL_TEMPLATE_CASES");
    let failures: Vec<_> = cases
        .iter()
        .filter_map(|case| {
            let email = render(case[0].as_str().unwrap(), &case[1]);
            let actual = [email.subject, digest(&email.html_body), digest(&email.text_body)];
            let expected = [text(&case[2]), text(&case[3]), text(&case[4])];
            (actual != expected).then(|| format!("{actual:?}\n{expected:?}\n{case}"))
        })
        .collect();
    report(&failures, cases.len());
}
