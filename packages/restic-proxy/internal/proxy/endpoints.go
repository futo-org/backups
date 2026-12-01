package proxy

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"net/http"

	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
)

type Endpoint struct {
	Name         string
	SecretHash   string
	RepositoryId string
}

type endpoint struct {
	secretHash   [sha256.Size]byte
	repositoryId string
}

type endpointTable struct {
	sessionToken string
	byName       map[string]endpoint
}

func (handler *Handler) SetEndpoints(sessionToken string, endpoints []Endpoint) {
	table := &endpointTable{sessionToken: sessionToken, byName: make(map[string]endpoint, len(endpoints))}

	for _, configured := range endpoints {
		hash, err := hex.DecodeString(configured.SecretHash)
		if err != nil || len(hash) != sha256.Size || configured.Name == "" || configured.RepositoryId == "" {
			log.Warn().Str("endpoint", configured.Name).Msg("Ignored an unusable endpoint")
			continue
		}

		table.byName[configured.Name] = endpoint{secretHash: [sha256.Size]byte(hash), repositoryId: configured.RepositoryId}
	}

	handler.endpoints.Store(table)
}

func (table *endpointTable) authenticate(name string, secret string) (endpoint, bool) {
	if table == nil || table.sessionToken == "" {
		return endpoint{}, false
	}

	configured, ok := table.byName[name]
	hash := sha256.Sum256([]byte(secret))
	if subtle.ConstantTimeCompare(hash[:], configured.secretHash[:]) != 1 {
		return endpoint{}, false
	}

	return configured, ok
}

type endpointHandler struct {
	handler *Handler
}

// Endpoints serves restic clients that authenticate with an endpoint's own name and secret, never a session token.
func (handler *Handler) Endpoints() http.Handler {
	return endpointHandler{handler: handler}
}

func (endpoints endpointHandler) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	name, secret, _ := request.BasicAuth()
	table := endpoints.handler.endpoints.Load()

	configured, ok := table.authenticate(name, secret)
	if !ok {
		writer.Header().Set("WWW-Authenticate", `Basic realm="restic"`)
		http.Error(writer, "unknown endpoint or wrong secret", http.StatusUnauthorized)
		zerolog.Ctx(request.Context()).Warn().Str("endpoint", name).Msg("rejected endpoint credential")
		return
	}

	endpoints.handler.forward(writer, request, configured.repositoryId, table.sessionToken, configured.repositoryId)
}
