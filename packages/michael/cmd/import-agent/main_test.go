package main

import "testing"

func TestGatewayURL(t *testing.T) {
	const origin = "https://10.2.3.4:8443"
	if endpoint, ok := gatewayURL(origin); !ok || endpoint != origin {
		t.Fatal("expected a bare HTTPS origin")
	}
	for _, raw := range []string{"", "http://gateway", "https://user@gateway", "https://:8443", origin + "/", origin + "/claim", origin + "?", origin + "?x=1", origin + "#", origin + "#test"} {
		if _, ok := gatewayURL(raw); ok {
			t.Errorf("accepted %q", raw)
		}
	}
}
