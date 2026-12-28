use http_server::server::Request;

pub fn request_ip(request: &Request) -> String {
    request.client_ip()
}
