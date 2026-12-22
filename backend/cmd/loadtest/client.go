// Command loadtest prepares a local Fast Chat instance and generates synthetic
// load for performance measurements. It is a developer tool and is not
// imported by the production server.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	headerForwardedFor = "X-Forwarded-For"
	headerUserAgent    = "fastchat-loadtest/1.0"
	loadtestJSONType   = "application/json"
	loadtestBinaryType = "application/octet-stream"
)

var (
	errMissingField     = errors.New("response is missing a required field")
	errDebugCodeMissing = errors.New("debug verification code missing: email.debug_mode must be true")
)

type httpStatusError struct {
	StatusCode int
	Body       string
}

func (e *httpStatusError) Error() string {
	body := strings.TrimSpace(e.Body)
	if len(body) > 200 {
		body = body[:200]
	}
	return fmt.Sprintf("HTTP %d: %s", e.StatusCode, body)
}

type apiClient struct {
	baseURL string
	http    *http.Client
}

type apiResponse struct {
	Status int
	Body   []byte
	Header http.Header
}

func newAPIClient(baseURL string, timeout time.Duration) *apiClient {
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          512,
		MaxIdleConnsPerHost:   256,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 0,
		DisableCompression:    true,
	}
	return &apiClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		http:    &http.Client{Timeout: timeout, Transport: transport},
	}
}

func closeBody(body io.Closer) {
	//nolint:errcheck,gosec // G104: best-effort cleanup of an HTTP response body.
	body.Close()
}

func (c *apiClient) buildRequest(
	ctx context.Context,
	method, path, token, clientIP string,
	body io.Reader,
	contentType string,
) (*http.Request, error) {

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("Accept", loadtestJSONType)
	req.Header.Set("User-Agent", headerUserAgent)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if clientIP != "" {
		req.Header.Set(headerForwardedFor, clientIP)
	}
	return req, nil
}

func (c *apiClient) send(req *http.Request) (*apiResponse, error) {
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("http request: %w", err)
	}
	defer closeBody(resp.Body)
	data, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		return nil, fmt.Errorf("read response: %w", readErr)
	}
	return &apiResponse{Status: resp.StatusCode, Body: data, Header: resp.Header}, nil
}

func (c *apiClient) requestJSON(
	ctx context.Context,
	method, path, token, clientIP string,
	payload any,
) (*apiResponse, error) {

	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, fmt.Errorf("marshal request: %w", err)
		}
		body = bytes.NewReader(data)
	}
	req, err := c.buildRequest(ctx, method, path, token, clientIP, body, loadtestJSONType)
	if err != nil {
		return nil, err
	}
	return c.send(req)
}

func expectStatus(resp *apiResponse, expected ...int) error {
	if slices.Contains(expected, resp.Status) {
		return nil
	}
	return &httpStatusError{StatusCode: resp.Status, Body: string(resp.Body)}
}

func decodeResponse(resp *apiResponse, out any) error {
	if err := json.Unmarshal(resp.Body, out); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

type sendCodeRequest struct {
	Email string `json:"email"`
}

type sendCodeResponse struct {
	DebugCode string `json:"debugCode"`
}

type verifyCodeRequest struct {
	Email      string `json:"email"`
	Code       string `json:"code"`
	DeviceID   string `json:"deviceId"`
	DeviceName string `json:"deviceName"`
}

type verifyCodeResponse struct {
	IsNew      bool   `json:"isNew"`
	SetupToken string `json:"setupToken"`
	Token      string `json:"token"`
	User       *struct {
		ID       string `json:"id"`
		Username string `json:"username"`
	} `json:"user"`
}

type registrationRequest struct {
	SetupToken  string `json:"setupToken"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	DeviceID    string `json:"deviceId"`
	DeviceName  string `json:"deviceName"`
}

type registrationResponse struct {
	Token string `json:"token"`
	User  struct {
		ID string `json:"id"`
	} `json:"user"`
}

func (c *apiClient) login(
	ctx context.Context,
	email, username, displayName, deviceID, clientIP string,
) (string, string, error) {

	codeResp, err := c.requestJSON(ctx, http.MethodPost, "/api/auth/send-code", "", clientIP, sendCodeRequest{Email: email})
	if err != nil {
		return "", "", err
	}
	if err := expectStatus(codeResp, http.StatusOK); err != nil {
		return "", "", err
	}
	var code sendCodeResponse
	if err := decodeResponse(codeResp, &code); err != nil {
		return "", "", err
	}
	if code.DebugCode == "" {
		return "", "", errDebugCodeMissing
	}
	verifyResp, err := c.requestJSON(ctx, http.MethodPost, "/api/auth/verify-code", "", clientIP, verifyCodeRequest{
		Email:      email,
		Code:       code.DebugCode,
		DeviceID:   deviceID,
		DeviceName: "loadtest",
	})
	if err != nil {
		return "", "", err
	}
	if err := expectStatus(verifyResp, http.StatusOK); err != nil {
		return "", "", err
	}
	var verified verifyCodeResponse
	if err := decodeResponse(verifyResp, &verified); err != nil {
		return "", "", err
	}
	if !verified.IsNew {
		if verified.Token == "" || verified.User == nil {
			return "", "", errMissingField
		}
		return verified.Token, verified.User.ID, nil
	}
	if verified.SetupToken == "" {
		return "", "", errMissingField
	}
	regResp, err := c.requestJSON(ctx, http.MethodPost, "/api/auth/complete-registration", "", clientIP, registrationRequest{
		SetupToken:  verified.SetupToken,
		Username:    username,
		DisplayName: displayName,
		DeviceID:    deviceID,
		DeviceName:  "loadtest",
	})
	if err != nil {
		return "", "", err
	}
	if err := expectStatus(regResp, http.StatusOK); err != nil {
		return "", "", err
	}
	var registered registrationResponse
	if err := decodeResponse(regResp, &registered); err != nil {
		return "", "", err
	}
	if registered.Token == "" || registered.User.ID == "" {
		return "", "", errMissingField
	}
	return registered.Token, registered.User.ID, nil
}

type createChatRequest struct {
	Type       string   `json:"type"`
	WithUserID string   `json:"withUserId,omitempty"`
	Name       string   `json:"name,omitempty"`
	MemberIDs  []string `json:"memberIDs,omitempty"`
}

type chatIDResponse struct {
	Chat struct {
		ID string `json:"id"`
	} `json:"chat"`
}

func (c *apiClient) createChat(
	ctx context.Context,
	token, clientIP string,
	request createChatRequest,
) (string, error) {

	resp, err := c.requestJSON(ctx, http.MethodPost, "/api/chats", token, clientIP, request)
	if err != nil {
		return "", err
	}
	if err := expectStatus(resp, http.StatusCreated); err != nil {
		return "", err
	}
	var decoded chatIDResponse
	if err := decodeResponse(resp, &decoded); err != nil {
		return "", err
	}
	if decoded.Chat.ID == "" {
		return "", errMissingField
	}
	return decoded.Chat.ID, nil
}

func (c *apiClient) listChats(ctx context.Context, token, clientIP string) (*apiResponse, error) {
	resp, err := c.requestJSON(ctx, http.MethodGet, "/api/chats", token, clientIP, nil)
	if err != nil {
		return nil, err
	}
	if err := expectStatus(resp, http.StatusOK); err != nil {
		return resp, err
	}
	return resp, nil
}

type messageRequest struct {
	ID               string `json:"id,omitempty"`
	Text             string `json:"text"`
	Encrypted        bool   `json:"encrypted,omitempty"`
	EncryptedPayload string `json:"encryptedPayload,omitempty"`
}

type messageResponse struct {
	Message struct {
		ID string `json:"id"`
	} `json:"message"`
}

func messagePath(chatID string) string {
	return "/api/chats/" + url.PathEscape(chatID) + "/messages"
}

func (c *apiClient) sendMessage(
	ctx context.Context,
	token, clientIP, chatID, messageID, text string,
) (string, *apiResponse, error) {

	resp, err := c.requestJSON(ctx, http.MethodPost, messagePath(chatID), token, clientIP, messageRequest{
		ID:   messageID,
		Text: text,
	})
	if err != nil {
		return "", nil, err
	}
	if err := expectStatus(resp, http.StatusCreated, http.StatusOK); err != nil {
		return "", resp, err
	}
	var decoded messageResponse
	if err := decodeResponse(resp, &decoded); err != nil {
		return "", resp, err
	}
	if decoded.Message.ID == "" {
		return "", resp, errMissingField
	}
	return decoded.Message.ID, resp, nil
}

type editMessageRequest struct {
	Text      string `json:"text"`
	Encrypted bool   `json:"encrypted"`
}

func (c *apiClient) editMessage(
	ctx context.Context,
	token, clientIP, chatID, messageID, text string,
) (*apiResponse, error) {

	path := messagePath(chatID) + "/" + url.PathEscape(messageID)
	resp, err := c.requestJSON(ctx, http.MethodPatch, path, token, clientIP, editMessageRequest{Text: text})
	if err != nil {
		return nil, err
	}
	if err := expectStatus(resp, http.StatusOK); err != nil {
		return resp, err
	}
	return resp, nil
}

type reactionRequest struct {
	Emoji string `json:"emoji"`
}

func (c *apiClient) addReaction(
	ctx context.Context,
	token, clientIP, chatID, messageID, emoji string,
) (*apiResponse, error) {

	path := messagePath(chatID) + "/" + url.PathEscape(messageID) + "/reactions"
	resp, err := c.requestJSON(ctx, http.MethodPost, path, token, clientIP, reactionRequest{Emoji: emoji})
	if err != nil {
		return nil, err
	}
	if err := expectStatus(resp, http.StatusOK); err != nil {
		return resp, err
	}
	return resp, nil
}

type markReadRequest struct {
	ChatID     string   `json:"chatId"`
	MessageIDs []string `json:"messageIDs"`
}

func (c *apiClient) markRead(
	ctx context.Context,
	token, clientIP, chatID, messageID string,
) (*apiResponse, error) {

	resp, err := c.requestJSON(ctx, http.MethodPost, "/api/messages/read", token, clientIP, markReadRequest{
		ChatID:     chatID,
		MessageIDs: []string{messageID},
	})
	if err != nil {
		return nil, err
	}
	if err := expectStatus(resp, http.StatusOK); err != nil {
		return resp, err
	}
	return resp, nil
}

type typingRequest struct {
	Active bool `json:"active"`
}

func (c *apiClient) sendTyping(ctx context.Context, token, clientIP, chatID string) (*apiResponse, error) {
	path := "/api/chats/" + url.PathEscape(chatID) + "/typing"
	resp, err := c.requestJSON(ctx, http.MethodPost, path, token, clientIP, typingRequest{Active: true})
	if err != nil {
		return nil, err
	}
	if err := expectStatus(resp, http.StatusOK); err != nil {
		return resp, err
	}
	return resp, nil
}

func (c *apiClient) getConfig(ctx context.Context, token, clientIP string) (*apiResponse, error) {
	return c.requestJSON(ctx, http.MethodGet, "/api/config", token, clientIP, nil)
}

func (c *apiClient) getMe(ctx context.Context, token, clientIP string) (*apiResponse, error) {
	return c.requestJSON(ctx, http.MethodGet, "/api/users/me", token, clientIP, nil)
}

func (c *apiClient) sync(ctx context.Context, token, clientIP string) (*apiResponse, error) {
	return c.requestJSON(ctx, http.MethodGet, "/api/sync?limit=500", token, clientIP, nil)
}

type messagesPageResponse struct {
	NextCursor string `json:"nextCursor"`
}

func (c *apiClient) listMessages(
	ctx context.Context,
	token, clientIP, chatID, before string,
	limit int,
) (string, *apiResponse, error) {

	query := url.Values{}
	query.Set("limit", strconv.Itoa(limit))
	if before != "" {
		query.Set("before", before)
	}
	path := messagePath(chatID) + "?" + query.Encode()
	resp, err := c.requestJSON(ctx, http.MethodGet, path, token, clientIP, nil)
	if err != nil {
		return "", nil, err
	}
	if err := expectStatus(resp, http.StatusOK); err != nil {
		return "", resp, err
	}
	var decoded messagesPageResponse
	if err := decodeResponse(resp, &decoded); err != nil {
		return "", resp, err
	}
	return decoded.NextCursor, resp, nil
}

type uploadResponse struct {
	File struct {
		ID string `json:"id"`
	} `json:"file"`
}

func (c *apiClient) uploadFile(
	ctx context.Context,
	token, clientIP, filename string,
	data []byte,
) (string, *apiResponse, error) {

	var buffer bytes.Buffer
	writer := multipart.NewWriter(&buffer)
	part, err := writer.CreateFormFile("file", filename)
	if err != nil {
		return "", nil, fmt.Errorf("create multipart file: %w", err)
	}
	if _, err = part.Write(data); err != nil {
		return "", nil, fmt.Errorf("write multipart file: %w", err)
	}
	closeErr := writer.Close()
	if closeErr != nil {
		return "", nil, fmt.Errorf("close multipart writer: %w", closeErr)
	}
	req, err := c.buildRequest(
		ctx, http.MethodPost, "/api/files/upload", token, clientIP,
		&buffer, writer.FormDataContentType(),
	)
	if err != nil {
		return "", nil, err
	}
	resp, err := c.send(req)
	if err != nil {
		return "", nil, err
	}
	if err := expectStatus(resp, http.StatusCreated, http.StatusOK); err != nil {
		return "", resp, err
	}
	var decoded uploadResponse
	if err := decodeResponse(resp, &decoded); err != nil {
		return "", resp, err
	}
	if decoded.File.ID == "" {
		return "", resp, errMissingField
	}
	return decoded.File.ID, resp, nil
}

type downloadResult struct {
	Status int
	Bytes  int64
}

func (c *apiClient) downloadFile(ctx context.Context, token, clientIP, fileID string) (downloadResult, error) {
	req, err := c.buildRequest(
		ctx, http.MethodGet, "/api/files/"+url.PathEscape(fileID), token, clientIP, nil, "",
	)
	if err != nil {
		return downloadResult{}, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return downloadResult{}, fmt.Errorf("http request: %w", err)
	}
	defer closeBody(resp.Body)
	written, copyErr := io.Copy(io.Discard, resp.Body)
	if copyErr != nil {
		return downloadResult{}, fmt.Errorf("read download: %w", copyErr)
	}
	return downloadResult{Status: resp.StatusCode, Bytes: written}, nil
}
