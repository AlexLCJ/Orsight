"""Protect the token-injecting Lab proxy without starting Jupyter or a real kernel."""

import http.client
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import Mock, patch

import server


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class LabProxyOriginTests(unittest.TestCase):
    def setUp(self):
        self.lab = Mock()
        self.lab.proxy.side_effect = lambda handler: handler.send_json(200, {"fixture": True})
        lab = patch.object(server, "LAB_DEMO", self.lab)
        lab.start()
        self.addCleanup(lab.stop)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)
        self.host = "127.0.0.1:%d" % self.httpd.server_port

    def request(self, method, headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=5)
        try:
            connection.request(method, "/jupyter/api/contents", headers=headers)
            response = connection.getresponse()
            response.read()
            return response.status
        finally:
            connection.close()

    def test_rebinding_host_never_reaches_the_credentialed_proxy(self):
        host = "attacker.example:%d" % self.httpd.server_port
        for method in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"):
            with self.subTest(method=method):
                self.assertEqual(self.request(method, {"Host": host, "Origin": "http://" + host}), 403)
        self.lab.proxy.assert_not_called()

    def test_untrusted_origin_is_rejected_even_with_a_loopback_host(self):
        for method in ("GET", "POST", "HEAD"):
            with self.subTest(method=method):
                self.assertEqual(self.request(method, {"Host": self.host, "Origin": "https://attacker.example"}), 403)
        self.lab.proxy.assert_not_called()

    def test_real_loopback_origin_can_still_reach_the_proxy(self):
        for method in ("GET", "POST", "HEAD"):
            with self.subTest(method=method):
                self.assertEqual(self.request(method, {"Host": self.host, "Origin": "http://" + self.host}), 200)
        self.assertEqual(self.lab.proxy.call_count, 3)


if __name__ == "__main__":
    unittest.main()
