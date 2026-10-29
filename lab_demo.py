"""Local native JupyterLab demo; credentials stay in the backend process."""
import hashlib
import http.client
import json
import re
from pathlib import Path
import secrets
import select
import shutil
import socket
import subprocess
import sys
import time
from urllib.parse import quote


class LabDemo:
    """Native JupyterLab whose root only exposes backtest artifacts (no secrets).

    ``root`` is the backtest store (``.cache/backtests``): real jobs live at
    ``<jobId>/strategy.ipynb`` and the isolated synthetic demos at ``_demo/bt_N``.
    """

    def __init__(self, root, product_port, python=None):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.runtime = self.root / '.lab'
        self.runtime.mkdir(parents=True, exist_ok=True)
        self.token = secrets.token_urlsafe(32)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            self.port = probe.getsockname()[1]
        candidates = [python] if python else [sys.executable, '/opt/anaconda3/bin/python', shutil.which('python')]
        executable = next((p for p in candidates if p and Path(p).exists() and subprocess.run(
            [p, '-c', 'import jupyterlab, ipykernel'], stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL).returncode == 0), None)
        if not executable:
            raise RuntimeError('未找到 JupyterLab，请在 Python 环境安装 jupyterlab 和 ipykernel')
        kernel_dir = self.runtime / 'kernels' / 'python3'
        kernel_dir.mkdir(parents=True, exist_ok=True)
        (kernel_dir / 'kernel.json').write_text(json.dumps({
            'argv': [executable, '-m', 'ipykernel_launcher', '-f', '{connection_file}'],
            'display_name': 'Python 3 (ipykernel)', 'language': 'python'
        }), encoding='utf-8')
        self.prepare_notebooks()
        self.prepare_workspaces()
        config = self.runtime / 'config.py'
        config.write_text('\n'.join([
            "c.ServerApp.ip = '127.0.0.1'", f'c.ServerApp.port = {self.port}',
            'c.ServerApp.port_retries = 0', "c.ServerApp.base_url = '/jupyter/'",
            'c.ServerApp.open_browser = False', f'c.ServerApp.root_dir = {str(self.root)!r}',
            f'c.IdentityProvider.token = {self.token!r}',
            f'c.ServerApp.allow_origin = {f"http://127.0.0.1:{product_port}"!r}',
            "c.ServerApp.kernel_spec_manager_class = 'jupyter_client.kernelspec.KernelSpecManager'",
            f'c.KernelSpecManager.kernel_dirs = {[str(self.runtime / "kernels")]!r}',
            'c.LabApp.labextensions_path = []',
            f'c.LabApp.user_settings_dir = {str(self.runtime / "settings")!r}',
            f'c.LabApp.workspaces_dir = {str(self.runtime / "workspaces")!r}',
        ]), encoding='utf-8')
        config.chmod(0o600)
        self.log = (self.runtime / 'jupyter.log').open('w')
        self.process = subprocess.Popen([executable, '-m', 'jupyterlab', '--config', str(config)],
                                        stdout=self.log, stderr=self.log)
        for _ in range(150):
            if self.process.poll() is not None:
                self.close()
                raise RuntimeError('JupyterLab 启动失败，检查 .cache/backtests/.lab/jupyter.log')
            try:
                conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=1)
                conn.request('GET', '/jupyter/api/status', headers={'Authorization': 'token ' + self.token})
                res = conn.getresponse()
                res.read()
                conn.close()
                if res.status == 200:
                    return
            except OSError:
                pass
            time.sleep(.2)
        self.close()
        raise RuntimeError('JupyterLab 启动超时')

    def prepare_notebooks(self):
        for i in range(1, 6):
            folder = self.root / '_demo' / f'bt_{i}'
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / 'demo.ipynb'
            if path.exists():
                continue
            def cell(kind, source):
                result = {'cell_type': kind, 'metadata': {}, 'source': source.splitlines(True), 'id': secrets.token_hex(4)}
                if kind == 'code':
                    result.update(execution_count=None, outputs=[])
                return result
            notebook = {'nbformat': 4, 'nbformat_minor': 5,
                'metadata': {'kernelspec': {'display_name': 'Python 3 (ipykernel)', 'language': 'python', 'name': 'python3'},
                             'language_info': {'name': 'python'}, 'tradingassistant': {'backtestId': f'bt_{i}', 'demo': True}},
                'cells': [
                    cell('markdown', f'# TradingAssistant · 本地 Lab Demo\n\n回测入口：`bt_{i}`。这是原生 JupyterLab 的可编辑、可运行演示。\n\n**下面使用合成价格，仅用于验证代码运行与图表展示。不是该回测的实际代码，不对应列表中的模拟收益。**\n\n选择代码单元格，按 Shift+Enter 运行；修改后可保存。'),
                    cell('code', 'import math\nprices = [100 + i * 0.3 + 3 * math.sin(i / 3) for i in range(60)]\nwindow = 5\nprint(f"合成数据：{len(prices)} 条，均线窗口：{window}")'),
                    cell('markdown', '## 示例计算\n\n前一日价格高于前一日均线时持仓。仅为教学例子，忽略费用、滑点和 A 股交易限制。'),
                    cell('code', 'equity = [1.0]\nfor i in range(1, len(prices)):\n    history = prices[max(0, i - window):i]\n    invested = len(history) == window and prices[i - 1] > sum(history) / window\n    daily_return = prices[i] / prices[i - 1] - 1 if invested else 0\n    equity.append(equity[-1] * (1 + daily_return))\nprint(f"演示累计收益：{(equity[-1] - 1):.2%}")'),
                    cell('code', 'from IPython.display import SVG, display\nlow, high = min(equity), max(equity)\npoints = " ".join(f"{20 + i * 560 / (len(equity)-1):.1f},{180 - (v-low) / max(high-low, 1e-9) * 140:.1f}" for i,v in enumerate(equity))\ndisplay(SVG(f\'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="210"><text x="20" y="20">DEMO · Synthetic equity</text><polyline points="{points}" fill="none" stroke="#2675d9" stroke-width="2"/></svg>\'))'),
                ]}
            path.write_text(json.dumps(notebook, ensure_ascii=False, indent=2), encoding='utf-8')

    def prepare_workspaces(self):
        directory = self.runtime / 'workspaces'
        directory.mkdir(parents=True, exist_ok=True)
        for i in range(1, 6):
            name = f'notebook-bt_{i}'
            path = directory / (name + '-' + hashlib.sha256(name.encode()).hexdigest()[:4] + '.jupyterlab-workspace')
            if path.exists():
                continue
            layout = {'left': {'collapsed': True, 'visible': True, 'current': 'filebrowser',
                               'widgets': ['filebrowser', 'running-sessions', '@jupyterlab/toc:plugin']},
                      'right': {'collapsed': True, 'visible': True, 'widgets': ['jp-property-inspector']},
                      'relativeSizes': [0, 1, 0]}
            path.write_text(json.dumps({'metadata': {'id': name},
                'data': {'layout-restorer:data': layout}}), encoding='utf-8')

    def descriptor(self, backtest_id):
        """Synthetic demo notebooks only; real jobs are mapped by backtest_jobs.Store."""
        if backtest_id not in {f'bt_{i}' for i in range(1, 6)}:
            return None
        folder = '_demo/' + backtest_id
        return {'status': 'ready', 'backtestId': backtest_id, 'demo': True,
                'launchUrl': f'/jupyter/lab/workspaces/notebook-{quote(backtest_id)}/tree/{quote(folder)}/demo.ipynb',
                'notebook': {'path': folder + '/demo.ipynb', 'format': 'ipynb', 'version': 'demo-v1'}}

    def strip_token(self, payload):
        """Remove any Jupyter token from an HTML page before it reaches the browser.

        The proxy injects the real token into every upstream request, so the page never
        needs it; leaving it in the page config would hand a long-lived credential to
        every script running in the Lab page (ADR 0002: no token is sent to the page).
        """
        payload = payload.replace(self.token.encode('ascii'), b'')
        payload = re.sub(rb'"token"\s*:\s*"[^"]*"', b'"token":""', payload)
        payload = re.sub(rb"([?&])token=[^&\"'\s]+", rb"\1token=", payload)
        return payload

    def proxy(self, handler):
        headers = {k: v for k, v in handler.headers.items() if k.lower() not in {'host', 'authorization', 'connection'}}
        headers['Authorization'] = 'token ' + self.token
        headers['Host'] = f'127.0.0.1:{self.port}'
        if handler.headers.get('Upgrade', '').lower() == 'websocket':
            return self.websocket(handler, headers)
        headers['Connection'] = 'close'
        body = handler.rfile.read(int(handler.headers.get('Content-Length', 0))) or None
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30)
        try:
            conn.request(handler.command, handler.path, body=body, headers=headers)
            response = conn.getresponse()
            handler.send_response(response.status)
            content_type = response.getheader('Content-Type', '')
            for key, value in response.getheaders():
                if key.lower() not in {'connection', 'transfer-encoding', 'content-length'}:
                    handler.send_header(key, value)
            handler.send_header('Connection', 'close')
            handler.end_headers()
            if handler.command == 'HEAD':
                return
            if 'text/html' in content_type:
                # Lab pages embed the token in jupyter-config-data; buffer and strip it.
                payload = response.read(32 * 1024 * 1024)
                handler.wfile.write(self.strip_token(payload))
            else:
                while True:
                    chunk = response.read(65536)
                    if not chunk:
                        break
                    handler.wfile.write(chunk)
            handler.close_connection = True
        finally:
            conn.close()

    def websocket(self, handler, headers):
        upstream = socket.create_connection(('127.0.0.1', self.port), timeout=30)
        headers['Connection'] = 'Upgrade'
        request = f'GET {handler.path} HTTP/1.1\r\n' + ''.join(f'{k}: {v}\r\n' for k, v in headers.items()) + '\r\n'
        upstream.sendall(request.encode('latin-1'))
        handler.wfile.flush()
        try:
            while True:
                readable, _, _ = select.select([upstream, handler.connection], [], [], 60)
                if not readable:
                    continue
                for source in readable:
                    data = source.recv(65536)
                    if not data:
                        return
                    (handler.connection if source is upstream else upstream).sendall(data)
        finally:
            handler.close_connection = True
            upstream.close()

    def close(self):
        if hasattr(self, 'process') and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        if hasattr(self, 'log'):
            self.log.close()
