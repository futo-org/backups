use std::collections::HashSet;

use async_trait::async_trait;
use component::{Error, FromJs, Model, Result, js_function};
use http_server::schema::{Refinement, Schema, array, object, string};
use indexmap::IndexSet;
use js_compat::JsValue;

use crate::utils::js::{from_zod_error, text_at};

#[derive(Clone, Debug, Model, PartialEq, Eq)]
pub struct SubMapping {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct SubRemapPlan {
    pub updates: Vec<SubMapping>,
    pub already_remapped: f64,
    pub unused: f64,
    pub unmapped: Vec<String>,
    pub conflicts: Vec<SubMapping>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub struct SubRemapOptions {
    pub apply: bool,
    pub allow_unmapped: bool,
}

#[async_trait]
pub trait SubStore: Send + Sync {
    async fn get_all_subs(&self) -> Result<Vec<String>>;
    async fn update_sub(&self, from: &str, to: &str) -> Result<()>;
}

fn refuse_duplicates(mappings: &JsValue, context: &mut Refinement) {
    let mut seen = HashSet::new();
    let mut duplicates = IndexSet::new();
    for mapping in mappings.as_array().unwrap_or_default() {
        for sub in ["from", "to"].into_iter().filter_map(|side| text_at(mapping, &[side])) {
            if !seen.insert(sub) {
                duplicates.insert(sub);
            }
        }
    }
    if !duplicates.is_empty() {
        let duplicates: Vec<&str> = duplicates.into_iter().collect();
        context.add_issue(&format!("subs appear more than once: {}", duplicates.join(", ")), []);
    }
}

fn sub_mappings_schema() -> Schema {
    array(object([("from", string().min(1)), ("to", string().min(1))])).super_refine(refuse_duplicates)
}

#[js_function]
pub fn parse_sub_mappings(input: JsValue) -> Result<Vec<SubMapping>> {
    Vec::from_js(sub_mappings_schema().parse(input).map_err(|error| from_zod_error(&error))?)
}

#[js_function]
pub fn reverse_sub_mappings(mappings: Vec<SubMapping>) -> Vec<SubMapping> {
    mappings.into_iter().map(|SubMapping { from, to }| SubMapping { from: to, to: from }).collect()
}

#[js_function]
pub fn plan_sub_remap(mappings: &[SubMapping], existing_subs: Vec<String>) -> SubRemapPlan {
    let existing: HashSet<&str> = existing_subs.iter().map(String::as_str).collect();
    let mapped: HashSet<&str> = mappings.iter().flat_map(|mapping| [&*mapping.from, &*mapping.to]).collect();
    let mut plan = SubRemapPlan::default();
    for mapping in mappings {
        match (existing.contains(&*mapping.from), existing.contains(&*mapping.to)) {
            (true, true) => plan.conflicts.push(mapping.clone()),
            (true, false) => plan.updates.push(mapping.clone()),
            (false, true) => plan.already_remapped += 1.0,
            (false, false) => plan.unused += 1.0,
        }
    }
    plan.unmapped = existing_subs.iter().filter(|sub| !mapped.contains(sub.as_str())).cloned().collect();
    plan
}

fn assert_applicable(plan: &SubRemapPlan, allow_unmapped: bool) -> Result<()> {
    if !plan.conflicts.is_empty() {
        return Err(Error::plain(format!("{} users exist under both subs of a mapping", plan.conflicts.len())));
    }
    if !plan.unmapped.is_empty() && !allow_unmapped {
        return Err(Error::plain(format!(
            "{} users have no mapping; pass --allow-unmapped to proceed anyway",
            plan.unmapped.len()
        )));
    }
    Ok(())
}

pub async fn remap_subs(
    store: &impl SubStore,
    mappings: &[SubMapping],
    options: SubRemapOptions,
) -> Result<SubRemapPlan> {
    let plan = plan_sub_remap(mappings, store.get_all_subs().await?);
    if options.apply {
        assert_applicable(&plan, options.allow_unmapped)?;
        for SubMapping { from, to } in &plan.updates {
            store.update_sub(from, to).await?;
        }
    }
    Ok(plan)
}
