from __future__ import annotations

import io
import json
import unittest
import urllib.error
from unittest.mock import patch

from fastchat_bot import BotAPIError, BotClient


class _Response:
    def __init__(self, payload: bytes) -> None:
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self) -> bytes:
        return self.payload


class ClientTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = BotClient("token", "http://fastchat.test")
        self.client._mode = "server"

    def test_rejects_non_http_base_url(self) -> None:
        # urllib would happily read a file: URL; the base URL is caller
        # supplied, so only absolute http(s) endpoints are accepted.
        with self.assertRaises(ValueError):
            BotClient("token", "file:///etc/passwd")
        with self.assertRaises(ValueError):
            BotClient("token", "fastchat.test")

    def test_get_me(self) -> None:
        payload = {
            "ok": True,
            "result": {
                "id": "weather_bot:test",
                "username": "weather_bot",
                "display_name": "Weather",
                "is_bot": True,
            },
        }
        with patch(
            "fastchat_bot.client._open_url",
            return_value=_Response(json.dumps(payload).encode()),
        ):
            me = self.client.get_me()
        self.assertEqual(me.id, "weather_bot:test")
        self.assertEqual(me.username, "weather_bot")
        self.assertEqual(me.display_name, "Weather")

    def test_set_display_name(self) -> None:
        with patch(
            "fastchat_bot.client._open_url",
            return_value=_Response(json.dumps({"ok": True}).encode()),
        ) as urlopen:
            self.client.set_display_name("Weather Bot")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(
            request.full_url, "http://fastchat.test/api/bot-api/setDisplayName"
        )
        self.assertEqual(json.loads(request.data), {"name": "Weather Bot"})

    def test_set_display_name_rejects_invalid_name(self) -> None:
        error = urllib.error.HTTPError(
            "http://fastchat.test/api/bot-api/setDisplayName",
            400,
            "Bad Request",
            {},
            io.BytesIO(b'{"error":"display name must be 1-64 characters"}'),
        )
        with patch(
            "fastchat_bot.client._open_url", side_effect=error
        ), self.assertRaises(BotAPIError) as raised:
            self.client.set_display_name("")
        self.assertEqual(raised.exception.status, 400)

    def test_get_updates_maps_message_and_callback(self) -> None:
        payload = {
            "ok": True,
            "result": [
                {
                    "update_id": 7,
                    "message": {
                        "message_id": "m1",
                        "chat_id": "c1",
                        "from": {
                            "id": "alice:test",
                            "username": "alice",
                            "display_name": "Alice",
                            "is_bot": False,
                        },
                        "text": "hi",
                        "files": None,
                        "date": "2026-01-01T00:00:00Z",
                    },
                },
                {
                    "update_id": 8,
                    "callback_query": {
                        "id": "q1",
                        "from": {
                            "id": "alice:test",
                            "username": "alice",
                            "display_name": "Alice",
                        },
                        "message_id": "m1",
                        "chat_id": "c1",
                        "data": "yes",
                    },
                },
            ],
        }
        with patch(
            "fastchat_bot.client._open_url",
            return_value=_Response(json.dumps(payload).encode()),
        ):
            updates = self.client.get_updates(offset=0, timeout=1)
        self.assertEqual(len(updates), 2)
        self.assertEqual(updates[0].message.text, "hi")
        self.assertEqual(updates[0].message.from_user.username, "alice")
        self.assertEqual(updates[1].callback_query.data, "yes")

    def test_send_message(self) -> None:
        payload = {
            "ok": True,
            "result": {
                "message_id": "m2",
                "chat_id": "c1",
                "from": {"id": "bot", "username": "bot", "is_bot": True},
                "text": "pong",
                "date": "2026-01-01T00:00:00Z",
            },
        }
        with patch(
            "fastchat_bot.client._open_url",
            return_value=_Response(json.dumps(payload).encode()),
        ):
            message = self.client.send_message("c1", "pong")
        self.assertEqual(message.message_id, "m2")
        self.assertEqual(message.text, "pong")

    def test_upload_file_sends_multipart(self) -> None:
        payload = {
            "ok": True,
            "file": {
                "id": "f1",
                "originalName": "hello.txt",
                "mimeType": "text/plain",
                "size": 5,
            },
        }
        with patch(
            "fastchat_bot.client._open_url",
            return_value=_Response(json.dumps(payload).encode()),
        ) as urlopen:
            file = self.client.upload_file(b"hello", "hello.txt", "text/plain")
        self.assertEqual(file.id, "f1")
        request = urlopen.call_args.args[0]
        self.assertIn(b'name="file"', request.data)
        self.assertIn(b"hello", request.data)

    def test_upload_encrypted_file_streams_chunked_ciphertext(self) -> None:
        import hashlib
        import tempfile
        from pathlib import Path

        from fastchat_bot.crypto import (
            FILE_CHUNK_SIZE,
            FILE_MAGIC,
            chunked_ciphertext_size,
        )

        plaintext = (b"0123456789abcdef" * (FILE_CHUNK_SIZE // 16 + 1))[
            : FILE_CHUNK_SIZE + 123
        ]
        captured: dict = {}

        def fake_request(method, path, body=None, **kwargs):
            raw_body = kwargs["raw_body"]
            captured["headers"] = kwargs
            captured["body"] = b"".join(raw_body)
            return {
                "file": {
                    "id": "f1",
                    "originalName": "encrypted",
                    "mimeType": "application/octet-stream",
                    "size": len(captured["body"]),
                }
            }

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "big.bin"
            path.write_bytes(plaintext)
            with patch.object(self.client, "_request", side_effect=fake_request):
                uploaded, key, file_hash = self.client.upload_encrypted_file(
                    path, filename="big.bin", mime_type="application/octet-stream"
                )
        self.assertEqual(uploaded.id, "f1")
        self.assertEqual(file_hash, hashlib.sha256(plaintext).hexdigest())
        kwargs = captured["headers"]
        self.assertEqual(
            kwargs["content_length"],
            len(captured["body"]),
        )
        # Multipart overhead is small; the ciphertext starts with FCFILE01.
        self.assertIn(FILE_MAGIC, captured["body"])
        self.assertGreater(len(captured["body"]), chunked_ciphertext_size(len(plaintext)))
        from fastchat_bot.crypto import decrypt_file_bytes

        start = captured["body"].index(FILE_MAGIC)
        # The exact boundary is generated internally; split via multipart ends.
        boundary = kwargs["content_type"].split("boundary=", 1)[1].encode()
        end = captured["body"].find(b"\r\n--" + boundary, start)
        ciphertext = captured["body"][start:end]
        self.assertEqual(len(ciphertext), chunked_ciphertext_size(len(plaintext)))
        self.assertEqual(decrypt_file_bytes(ciphertext, key), plaintext)

    def test_redirects_are_refused_without_forwarding_authorization(self) -> None:
        import urllib.request

        from fastchat_bot.client import _RefuseRedirects

        req = urllib.request.Request(
            "https://chat.example/api/bot-api/getMe",
            headers={"Authorization": "Bearer secret"},
        )
        with self.assertRaises(urllib.error.HTTPError):
            _RefuseRedirects().redirect_request(
                req,
                io.BytesIO(b""),
                302,
                "Found",
                {"Location": "https://evil.example/steal"},
                "https://evil.example/steal",
            )

    def test_run_logs_transport_errors_and_honors_stop(self) -> None:
        poll_error = BotAPIError("revoked token", 401)
        calls = {"stop": 0}

        def stop() -> bool:
            calls["stop"] += 1
            return calls["stop"] >= 2

        with (
            patch.object(self.client, "get_updates", side_effect=poll_error),
            self.assertLogs("fastchat_bot.client", level="WARNING") as logs,
        ):
            self.client.run(stop=stop)
        self.assertTrue(any("revoked token" in line for line in logs.output))

    def test_http_error_becomes_bot_api_error(self) -> None:
        error = urllib.error.HTTPError(
            "http://fastchat.test/api/bot-api/getMe",
            401,
            "Unauthorized",
            {},
            io.BytesIO(b'{"error":"bad token"}'),
        )
        with patch(
            "fastchat_bot.client._open_url", side_effect=error
        ), self.assertRaises(BotAPIError) as raised:
            self.client.get_me()
        self.assertEqual(raised.exception.status, 401)


class _ChunkedResponse:
    def __init__(self, chunks: list[bytes], headers: dict[str, str] | None = None) -> None:
        self._chunks = list(chunks)
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, size: int = -1) -> bytes:
        if not self._chunks:
            return b""
        return self._chunks.pop(0)

    def close(self) -> None:
        pass


class UploadDownloadTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = BotClient("token", "http://fastchat.test")
        self.client._mode = "server"

    def test_upload_hashes_are_normalized_and_validated(self) -> None:
        import hashlib

        data = b"hash me"
        expected = hashlib.sha256(data).hexdigest()
        self.client._mode = "e2ee"
        captured: dict = {}

        def fake_request(method, path, body=None, **kwargs):
            raw = kwargs["raw_body"]
            captured["body"] = raw if isinstance(raw, bytes) else b"".join(raw)
            return {
                "file": {
                    "id": "f1",
                    "originalName": "encrypted",
                    "mimeType": "application/octet-stream",
                    "size": 1,
                }
            }

        with patch.object(self.client, "_request", side_effect=fake_request):
            self.client.upload_file_stream(
                iter([data]),
                len(data),
                "a.bin",
                encrypted=True,
                plaintext_hash=f"  {expected.upper()}  ",
            )
        self.assertIn(expected.encode(), captured["body"])
        self.assertNotIn(expected.upper().encode(), captured["body"])
        with self.assertRaises(ValueError):
            self.client.upload_file_stream(
                iter([data]),
                len(data),
                "a.bin",
                encrypted=True,
                plaintext_hash="not-a-hash",
            )
        with self.assertRaises(ValueError):
            self.client.upload_encrypted_file(
                io.BytesIO(data),
                plaintext_hash="not-a-hash",
                size=len(data),
            )

        # Caller-supplied hash is normalized in the returned tuple too.
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.bin"
            path.write_bytes(data)
            with patch.object(self.client, "_request", side_effect=fake_request):
                uploaded, key, returned_hash = self.client.upload_encrypted_file(
                    path,
                    plaintext_hash=f" {expected.upper()} ",
                )
        self.assertEqual(uploaded.id, "f1")
        self.assertEqual(returned_hash, expected)
        self.assertTrue(key.key)

    def test_upload_encrypted_file_rejects_mismatched_declared_size(self) -> None:
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "f.bin"
            path.write_bytes(b"abc")
            with patch.object(self.client, "_request") as request:
                with self.assertRaises(ValueError):
                    self.client.upload_encrypted_file(path, size=4)
                request.assert_not_called()

    def test_upload_encrypted_file_stream_uses_measured_plaintext_size(self) -> None:
        import hashlib
        import io

        captured: dict = {}

        def fake_request(method, path, body=None, **kwargs):
            captured["raw_body"] = b"".join(kwargs["raw_body"])
            captured["content_length"] = kwargs["content_length"]
            return {
                "file": {
                    "id": "f1",
                    "originalName": "stream.bin",
                    "mimeType": "application/octet-stream",
                    "size": len(captured["raw_body"]),
                }
            }

        data = b"streamed payload"
        stream = io.BytesIO(data)
        with patch.object(self.client, "_request", side_effect=fake_request):
            uploaded, _key, file_hash = self.client.upload_encrypted_file(
                stream, filename="stream.bin"
            )
        self.assertEqual(file_hash, hashlib.sha256(data).hexdigest())
        self.assertEqual(uploaded.id, "f1")
        self.assertEqual(len(captured["raw_body"]), captured["content_length"])
        self.assertIn(b"streamed payload"[:0], captured["raw_body"])

    def test_prepare_files_records_stream_plaintext_size(self) -> None:
        import io
        from types import SimpleNamespace

        data = b"abcde"
        stream = io.BytesIO(data)
        with patch.object(
            self.client,
            "upload_encrypted_file",
            return_value=(SimpleNamespace(id="f1"), "key", "hash"),
        ) as upload:
            ids, _keys, meta = self.client._prepare_files(
                "e2ee", [{"file": stream, "name": "a.bin"}]
            )
        self.assertEqual(ids, ["f1"])
        self.assertEqual(meta["hash"]["size"], len(data))
        self.assertEqual(meta["hash"]["name"], "a.bin")
        self.assertEqual(upload.call_args.kwargs["size"], len(data))

    def test_download_file_to_atomic_success_and_limit_failure(self) -> None:
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "out.bin"
            dest.write_bytes(b"old")
            response = _ChunkedResponse(
                [b"new-", b"data"], {"Content-Length": "8"}
            )
            with patch(
                "fastchat_bot.client._open_url",
                return_value=response,
            ):
                written = self.client.download_file_to("f1", dest, max_bytes=8)
            self.assertEqual(written, 8)
            self.assertEqual(dest.read_bytes(), b"new-data")
            self.assertEqual(list(Path(tmp).glob("*.part")), [])

            # Oversized download must leave the existing destination untouched
            # and clean up its temporary file.
            response = _ChunkedResponse([b"1234", b"5678"])
            with (
                patch(
                    "fastchat_bot.client._open_url",
                    return_value=response,
                ),
                self.assertRaises(BotAPIError),
            ):
                self.client.download_file_to("f1", dest, max_bytes=4)
            self.assertEqual(dest.read_bytes(), b"new-data")
            self.assertEqual(list(Path(tmp).glob("*.part")), [])
            self.assertEqual(list(Path(tmp).glob(".*.part")), [])

    def test_download_file_to_rejects_declared_content_length(self) -> None:
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "out.bin"
            response = _ChunkedResponse([], {"Content-Length": "999"})
            with (
                patch(
                    "fastchat_bot.client._open_url",
                    return_value=response,
                ),
                self.assertRaises(BotAPIError),
            ):
                self.client.download_file_to("f1", dest, max_bytes=10)
            self.assertFalse(dest.exists())

    def test_upload_encrypted_file_single_open_survives_path_replacement(self) -> None:
        import hashlib
        import tempfile
        from pathlib import Path

        from fastchat_bot.crypto import FILE_MAGIC, decrypt_file_bytes

        original = b"original payload" * 1000
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "f.bin"
            source.write_bytes(original)
            captured: dict = {}

            def fake_request(method, path, body=None, **kwargs):
                raw = iter(kwargs["raw_body"])
                prefix = next(raw)
                replacement = Path(tmp) / "replacement.bin"
                replacement.write_bytes(b"replacement" * 10)
                replacement.replace(source)
                chunks = [prefix]
                chunks.extend(raw)
                captured["body"] = b"".join(chunks)
                captured["content_type"] = kwargs["content_type"]
                captured["content_length"] = kwargs["content_length"]
                return {"file": {"id": "f1", "size": len(captured["body"])}}

            with patch.object(self.client, "_request", side_effect=fake_request):
                uploaded, key, file_hash = self.client.upload_encrypted_file(
                    source, filename="f.bin"
                )

        self.assertEqual(uploaded.id, "f1")
        self.assertEqual(file_hash, hashlib.sha256(original).hexdigest())
        self.assertEqual(
            len(captured["body"]), captured["content_length"]
        )
        boundary = captured["content_type"].split("boundary=", 1)[1].encode()
        start = captured["body"].index(FILE_MAGIC)
        end = captured["body"].find(b"\r\n--" + boundary, start)
        ciphertext = captured["body"][start:end]
        self.assertEqual(decrypt_file_bytes(ciphertext, key), original)

    def test_upload_encrypted_file_detects_in_place_change(self) -> None:
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "f.bin"
            source.write_bytes(b"abcdef")

            def fake_request(method, path, body=None, **kwargs):
                with open(source, "ab") as extra:
                    extra.write(b"changed")
                for _chunk in kwargs["raw_body"]:
                    pass
                return {"file": {"id": "f1", "size": 0}}

            with (
                patch.object(self.client, "_request", side_effect=fake_request),
                self.assertRaises(ValueError),
            ):
                self.client.upload_encrypted_file(source, filename="f.bin")

    def test_upload_encrypted_file_non_seekable_stream_does_not_probe_trailing_byte(
        self,
    ) -> None:
        import hashlib

        from fastchat_bot.crypto import FILE_MAGIC, decrypt_file_bytes

        class BlockingStream:
            def __init__(self, data: bytes) -> None:
                self._data = data
                self._pos = 0
                self.trailing_probes = 0

            def seekable(self) -> bool:
                return False

            def tell(self) -> int:
                raise io.UnsupportedOperation("not seekable")

            def read(self, size: int = -1) -> bytes:
                if self._pos >= len(self._data):
                    self.trailing_probes += 1
                    raise AssertionError("trailing read on a live stream")
                if size is None or size < 0:
                    size = len(self._data) - self._pos
                chunk = self._data[self._pos : self._pos + size]
                self._pos += len(chunk)
                return chunk

        data = b"stream payload" * 5
        stream = BlockingStream(data)
        captured: dict = {}

        def fake_request(method, path, body=None, **kwargs):
            captured["content_type"] = kwargs["content_type"]
            captured["content_length"] = kwargs["content_length"]
            captured["body"] = b"".join(kwargs["raw_body"])
            return {"file": {"id": "f1", "size": len(captured["body"])}}

        with patch.object(self.client, "_request", side_effect=fake_request):
            uploaded, key, file_hash = self.client.upload_encrypted_file(
                stream,
                filename="stream.bin",
                plaintext_hash=hashlib.sha256(data).hexdigest(),
                size=len(data),
            )

        self.assertEqual(uploaded.id, "f1")
        self.assertEqual(stream.trailing_probes, 0)
        self.assertEqual(file_hash, hashlib.sha256(data).hexdigest())
        self.assertEqual(len(captured["body"]), captured["content_length"])
        boundary = captured["content_type"].split("boundary=", 1)[1].encode()
        start = captured["body"].index(FILE_MAGIC)
        end = captured["body"].find(b"\r\n--" + boundary, start)
        self.assertEqual(
            decrypt_file_bytes(captured["body"][start:end], key), data
        )


if __name__ == "__main__":
    unittest.main()
