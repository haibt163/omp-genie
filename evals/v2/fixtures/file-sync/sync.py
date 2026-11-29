import os
import shutil


def target(root, name):
    return os.path.join(root, name)


def copy_one(root, name, dest):
    src = target(root, name)
    dst = target(dest, name)
    with open(src, "rb") as reader, open(dst, "wb") as writer:
        writer.write(reader.read())


def run(root, dest):
    for name in os.listdir(root):
        try:
            copy_one(root, name, dest)
        except OSError:
            pass

