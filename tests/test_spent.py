"""What the whole site used up today (src/spent.py), and what one account did (``ratelimit.take``): never more than there
is, also when two servers take at the same moment. Postgres with ``RAG_TEST_DATABASE_URL``."""

from __future__ import annotations

import threading
from datetime import date
from typing import Iterator, List

import pytest

from src import spent
from src.api import ratelimit
from src.config import Limit, reset_settings_cache
from src.db.session import init_db, reset_engine, session_scope

A_DAY = Limit(10, 24 * 60 * 60)


@pytest.fixture(autouse=True)
def database(monkeypatch, database_url) -> Iterator[None]:
    monkeypatch.setenv("DATABASE_URL", database_url)
    reset_settings_cache()
    reset_engine()
    init_db()
    monkeypatch.setattr(spent, "_today", lambda: date(2026, 12, 25))
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_766_620_800)
    yield
    reset_settings_cache()
    reset_engine()


def _take(n: int, most=None, what=spent.PASSAGES_MADE) -> bool:
    with session_scope() as db:
        return spent.take(db, what, n, most)


def _of_today(what=spent.PASSAGES_MADE) -> int:
    with session_scope() as db:
        return spent.of_today(db, what)


def test_a_number_goes_up_to_its_most_and_not_over_it(monkeypatch):
    assert _of_today() == 0
    assert _take(64, 100) and not _take(64, 100) and _take(36, 100) and not _take(1, 100)
    assert _of_today() == 100 and _of_today(spent.TOKENS_READ) == 0
    assert _take(-36, 100) and _of_today() == 64  # what was not used after all goes back
    assert not _take(101, 100) and _take(1000) and _of_today() == 1064  # without a most it only counts
    monkeypatch.setattr(spent, "_today", lambda: date(2026, 12, 26))
    assert _of_today() == 0


def _at_once(work, times: int = 8) -> List[object]:
    ready, done, lock = threading.Barrier(times), [], threading.Lock()

    def one() -> None:
        ready.wait()
        result = work()
        with lock:
            done.append(result)

    threads = [threading.Thread(target=one) for _ in range(times)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return done


def test_those_who_take_at_the_same_moment_do_not_take_more_than_there_is():
    assert sorted(_at_once(lambda: _take(30, 100))) == [False] * 5 + [True] * 3
    assert _of_today() == 90


def test_an_account_has_a_count_of_its_own():
    assert ratelimit.take("passages_made", A_DAY, account="ann", counts_as=8).wait_s == 0
    refused = ratelimit.take("passages_made", A_DAY, account="ann", counts_as=3)
    assert 0 < refused.wait_s <= A_DAY.seconds and refused.counted == []
    assert ratelimit.take("passages_made", A_DAY, account="bob", counts_as=10).wait_s == 0
    assert ratelimit.take("passages_made", A_DAY, account="cid", counts_as=11).wait_s > 0  # more than there ever is
    assert [ratelimit.taken("passages_made", A_DAY, account=who) for who in ("ann", "bob", "cid")] == [8, 10, 0]
    assert ratelimit.taken("passages_made", A_DAY) == ratelimit.taken("chat_calls", A_DAY, account="ann") == 0


def test_what_was_taken_and_not_used_goes_back():
    taken = ratelimit.take("chat_calls", A_DAY)
    ratelimit.take("chat_calls", A_DAY, counts_as=4)
    ratelimit.give_back(taken.counted)
    assert ratelimit.taken("chat_calls", A_DAY) == 4


def test_nor_does_an_account_take_more_at_the_same_moment():
    waits = _at_once(lambda: ratelimit.take("chat_calls", A_DAY, account="ann", counts_as=3).wait_s)
    assert sum(wait == 0 for wait in waits) == 3
    assert ratelimit.taken("chat_calls", A_DAY, account="ann") == 9


def test_no_row_says_who_it_is_about():
    from sqlalchemy import select

    from src.db.models import RateLimit

    ratelimit.take("passages_made", A_DAY, account="ann-of-the-lighthouse")
    with session_scope() as db:
        [key] = db.scalars(select(RateLimit.key))
    assert key.startswith("passages_made:86400:") and "ann" not in key and len(key) <= 96
