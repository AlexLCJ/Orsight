"""Bounded private Pi streaming decoder; never persist unvalidated partial answers."""
import json


class SecretFilter:
    """Delay a key-length suffix to redact keys split over arbitrary chunks."""
    def __init__(self, secret):
        self.secret, self.pending = secret, ''

    def feed(self, text, final=False):
        self.pending += text
        if self.secret:
            self.pending = self.pending.replace(self.secret, 'sk-***')
        holdback = 0
        if self.secret and not final:
            for n in range(min(len(self.pending), len(self.secret) - 1), 0, -1):
                if self.pending.endswith(self.secret[:n]):
                    holdback = n
                    break
        count = len(self.pending) - holdback
        out, self.pending = self.pending[:count], self.pending[count:]
        return out


def read_reply(response, on_delta, secret, limit):
    """Return (HTTP-equivalent status, terminal payload), requiring a terminal event."""
    total, text_size = 0, 0
    scrubber = SecretFilter(secret)
    while True:
        line = response.readline(limit + 1)
        if not line:
            raise ValueError('Stream ended without a result')
        total += len(line)
        if total > limit:
            raise ValueError('Stream exceeds response limit')
        if not line.strip():
            continue
        event = json.loads(line.decode('utf-8'))
        if not isinstance(event, dict):
            raise ValueError('Invalid stream event')
        kind = event.get('type')
        if kind == 'delta':
            text = event.get('text')
            if not isinstance(text, str):
                raise ValueError('Invalid text delta')
            text_size += len(text)
            if text_size > 200_000:
                raise ValueError('Answer exceeds text limit')
            safe = scrubber.feed(text)
            if safe:
                on_delta(safe)
        elif kind in ('result', 'error'):
            status = event.get('status', 200 if kind == 'result' else 502)
            if type(status) is not int or not (100 <= status <= 599):
                raise ValueError('Invalid terminal status')
            if (kind == 'result' and not 200 <= status < 300) or (kind == 'error' and status < 400):
                raise ValueError('Inconsistent terminal status')
            if kind == 'result':
                safe = scrubber.feed('', final=True)
                if safe:
                    on_delta(safe)
            return status, event.get('data')
        else:
            raise ValueError('Unknown stream event')
