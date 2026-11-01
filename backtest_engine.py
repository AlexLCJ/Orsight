"""Compatibility import for notebooks generated before the backend package layout.

New code and new notebooks import ``backend.backtest.engine``. This module only forwards
the already-generated notebook's fixed ``import backtest_engine`` and its repository
lookup; the calculation implementation exists once, in ``backend/backtest/engine.py``.
"""

from backend.backtest.engine import *  # noqa: F401,F403
from backend.backtest.engine import (  # noqa: F401
    ENGINE, SCHEMA_VERSION, BacktestInputError, data_contract, digest, normalize_params, run,
)
