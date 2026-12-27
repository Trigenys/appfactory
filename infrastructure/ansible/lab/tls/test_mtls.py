"""Exercise the real TLS stack with disposable identities and a local socketpair.

No IP network, production keys or persistent trust store modification.
Not a Vector transport or R2 test.
"""
import pathlib
import socket
import ssl
import subprocess
import tempfile
import threading
import unittest


def run(*args):
    subprocess.run(["openssl", *args], check=True, timeout=15,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class MutualTLS(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        root = pathlib.Path(cls.temp.name)
        cls.root = root
        run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=Trigenys Synthetic Lab CA", "-keyout", str(root/"ca.key"),
            "-out", str(root/"ca.pem"), "-addext", "basicConstraints=critical,CA:TRUE")
        for name, usage in (("collector", "serverAuth"), ("source", "clientAuth")):
            run("req", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={name}.lab",
                "-keyout", str(root/f"{name}.key"), "-out", str(root/f"{name}.csr"))
            ext = root/f"{name}.ext"
            ext.write_text(f"basicConstraints=critical,CA:FALSE\nextendedKeyUsage={usage}\nsubjectAltName=DNS:{name}.lab\n")
            run("x509", "-req", "-in", str(root/f"{name}.csr"), "-CA", str(root/"ca.pem"),
                "-CAkey", str(root/"ca.key"), "-CAcreateserial", "-days", "1",
                "-extfile", str(ext), "-out", str(root/f"{name}.pem"))

    def handshake(self, send_identity=True, hostname="collector.lab"):
        root = self.root
        server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        server.minimum_version = ssl.TLSVersion.TLSv1_3
        server.load_cert_chain(root/"collector.pem", root/"collector.key")
        server.load_verify_locations(root/"ca.pem")
        server.verify_mode = ssl.CERT_REQUIRED
        client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        client.minimum_version = ssl.TLSVersion.TLSv1_3
        client.load_verify_locations(root/"ca.pem")
        if send_identity:
            client.load_cert_chain(root/"source.pem", root/"source.key")
        outcome = []
        left, right = socket.socketpair()
        left.settimeout(4)
        right.settimeout(4)

        def receive():
            try:
                with server.wrap_socket(left, server_side=True) as wrapped:
                    data = wrapped.recv(64)
                    outcome.append(data == b"synthetic-audit-event")
                    wrapped.sendall(b"receipt")
            except (OSError, ssl.SSLError):
                outcome.append(False)
            finally:
                left.close()

        worker = threading.Thread(target=receive)
        worker.start()
        accepted = False
        try:
            with client.wrap_socket(right, server_hostname=hostname) as wrapped:
                wrapped.sendall(b"synthetic-audit-event")
                accepted = wrapped.recv(64) == b"receipt"
        except (OSError, ssl.SSLError):
            pass
        finally:
            right.close()
            worker.join(5)
        self.assertFalse(worker.is_alive(), "TLS test timed out")
        return accepted and outcome == [True]

    def test_trusted_identity_delivers(self):
        self.assertTrue(self.handshake())

    def test_missing_client_identity_rejected(self):
        self.assertFalse(self.handshake(send_identity=False))

    def test_invalid_server_hostname_rejected(self):
        self.assertFalse(self.handshake(hostname="unrelated.lab"))


if __name__ == "__main__":
    unittest.main()
