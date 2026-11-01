"""Single source of truth for repository-relative paths.

Business modules no longer derive the project root from their own ``__file__``.
``src/``, ``agent/``, ``vendor/``, ``requirements/``, ``config/`` and ``.cache/`` all
stay relative to this root, so moving Python code never moves user data.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache"
