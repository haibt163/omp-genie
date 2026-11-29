import csv
import sys
from datetime import datetime


def dedupe(rows):
    unique = []
    for row in rows:
        if row not in unique:  # O(n^2)
            unique.append(row)
    return unique


def write(rows, path):
    with open(path, "w", newline="") as handle:
        writer = csv.writer(handle, quoting=csv.QUOTE_MINIMAL)
        for row in rows:
            writer.writerow([row["name"], row["note"], row["amount"]])  # note is user input


def stamp():
    return datetime.now().isoformat()  # naive local time


def main():
    rows = list(csv.DictReader(open(sys.argv[1])))
    write(dedupe(rows), "out.csv")
    print(stamp())


if __name__ == "__main__":
    main()

