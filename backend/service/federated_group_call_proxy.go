package service

import (
	"context"
	"net/http"
)

// doSignedGroupCall performs one signed request to a peer and returns the raw body.
// Callers map StatusError via mapFederatedGroupCallError and handle caching themselves:
// flows differ too much to share more without lying.
// The status is always http.StatusOK on success: the real peer status lives
// inside StatusError and is translated by the mapper, so callers ignore it.
//
//nolint:unparam // status is reserved by the mapper contract above; every caller ignores it today.
func (s *Service) doSignedGroupCall(ctx context.Context, domain, method, path string, body any) ([]byte, int, error) {
	if s.fed == nil {
		return nil, 0, ErrGroupCallNotFederated
	}

	data, err := s.fed.Request(ctx, method, s.fed.URL(domain, path), body)
	if err != nil {
		return nil, 0, err
	}

	return data, http.StatusOK, nil
}
