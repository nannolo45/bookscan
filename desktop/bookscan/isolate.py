"""Run a risky step (native PDF or image code) in a helper process on the Linux server, so a
crash or a runaway costs one page instead of the whole server. Elsewhere it runs in-process."""
from __future__ import annotations

import multiprocessing
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout
from concurrent.futures.process import BrokenProcessPool


def enabled() -> bool:
    return sys.platform.startswith("linux") and bool(os.environ.get("BOOKSCAN_DATA")) \
        and os.environ.get("BOOKSCAN_ISOLATE", "1") != "0"


class Isolated:
    def __init__(self, timeout: int = 300):
        self.ex = None
        self.timeout = timeout

    def run(self, fn, *args):
        """(True, result) or (False, why it failed)."""
        if not enabled():
            try:
                return True, fn(*args)
            except Exception as e:
                return False, f"{type(e).__name__}: {e}"[:200]
        if self.ex is None:
            self.ex = ProcessPoolExecutor(1, mp_context=multiprocessing.get_context("fork"))
        try:
            return True, self.ex.submit(fn, *args).result(timeout=self.timeout)
        except BrokenProcessPool:
            self.close(kill=True)
            return False, "crashed"
        except FuturesTimeout:
            self.close(kill=True)
            return False, "took too long"
        except Exception as e:
            return False, f"{type(e).__name__}: {e}"[:200]

    def close(self, kill: bool = False):
        if self.ex is not None:
            if kill:
                for p in list(getattr(self.ex, "_processes", {}).values()):
                    p.kill()
            self.ex.shutdown(wait=False, cancel_futures=True)
            self.ex = None
