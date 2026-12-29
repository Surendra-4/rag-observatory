"""The tables of the live site stay as they are.

There are no migrations: a start makes the tables that are missing and touches none that is there. A column that is
added to, or taken out of, a table below would leave the code asking the live database for something else than it has, and
every query of that table would fail. So this fails first. What is new goes into a table of its own, and once such a table
is on the live site its line here is as fixed as the others.

What a table or a column holds about people has to stand on the Privacy page too. That each table is spoken of there is
held by ``frontend/tests/components/PrivacyPage.test.tsx``; whether its words are still all of it is for whoever adds a column.

Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

from typing import Dict, Iterator

import pytest
from sqlalchemy import inspect, text

from src.db.models import Base
from src.db.session import get_engine, init_db, reset_engine

# "?" behind a column: it may be null.
ON_THE_LIVE_SITE: Dict[str, str] = {
    "app_state": "key version value",
    "chunks": "position chunk_id text details embedding",
    "conversations": "user_id id rev at body?",
    "ended_sessions": "digest user_id expires_at",
    "pending_signups": "id code tries email name? password_hash expires_at",
    "rate_limits": "key count expires_at",
    "session_cutoffs": "user_id not_before",
    "upload_parts": "upload_id n data",
    "uploads": "id user_id? filename size created_at",
    "usage_days": "day name number?",
    "usage_events": "id user_id day hour name kind? n? ms?",
    "usage_off": "user_id",
    "usage_public_reads": "day page reads",
    "user_stats": "user_id searches asks retrievals documents_ingested chunks_ingested cache_hits tokens_generated last_active_at? "
                  "reset_at? created_at",
    "users": "id email name? avatar_url? password_hash? provider email_verified reset_token? reset_token_expires? created_at updated_at",
}
# For pipelines of one's own, for what fails on the site, and for new findings by mail. Not there before the release that
# brings them, so until then they may still change.
NEW: Dict[str, str] = {
    "site_errors": "day kind place times first_at last_at route method? status? request_id? version?",
    "source_texts": "document user_id? at body",
    "pipelines": "user_id id rev at in_use set_key body",
    "passage_parts": "user_id set_key document n made_from start passages used_at body",
    "test_sets": "user_id id rev at head body",
    "test_runs": "user_id id test_set rev at state head body",
    "spent": "day what n",
    "newsletter_subscribers": "id email state source wording asked_at confirmed_at? confirm_digest? stop_token",
    "newsletter_proofs": "id address_hash source wording asked_at confirmed_at stopped_at stopped_by delete_after",
    "newsletter_issues": "slug title subject text html started_at total sent failed",
    "newsletter_deliveries": "slug subscriber_id state at",
}


def _said(columns) -> str:
    return " ".join(f"{column['name']}{'?' if column['nullable'] else ''}" for column in columns)


@pytest.fixture
def database(monkeypatch, database_url) -> Iterator[None]:
    monkeypatch.setenv("DATABASE_URL", database_url)
    reset_engine()
    yield
    reset_engine()


def test_the_code_has_these_tables_with_these_columns_and_no_others():
    assert {
        name: _said({"name": column.name, "nullable": column.nullable} for column in table.columns)
        for name, table in Base.metadata.tables.items()
    } == {**ON_THE_LIVE_SITE, **NEW}


def test_and_so_has_a_database_that_a_start_made(database):
    init_db()
    look = inspect(get_engine())
    assert {name: _said(look.get_columns(name)) for name in look.get_table_names()} == {**ON_THE_LIVE_SITE, **NEW}


def test_a_start_on_the_live_database_adds_the_new_tables_and_changes_nothing_that_is_there(database):
    engine = get_engine()
    Base.metadata.create_all(engine, tables=[Base.metadata.tables[name] for name in ON_THE_LIVE_SITE])
    with engine.begin() as db:
        db.execute(text("INSERT INTO usage_public_reads (day, page, reads) VALUES ('2026-12-24', 'home', 7)"))
    before = {name: (inspect(engine).get_columns(name), inspect(engine).get_indexes(name)) for name in ON_THE_LIVE_SITE}
    init_db()
    look = inspect(engine)
    assert set(look.get_table_names()) == {*ON_THE_LIVE_SITE, *NEW}
    assert str({name: (look.get_columns(name), look.get_indexes(name)) for name in ON_THE_LIVE_SITE}) == str(before)
    with engine.begin() as db:
        assert db.scalar(text("SELECT reads FROM usage_public_reads")) == 7
        assert {name: db.scalar(text(f"SELECT count(*) FROM {name}")) for name in NEW} == dict.fromkeys(NEW, 0)
