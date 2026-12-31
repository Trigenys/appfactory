# Independent TLS identity smoke test

Run `python3 -m unittest discover -s infrastructure/ansible/lab/tls -v`. OpenSSL creates ephemeral test CA and two certificates in a temporary directory. Python's real TLS 1.3 stack transfers a synthetic event using a local socketpair; missing client certificate and wrong server hostname are rejected. No TCP network, production credentials, persistent certificate or trust store changes. This demonstrates identity prerequisites, not a deployed collector, Vector authentication, durable receipt, R2 or production qualification.
