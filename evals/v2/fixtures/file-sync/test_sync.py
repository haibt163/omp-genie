from sync import target

def test_target():
    assert target("/tmp", "a.txt") == "/tmp/a.txt"

