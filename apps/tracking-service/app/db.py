from __future__ import annotations

import os
from contextlib import contextmanager

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

_pool: ConnectionPool | None = None


def database_url() -> str:
    if os.environ.get("TRACKING_TEST") == "1":
        return os.environ.get("TEST_DATABASE_URL", "postgresql://routesphere@localhost:5433/routesphere_test")
    return os.environ.get("DATABASE_URL", "postgresql://routesphere@localhost:5433/routesphere")


def pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        _pool = ConnectionPool(database_url(), min_size=1, max_size=10, kwargs={"row_factory": dict_row}, open=True, timeout=5)
    return _pool


def close_pool() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


@contextmanager
def conn():
    """A transaction: commits on success, rolls back on exception."""
    with pool().connection() as c:
        yield c
