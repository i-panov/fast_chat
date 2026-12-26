package service

import (
	"context"

	"fast_chat/federation"
	"fast_chat/model"
)

func (s *Service) SendBotFile(ctx context.Context, botID, chatID, fileID, caption string) (*model.Message, error) {
	return s.sendBotMessage(ctx, botID, chatID, caption, nil, false, "", []string{fileID}, nil, "")
}

func (s *Service) SendBotLocation(ctx context.Context, botID, chatID string, lat, lng float64) (*model.Message, error) {
	if !ValidCoords(lat, lng) {
		return nil, ErrInvalidCoordinates
	}
	return s.sendBotMessage(ctx, botID, chatID, "", nil, false, "", nil, &model.Location{Lat: lat, Lng: lng}, "")
}

// FetchFederatedFile returns the bytes of a remote file placeholder through
// the signed federation client.
func (s *Service) FetchFederatedFile(ctx context.Context, fileID string) ([]byte, *model.File, error) {
	file, err := s.repos.Files.GetFile(ctx, fileID)
	if err != nil {
		return nil, nil, err
	}
	if file.RemoteServer == "" {
		return nil, file, nil
	}
	if s.fed == nil {
		return nil, nil, ErrFileNotFound
	}
	body, err := s.fed.Request(ctx, "GET", s.fed.URL(file.RemoteServer, federation.Path("files", fileID)), nil)
	if err != nil {
		return nil, nil, err
	}
	return body, file, nil
}
