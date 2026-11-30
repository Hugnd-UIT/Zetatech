package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/arn"
	"github.com/aws/aws-sdk-go-v2/aws/retry"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// Config holds S3-compatible archive storage settings.
type Config struct {
	Endpoint, Region, Bucket, Prefix, AccessKey, SecretKey string
	PathStyle                                              bool
	SessionToken, SSE, KMSKeyID                            string
}

// Store manages verified, server-side-encrypted archive objects in S3.
type Store struct {
	client         *s3.Client
	bucket, prefix string
	encryption     types.ServerSideEncryption
	kmsKeyID       string
}

// FromEnv builds a Store from ZETATECH_ARCHIVE_* env vars, or returns nil for local storage.
func FromEnv() (*Store, error) {
	switch os.Getenv("ZETATECH_ARCHIVE_STORAGE") {
	case "", "local":
		return nil, nil
	case "s3":
		return New(Config{
			Endpoint: os.Getenv("ZETATECH_ARCHIVE_S3_ENDPOINT"), Region: os.Getenv("ZETATECH_ARCHIVE_S3_REGION"),
			Bucket: os.Getenv("ZETATECH_ARCHIVE_S3_BUCKET"), Prefix: os.Getenv("ZETATECH_ARCHIVE_S3_PREFIX"),
			AccessKey: os.Getenv("ZETATECH_ARCHIVE_S3_ACCESS_KEY_ID"), SecretKey: os.Getenv("ZETATECH_ARCHIVE_S3_SECRET_ACCESS_KEY"),
			PathStyle:    os.Getenv("ZETATECH_ARCHIVE_S3_PATH_STYLE") == "true",
			SessionToken: os.Getenv("ZETATECH_ARCHIVE_S3_SESSION_TOKEN"),
			SSE:          os.Getenv("ZETATECH_ARCHIVE_S3_SSE"), KMSKeyID: os.Getenv("ZETATECH_ARCHIVE_S3_KMS_KEY_ID"),
		})
	default:
		return nil, errors.New("ZETATECH_ARCHIVE_STORAGE must be local or s3")
	}
}

// New validates S3 storage configuration and returns a Store.
func New(c Config) (*Store, error) {
	u, err := url.Parse(c.Endpoint)
	loopback := false
	if err == nil {
		loopback = u.Hostname() == "localhost"
		if ip := net.ParseIP(u.Hostname()); ip != nil {
			loopback = ip.IsLoopback()
		}
	}
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") ||
		(u.Scheme != "https" && !(u.Scheme == "http" && loopback)) {
		return nil, errors.New("archive S3 endpoint must be an HTTPS origin (HTTP allowed only on loopback)")
	}

	c.Prefix = strings.Trim(c.Prefix, "/")
	if c.Prefix == "" {
		c.Prefix = "zetatech/tasks"
	}
	if path.Clean(c.Prefix) != c.Prefix || strings.Contains(c.Prefix, "..") || strings.ContainsAny(c.Prefix, "\\?#") {
		return nil, errors.New("invalid archive S3 prefix")
	}
	if c.Bucket == "" || strings.ContainsAny(c.Bucket, "/\\:@?# ") {
		return nil, errors.New("a valid archive S3 bucket is required")
	}

	explicit := c.AccessKey != "" || c.SecretKey != "" || c.SessionToken != ""
	if explicit && (c.AccessKey == "" || c.SecretKey == "") {
		return nil, errors.New("archive S3 access key and secret key must both be set when overriding AWS credentials")
	}
	if c.SSE == "" {
		c.SSE = "AES256"
	}
	if c.SSE != "AES256" && c.SSE != "aws:kms" {
		return nil, errors.New("archive S3 SSE must be AES256 or aws:kms; encryption cannot be disabled")
	}
	if c.KMSKeyID != "" && c.SSE != "aws:kms" {
		return nil, errors.New("archive S3 KMS key requires SSE=aws:kms")
	}
	if c.KMSKeyID != "" {
		key, err := arn.Parse(c.KMSKeyID)
		if err != nil || key.Service != "kms" || key.Region == "" || key.AccountID == "" ||
			!strings.HasPrefix(key.Resource, "key/") || len(key.Resource) <= len("key/") {
			return nil, errors.New("archive S3 KMS key must be a full key ARN, not an alias or bare key ID")
		}
	}
	if c.Region == "" {
		c.Region = "us-east-1"
	}

	hc := awshttp.NewBuildableClient().WithTransportOptions(func(t *http.Transport) {
		t.ResponseHeaderTimeout = 60 * time.Second
	})
	opts := []func(*config.LoadOptions) error{
		config.WithRegion(c.Region), config.WithHTTPClient(hc),
	}
	if explicit {
		opts = append(opts, config.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider(c.AccessKey, c.SecretKey, c.SessionToken)))
	}
	cfg, err := config.LoadDefaultConfig(context.Background(), opts...)
	if err != nil {
		return nil, fmt.Errorf("load archive S3 AWS configuration: %w", err)
	}

	// Refuse redirects so signed requests never leave the configured origin.
	baseClient := cfg.HTTPClient.(*awshttp.BuildableClient)
	cfg.HTTPClient = &http.Client{
		Transport: baseClient.GetTransport(), Timeout: baseClient.GetTimeout(),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(c.Endpoint)
		o.UsePathStyle = c.PathStyle
		o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
		o.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	})
	return &Store{
		client:     client,
		bucket:     c.Bucket,
		prefix:     c.Prefix + "/",
		encryption: types.ServerSideEncryption(c.SSE),
		kmsKeyID:   c.KMSKeyID,
	}, nil
}

// URI returns the canonical s3:// object URI for an archive.
func (s *Store) URI(taskID, archiveID int64, checksum string) string {
	return "s3://" + s.bucket + "/" + s.prefix + fmt.Sprintf("task-%d-%d-%s.tar.zst", taskID, archiveID, checksum)
}

func (s *Store) key(uri string) (string, error) {
	if s == nil {
		return "", errors.New("S3 archive storage is not configured")
	}
	u, err := url.Parse(uri)
	if err != nil || u.Scheme != "s3" || u.Host != s.bucket || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("archive object is outside the configured bucket")
	}
	key := strings.TrimPrefix(u.Path, "/")
	if !strings.HasPrefix(key, s.prefix) || len(key) <= len(s.prefix) || path.Clean(key) != key || strings.Contains(key, "\\") {
		return "", errors.New("archive object is outside the configured prefix")
	}
	return key, nil
}

// Validate checks that uri points inside the configured bucket and prefix.
func (s *Store) Validate(uri string) error { _, err := s.key(uri); return err }

// Upload sends filename to uri and verifies encryption, size, and SHA-256 before returning.
func (s *Store) Upload(ctx context.Context, uri, filename, checksum string) error {
	key, err := s.key(uri)
	if err != nil {
		return err
	}
	if decoded, err := hex.DecodeString(checksum); err != nil || len(decoded) != sha256.Size {
		return errors.New("invalid archive SHA-256")
	}
	f, err := os.Open(filename)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}

	uploader := manager.NewUploader(s.client, func(u *manager.Uploader) {
		u.PartSize = 8 << 20
		u.Concurrency = 2
		u.LeavePartsOnError = true
		u.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
	})
	input := &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), Body: f,
		ContentType: aws.String("application/zstd"), Metadata: map[string]string{"sha256": checksum},
		ServerSideEncryption: s.encryption,
	}
	if s.kmsKeyID != "" {
		input.SSEKMSKeyId = aws.String(s.kmsKeyID)
	}

	result, err := uploader.Upload(ctx, input)
	if err != nil {
		upErr := fmt.Errorf("upload archive: %w", err)
		var multipart manager.MultiUploadFailure
		if errors.As(err, &multipart) {
			cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
			defer cancel()
			_, cleanErr := s.client.AbortMultipartUpload(cleanCtx, &s3.AbortMultipartUploadInput{
				Bucket: aws.String(s.bucket), Key: aws.String(key), UploadId: aws.String(multipart.UploadID()),
			})
			if cleanErr != nil {
				return errors.Join(upErr, fmt.Errorf("abort archive multipart upload: %w", cleanErr))
			}
		}
		return upErr
	}

	if err := s.readVerified(ctx, key, io.Discard, checksum, info.Size(), true); err != nil {
		cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		// Delete the specific uploaded version on versioned buckets.
		_, cleanErr := s.client.DeleteObject(cleanCtx, &s3.DeleteObjectInput{
			Bucket: aws.String(s.bucket), Key: aws.String(key), VersionId: result.VersionID,
		})
		if cleanErr != nil {
			return errors.Join(err, fmt.Errorf("delete unverified archive: %w", cleanErr))
		}
		return err
	}
	return nil
}

func (s *Store) readVerified(ctx context.Context, key string, out io.Writer, checksum string, size int64, encrypted bool) error {
	if decoded, err := hex.DecodeString(checksum); err != nil || len(decoded) != sha256.Size {
		return errors.New("invalid archive SHA-256")
	}
	if size < 0 {
		return errors.New("invalid archive size")
	}
	obj, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	if err != nil {
		return fmt.Errorf("inspect archive: %w", err)
	}
	if encrypted && (obj.ServerSideEncryption != s.encryption ||
		(s.encryption == types.ServerSideEncryptionAwsKms && (aws.ToString(obj.SSEKMSKeyId) == "" ||
			(s.kmsKeyID != "" && aws.ToString(obj.SSEKMSKeyId) != s.kmsKeyID)))) {
		return errors.New("remote archive did not confirm the requested server-side encryption; source data retained")
	}
	if obj.ContentLength == nil || *obj.ContentLength != size || aws.ToString(obj.ETag) == "" {
		return errors.New("remote archive size mismatch or missing ETag; source data retained")
	}

	h := sha256.New()
	for offset := int64(0); offset < size; {
		end := offset + min(chunkSize, size-offset) - 1
		data, err := s.readChunk(ctx, key, aws.ToString(obj.ETag), offset, end, size)
		if err != nil {
			return err
		}
		n, err := out.Write(data)
		if err != nil {
			return err
		}
		if n != len(data) {
			return io.ErrShortWrite
		}
		_, _ = h.Write(data)
		offset += int64(len(data))
	}
	if !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), checksum) {
		return errors.New("remote archive size or SHA-256 mismatch; source data retained")
	}
	return nil
}

const (
	chunkSize    = int64(8 << 20)
	readAttempts = 5
)

func (s *Store) readChunk(ctx context.Context, key, etag string, start, end, total int64) ([]byte, error) {
	var last error
	for attempt := 0; attempt < readAttempts; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if attempt > 0 {
			timer := time.NewTimer((250 * time.Millisecond) << (attempt - 1))
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
		data, retryable, err := s.readOnce(ctx, key, etag, start, end, total)
		if err == nil {
			return data, nil
		}
		if !retryable {
			return nil, err
		}
		last = err
	}
	return nil, fmt.Errorf("read archive bytes %d-%d after %d attempts: %w", start, end, readAttempts, last)
}

func (s *Store) readOnce(ctx context.Context, key, etag string, start, end, total int64) ([]byte, bool, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	obj, err := s.client.GetObject(reqCtx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), IfMatch: aws.String(etag),
		Range: aws.String(fmt.Sprintf("bytes=%d-%d", start, end)),
	}, func(o *s3.Options) {
		o.RetryMaxAttempts = 1
	})
	if err != nil {
		var netErr net.Error
		var respErr *awshttp.ResponseError
		throttled := errors.As(err, &respErr) && respErr.HTTPStatusCode() == http.StatusTooManyRequests
		retryable := throttled || retry.NewStandard().IsErrorRetryable(err) || errors.As(err, &netErr) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, context.DeadlineExceeded)
		return nil, retryable, fmt.Errorf("read archive range: %w", err)
	}
	defer obj.Body.Close()

	want := end - start + 1
	if aws.ToString(obj.ETag) != etag || aws.ToString(obj.ContentRange) != fmt.Sprintf("bytes %d-%d/%d", start, end, total) || obj.ContentLength == nil || *obj.ContentLength != want {
		return nil, false, errors.New("remote archive changed or returned an invalid byte range; source data retained")
	}
	data, err := io.ReadAll(io.LimitReader(obj.Body, want+1))
	if err != nil {
		return nil, true, err
	}
	if int64(len(data)) < want {
		return nil, true, io.ErrUnexpectedEOF
	}
	if int64(len(data)) != want {
		return nil, false, errors.New("remote archive range exceeds its declared size")
	}
	return data, false, nil
}

// Download fetches uri into filename and verifies size and SHA-256.
func (s *Store) Download(ctx context.Context, uri, filename, checksum string, size int64) (err error) {
	key, err := s.key(uri)
	if err != nil {
		return err
	}
	if size <= 0 {
		return errors.New("invalid archive size")
	}
	f, err := os.OpenFile(filename, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		err = errors.Join(err, f.Close())
		if err != nil {
			_ = os.Remove(filename)
		}
	}()
	if err = s.readVerified(ctx, key, f, checksum, size, false); err != nil {
		return err
	}
	return f.Sync()
}

// Delete removes the archive object at uri.
func (s *Store) Delete(ctx context.Context, uri string) error {
	key, err := s.key(uri)
	if err != nil {
		return err
	}
	_, err = s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	return err
}
