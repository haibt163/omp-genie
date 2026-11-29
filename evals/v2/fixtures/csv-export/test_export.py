from export import dedupe

def test_dedupe():
    assert dedupe([{"a": 1}, {"a": 1}]) == [{"a": 1}]

