import json
import unittest
from security_audit import collect, listeners, ssh_settings, service


class AuditTests(unittest.TestCase):
    def test_missing_or_denied_is_unknown(self):
        data = collect(lambda _: None)
        self.assertEqual(data["verdict"], "not_qualified")
        self.assertEqual(data["ufw"], "unknown")
        self.assertEqual(data["listeners"]["status"], "unknown")
        self.assertEqual(data["audit_kernel_enabled"], "unknown")
        self.assertFalse(data["nft_ruleset_readable"])

    def test_ssh_output_is_allowlisted(self):
        output = "passwordauthentication no\npermitrootlogin prohibit-password\nsecret token123\npubkeyauthentication unexpected-secret"
        result = ssh_settings(lambda _: output)
        self.assertEqual(result["passwordauthentication"], "no")
        self.assertEqual(result["pubkeyauthentication"], "unknown")
        self.assertNotIn("secret", json.dumps(result))

    def test_listener_projection(self):
        data = listeners(lambda _: "tcp LISTEN 0 128 0.0.0.0:443 0.0.0.0:*\nudp UNCONN 0 0 127.0.0.1:53 0.0.0.0:*\ntcp LISTEN 0 128 [::]:22 [::]:*")
        self.assertEqual(data["wildcard_ports"], [22, 443])
        self.assertEqual(data["socket_count"], 3)
        self.assertNotIn("127.0.0.1", json.dumps(data))

    def test_malformed_listener_output(self):
        self.assertEqual(listeners(lambda _: "secret unexpected"), {"status": "unknown"})

    def test_service_states(self):
        self.assertEqual(service("x", lambda _: "LoadState=not-found\nActiveState=inactive"), "not_found")
        self.assertEqual(service("x", lambda _: "LoadState=loaded\nActiveState=active"), "active")
        self.assertEqual(service("x", lambda _: "ActiveState=unexpected-secret"), "unknown")


if __name__ == "__main__":
    unittest.main()
