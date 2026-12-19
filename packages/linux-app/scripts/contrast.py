#!/usr/bin/env python3
import sys
from collections import Counter, defaultdict

MINIMUM = 4.5


def read_ppm(path):
    with open(path, "rb") as image:
        data = image.read()
    fields, position = [], 0
    while len(fields) < 4:
        while data[position : position + 1].isspace():
            position += 1
        if data[position : position + 1] == b"#":
            position = data.index(b"\n", position)
            continue
        end = position
        while not data[end : end + 1].isspace():
            end += 1
        fields.append(data[position:end])
        position = end
    if fields[0] != b"P6" or fields[3] != b"255":
        sys.exit(f"{path} is not an 8-bit binary PPM")
    return int(fields[1]), int(fields[2]), data[position + 1 :]


def channel(value):
    value /= 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def luminance(pixel):
    red, green, blue = (channel(value) for value in pixel)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def ratio(first, second):
    lighter, darker = sorted((luminance(first), luminance(second)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def pixels_in(width, data, left, top, right, bottom):
    for row in range(top, bottom):
        start = (row * width + left) * 3
        line = data[start : start + (right - left) * 3]
        yield from zip(line[0::3], line[1::3], line[2::3])


def measure(width, height, shown, hidden, x, y, w, h):
    left, top, right, bottom = max(x, 0), max(y, 0), min(x + w, width), min(y + h, height)
    if right <= left or bottom <= top:
        return None
    pairs = list(zip(pixels_in(width, shown, left, top, right, bottom), pixels_in(width, hidden, left, top, right, bottom)))
    glyphs_by_background = defaultdict(list)
    for over, under in pairs:
        if over != under:
            glyphs_by_background[under].append(over)
    if not glyphs_by_background:
        background = Counter(under for _, under in pairs).most_common(1)[0][0]
        return 1.0, background, background
    measured = []
    for background, glyphs in glyphs_by_background.items():
        text = max(glyphs, key=lambda colour: ratio(colour, background))
        measured.append((ratio(text, background), background, text))
    return min(measured)


def main():
    if len(sys.argv) != 4:
        sys.exit("usage: contrast.py <screenshot.ppm> <screenshot-with-the-text-hidden.ppm> <secondary-text report>")
    width, height, shown = read_ppm(sys.argv[1])
    hidden_width, hidden_height, hidden = read_ppm(sys.argv[2])
    if (hidden_width, hidden_height) != (width, height):
        sys.exit("the screenshots differ in size")
    lowest = None
    with open(sys.argv[3], encoding="utf-8") as report:
        for line in report:
            x, y, w, h, classes, text = line.rstrip("\n").split(" ", 5)
            measured = measure(width, height, shown, hidden, int(x), int(y), int(w), int(h))
            if measured is None:
                continue
            value, background, colour = measured
            lowest = value if lowest is None else min(lowest, value)
            print(f"{value:5.2f}:1 {'#%02x%02x%02x' % colour} on {'#%02x%02x%02x' % background} {classes} {text[:60]!r}")
    if lowest is None:
        sys.exit("no secondary text was measured")
    print(f"lowest {lowest:.2f}:1")
    if lowest < MINIMUM:
        sys.exit(f"secondary text is below {MINIMUM}:1")


main()
