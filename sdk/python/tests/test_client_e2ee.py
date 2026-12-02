from __future__ import annotations

import unittest
from unittest.mock import patch

from fastchat_bot import BotAPIError, BotClient, DeviceKey, generate_key_pair
from fastchat_bot.crypto import encrypt_content, generate_signing_key_pair


class EncryptedClientTests(unittest.TestCase):
    def test_incoming_update_is_decrypted_and_reply_is_encrypted(self) -> None:
        bot_key = generate_key_pair()
        user_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        client._chat_users["c1"] = "user:test"

        user_identity = generate_signing_key_pair()
        ciphertext, payload = encrypt_content(
            {"text": "secret"},
            [DeviceKey("bot:test", bot_key.public_key, 1)],
            sender_key=user_key,
            identity_key=user_identity,
            binding={"chatId": "c1", "messageId": "m1", "fromId": "user:test"},
        )
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [
                    {
                        "update_id": 1,
                        "message": {
                            "message_id": "m1",
                            "chat_id": "c1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "text": ciphertext,
                            "encrypted": True,
                            "encrypted_payload": payload,
                            "date": "2026-01-01T00:00:00Z",
                        },
                    }
                ]
            if path == "/api/bot-api/getUserDeviceKeys":
                return [{"id": "user:test", "publicKey": user_key.public_key, "keyVersion": 1}]
            if path == "/api/bot-api/sendMessage":
                sent.append(body or {})
                return {
                    "message_id": "m2",
                    "chat_id": "c1",
                    "from": {
                        "id": "bot:test",
                        "username": "bot",
                        "display_name": "Bot",
                        "is_bot": True,
                    },
                    "text": (body or {}).get("text", ""),
                    "date": "2026-01-01T00:00:00Z",
                }
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
            reply = client.send_message("c1", "pong")

        self.assertEqual(updates[0].message.text, "secret")
        self.assertEqual(reply.text, "pong")
        self.assertTrue(sent)
        self.assertTrue(sent[0]["encrypted"])
        self.assertNotEqual(sent[0]["text"], "pong")
        self.assertIn("encrypted_payload", sent[0])


    def test_enable_e2ee_accepts_pre_generated_keys(self) -> None:
        client = BotClient("token")
        encryption_key = generate_key_pair()
        identity_key = generate_signing_key_pair()

        with patch.object(client, "_request", return_value={}) as request:
            keys = client.enable_e2ee(
                encryption_key=encryption_key,
                identity_key=identity_key,
            )

        self.assertIs(keys.encryption_key, encryption_key)
        self.assertIs(keys.identity_key, identity_key)
        self.assertEqual(client.encryption_key, encryption_key)
        self.assertEqual(client.identity_key, identity_key)
        request.assert_called_once_with(
            "PUT",
            "/api/bot-api/encryption-key",
            {
                "publicKey": encryption_key.public_key,
                "identityPublicKey": identity_key.public_key,
            },
        )

    def test_enable_e2ee_rejects_a_half_pair(self) -> None:
        client = BotClient("token")
        with self.assertRaises(ValueError):
            client.enable_e2ee(encryption_key=generate_key_pair())

    def test_enable_e2ee_retries_the_same_keys_after_a_failed_put(self) -> None:
        client = BotClient("token")
        encryption_key = generate_key_pair()
        identity_key = generate_signing_key_pair()

        with patch.object(
            client, "_request", side_effect=BotAPIError("temporary failure")
        ), self.assertRaises(BotAPIError):
            client.enable_e2ee(
                encryption_key=encryption_key,
                identity_key=identity_key,
            )

        self.assertIsNone(client.encryption_key)
        self.assertIsNone(client.identity_key)

        with patch.object(client, "_request", return_value={}) as request:
            keys = client.enable_e2ee()

        self.assertIs(keys.encryption_key, encryption_key)
        request.assert_called_once_with(
            "PUT",
            "/api/bot-api/encryption-key",
            {
                "publicKey": encryption_key.public_key,
                "identityPublicKey": identity_key.public_key,
            },
        )

    def test_malformed_callback_does_not_kill_polling(self) -> None:
        bot_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client._bot_id = "bot:test"

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [
                    {
                        "update_id": 2,
                        "callback_query": {
                            "id": "q1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "message_id": "m1",
                            "chat_id": "c1",
                            "data": "fcbenc:not-a-sealed-box",
                        },
                    }
                ]
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
        self.assertTrue(updates[0].callback_query.undecryptable)
        self.assertEqual(client._chat_users["c1"], "user:test")

    def test_encrypted_callback_answer_and_file_rejection(self) -> None:
        bot_key = generate_key_pair()
        user_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        client._callback_contexts["q1"] = ("c1", "m1", "user:test")
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUserDeviceKeys":
                return [{"id": "user:test", "publicKey": user_key.public_key, "keyVersion": 1}]
            if path == "/api/bot-api/answerCallbackQuery":
                sent.append(body or {})
                return {}
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            client.answer_callback_query("q1", "done")
            with self.assertRaises(BotAPIError):
                client.send_file("c1", "f1")

        self.assertTrue(sent[0]["encrypted"])
        self.assertNotEqual(sent[0]["text"], "done")
        self.assertIn("encrypted_payload", sent[0])

    def test_edit_rejects_attachments(self) -> None:
        client = BotClient("token", encryption_key=generate_key_pair())
        with self.assertRaises(BotAPIError):
            client.edit_message_text("c1", "m1", "x", files=["f1"])

    def test_send_encrypted_file_attaches_file(self) -> None:
        bot_key = generate_key_pair()
        user_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        client._chat_users["c1"] = "user:test"
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUserDeviceKeys":
                return [{"id": "user:test", "publicKey": user_key.public_key, "keyVersion": 1}]
            if path == "/api/bot-api/uploadFile":
                return {"file": {"id": "f1", "originalName": "a.txt", "mimeType": "text/plain", "size": 3, "hash": "h"}}
            if path == "/api/bot-api/sendMessage":
                sent.append(body or {})
                return {"message_id": "m1", "chat_id": "c1", "from": {"id": "bot:test", "username": "b", "display_name": "B", "is_bot": True}, "text": "x", "date": "2026-01-01"}
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            client.send_encrypted_file("c1", b"abc", "a.txt", "text/plain")
        self.assertEqual(sent[0]["files"][0]["id"], "f1")
        self.assertTrue(sent[0]["encrypted"])

if __name__ == "__main__":
    unittest.main()
