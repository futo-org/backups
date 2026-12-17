package headers

import "net/http"

type transport struct {
	base    http.RoundTripper
	headers map[string]string
}

func Wrap(base http.RoundTripper, headers map[string]string) http.RoundTripper {
	if len(headers) == 0 {
		return base
	}

	return transport{base: base, headers: headers}
}

func (t transport) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	for name, value := range t.headers {
		request.Header.Set(name, value)
	}

	return t.base.RoundTrip(request)
}
