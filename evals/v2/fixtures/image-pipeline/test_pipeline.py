from pipeline import resize
from PIL import Image

def test_resize():
    assert resize(Image.new("RGB", (10, 10)), (5, 5)).size == (5, 5)

