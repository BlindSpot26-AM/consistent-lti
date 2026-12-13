"""Temporary inference entry point. Replace the test vector with model output."""

import json
import sys


if __name__ == "__main__":
    sys.stdin.read()
    print(json.dumps([1.0] + [0.0] * 767))
