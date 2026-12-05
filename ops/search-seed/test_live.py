"""Regression tests for the conditional D1 fill and readiness checks."""

import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import Mock, patch

from live import FILL, PROMOTE, STATE, pages, query


def card(number, title="Original", abstract="Searchable abstract"):
    identifier = format(number, "064x")
    return {
        "id": identifier,
        "document": {
            "accepted_at": "2026-12-04T00:00:00.000000Z",
            "key_x": "sample-key",
            "papers_only": True,
            "tags": [],
            "card": {"id": identifier, "title": title, "abstract": abstract, "keywords": ["seedword"],
                     "categories": [], "admission_accounts": []},
            "cited": 0, "rated": 0, "is_campaign": False, "targets": [], "subjects": [],
        },
    }


class LiveSeedTest(unittest.TestCase):
    def test_batch_caps_and_retries(self):
        with TemporaryDirectory() as temp:
            source = Path(temp) / "cards.ndjson"
            source.write_text("\n".join(json.dumps(card(i)) for i in range(76)) + "\n\n")
            self.assertEqual([len(json.loads(page)) for page in pages(source)], [75, 1])

        connection = Mock()
        connection.getresponse.side_effect = [OSError("test disconnect"), Mock(status=503, **{"read.return_value": b""}),
            Mock(status=200, **{"read.return_value": b'{"success":true,"result":[{"success":true}]}'})]
        with patch("live.time.sleep") as sleep:
            self.assertEqual(query(connection, "/query", {}, FILL, "[]"), [])
        self.assertEqual(connection.close.call_count, 2)
        self.assertEqual(connection.request.call_count, 3)
        self.assertEqual([call.args for call in sleep.call_args_list], [(1,), (2,)])

    def test_fills_only_matching_missing_rows_and_checks_readiness(self):
        database = sqlite3.connect(":memory:")
        self.addCleanup(database.close)
        migrations = Path(__file__).resolve().parents[2] / "web/d1/search"
        for migration in sorted(migrations.glob("*.sql")):
            database.executescript(migration.read_text())
        legacy = """INSERT INTO search_documents
          (id, accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains, card)
          VALUES (?, '2026-12-04T00:00:00.000000Z', ?, '', 'Searchable abstract', 'sample-key', 1, '[]', '[]', '[]', ?)"""
        database.executemany(legacy, [(card(1)["id"], "Original", None), (card(2)["id"], "Original", '{"newer":true}'),
                                     (card(4)["id"], "Updated", None)])
        def state():
            return database.execute(STATE).fetchone()

        initial = json.dumps([card(i) for i in range(1, 5)])
        database.execute(FILL, (initial,))
        database.execute(FILL, (initial,))
        self.assertEqual(state(), (0, 1))
        self.assertEqual(database.execute("SELECT count(*) FROM search_documents").fetchone()[0], 3)
        self.assertEqual(database.execute("SELECT card FROM search_documents WHERE id=?", (card(2)["id"],)).fetchone()[0], '{"newer":true}')
        self.assertEqual(database.execute("SELECT count(*) FROM search_terms WHERE search_terms MATCH 'seedword'").fetchone()[0], 1)

        now = int(time.time() * 1000)
        database.execute("UPDATE search_sync SET ready = 1, last_synced_at = ?, lease_until = ?", (now, now + 60000))
        database.execute("UPDATE search_edge_state SET projection_started = 1, graph_refreshed_at = ?, policy_observed_at = ?", (now, now))
        database.execute(PROMOTE, ("0",))
        self.assertEqual(state(), (0, 1))
        database.execute(FILL, (json.dumps([card(4, title="Updated")]),))
        database.execute(PROMOTE, ("0",))
        self.assertEqual(state(), (0, 0), "an active journal lease blocks promotion")
        database.execute("UPDATE search_sync SET lease_until = 0")
        database.execute("UPDATE search_edge_state SET policy_observed_at = ?", (now - 300000,))
        database.execute(PROMOTE, ("0",))
        self.assertEqual(state(), (0, 0), "stale moderation blocks promotion")
        database.execute("UPDATE search_edge_state SET policy_observed_at = ?", (now,))
        database.execute(PROMOTE, ("1",))
        self.assertEqual(state(), (0, 0), "a different broad moderation generation blocks promotion")
        database.execute(PROMOTE, ("0",))
        self.assertEqual(state(), (1, 0))


if __name__ == "__main__":
    unittest.main()
