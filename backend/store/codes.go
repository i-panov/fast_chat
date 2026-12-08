package store

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"log/slog"
	"sync"
	"time"
)

// maxCodeAttempts bounds guessing of the six-digit code. Without it the
// per-IP rate limit is the only barrier and a distributed attacker gets the
// full 10-minute window.
const maxCodeAttempts = 5

type VerificationCode struct {
	Email     string
	Code      string
	ExpiresAt time.Time
	Attempts  int
}

type SetupToken struct {
	Email     string
	Token     string
	ExpiresAt time.Time
}

// CodeStore is intentionally in-memory: verification codes and setup tokens
// are short-lived, and resending a code is the supported recovery path.
// A restart invalidates pending codes by design; persist them only if a
// second instance behind a load balancer ever appears.
type CodeStore struct {
	mu          sync.RWMutex
	codes       map[string]*VerificationCode // email -> code
	setupTokens map[string]*SetupToken       // token -> SetupToken
}

func NewCodeStore() *CodeStore {
	return &CodeStore{
		codes:       make(map[string]*VerificationCode),
		setupTokens: make(map[string]*SetupToken),
	}
}

// Code verification lives behind Store so callers do not hold the in-memory
// map directly. The CodeStore stays an implementation detail of the store.

func (s *Store) StoreCode(email, code string, ttl time.Duration) {
	s.codes.StoreCode(email, code, ttl)
}

func (s *Store) VerifyCode(email, code string) bool {
	return s.codes.VerifyCode(email, code)
}

func (s *Store) CreateSetupToken(email string, ttl time.Duration) string {
	return s.codes.CreateSetupToken(email, ttl)
}

func (s *Store) CreateSetupTokenE(email string, ttl time.Duration) (string, error) {
	return s.codes.CreateSetupTokenE(email, ttl)
}

func (s *Store) PeekSetupToken(token string) (string, bool) {
	return s.codes.PeekSetupToken(token)
}

func (s *Store) VerifySetupToken(token string) (string, bool) {
	return s.codes.VerifySetupToken(token)
}

func (s *Store) StartCodeCleanup(ctx context.Context, interval time.Duration) {
	s.codes.StartCleanup(ctx, interval)
}

func (s *CodeStore) StoreCode(email, code string, ttl time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.codes[email] = &VerificationCode{
		Email:     email,
		Code:      code,
		ExpiresAt: time.Now().Add(ttl),
	}
}

func (s *CodeStore) VerifyCode(email, code string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	vc, ok := s.codes[email]
	if !ok {
		return false
	}

	if time.Now().After(vc.ExpiresAt) {
		delete(s.codes, email)
		return false
	}

	if len(vc.Code) != len(code) || subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
		vc.Attempts++
		if vc.Attempts >= maxCodeAttempts {
			delete(s.codes, email)
		}
		return false
	}

	delete(s.codes, email)

	return true
}

func (s *CodeStore) CreateSetupToken(email string, ttl time.Duration) string {
	token, err := s.CreateSetupTokenE(email, ttl)
	if err != nil {
		slog.Error("failed to generate setup token", "err", err)
		return ""
	}

	return token
}

// CreateSetupTokenE is the error-returning core of CreateSetupToken. The
// string-only wrapper stays for the existing service callers; new code
// should use this variant so a CSPRNG failure is distinguishable from an
// empty token.
func (s *CodeStore) CreateSetupTokenE(email string, ttl time.Duration) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	token, err := generateSetupToken()
	if err != nil {
		return "", err
	}

	s.setupTokens[token] = &SetupToken{
		Email:     email,
		Token:     token,
		ExpiresAt: time.Now().Add(ttl),
	}

	return token, nil
}

// PeekSetupToken validates a setup token without consuming it. Registration
// must be able to retry a rejected nickname without asking for a new e-mail
// code; the token is consumed only after the account is created.
func (s *CodeStore) PeekSetupToken(token string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	st, ok := s.setupTokens[token]
	if !ok {
		return "", false
	}

	if time.Now().After(st.ExpiresAt) {
		delete(s.setupTokens, token)
		return "", false
	}

	return st.Email, true
}

func (s *CodeStore) VerifySetupToken(token string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	st, ok := s.setupTokens[token]
	if !ok {
		return "", false
	}

	if time.Now().After(st.ExpiresAt) {
		delete(s.setupTokens, token)
		return "", false
	}

	email := st.Email

	delete(s.setupTokens, token)

	return email, true
}

func (s *CodeStore) Cleanup() {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()

	for email, vc := range s.codes {
		if now.After(vc.ExpiresAt) {
			delete(s.codes, email)
		}
	}

	for token, st := range s.setupTokens {
		if now.After(st.ExpiresAt) {
			delete(s.setupTokens, token)
		}
	}
}

// StartCleanup is an explicit background-loop entrypoint by design.
// nosemgrep: hidden-goroutine
func (s *CodeStore) StartCleanup(ctx context.Context, interval time.Duration) {
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-ticker.C:
				s.Cleanup()
			case <-ctx.Done():
				return
			}
		}
	}()
}

func generateSetupToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate setup token: %w", err)
	}

	return hex.EncodeToString(buf), nil
}
