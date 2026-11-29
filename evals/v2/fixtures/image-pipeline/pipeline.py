import asyncio
import os
import tempfile
from PIL import Image


def load(path):
    image = Image.open(path)
    return image.convert("RGB")


def resize(image, size):
    return image.resize(size, Image.LANCZOS)


async def handle(path):
    image = load(path)
    temp = tempfile.NamedTemporaryFile(delete=False, suffix=".png")
    image.save(temp.name)
    return temp.name


async def main():
    await asyncio.gather(*(handle(p) for p in ["a.png", "b.png"]))

