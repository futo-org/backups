package speedtest

import (
	"bytes"
	"errors"
	"testing"

	"restic-proxy/internal/meta"
)

func TestSession_SaysItStartedBeforeLookingForTheApi(t *testing.T) {
	var output bytes.Buffer
	outputWhenLooking := ""

	session := Start(t.Context(), &output, func() {})
	err := session.Run(Options{SessionToken: "token", FindApi: func() (meta.Api, error) {
		outputWhenLooking = output.String()
		return meta.Api{}, errors.New("not found")
	}})

	if err == nil {
		t.Error("expected the test to fail without an API")
	}
	if outputWhenLooking != `{"type":"started","version":1}`+"\n" {
		t.Errorf("expected only the started event before the search, got %q", outputWhenLooking)
	}
}
