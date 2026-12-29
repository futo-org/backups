use component::Model;

#[derive(Clone, Debug, Default, Model)]
pub struct IncomingHeaders {
    #[model(optional)]
    pub authorization: Option<String>,
    #[model(optional)]
    pub cookie: Option<String>,
    #[model(optional, rename = "user-agent")]
    pub user_agent: Option<String>,
}

#[derive(Clone, Debug, Model)]
pub struct CallbackRequest {
    pub original_url: String,
    pub headers: IncomingHeaders,
}
