import base64
import hashlib
import json
import time
from unittest.mock import MagicMock, patch

import jwt
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User


BRIDGE_KEY = base64.b64encode(bytes(range(32))).decode("ascii")
ADDRESS = "G" + "A" * 55
SECRET = "S" + "A" * 55
GATEWAY_URL = "https://wallet.satoshicore.org/api/v1/custody/wallet"


@override_settings(
    WALLET_CUSTODY_BRIDGE_SECRET=BRIDGE_KEY,
    WALLET_CUSTODY_GATEWAY_URL=GATEWAY_URL,
)
class SharedWalletCustodyBridgeTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            phone_number="+66839931201", password="SafePass123!", google_sub="stable-google-sub",
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def upstream(self, status_code, body):
        response = MagicMock()
        response.status = status_code
        response.read.return_value = json.dumps(body).encode("utf-8")
        response.__enter__.return_value = response
        response.__exit__.return_value = False
        return response

    def assert_bridge_request(self, request, *, method, expected_payload=None):
        self.assertEqual(request.full_url, GATEWAY_URL)
        self.assertEqual(request.get_method(), method)
        token = request.get_header("Authorization").removeprefix("Bearer ")
        claims = jwt.decode(
            token,
            bytes(range(32)),
            algorithms=["HS256"],
            issuer="https://chat.satoshicore.org",
            audience=GATEWAY_URL,
        )
        self.assertEqual(claims["sub"], "stable-google-sub")
        self.assertEqual(claims["method"], method)
        self.assertGreater(claims["exp"], int(time.time()))
        self.assertLessEqual(claims["exp"] - claims["iat"], 60)
        if expected_payload is not None:
            self.assertEqual(json.loads(request.data.decode("utf-8")), expected_payload)
            self.assertEqual(
                claims["body_sha256"],
                base64.urlsafe_b64encode(hashlib.sha256(request.data).digest()).rstrip(b"=").decode("ascii"),
            )
        else:
            self.assertEqual(
                claims["body_sha256"],
                base64.urlsafe_b64encode(hashlib.sha256(b"").digest()).rstrip(b"=").decode("ascii"),
            )

    @patch("apps.wallet_integration.views.urlopen")
    def test_google_user_proxies_creation_and_recovery_to_one_canonical_google_subject(self, urlopen_mock):
        urlopen_mock.return_value = self.upstream(201, {"address": ADDRESS, "seed": SECRET, "created": True})
        created = self.client.post("/api/wallet/custody/", {}, format="json")
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.data, {"address": ADDRESS, "secret": SECRET, "created": True})
        self.assertEqual(created["Cache-Control"], "no-store")
        self.assert_bridge_request(urlopen_mock.call_args.args[0], method="POST", expected_payload={})

        urlopen_mock.return_value = self.upstream(200, {"address": ADDRESS, "seed": SECRET})
        restored = self.client.get("/api/wallet/custody/")
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(restored.data["address"], ADDRESS)
        self.assertEqual(restored.data["secret"], SECRET)
        self.assert_bridge_request(urlopen_mock.call_args.args[0], method="GET")

    @patch("apps.wallet_integration.views.urlopen")
    def test_legacy_wallet_import_sends_same_seed_and_address_to_shared_authority(self, urlopen_mock):
        urlopen_mock.return_value = self.upstream(201, {"address": ADDRESS, "seed": SECRET, "created": True})
        response = self.client.post(
            "/api/wallet/custody/", {"secret": SECRET, "address": ADDRESS}, format="json",
        )
        self.assertEqual(response.status_code, 201)
        self.assert_bridge_request(
            urlopen_mock.call_args.args[0], method="POST", expected_payload={"seed": SECRET, "address": ADDRESS},
        )

    @patch("apps.wallet_integration.views.urlopen")
    def test_missing_google_identity_and_bridge_configuration_fail_closed(self, urlopen_mock):
        self.user.google_sub = ""
        self.user.save(update_fields=["google_sub"])
        self.assertEqual(self.client.get("/api/wallet/custody/").status_code, 403)
        urlopen_mock.assert_not_called()

        self.user.google_sub = "stable-google-sub"
        self.user.save(update_fields=["google_sub"])
        with override_settings(WALLET_CUSTODY_BRIDGE_SECRET=""):
            response = self.client.post("/api/wallet/custody/", {}, format="json")
        self.assertEqual(response.status_code, 503)
        urlopen_mock.assert_not_called()

    @patch("apps.wallet_integration.views.urlopen")
    def test_gateway_not_found_and_conflict_are_preserved_as_actionable_api_results(self, urlopen_mock):
        from urllib.error import HTTPError
        from io import BytesIO

        urlopen_mock.side_effect = HTTPError(GATEWAY_URL, 404, "not found", {}, BytesIO(b'{"error":"wallet_not_found"}'))
        missing = self.client.get("/api/wallet/custody/")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(missing.data["code"], "wallet_not_found")

        urlopen_mock.side_effect = HTTPError(GATEWAY_URL, 409, "conflict", {}, BytesIO(b'{"error":"wallet_already_exists"}'))
        conflict = self.client.post("/api/wallet/custody/", {"secret": SECRET, "address": ADDRESS}, format="json")
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.data["code"], "wallet_already_exists")

    @patch("apps.wallet_integration.views.urlopen")
    def test_invalid_requests_are_rejected_without_forwarding_secret_material(self, urlopen_mock):
        response = self.client.post("/api/wallet/custody/", {"secret": SECRET}, format="json")
        self.assertEqual(response.status_code, 400)
        urlopen_mock.assert_not_called()
