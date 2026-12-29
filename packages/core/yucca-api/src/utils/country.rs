use std::sync::LazyLock;

use component::{Result, js_function};
use js_compat::countries::{locale_region, region_name};
use js_compat::utf16;

use crate::constants::REGION_GROUPINGS;
use crate::utils::js::from_js_error;

pub static CHECKOUT_COUNTRIES: LazyLock<Vec<String>> = LazyLock::new(|| {
    let codes = ('A'..='Z').flat_map(|first| ('A'..='Z').map(move |second| String::from_iter([first, second])));
    codes.filter(|code| is_current(code) && is_checkout_country(code).unwrap_or(false)).collect()
});

fn is_current(code: &str) -> bool {
    current_region_code(code).is_ok_and(|current| current == code)
}

#[js_function]
pub fn current_region_code(code: &str) -> Result<String> {
    let region = locale_region(code).map_err(from_js_error)?;
    Ok(region.map_or_else(|| utf16::to_upper_case(code), |region| region.into_owned()))
}

#[js_function]
pub fn is_checkout_country(code: &str) -> Result<bool> {
    Ok(!REGION_GROUPINGS.contains(&code) && region_name(code).map_err(from_js_error)?.is_some())
}

#[js_function]
pub fn country_name(code: &str) -> Result<String> {
    Ok(region_name(code).map_err(from_js_error)?.unwrap_or(code).to_owned())
}
