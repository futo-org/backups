use backups_shared::connections_math as shared;
use component::{Result, js_function};

#[js_function]
pub fn evaluate_connections_math(expression: &str, cores: f64) -> Result<f64> {
    shared::evaluate_connections_math(expression, cores)
}

#[js_function]
pub fn is_valid_connections_math(expression: &str) -> bool {
    shared::is_valid_connections_math(expression)
}
