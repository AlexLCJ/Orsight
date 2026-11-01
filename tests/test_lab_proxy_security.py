"""Protect the token-injecting Lab proxy without starting Jupyter or a real kernel."""

import http.client
import io
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import Mock, patch

from backend import server
from backend.runtime import lab as lab_demo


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


class LabProxyTokenStripTests(unittest.TestCase):
    TOKEN = "SECRET-TOKEN-0123456789abcdefghijklmnopqrstuvwxyz-AB"

    class Upstream(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/page"):
                body = ('<html><head><script id="jupyter-config-data" type="application/json">'
                        '{"token":"%s","wsUrl":"ws://127.0.0.1/lab?token=%s"}</script></head>'
                        '<body>lab page</body></html>' % (LabProxyTokenStripTests.TOKEN,
                                                          LabProxyTokenStripTests.TOKEN)).encode()
                content_type = "text/html; charset=utf-8"
            else:
                body = b'{"status":"ok","token":"' + LabProxyTokenStripTests.TOKEN.encode() + b'"}'
                content_type = "application/json"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    class SinkHandler:
        def __init__(self):
            self.headers = {}
            self.command = "GET"
            self.path = "/page"
            self.rfile = io.BytesIO()
            self.wfile = io.BytesIO()
            self.close_connection = False

        def send_response(self, status):
            pass

        def send_header(self, key, value):
            pass

        def end_headers(self):
            pass

    def proxy(self, path, token):
        upstream = ThreadingHTTPServer(("127.0.0.1", 0), self.Upstream)
        upstream.daemon_threads = True
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        try:
            lab = lab_demo.LabDemo.__new__(lab_demo.LabDemo)
            lab.token = token
            lab.port = upstream.server_port
            handler = self.SinkHandler()
            handler.path = path
            lab.proxy(handler)
            return handler.wfile.getvalue()
        finally:
            upstream.shutdown()
            upstream.server_close()

    def test_html_pages_never_hand_the_token_to_the_browser(self):
        token = self.TOKEN
        body = self.proxy("/page", token)
        self.assertNotIn(token.encode(), body, "the token must not appear in Lab page HTML")
        self.assertIn(b'"token":""', body, "the config token field must be emptied")
        self.assertIn(b"lab page", body, "the rest of the page must be intact")

    def test_non_html_responses_are_streamed_unchanged(self):
        body = self.proxy("/api", "another-token")
        self.assertIn(b'"status":"ok"', body)


if __name__ == "__main__":
    unittest.main()
