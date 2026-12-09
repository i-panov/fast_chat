"""Checkout-relative lookup for the Fast Chat Python Bot SDK.

Imported for its side effect: it puts ``sdk/python`` on ``sys.path`` before
any sibling module imports ``fastchat_bot``.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

# Load the bot SDK straight from the checkout. The plugin directory is
# symlinked into ~/.hermes/plugins, so __file__.resolve() points back into the
# repository and sdk/python stays the single source of truth: edits are live
# and a Hermes dependency rebuild cannot remove the package. The guard keeps
# pip-installed copies (or a copied plugin tree) on the normal import path.
_SDK_PATH = Path(__file__).resolve().parents[2] / "sdk" / "python"
if not (_SDK_PATH / "fastchat_bot").is_dir():
    # ``hermes plugins doctor`` copies the plugin to a temporary directory, so
    # the checkout-relative path stops resolving there. FASTCHAT_SDK_PATH lets
    # the probe point at sdk/python explicitly.
    _override = os.environ.get("FASTCHAT_SDK_PATH", "").strip()
    if _override:
        _SDK_PATH = Path(_override).expanduser()
if (_SDK_PATH / "fastchat_bot").is_dir() and str(_SDK_PATH) not in sys.path:
    sys.path.insert(0, str(_SDK_PATH))
