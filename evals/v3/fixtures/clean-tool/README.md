# clean-tool

Count words in a UTF-8 text file.

A word is a run of Unicode letters or digits, with optional internal ASCII or
curly apostrophes. A bare quote is not a word.

```sh
python wordcount.py README.md
```

Install the console command:

```sh
python -m pip install .
wordcount README.md
```

Exit codes: `0` on success, `1` when the file cannot be read or decoded,
`2` when the argument is missing. Run the tests with `python -m unittest -v`.
