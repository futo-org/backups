package importer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

const (
	MaxObject     = 256 << 20
	manifestChunk = 128
	maxMetadata   = 1 << 20
)

var (
	errInvalid   = errors.New("invalid")
	errLimited   = errors.New("limit")
	errChanged   = errors.New("changed")
	errDenied    = errors.New("access")
	errTransient = errors.New("unavailable")
	bucketName   = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	awsRegion    = regexp.MustCompile(`^(af|ap|ca|eu|il|me|mx|sa|us)-(north|south|east|west|central|northeast|southeast|southwest|northwest)-[1-9]$`)
	b2Region     = regexp.MustCompile(`^(us-west|us-east|eu-central|ca-east)-[0-9]{3}$`)
	idPattern    = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type Source struct {
	Provider string `json:"provider"`
	Region   string `json:"region"`
	Bucket   string `json:"bucket"`
	Prefix   string `json:"prefix"`
	Access   string `json:"access"`
	Secret   string `json:"secret"`
	Token    string `json:"token"`
}
type Object struct {
	Key  string `json:"key"`
	Size int64  `json:"size"`
	ETag string `json:"etag"`
}
type Candidate struct {
	Prefix    string `json:"prefix"`
	Bytes     int64  `json:"bytes"`
	Snapshots int    `json:"snapshots"`
	Count     int    `json:"count"`
	Layout    string `json:"-"`
	Config    string `json:"config"`
	Digest    string `json:"digest"`
	Reason    string `json:"reason"`
}
type Scan struct {
	Candidates []Candidate `json:"candidates"`
	Partial    bool        `json:"partial"`
}

func digest(data []byte) string { s := sha256.Sum256(data); return hex.EncodeToString(s[:]) }
func sourceHost(provider, region string) string {
	switch {
	case provider == "aws" && awsRegion.MatchString(region):
		return "s3." + region + ".amazonaws.com"
	case provider == "b2" && b2Region.MatchString(region):
		return "s3." + region + ".backblazeb2.com"
	}
	return ""
}
func safePrefix(s string) bool {
	if s == "" {
		return true
	}
	if !strings.HasSuffix(s, "/") || len(s) > 1024 || strings.ContainsAny(s, "\\\x00\r\n") {
		return false
	}
	for _, part := range strings.Split(strings.TrimSuffix(s, "/"), "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return true
}
func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() && !netip.MustParsePrefix("100.64.0.0/10").Contains(ip) && !netip.MustParsePrefix("64:ff9b::/96").Contains(ip)
}
func externalClient(host string) *http.Client {
	t := &http.Transport{DisableCompression: true, TLSHandshakeTimeout: 10 * time.Second, IdleConnTimeout: 15 * time.Second, ResponseHeaderTimeout: 30 * time.Second}
	t.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		if address != host+":443" {
			return nil, errDenied
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return nil, errTransient
		}
		for _, ip := range ips {
			if !publicIP(ip) {
				return nil, errDenied
			}
		}
		d := net.Dialer{Timeout: 8 * time.Second}
		for _, ip := range ips {
			c, e := d.DialContext(ctx, network, net.JoinHostPort(ip.String(), "443"))
			if e == nil {
				return c, nil
			}
		}
		return nil, errTransient
	}
	return &http.Client{Transport: t, Timeout: 2 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return errDenied }}
}

type sourceClient struct {
	*s3.Client
	src      Source
	budget   int
	progress func() error
}

func openSource(src Source) (*sourceClient, error) {
	host := sourceHost(src.Provider, src.Region)
	if host == "" || !bucketName.MatchString(src.Bucket) || !safePrefix(src.Prefix) || src.Access == "" || src.Secret == "" {
		return nil, errInvalid
	}
	client := s3.New(s3.Options{BaseEndpoint: aws.String("https://" + host), Region: src.Region, UsePathStyle: true, Credentials: credentials.NewStaticCredentialsProvider(src.Access, src.Secret, src.Token), HTTPClient: externalClient(host), RetryMaxAttempts: 2})
	return &sourceClient{Client: client, src: src, budget: 2048}, nil
}
func classify(err error) error {
	var api smithy.APIError
	if errors.As(err, &api) {
		switch api.ErrorCode() {
		case "AccessDenied", "InvalidAccessKeyId", "ExpiredToken", "SignatureDoesNotMatch", "NoSuchBucket", "AuthorizationHeaderMalformed":
			return errDenied
		case "NoSuchKey", "PreconditionFailed":
			return errChanged
		}
	}
	return errTransient
}
func (c *sourceClient) list(ctx context.Context, prefix, delimiter string, fn func(types.Object) error, folder func(string)) error {
	p := s3.NewListObjectsV2Paginator(c.Client, &s3.ListObjectsV2Input{Bucket: &c.src.Bucket, Prefix: &prefix, Delimiter: &delimiter})
	for p.HasMorePages() {
		if folder != nil {
			c.budget--
			if c.budget < 0 {
				return errLimited
			}
		}
		if c.progress != nil {
			if err := c.progress(); err != nil {
				return err
			}
		}
		page, err := p.NextPage(ctx)
		if err != nil {
			return classify(err)
		}
		for _, item := range page.Contents {
			if !strings.HasPrefix(aws.ToString(item.Key), prefix) {
				return errInvalid
			}
			if e := fn(item); e != nil {
				return e
			}
		}
		for _, dir := range page.CommonPrefixes {
			if folder != nil {
				folder(aws.ToString(dir.Prefix))
			}
		}
	}
	return nil
}
func (c *sourceClient) read(ctx context.Context, key string) ([]byte, error) {
	res, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: &c.src.Bucket, Key: &key})
	if err != nil {
		return nil, classify(err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, maxMetadata+1))
	if err != nil {
		return nil, errTransient
	}
	if len(b) > maxMetadata {
		return nil, errInvalid
	}
	return b, nil
}
func validKey(b []byte) bool {
	var k struct {
		KDF        string
		N, R, P    int
		Salt, Data []byte
	}
	return json.Unmarshal(b, &k) == nil && k.KDF == "scrypt" && k.N > 1 && k.N&(k.N-1) == 0 && k.R > 0 && k.P > 0 && len(k.Salt) == 64 && len(k.Data) > 32
}

var categories = []string{"data", "index", "keys", "snapshots", "locks"}

func (obj Object) SourceKey(prefix string) string {
	kind, id, _ := strings.Cut(obj.Key, "/")
	if kind == "data" && len(id) >= 2 {
		return prefix + "data/" + id[:2] + "/" + id
	}
	return prefix + obj.Key
}
func (obj Object) Valid() bool {
	kind, id, ok := strings.Cut(obj.Key, "/")
	return ok && slices.Contains(categories[:4], kind) && idPattern.MatchString(id) && obj.Size > 32 && obj.Size <= MaxObject
}

type layoutEntry struct {
	Key  string
	Size int64
}
type manifestSink func([]Object) error

func (c *sourceClient) inventory(ctx context.Context, prefix string, sink manifestSink) (Candidate, []byte, error) {
	result := Candidate{Prefix: prefix}
	if !safePrefix(prefix) || !strings.HasPrefix(prefix, c.src.Prefix) {
		return result, nil, errInvalid
	}
	config, err := c.read(ctx, prefix+"config")
	if err != nil {
		return result, nil, err
	}
	if len(config) < 64 || len(config) > 65536 {
		return result, nil, errInvalid
	}
	result.Bytes = int64(len(config))
	result.Config = digest(config)
	result.Count = 1
	sourceHash, layoutHash := sha256.New(), sha256.New()
	entries, layout := json.NewEncoder(sourceHash), json.NewEncoder(layoutHash)
	if err = entries.Encode(result.Config); err != nil {
		return result, nil, err
	}
	previous := ""
	batch := make([]Object, 0, manifestChunk)
	for _, kind := range categories {
		count := 0
		err = c.list(ctx, prefix+kind+"/", "", func(v types.Object) error {
			key := aws.ToString(v.Key)
			if strings.HasSuffix(key, "/") && aws.ToInt64(v.Size) == 0 {
				return nil
			}
			if kind == "locks" {
				return errors.New("locked")
			}
			id := key[strings.LastIndexByte(key, '/')+1:]
			obj := Object{kind + "/" + id, aws.ToInt64(v.Size), aws.ToString(v.ETag)}
			if !obj.Valid() || obj.SourceKey(prefix) != key || obj.Key <= previous || obj.ETag == "" {
				return errInvalid
			}
			if v.StorageClass == types.ObjectStorageClassGlacier || v.StorageClass == types.ObjectStorageClassDeepArchive {
				return errors.New("archive")
			}
			previous = obj.Key
			result.Bytes += obj.Size
			if result.Bytes > (1<<53)-1 {
				return errLimited
			}
			if kind == "keys" || ((kind == "index" || kind == "snapshots") && count == 0 && obj.Size <= maxMetadata) {
				if kind == "keys" && (count >= 128 || obj.Size > 65536) {
					return errLimited
				}
				b, e := c.read(ctx, key)
				if e != nil {
					return e
				}
				if digest(b) != id || int64(len(b)) != obj.Size || kind == "keys" && !validKey(b) {
					return errInvalid
				}
			}
			if err := entries.Encode(obj); err != nil {
				return err
			}
			if err := layout.Encode(layoutEntry{obj.Key, obj.Size}); err != nil {
				return err
			}
			result.Count++
			if sink != nil {
				batch = append(batch, obj)
				if len(batch) == manifestChunk {
					if err := sink(batch); err != nil {
						return err
					}
					batch = batch[:0]
				}
			}
			count++
			return nil
		}, nil)
		if err != nil {
			return result, nil, err
		}
		if kind != "locks" && count == 0 {
			return result, nil, errInvalid
		}
		if kind == "snapshots" {
			result.Snapshots = count
		}
	}
	if len(batch) > 0 {
		if err := sink(batch); err != nil {
			return result, nil, err
		}
	}
	result.Digest = hex.EncodeToString(sourceHash.Sum(nil))
	result.Layout = hex.EncodeToString(layoutHash.Sum(nil))
	return result, config, nil
}
func (c *sourceClient) discover(ctx context.Context) (Scan, error) {
	scan := Scan{Candidates: []Candidate{}}
	queue := []string{c.src.Prefix}

	for len(queue) > 0 {
		prefix := queue[0]
		queue = queue[1:]
		found := false
		children := []string{}
		err := c.list(ctx, prefix, "/", func(o types.Object) error {
			if aws.ToString(o.Key) == prefix+"config" {
				found = true
			}
			return nil
		}, func(dir string) {
			if len(children)+len(queue) >= 1024 || strings.Count(dir, "/") > strings.Count(c.src.Prefix, "/")+10 {
				scan.Partial = true
				return
			}
			if strings.HasPrefix(dir, prefix) && len(dir) > len(prefix) && safePrefix(dir) {
				children = append(children, dir)
			}
		})
		if err == errLimited {
			scan.Partial = true
			break
		}
		if err != nil {
			return scan, err
		}
		if found {
			cand, _, e := c.inventory(ctx, prefix, nil)
			if e == errTransient || e == errDenied {
				return scan, e
			}
			if e != nil {
				cand = Candidate{Prefix: prefix, Reason: e.Error()}
			}
			if len(scan.Candidates) >= 24 {
				scan.Partial = true
				break
			}
			scan.Candidates = append(scan.Candidates, cand)
		}
		for _, dir := range children {
			if found && slices.Contains(categories, strings.TrimSuffix(strings.TrimPrefix(dir, prefix), "/")) {
				continue
			}
			queue = append(queue, dir)
		}
	}
	return scan, nil
}
func (c *sourceClient) sign(ctx context.Context, o Object) (string, error) {
	if !o.Valid() {
		return "", errInvalid
	}
	req, err := s3.NewPresignClient(c.Client).PresignGetObject(ctx, &s3.GetObjectInput{Bucket: &c.src.Bucket, Key: aws.String(o.SourceKey(c.src.Prefix))}, s3.WithPresignExpires(2*time.Minute))
	if err != nil {
		return "", errTransient
	}
	u, err := url.Parse(req.URL)
	if err != nil || u.Host != sourceHost(c.src.Provider, c.src.Region) {
		return "", errInvalid
	}
	return req.URL, nil
}
