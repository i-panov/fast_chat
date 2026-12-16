from __future__ import annotations

import json
import unittest

from fastchat_bot.crypto import (
    ChannelKey,
    DeviceKey,
    channel_key_binding,
    channel_key_binding_signature,
    decrypt_callback_data,
    decrypt_channel_content,
    decrypt_content,
    encrypt_callback_data,
    encrypt_channel_content,
    encrypt_content,
    encrypt_reply_markup,
    generate_channel_key,
    generate_key_pair,
    generate_signing_key_pair,
    open_channel_key,
    seal_channel_key,
)

BINDING = {"chatId": "c1", "messageId": "m1", "fromId": "bot:test"}


class CryptoTests(unittest.TestCase):
    def test_message_content_round_trip(self) -> None:
        bot = generate_key_pair()
        identity = generate_signing_key_pair()
        user = generate_key_pair()
        ciphertext, payload = encrypt_content(
            {
                "text": "secret",
                "replyMarkup": {
                    "inline_keyboard": [
                        [{"text": "Yes", "callback_data": "yes"}]
                    ]
                },
            },
            [DeviceKey("user:test", user.public_key, 1)],
            sender_key=bot,
            identity_key=identity,
            binding=BINDING,
        )
        opened = decrypt_content(
            ciphertext,
            payload,
            "user:test",
            user,
            BINDING,
        )
        self.assertEqual(opened["text"], "secret")
        self.assertEqual(
            opened["replyMarkup"]["inline_keyboard"][0][0]["callback_data"],
            "yes",
        )

    def test_moved_message_fails_binding_check(self) -> None:
        bot = generate_key_pair()
        identity = generate_signing_key_pair()
        user = generate_key_pair()
        ciphertext, payload = encrypt_content(
            {"text": "secret"},
            [DeviceKey("user:test", user.public_key, 1)],
            sender_key=bot,
            identity_key=identity,
            binding=BINDING,
        )
        with self.assertRaises(ValueError):
            decrypt_content(
                ciphertext,
                payload,
                "user:test",
                user,
                {**BINDING, "chatId": "other"},
            )

    def test_callback_data_round_trip(self) -> None:
        bot = generate_key_pair()
        encrypted = encrypt_callback_data("yes", bot.public_key)
        self.assertTrue(encrypted.startswith("fcbenc:"))
        self.assertEqual(decrypt_callback_data(encrypted, bot), "yes")

    def test_reply_markup_encrypts_callback_data(self) -> None:
        bot = generate_key_pair()
        markup = encrypt_reply_markup(
            {
                "inline_keyboard": [
                    [
                        {"text": "Yes", "callback_data": "yes"},
                        {"text": "Site", "url": "https://example.com"},
                    ]
                ]
            },
            bot.public_key,
        )
        self.assertIsNotNone(markup)
        buttons = markup["inline_keyboard"][0]
        self.assertTrue(buttons[0]["callback_data"].startswith("fcbenc:"))
        self.assertEqual(buttons[1]["url"], "https://example.com")

    def test_channel_key_round_trip_and_signing(self) -> None:
        channel_key = generate_channel_key()
        bot = generate_key_pair()
        bot_identity = generate_signing_key_pair()
        admin = generate_key_pair()
        envelopes = seal_channel_key(
            channel_key,
            [
                DeviceKey("bot:test", bot.public_key, 1),
                DeviceKey("admin:test", admin.public_key, 1),
            ],
        )
        binding = channel_key_binding(
            "chan-1",
            1,
            channel_key.sign_public_key,
            channel_key.box_public_key,
        )
        record = {
            "chatId": "chan-1",
            "version": 1,
            "signPublicKey": channel_key.sign_public_key,
            "boxPublicKey": channel_key.box_public_key,
            "envelopes": envelopes,
            "publisherKey": bot.public_key,
            "publisherIdentityKey": bot_identity.public_key,
            "publisherIdentitySig": channel_key_binding_signature(
                bot_identity, binding, bot.public_key
            ),
        }
        opened = open_channel_key(record, "admin:test", admin)
        self.assertIsInstance(opened, ChannelKey)
        self.assertEqual(opened.sign_private_key, channel_key.sign_private_key)
        self.assertEqual(opened.box_private_key, channel_key.box_private_key)

    def test_channel_post_is_anonymous_for_subscribers_and_attributable_for_admins(self) -> None:
        channel_key = generate_channel_key()
        bot_identity = generate_signing_key_pair()
        admin = generate_key_pair()
        subscriber = generate_key_pair()
        ciphertext, payload_json = encrypt_channel_content(
            {"text": "channel secret"},
            [DeviceKey("sub:test", subscriber.public_key, 1)],
            channel_key=channel_key,
            channel_key_version=1,
            author_id="bot:test",
            identity_key=bot_identity,
            author_devices=[DeviceKey("admin:test", admin.public_key, 1)],
            binding={"chatId": "chan-1", "messageId": "m1", "fromId": "bot:test"},
        )
        self.assertNotIn("channel secret", ciphertext)
        payload = json.loads(payload_json)
        self.assertEqual(payload["v"], 4)
        self.assertNotIn("senderKey", payload)
        self.assertNotIn("identityKey", payload)
        self.assertEqual(
            [item["keyId"] for item in payload["authorEnvelopes"]], ["admin:test"]
        )
        opened = decrypt_channel_content(
            ciphertext,
            payload_json,
            "sub:test",
            subscriber,
            {"chatId": "chan-1", "messageId": "m1", "fromId": "bot:test"},
        )
        self.assertEqual(opened["text"], "channel secret")
        bad = json.loads(payload_json)
        bad["signature"] = "A" + bad["signature"][1:]
        with self.assertRaises(ValueError):
            decrypt_channel_content(
                ciphertext,
                json.dumps(bad),
                "sub:test",
                subscriber,
                {"chatId": "chan-1", "messageId": "m1", "fromId": "bot:test"},
            )

    def test_file_round_trip_chunked_and_legacy(self) -> None:
        from fastchat_bot.crypto import (
            FILE_CHUNK_SIZE,
            FILE_MAGIC,
            chunked_ciphertext_size,
            decrypt_file_bytes,
            encrypt_file_bytes,
            generate_file_key,
        )
        from fastchat_bot.crypto import _unb64

        key = generate_file_key()
        for size in (0, 1, FILE_CHUNK_SIZE - 1, FILE_CHUNK_SIZE, FILE_CHUNK_SIZE + 1):
            with self.subTest(size=size):
                plaintext = (b"attachment bytes" * (size // 16 + 1))[:size]
                encrypted = encrypt_file_bytes(plaintext, key)
                self.assertTrue(encrypted.startswith(FILE_MAGIC))
                self.assertEqual(len(encrypted), chunked_ciphertext_size(size))
                self.assertEqual(decrypt_file_bytes(encrypted, key), plaintext)

        # A file encrypted by an older client has no magic and uses a single
        # whole-file AEAD (no AAD); decryption must keep accepting it.
        from nacl.bindings import crypto_aead_xchacha20poly1305_ietf_encrypt

        plaintext = b"old attachment"
        legacy = crypto_aead_xchacha20poly1305_ietf_encrypt(
            plaintext, None, _unb64(key.nonce), _unb64(key.key)
        )
        self.assertEqual(decrypt_file_bytes(legacy, key), plaintext)


if __name__ == "__main__":
    unittest.main()
