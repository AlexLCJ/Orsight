#!/usr/bin/env python3
"""Create the project's isolated Python environments from hash-locked requirements.

    python setup_env.py lab        # JupyterLab notebook demo
    python setup_env.py research   # TradingAgents four-team research worker
    python setup_env.py all
"""

import sys

from scripts.setup_env import main

if __name__ == "__main__":
    sys.exit(main())
