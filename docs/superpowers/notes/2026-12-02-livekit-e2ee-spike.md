# LiveKit E2EE rotation spike (2026-12-02)

Status: passed on Chromium, WebKit/Safari not verified in this environment.

## Result

- Live key rotation works with a custom versioned `BaseKeyProvider` and
  `onSetEncryptionKey(material, undefined, keyIndex)`; the previous keys stay in
  the provider ring, so in-flight frames remain decryptable.
- `ExternalE2EEKeyProvider.setKey` also works, but replacing slot 0 produces
  more decrypt errors for in-flight frames.
- `room.connect()` must be followed by `await room.setE2EEEnabled(true)` before
  publishing tracks. `localParticipant.isE2EEEnabled` is a getter.
- The connection stays up during rotation (`connectionBreaks=0`); media resumes
  after about 2–3.7 seconds, bounded by the next video keyframe.
- Chromium: both simple and versioned rotation passed.
- WebKit: the Linux WPE build shipped with Playwright exposes neither
  `RTCRtpScriptTransform` nor `createEncodedStreams`; LiveKit refuses to set up
  E2EE. Real macOS Safari 15.4+ and iOS remain a manual test gate.

## Commands

```bash
export DOCKER_HOST=unix:///run/user/1000/podman/podman.sock
cd deploy/livekit && LIVEKIT_VERSION=v1.13.11 docker compose -f docker-compose.dev.yml up -d
cd frontend && npm install --save livekit-client@^2.26.2
npx playwright test --config=playwright.spike.config.ts --project=chromium
```

The spike harness is opt-in: `frontend/e2e/livekit-e2ee-spike.spike.ts`,
`frontend/e2e/spike/`, `frontend/playwright.spike.config.ts`,
`frontend/vite.spike.config.ts`. The normal `make frontend:e2e` does not collect
it.

## Follow-up

- Manual real-device Safari/iOS test before calling browser support complete.
- Forcing a keyframe after rekey is an optional UX optimisation; v1 accepts the
  short freeze.
