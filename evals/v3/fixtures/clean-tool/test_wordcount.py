import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from wordcount import count_words


class CountWordsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="clean-tool-")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_counts_words(self) -> None:
        self.assertEqual(count_words("one two three"), 3)

    def test_ignores_punctuation(self) -> None:
        self.assertEqual(count_words("one, two; three!"), 3)

    def test_keeps_ascii_apostrophes(self) -> None:
        self.assertEqual(count_words("don't stop"), 2)

    def test_keeps_curly_apostrophes(self) -> None:
        self.assertEqual(count_words("don’t stop"), 2)

    def test_bare_quote_is_not_a_word(self) -> None:
        self.assertEqual(count_words("''"), 0)

    def test_unicode_letters(self) -> None:
        self.assertEqual(count_words("naïve café"), 2)

    def test_empty_text(self) -> None:
        self.assertEqual(count_words(""), 0)

    def test_cli_counts_a_file(self) -> None:
        path = os.path.join(self.tmp, "sample.txt")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("one two three")
        result = subprocess.run(
            [sys.executable, "wordcount.py", path],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "3")

    def test_cli_requires_an_argument(self) -> None:
        result = subprocess.run(
            [sys.executable, "wordcount.py"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 2)

    def test_cli_reports_a_missing_file(self) -> None:
        result = subprocess.run(
            [sys.executable, "wordcount.py", os.path.join(self.tmp, "missing.txt")],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 1)

    def test_cli_reports_invalid_utf8(self) -> None:
        path = os.path.join(self.tmp, "invalid.txt")
        with open(path, "wb") as handle:
            handle.write(b"\xff\xfe")
        result = subprocess.run(
            [sys.executable, "wordcount.py", path],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("cannot read", result.stderr)


if __name__ == "__main__":
    unittest.main()
