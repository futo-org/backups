package config

import "testing"

func TestBuildPostgresURL(t *testing.T) {
	got, err := buildPostgresURL("db.local", 5432, "yucca", "p@ss:word/", "yucca", "")
	if err != nil {
		t.Fatal(err)
	}
	want := "postgres://yucca:p%40ss%3Aword%2F@db.local:5432/yucca?sslmode=disable"
	if got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}

func TestBuildPostgresURLSSLModes(t *testing.T) {
	cases := map[string]string{"true": "require", "false": "disable", "verify-full": "verify-full"}
	for ssl, mode := range cases {
		got, err := buildPostgresURL("h", 1, "u", "p", "d", ssl)
		if err != nil {
			t.Fatalf("%q: %v", ssl, err)
		}
		if want := "postgres://u:p@h:1/d?sslmode=" + mode; got != want {
			t.Errorf("%q: got %s, want %s", ssl, got, want)
		}
	}
}

func TestBuildPostgresURLRejectsUnknownSSL(t *testing.T) {
	if _, err := buildPostgresURL("h", 1, "u", "p", "d", "sometimes"); err == nil {
		t.Error("an unknown POSTGRES_SSL value was accepted")
	}
}
