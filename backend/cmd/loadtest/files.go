package main

import (
	"context"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"
)

const (
	defaultFileSize     = 1 << 20
	maxLoadtestFileSize = 64 << 20
	maxTrackedFiles     = 32
)

func runFilesScenario(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
) error {

	var uploadSequence atomic.Uint64
	return runTimed(ctx, opts, func(requestCtx, stopCtx context.Context, worker int) {
		runFilesWorker(requestCtx, stopCtx, opts, fixtures, client, stats, worker, &uploadSequence)
	})
}

func runFilesWorker(
	requestCtx, stopCtx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
	worker int,
	uploadSequence *atomic.Uint64,
) {

	user := &fixtures.Users[worker%len(fixtures.Users)]
	clientIP := ""
	if opts.SpoofIP {
		clientIP = syntheticIP(worker)
	}
	rng := newFastRand(seedFromInt(worker + 1))
	files := make([]string, 0, maxTrackedFiles)
	for {
		if stopCtx.Err() != nil {
			return
		}
		sequence := uploadSequence.Add(1)
		if len(files) == 0 || rng.intn(100) < 60 {
			//nolint:gosec // sequence is bounded by scenario runtime.
			uploadedID := uploadOneFile(requestCtx, opts, client, stats, user.Token, clientIP, worker, int(sequence))
			if uploadedID != "" {
				files = append(files, uploadedID)
				if len(files) > maxTrackedFiles {
					files = files[len(files)-maxTrackedFiles:]
				}
			}
		} else {
			fileID := files[rng.intn(len(files))]
			downloadOneFile(requestCtx, client, stats, user.Token, clientIP, fileID)
		}
		if !sleepContext(stopCtx, opts.Think) {
			return
		}
	}
}

func uploadOneFile(
	ctx context.Context,
	opts *runOptions,
	client *apiClient,
	stats *statsCollector,
	token, clientIP string,
	worker, sequence int,
) string {

	data := buildFileContent(opts.FileSize, worker, sequence)
	filename := fmt.Sprintf("loadtest-%d-%d.bin", worker, sequence)
	started := time.Now()
	fileID, resp, err := client.uploadFile(ctx, token, clientIP, filename, data)
	recordResponse(stats, "upload_file", started, resp, err)
	if err != nil {
		return ""
	}
	return fileID
}

func downloadOneFile(
	ctx context.Context,
	client *apiClient,
	stats *statsCollector,
	token, clientIP, fileID string,
) {

	started := time.Now()
	result, err := client.downloadFile(ctx, token, clientIP, fileID)
	status := result.Status
	bytesRead := result.Bytes
	if err != nil {
		status = statusFromError(err)
		bytesRead = 0
	}
	if status == 0 && err == nil {
		status = http.StatusOK
	}
	stats.record("download_file", status, time.Since(started), bytesRead)
}

func buildFileContent(size, worker, sequence int) []byte {
	data := make([]byte, size)
	for idx := range data {
		//nolint:gosec // the modulo result fits into a byte.
		data[idx] = byte((idx + worker*31 + sequence*17) % 251)
	}
	header := fmt.Sprintf("lt-%d-%d-", worker, sequence)
	copy(data, header)
	return data
}
