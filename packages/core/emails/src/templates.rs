use js_compat::number_to_string;

use crate::components::{button, layout, paragraph, section, title};
use crate::document::Document;
use crate::props::*;

fn keep_together(text: &str) -> String {
    text.replace(' ', "\u{a0}")
}

fn retention_sentence(retention: &BillingRetention) -> String {
    format!(
        "Your data is kept until at least {}. After that we can delete it at any time, and it is deleted by {} at the latest.",
        keep_together(&retention.kept_until),
        keep_together(&retention.deleted_by)
    )
}

fn count_backups(backups: f64) -> String {
    if backups == 1.0 { "1 backup".to_owned() } else { format!("{} backups", number_to_string(backups)) }
}

fn billing_reminder_headline(days_left: f64, starts_at: &str) -> String {
    if days_left <= 1.0 {
        format!("Action needed: your backups stop on {starts_at} at 00:00 UTC")
    } else {
        format!("Action needed: your backups stop in {} days", number_to_string(days_left))
    }
}

fn truthy(value: Option<&String>) -> Option<&str> {
    value.map(String::as_str).filter(|value| !value.is_empty())
}

fn render(subject: impl Into<String>, preview: &str, content: impl FnOnce(&mut Document)) -> RenderedEmail {
    let (html_body, text_body) = layout(preview, content).finish();
    RenderedEmail { subject: subject.into(), html_body, text_body }
}

pub fn render_invite_email(props: &InviteEmailProps) -> RenderedEmail {
    render("You're invited to FUTO Backups", "You're invited to the FUTO Backups beta", |doc| {
        doc.paragraph(paragraph::BODY, |doc| doc.lead("Hello,"));
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("You previously consented to receive emails when we were ready to invite you to the FUTO Backups beta. Well, the time\n    is now. The beta is open, and you're invited to come test out FUTO Backups with us. There is no storage cap.");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, beta_support);
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("To set up Immich, follow these instructions ");
            doc.plain_link(
                "https://docs.futo.cloud/getting-started/immich",
                "https://docs.futo.cloud/getting-started/immich",
            );
            doc.text(".");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("The data you back up is encrypted end-to-end with a key only you control, we can never access, see, or decrypt your\n    data. We will never wipe your data, including when the beta ends.");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("The source code for FUTO Backups is available at ");
            doc.plain_link("https://github.com/futo-org/backups", "https://github.com/futo-org/backups");
            doc.text(".");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("We're excited to have you join and test this out with us,");
            doc.line_break();
            doc.text(" - The FUTO Backups team");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| doc.lead("Your invite code:"));
        doc.next();
        doc.section(section::INVITE_CODE, |doc| doc.lead(&props.invite_code));
        doc.next();
        doc.button(&props.invite_url, button::PRIMARY, "Join the beta");
        doc.next();
        doc.paragraph(paragraph::NOTE, |doc| {
            doc.lead("If the button doesn't work, open ");
            doc.plain_link(&props.invite_url, &props.invite_url);
            doc.text(" and sign in.");
        });
        doc.last();
    })
}

fn beta_support(doc: &mut Document) {
    doc.lead("During the beta, all support requests must go to Immich's Discord ");
    doc.plain_link("https://discord.immich.app/", "https://discord.immich.app/");
    doc.text(" in the FUTO Backups ");
    doc.plain_link("https://discord.com/channels/979116623879368755/1544327852433088562", "#backups-general");
    doc.text(", ");
    doc.plain_link("https://discord.com/channels/979116623879368755/1544327851359084654", "#backups-customer");
    doc.text(" or ");
    doc.plain_link("https://discord.com/channels/979116623879368755/1544327850297921586", "#backups-support");
    doc.text(" channels. For\n    setup instructions and documentation, please see ");
    doc.plain_link("https://docs.futo.cloud/", "https://docs.futo.cloud/");
    doc.text(". It's important to note that the beta requires\n    Immich v4 or later.");
}

pub fn render_family_invite_email(props: &FamilyInviteEmailProps) -> RenderedEmail {
    let FamilyInviteEmailProps { owner_name, invite_url } = props;
    let headline = format!("{owner_name} invited you to their FUTO Backups family");
    render(headline.clone(), &headline, |doc| {
        doc.paragraph(paragraph::BODY, |doc| doc.lead("Hello,"));
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead(owner_name);
            doc.text(" invited you to join their family on FUTO Backups. They pay for the storage your backups use, and your backups\n    stay yours: they are encrypted end-to-end with a key only you control, and nobody in the family, including\n    ");
            doc.text(owner_name);
            doc.text(", can see them.");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("Sign in with your FUTO account, or create one, to accept the invitation.");
        });
        doc.next();
        doc.button(invite_url, button::PRIMARY, "Join the family");
        doc.next();
        doc.paragraph(paragraph::NOTE, |doc| {
            doc.lead("If the button doesn't work, open ");
            doc.plain_link(invite_url, invite_url);
            doc.text(". If you weren't expecting this, you can\n    ignore this email.");
        });
        doc.last();
    })
}

pub fn render_testing_group_added_email(props: &TestingGroupAddedEmailProps) -> RenderedEmail {
    let TestingGroupAddedEmailProps { group_name, dashboard_url } = props;
    let headline = format!("You're now part of {group_name} on FUTO Backups");
    render(headline.clone(), &headline, |doc| {
        doc.paragraph(paragraph::BODY, |doc| doc.lead("Hello,"));
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("You've been added to ");
            doc.text(group_name);
            doc.text(", a FUTO Backups testing group. You now have early access to features we are still\n    testing, so you may run into rough edges before everyone else does.");
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead("The new features are already turned on for your account.");
        });
        doc.next();
        doc.button(dashboard_url, button::PRIMARY, "Open FUTO Backups");
        doc.next();
        doc.paragraph(paragraph::NOTE, |doc| {
            doc.lead("If the button doesn't work, open ");
            doc.plain_link(dashboard_url, dashboard_url);
            doc.text(".");
        });
        doc.last();
    })
}

fn notification_footer(doc: &mut Document, dashboard_url: &str, settings_url: &str) {
    doc.button(dashboard_url, button::PRIMARY, "View your backups");
    doc.next();
    doc.paragraph(paragraph::NOTE, |doc| {
        doc.lead("You get this email because of your notification settings. ");
        doc.plain_link(settings_url, "Change which backup emails you receive");
        doc.text(".");
    });
    doc.last();
}

pub fn render_backup_status_email(props: &BackupStatusEmailProps) -> RenderedEmail {
    let name = &props.repository_name;
    let (subject, headline, style) = match (props.outcome, props.recovered) {
        (BackupOutcome::Failure, _) => ("Backup failed", "Your backup failed", paragraph::DANGER),
        (BackupOutcome::Warning, _) => {
            ("Backup completed with warnings", "Your backup completed with warnings", paragraph::WARNING)
        }
        (BackupOutcome::Success, true) => {
            ("Backups are working again", "Your backups are working again", paragraph::SUCCESS)
        }
        (BackupOutcome::Success, false) => ("Backup completed", "Your backup completed", paragraph::SUCCESS),
    };
    render(format!("{subject}: {name}"), &format!("{headline}: {name}"), |doc| {
        doc.paragraph(style, |doc| doc.lead(headline));
        doc.next();
        doc.section(section::SPACED_CARD, |doc| {
            doc.labelled("Repository:", name);
            doc.next();
            doc.labelled("Connection:", &props.connection_name);
            doc.next();
            doc.labelled("Finished:", &props.finished_at);
            doc.next();
            doc.labelled("Duration:", &props.duration);
            doc.last();
        });
        doc.next();
        match props.outcome {
            BackupOutcome::Failure => doc.branch(0, |doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Nothing new was saved by this run. Your earlier backups are untouched. Check the logs of the app that runs your\n      backups; the next scheduled run will try again.");
                });
            }),
            BackupOutcome::Warning => doc.branch(1, |doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("The backup finished but reported problems, such as files that could not be read and were skipped. Check the logs\n      of the app that runs your backups for details.");
                });
            }),
            BackupOutcome::Success => doc.otherwise(|_| {}),
        }
        doc.space();
        notification_footer(doc, &props.dashboard_url, &props.settings_url);
    })
}

fn describe_overdue(connection_name: &str, cause: &OverdueCause) -> String {
    match cause {
        OverdueCause::Silent { last_seen } => match truthy(last_seen.as_ref()) {
            Some(last_seen) => format!("We haven't heard from {connection_name} since {last_seen}."),
            None => format!("We haven't heard from {connection_name} since it reported its schedule."),
        },
        OverdueCause::Running { started_at } => format!("A backup started on {started_at} and hasn't finished."),
        OverdueCause::Failing { failures: 1.0 } => "The last backup failed.".to_owned(),
        OverdueCause::Failing { failures } => format!("The last {} backups failed.", number_to_string(*failures)),
        OverdueCause::Cancelled => "The last backup was cancelled.".to_owned(),
        OverdueCause::Skipped { skips: 1.0 } => {
            "A scheduled backup was skipped because an earlier one was still queued or running.".to_owned()
        }
        OverdueCause::Skipped { skips } => format!(
            "{} scheduled backups were skipped because an earlier one was still queued or running.",
            number_to_string(*skips)
        ),
    }
}

pub fn render_backup_overdue_email(props: &BackupOverdueEmailProps) -> RenderedEmail {
    let BackupOverdueEmailProps { connection_name, repositories, .. } = props;
    let (subject, headline) = match repositories.as_slice() {
        [repository] => (format!("Missed backup: {}", repository.name), "A scheduled backup was missed"),
        _ => (format!("Missed backups on {connection_name}"), "Scheduled backups were missed"),
    };
    let silent = repositories.iter().any(|repository| matches!(repository.cause, OverdueCause::Silent { .. }));
    render(subject, &format!("{headline}: {connection_name}"), |doc| {
        doc.paragraph(paragraph::DANGER, |doc| doc.lead(headline));
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| {
            doc.lead(connection_name);
            doc.text(" expected a backup by now, according to its schedule, but none finished successfully. Your earlier backups\n    are untouched.");
        });
        doc.next();
        doc.markup("<!--[-->");
        for repository in repositories {
            doc.section(section::CARD, |doc| {
                doc.labelled("Repository:", &repository.name);
                doc.next();
                doc.labelled(
                    "Last successful backup:",
                    repository.last_successful_backup.as_deref().unwrap_or("never"),
                );
                doc.next();
                doc.paragraph(paragraph::COMPACT, |doc| {
                    doc.lead(&describe_overdue(connection_name, &repository.cause));
                });
                doc.last();
            });
        }
        doc.markup("<!--]-->");
        doc.space();
        if silent {
            doc.branch(0, |doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Check that the device is turned on, that the app running your backups is open, and that you're still signed in.");
                });
            });
        } else {
            doc.otherwise(|doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Check the logs of the app that runs your backups for details.");
                });
            });
        }
        doc.space();
        doc.paragraph(paragraph::BODY, |doc| doc.lead("We'll email you again once a backup succeeds."));
        doc.next();
        notification_footer(doc, &props.dashboard_url, &props.settings_url);
    })
}

pub fn render_storage_grant_email(props: &StorageGrantEmailProps) -> RenderedEmail {
    render(&props.subject, &props.allowance, |doc| {
        doc.paragraph(paragraph::BODY, |doc| doc.lead(&props.intro));
        doc.next();
        match truthy(props.family_notice.as_ref()) {
            Some(notice) => doc.branch(0, |doc| doc.paragraph(paragraph::BODY, |doc| doc.lead(notice))),
            None => doc.otherwise(|_| {}),
        }
        doc.space();
        doc.section(section::CARD, |doc| {
            doc.title(title::COMPACT, |doc| doc.lead(&props.allowance));
            doc.next();
            doc.paragraph(paragraph::SNUG, |doc| doc.lead(&props.terms));
            doc.next();
            doc.paragraph(paragraph::COMPACT, |doc| doc.lead(&props.expires));
            doc.last();
        });
        doc.next();
        doc.paragraph(paragraph::BODY, |doc| doc.lead(&props.note));
        doc.next();
        doc.button(&props.action.href, button::PRIMARY, &props.action.label);
        doc.next();
        doc.button_fallback(&props.action.href);
        doc.last();
    })
}

fn at_risk(doc: &mut Document, usage: &BillingUsage, retention: &BillingRetention) {
    let (subject, verb) =
        if usage.backups == 1.0 { ("backup".to_owned(), "is") } else { (count_backups(usage.backups), "are") };
    doc.section(section::AT_RISK, |doc| {
        doc.paragraph(paragraph::AT_RISK, |doc| {
            doc.lead(&format!("Your {subject} ({}) {verb} at risk.", usage.stored_data));
        });
        doc.next();
        doc.paragraph(paragraph::COMPACT, |doc| doc.lead(&retention_sentence(retention)));
        doc.next();
        doc.paragraph(paragraph::COMPACT, |doc| {
            doc.lead("Estimated cost: ");
            doc.strong(&usage.monthly_cost);
            doc.text(" a month.");
        });
        doc.last();
    });
}

fn current_usage(doc: &mut Document, usage: &BillingUsage) {
    doc.section(section::CARD, |doc| {
        doc.labelled("Current usage:", &format!("{} in {}", usage.stored_data, count_backups(usage.backups)));
        doc.next();
        doc.paragraph(paragraph::COMPACT, |doc| {
            doc.lead("At your current usage, you would be billed ");
            doc.strong(&usage.monthly_cost);
            doc.text(" a month.");
        });
        doc.last();
    });
}

fn delete_before(doc: &mut Document, question: &str, date: &str, backups_url: &str) {
    doc.paragraph(paragraph::BODY, |doc| {
        doc.lead(question);
        doc.text(date);
        doc.text(". ");
        doc.text_link(backups_url, "Review your backups");
    });
}

pub fn render_billing_enabled_email(props: &BillingEnabledEmailProps) -> RenderedEmail {
    let BillingEnabledEmailProps { starts_at, started, usage, retention, billing_url, backups_url, .. } = props;
    let exceeded = props.exceeded_gigabytes.filter(|gigabytes| *gigabytes != 0.0 && !gigabytes.is_nan());
    let at_risk_usage = usage.as_ref().filter(|_| *started);
    let subject = match (exceeded, *started, usage) {
        (Some(_), ..) => "Your backups have stopped because you exceeded your free storage allowance".to_owned(),
        (None, false, _) => format!("FUTO Backups billing starts on {starts_at}"),
        (None, true, Some(_)) => "Action needed: your backups have stopped and your data is at risk".to_owned(),
        (None, true, None) => "Billing is now on for your FUTO Backups account".to_owned(),
    };
    let preview = match at_risk_usage {
        Some(_) => "Subscribe now to keep your data".to_owned(),
        None => format!("Billing starts on {starts_at}"),
    };
    let date = keep_together(starts_at);
    render(subject, &preview, |doc| {
        if let Some(usage) = at_risk_usage {
            doc.branch(0, |doc| {
                doc.title(title::DANGER, |doc| doc.lead("Action needed: your backups have stopped"));
                doc.next();
                doc.paragraph(paragraph::BODY, |doc| stopped_reason(doc, exceeded, &date, backups_url));
                doc.next();
                at_risk(doc, usage, retention);
                doc.last();
            });
        } else if *started {
            doc.branch(1, |doc| {
                doc.title(title::PLAIN, |doc| doc.lead("Billing is now on for your account"));
                doc.next();
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Billing for FUTO Backups started on ");
                    doc.text(&date);
                    doc.text(" (UTC). Add a payment method on the billing page before you start backing\n      up.");
                });
                doc.last();
            });
        } else {
            doc.otherwise(|doc| upcoming_billing(doc, &date, retention, usage.as_ref()));
        }
        doc.space();
        if at_risk_usage.is_some() {
            doc.button(billing_url, button::DANGER, "Subscribe now");
        } else {
            doc.button(billing_url, button::PRIMARY, "Set up billing");
        }
        doc.next();
        if usage.is_some() && !started {
            doc.branch(0, |doc| {
                delete_before(
                    doc,
                    "More than you expected, or test data? Delete the backups you don't want to keep before ",
                    &date,
                    backups_url,
                );
            });
        } else {
            doc.otherwise(|_| {});
        }
        doc.space();
        doc.button_fallback(billing_url);
        doc.last();
    })
}

fn stopped_reason(doc: &mut Document, exceeded: Option<f64>, date: &str, backups_url: &str) {
    match exceeded {
        Some(gigabytes) => doc.branch(0, |doc| {
            doc.text("Your account is using more than its ");
            doc.text(&number_to_string(gigabytes));
            doc.text(" GB of free storage. Backups and restores have stopped. Subscribe\n        to resume backups and restores without removing data. You can also get back within your allowance by deleting entire\n        backups you no longer need. ");
            doc.text_link(backups_url, "Review your backups");
        }),
        None => doc.otherwise(|doc| {
            doc.text("Billing for FUTO Backups started on ");
            doc.text(date);
            doc.text(" (UTC), and your account has no payment method. We stopped your backups\n        and restores until you subscribe.");
        }),
    }
}

fn deadline(doc: &mut Document, date: &str, suffix: &str) {
    doc.paragraph(paragraph::DEADLINE, |doc| {
        doc.lead("Deadline: ");
        doc.text(date);
        doc.text(suffix);
    });
}

fn upcoming_billing(doc: &mut Document, date: &str, retention: &BillingRetention, usage: Option<&BillingUsage>) {
    doc.title(title::PLAIN, |doc| {
        doc.lead("Billing starts on ");
        doc.text(date);
    });
    doc.next();
    deadline(doc, date, ", 00:00 UTC");
    doc.next();
    doc.paragraph(paragraph::SNUG, |doc| {
        doc.lead("Without a subscription by then, backups and restores stop. ");
        doc.text(&retention_sentence(retention));
    });
    doc.next();
    doc.paragraph(paragraph::NO_TOP, |doc| {
        doc.lead("Add a payment method on the billing page. Nothing is charged before ");
        doc.text(date);
        doc.text(".");
    });
    doc.next();
    match usage {
        Some(usage) => doc.branch(0, |doc| current_usage(doc, usage)),
        None => doc.otherwise(|_| {}),
    }
}

pub fn render_billing_reminder_email(props: &BillingReminderEmailProps) -> RenderedEmail {
    let BillingReminderEmailProps { days_left, starts_at, usage, retention, billing_url, backups_url } = props;
    let date = keep_together(starts_at);
    let subject = billing_reminder_headline(*days_left, starts_at);
    render(subject, &format!("Add a payment method before {starts_at}, 00:00 UTC"), |doc| {
        doc.title(title::DANGER, |doc| doc.lead(&billing_reminder_headline(*days_left, &date)));
        doc.next();
        deadline(doc, &date, ", 00:00 UTC");
        doc.next();
        doc.paragraph(paragraph::SNUG, |doc| {
            doc.lead("Without a subscription by then, we stop your backups and restores.");
        });
        doc.next();
        doc.paragraph(paragraph::NO_TOP, |doc| {
            doc.lead("Add a payment method on the billing page to keep backing up.");
        });
        doc.next();
        at_risk(doc, usage, retention);
        doc.next();
        doc.button(billing_url, button::DANGER, "Add a payment method");
        doc.next();
        delete_before(doc, "Don't want to keep all of it? Delete what you don't need before ", &date, backups_url);
        doc.next();
        doc.button_fallback(billing_url);
        doc.last();
    })
}

pub fn render_billing_payment_email(props: &BillingPaymentEmailProps) -> RenderedEmail {
    let BillingPaymentEmailProps { stage, pauses_on, payment, retention, billing_url } = props;
    let failed = *stage == BillingPaymentStage::Failed;
    let payment_url = payment.as_ref().and_then(|payment| payment.payment_url.as_ref());
    let needs_authentication = payment.as_ref().is_some_and(|payment| payment.needs_authentication);
    let confirm_url = payment_url.filter(|_| needs_authentication);
    let primary_url = confirm_url.unwrap_or(billing_url);
    let confirm_url = truthy(confirm_url);
    let invoice_url = truthy(payment_url).filter(|_| confirm_url.is_none());
    let (subject, preview) = if failed {
        ("Action needed: your FUTO Backups payment failed", "We couldn't take your payment")
    } else {
        ("Your FUTO Backups are paused: payment needed", "Your backups are paused")
    };
    render(subject, preview, |doc| {
        if failed {
            doc.branch(0, |doc| {
                doc.title(title::DANGER, |doc| doc.lead("Action needed: we couldn't take your payment"));
                doc.next();
                deadline(doc, &keep_together(pauses_on), "");
                doc.next();
                doc.paragraph(paragraph::SNUG, |doc| {
                    doc.lead("After that, we pause backups and restores. ");
                    doc.text(&retention_sentence(retention));
                });
                doc.last();
            });
        } else {
            doc.otherwise(|doc| {
                doc.title(title::DANGER, |doc| doc.lead("Action needed: your backups are paused"));
                doc.next();
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Your FUTO Backups payment is still failing, so we paused backups and restores. ");
                    doc.text(&retention_sentence(retention));
                });
                doc.last();
            });
        }
        doc.space();
        match payment {
            Some(payment) => doc.branch(0, |doc| payment_details(doc, payment)),
            None => doc.otherwise(|_| {}),
        }
        doc.space();
        if confirm_url.is_some() {
            doc.branch(0, |doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Your bank needs you to confirm this payment before it can go through.");
                });
            });
        } else {
            doc.otherwise(|doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead(if failed {
                        "Update your payment details to keep backing up."
                    } else {
                        "Update your payment details to resume."
                    });
                });
            });
        }
        doc.space();
        let label = if confirm_url.is_some() { "Confirm payment" } else { "Update payment details" };
        doc.button(primary_url, button::DANGER, label);
        doc.next();
        match invoice_url {
            Some(invoice_url) => doc.branch(0, |doc| {
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Or ");
                    doc.text_link(invoice_url, "pay this invoice with another card");
                    doc.text(".");
                });
            }),
            None => doc.otherwise(|_| {}),
        }
        doc.space();
        doc.button_fallback(primary_url);
        doc.last();
    })
}

fn payment_details(doc: &mut Document, payment: &BillingPaymentDetails) {
    doc.section(section::CARD, |doc| {
        doc.labelled("Amount due:", &payment.amount_due);
        doc.next();
        optional_detail(doc, "Card:", payment.card.as_ref());
        doc.space();
        optional_detail(doc, "Reason:", payment.reason.as_ref());
    });
}

fn optional_detail(doc: &mut Document, label: &str, value: Option<&String>) {
    match truthy(value) {
        Some(value) => doc.branch(0, |doc| doc.labelled(label, value)),
        None => doc.otherwise(|_| {}),
    }
}

pub fn render_billing_cancelled_email(props: &BillingCancelledEmailProps) -> RenderedEmail {
    let BillingCancelledEmailProps { ends_at, stopped, backups, billable_data, billing_url, .. } = props;
    let scheduled = props.stage == BillingCancellationStage::Scheduled;
    let (subject, headline) = if scheduled {
        ("You cancelled your FUTO Backups subscription", "You cancelled your subscription")
    } else {
        ("Your FUTO Backups subscription has ended", "Your subscription has ended")
    };
    let date = keep_together(ends_at);
    render(subject, headline, |doc| {
        if scheduled {
            doc.branch(0, |doc| {
                doc.title(title::PLAIN, |doc| doc.lead(headline));
                doc.next();
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Your FUTO Backups subscription ends on ");
                    doc.text(&date);
                    doc.text(" (UTC).");
                });
                doc.last();
            });
        } else {
            doc.otherwise(|doc| {
                doc.title(title::PLAIN, |doc| doc.lead(headline));
                doc.next();
                doc.paragraph(paragraph::BODY, |doc| {
                    doc.lead("Your FUTO Backups subscription ended on ");
                    doc.text(&date);
                    doc.text(" (UTC)");
                    doc.text(if *stopped { ", so backups and restores have stopped" } else { "" });
                    doc.text(".");
                });
                doc.last();
            });
        }
        doc.space();
        doc.section(section::CARD, |doc| {
            doc.paragraph(paragraph::COMPACT, |doc| {
                doc.lead(&format!("You have {} with ", count_backups(*backups)));
                doc.strong(billable_data);
                doc.text(" of billable data.");
            });
        });
        doc.next();
        cancellation_outcome(doc, props, &date);
        doc.space();
        doc.button(billing_url, button::PRIMARY, if scheduled { "Keep my subscription" } else { "Subscribe again" });
        doc.next();
        doc.button_fallback(billing_url);
        doc.last();
    })
}

fn cancellation_outcome(doc: &mut Document, props: &BillingCancelledEmailProps, date: &str) {
    let access_ends_at = props.access_ends_at.as_deref();
    let until_billing_starts = !props.stopped && access_ends_at.is_some_and(|access| access != props.ends_at);
    let access_date = access_ends_at.filter(|access| !access.is_empty());
    match &props.retention {
        Some(retention) if props.stopped => doc.branch(0, |doc| {
            doc.paragraph(paragraph::BODY, |doc| doc.lead(&retention_sentence(retention)));
            doc.next();
            doc.paragraph(paragraph::BODY, |doc| {
                doc.lead("To get it back, subscribe again: backups and restores resume straight away.");
            });
            doc.last();
        }),
        Some(retention) if until_billing_starts => doc.branch(1, |doc| {
            doc.paragraph(paragraph::BODY, |doc| {
                doc.lead("Billing hasn't started yet, so backups and restores keep working until it starts on ");
                doc.text(&keep_together(access_ends_at.unwrap_or_default()));
                doc.text(" (UTC). After that,\n      they stop unless you subscribe.");
            });
            doc.next();
            doc.paragraph(paragraph::BODY, |doc| doc.lead(&retention_sentence(retention)));
            doc.last();
        }),
        Some(retention) if access_date.is_some() => doc.branch(2, |doc| {
            doc.paragraph(paragraph::BODY, |doc| {
                doc.lead("Backups and restores keep working until then. Usage up to ");
                doc.text(date);
                doc.text(" is billed on your final invoice.");
            });
            doc.next();
            doc.paragraph(paragraph::BODY, |doc| {
                doc.lead("After ");
                doc.text(date);
                doc.text(", backups and restores stop. ");
                doc.text(&retention_sentence(retention));
            });
            doc.last();
        }),
        _ => doc.otherwise(|doc| {
            doc.paragraph(paragraph::BODY, |doc| {
                doc.lead("Billing hasn't started yet, so backups and restores keep working.");
            });
        }),
    }
}
