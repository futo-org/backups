use component::{Ctx, MetricKind, Model, component};
use js_compat::JsObject;

#[derive(Clone, Debug, Default, PartialEq, Model)]
pub struct MetricOptions {
    #[model(optional)]
    pub description: Option<String>,
}

#[component]
pub struct MetricService {
    ctx: Ctx,
}

#[component]
impl MetricService {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    pub fn get_counter(&self, name: &str, #[js(optional)] options: Option<MetricOptions>) -> Counter {
        Counter::new(self.ctx.clone(), name.to_owned(), options.unwrap_or_default())
    }

    pub fn get_gauge(&self, name: &str, #[js(optional)] options: Option<MetricOptions>) -> Gauge {
        Gauge::new(self.ctx.clone(), name.to_owned(), options.unwrap_or_default())
    }
}

macro_rules! instrument {
    ($name:ident, $kind:expr, $record:ident) => {
        #[component]
        pub struct $name {
            ctx: Ctx,
            name: String,
            options: MetricOptions,
        }

        #[component]
        impl $name {
            pub fn new(ctx: Ctx, name: String, options: MetricOptions) -> Self {
                Self { ctx, name, options }
            }

            pub fn $record(&self, value: f64, #[js(optional)] attributes: Option<JsObject>) {
                let description = self.options.description.as_deref();
                self.ctx.metrics.record($kind, &self.name, description, value, attributes.unwrap_or_default());
            }
        }
    };
}

instrument!(Counter, MetricKind::Counter, add);
instrument!(Gauge, MetricKind::Gauge, record);
