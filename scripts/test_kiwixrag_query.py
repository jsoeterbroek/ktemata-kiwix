import io
import json
import sys
import tempfile
import types
import unittest
from argparse import Namespace
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kiwixrag_query


class FakeVectorStore:
    live = 0
    max_live = 0
    created = 0
    closed = 0

    @classmethod
    def reset(cls):
        cls.live = cls.max_live = cls.created = cls.closed = 0

    def __init__(self, zim):
        self.zim = zim
        self.closed = False
        self.client = self
        self.collection = self
        type(self).created += 1
        type(self).live += 1
        type(self).max_live = max(type(self).max_live, type(self).live)

    def get_collection_size(self):
        assert not self.closed
        return 1

    def query(self, **_kwargs):
        assert not self.closed
        if self.zim.endswith("bad.zim"):
            raise RuntimeError("injected query failure")
        return {
            "documents": [[f"text from {self.zim}"]],
            "metadatas": [[{"article_title": "Title", "href": "A/Start"}]],
            "distances": [[0.25]],
        }

    def close(self):
        assert not self.closed, "client closed twice"
        self.closed = True
        type(self).closed += 1
        type(self).live -= 1


def get_index_path(zim):
    return str(Path(zim).with_suffix(".index"))


def generate_embedding(_question, is_query):
    assert is_query
    return [0.1, 0.2]


class QueryResourceTests(unittest.TestCase):
    def setUp(self):
        FakeVectorStore.reset()
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def make_zims(self, count, bad=False):
        zims = []
        for index in range(count):
            name = "bad.zim" if bad and index == 1 else f"book-{index}.zim"
            zim = self.root / name
            zim.touch()
            index_dir = Path(get_index_path(str(zim)))
            index_dir.mkdir()
            (index_dir / "metadata.json").write_text("{}")
            zims.append(str(zim))
        return zims

    def run_main(self, zims, status=False):
        vector_store = types.ModuleType("kiwix_chat.rag.vector_store")
        vector_store.VectorStore = FakeVectorStore
        vector_store.get_index_path = get_index_path
        embeddings = types.ModuleType("kiwix_chat.rag.embeddings")
        embeddings.generate_embedding = generate_embedding
        kiwix_chat = types.ModuleType("kiwix_chat")
        kiwix_chat.__path__ = []
        rag = types.ModuleType("kiwix_chat.rag")
        rag.__path__ = []
        modules = {
            "kiwix_chat": kiwix_chat,
            "kiwix_chat.rag": rag,
            "kiwix_chat.rag.vector_store": vector_store,
            "kiwix_chat.rag.embeddings": embeddings,
        }
        args = Namespace(
            zim=zims,
            question="" if status else "question",
            top=5,
            status=status,
            json=True,
        )
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            patch.dict(sys.modules, modules),
            patch.object(kiwixrag_query, "parse_args", return_value=args),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            result = kiwixrag_query.main()
        return result, stdout.getvalue(), stderr.getvalue()

    def test_many_archives_have_only_one_open_client_at_a_time(self):
        zims = self.make_zims(40)
        result, stdout, _stderr = self.run_main(zims)
        self.assertEqual(result, 0)
        self.assertEqual(len(json.loads(stdout)["chunks"]), 5)
        self.assertEqual(FakeVectorStore.created, 40)
        self.assertEqual(FakeVectorStore.closed, 40)
        self.assertEqual(FakeVectorStore.max_live, 1)
        self.assertEqual(FakeVectorStore.live, 0)

    def test_status_closes_its_client(self):
        zims = self.make_zims(1)
        result, stdout, _stderr = self.run_main(zims, status=True)
        self.assertEqual(result, 0)
        self.assertEqual(json.loads(stdout)["chunks"], 1)
        self.assertEqual(FakeVectorStore.closed, 1)
        self.assertEqual(FakeVectorStore.live, 0)

    def test_query_failure_still_closes_current_client(self):
        zims = self.make_zims(3, bad=True)
        with self.assertRaisesRegex(SystemExit, "1"):
            self.run_main(zims)
        self.assertEqual(FakeVectorStore.created, 2)
        self.assertEqual(FakeVectorStore.closed, 2)
        self.assertEqual(FakeVectorStore.live, 0)


if __name__ == "__main__":
    unittest.main()
