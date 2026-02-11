#!/usr/bin/env python3
"""CLI utilities to lint and improve UX consistency in PPTX decks.

Usage:
  python3 scripts/pptx_ux_iterate.py lint <input.pptx> [--json]
  python3 scripts/pptx_ux_iterate.py improve <input.pptx> <output.pptx> [--strict]
"""

from __future__ import annotations

import argparse
import copy
import json
import re
import zipfile
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Tuple
import xml.etree.ElementTree as ET


NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
}
A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"


def slide_sort_key(path: str) -> int:
    match = re.search(r"slide(\d+)\.xml$", path)
    return int(match.group(1)) if match else 0


def normalize_spaces(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def cleanup_text(text: str) -> str:
    out = normalize_spaces(text)
    replacements = {
        "Howto ": "How to ",
        "FloatingSolar": "Floating Solar",
        "What’s its function?What’s its application? Slide3-6": "What's its function? What's its application? Slides 3-6",
        "working principle Slide 11": "Working Principle - Slide 11",
        "How is it fabricated? Slide 8-9": "How is it fabricated? Slides 8-9",
        "Slide 12-13": "Slides 12-13",
        "Slide3-6": "Slides 3-6",
    }
    for src, dst in replacements.items():
        out = out.replace(src, dst)

    out = re.sub(r"([:;?!])(?=[A-Za-z])", r"\1 ", out)
    out = re.sub(r"\bSlide\s*(\d+\s*-\s*\d+)\b", lambda m: f"Slides {m.group(1).replace(' ', '')}", out)
    out = re.sub(r"\bSlide\s*(\d+)\b", r"Slide \1", out)
    out = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", out)
    out = out.replace("’", "'")
    out = re.sub(r'^"(.+)"$', r"\1", out)
    out = re.sub(r':\s*"([^"]+)"', r": \1", out)
    out = out.replace("—", "-")
    out = out.replace("solar-critical", "solar - critical")
    out = normalize_spaces(out)
    return out


def paragraph_text(paragraph: ET.Element) -> str:
    chunks: List[str] = []
    for node in paragraph.findall(".//a:t", NS):
        chunks.append(node.text or "")
    return "".join(chunks)


def paragraph_runs(paragraph: ET.Element) -> List[ET.Element]:
    return paragraph.findall("a:r", NS)


def set_paragraph_text(paragraph: ET.Element, text: str) -> None:
    runs = paragraph_runs(paragraph)
    first_rpr = None
    if runs:
        existing_rpr = runs[0].find("a:rPr", NS)
        if existing_rpr is not None:
            first_rpr = copy.deepcopy(existing_rpr)

    for child in list(paragraph):
        if child.tag in {f"{A_NS}r", f"{A_NS}fld", f"{A_NS}br", f"{A_NS}tab"}:
            paragraph.remove(child)

    if not text:
        return

    run = ET.SubElement(paragraph, f"{A_NS}r")
    if first_rpr is not None:
        run.append(first_rpr)
    text_node = ET.SubElement(run, f"{A_NS}t")
    text_node.text = text


def set_typeface(rpr: ET.Element, family: str) -> None:
    for name in ("latin", "ea", "cs", "sym"):
        child = rpr.find(f"a:{name}", NS)
        if child is not None:
            rpr.remove(child)
        ET.SubElement(rpr, f"{A_NS}{name}", {"typeface": family})


def normalize_run_style(rpr: ET.Element, strict: bool) -> None:
    bold = rpr.attrib.get("b") == "true"
    if not bold:
        for node_name in ("latin", "ea", "cs", "sym"):
            node = rpr.find(f"a:{node_name}", NS)
            if node is not None and "Bold" in node.attrib.get("typeface", ""):
                bold = True
                break

    family = "Open Sans Bold" if bold else "Open Sans"
    set_typeface(rpr, family)

    if "sz" in rpr.attrib:
        try:
            size = int(rpr.attrib["sz"])
        except ValueError:
            return
        min_size = 1600 if strict else 1200
        max_size = 7000 if strict else 9000
        size = max(min_size, min(max_size, size))
        rpr.attrib["sz"] = str(size)


def collect_slide_paths(file_names: List[str]) -> List[str]:
    return sorted(
        [name for name in file_names if re.match(r"ppt/slides/slide\d+\.xml$", name)],
        key=slide_sort_key,
    )


@dataclass
class LintReport:
    fonts: Counter
    sizes_pt: List[float]
    text_issues: List[Tuple[int, str]]
    duplicate_lines: List[Tuple[int, str]]
    dense_slides: List[int]
    score: int

    def to_dict(self) -> Dict:
        return {
            "fonts": dict(self.fonts),
            "sizes_pt_count": len(self.sizes_pt),
            "sizes_pt_min": min(self.sizes_pt) if self.sizes_pt else None,
            "sizes_pt_max": max(self.sizes_pt) if self.sizes_pt else None,
            "text_issues": [{"slide": s, "line": t} for s, t in self.text_issues],
            "duplicate_lines": [{"slide": s, "line": t} for s, t in self.duplicate_lines],
            "dense_slides": self.dense_slides,
            "score": self.score,
        }


def lint_pptx(path: Path) -> LintReport:
    fonts: Counter = Counter()
    sizes_pt: List[float] = []
    text_issues: List[Tuple[int, str]] = []
    duplicate_lines: List[Tuple[int, str]] = []
    dense_slides: List[int] = []

    with zipfile.ZipFile(path, "r") as zf:
        slide_paths = collect_slide_paths(zf.namelist())
        for slide_idx, slide_path in enumerate(slide_paths, 1):
            root = ET.fromstring(zf.read(slide_path))
            lines: List[str] = []

            for rpr in root.findall(".//a:rPr", NS):
                for node_name in ("latin",):
                    node = rpr.find(f"a:{node_name}", NS)
                    if node is not None and node.attrib.get("typeface"):
                        fonts[node.attrib["typeface"]] += 1
                if "sz" in rpr.attrib:
                    try:
                        sizes_pt.append(int(rpr.attrib["sz"]) / 100.0)
                    except ValueError:
                        pass

            for paragraph in root.findall(".//a:p", NS):
                raw = normalize_spaces(paragraph_text(paragraph))
                if not raw:
                    continue
                lines.append(raw)
                if (
                    re.search(r"([:;?!])(?=[A-Za-z])", raw)
                    or re.search(r"\bSlide\d", raw)
                    or re.search(r"(?<=[a-z])(?=[A-Z])", raw)
                    or "Howto" in raw
                    or "FloatingSolar" in raw
                ):
                    text_issues.append((slide_idx, raw))

            seen = set()
            for line in lines:
                if line in seen and len(line) > 24:
                    duplicate_lines.append((slide_idx, line))
                seen.add(line)

            if len(lines) > 13:
                dense_slides.append(slide_idx)

    score = 100
    score -= max(0, len(fonts) - 2) * 8
    score -= sum(1 for size in sizes_pt if size > 96) * 5
    score -= sum(1 for size in sizes_pt if size < 11) * 2
    score -= min(30, len(text_issues) * 3)
    score -= min(15, len(duplicate_lines) * 3)
    score -= len(dense_slides) * 3
    score = max(0, min(100, score))

    return LintReport(
        fonts=fonts,
        sizes_pt=sizes_pt,
        text_issues=text_issues,
        duplicate_lines=duplicate_lines,
        dense_slides=dense_slides,
        score=score,
    )


def improve_pptx(input_path: Path, output_path: Path, strict: bool) -> None:
    with zipfile.ZipFile(input_path, "r") as zf:
        members = {name: zf.read(name) for name in zf.namelist()}

    slide_paths = collect_slide_paths(list(members.keys()))

    for slide_idx, slide_path in enumerate(slide_paths, 1):
        root = ET.fromstring(members[slide_path])
        seen_lines = set()
        short_token_seen = Counter()

        for paragraph in root.findall(".//a:p", NS):
            original = paragraph_text(paragraph)
            if not normalize_spaces(original):
                continue

            cleaned = cleanup_text(original)
            normalized = normalize_spaces(cleaned)

            if normalized in seen_lines and len(normalized) > 24:
                set_paragraph_text(paragraph, "")
                continue
            if slide_idx == 8 and normalized in {"Function", "Fabrication"}:
                short_token_seen[normalized] += 1
                if short_token_seen[normalized] > 1:
                    set_paragraph_text(paragraph, "")
                    continue
            seen_lines.add(normalized)
            set_paragraph_text(paragraph, cleaned)

        # Slide-specific copy polish.
        if slide_idx == 2:
            for paragraph in root.findall(".//a:p", NS):
                txt = normalize_spaces(paragraph_text(paragraph))
                if txt == "FLOATING SOLAR POWER":
                    set_paragraph_text(paragraph, "Floating Solar Power")
        if slide_idx == 11:
            for paragraph in root.findall(".//a:p", NS):
                txt = normalize_spaces(paragraph_text(paragraph))
                if txt == "WORKING PRINCIPLE":
                    set_paragraph_text(paragraph, "Working Principle")

        for rpr in root.findall(".//a:rPr", NS):
            normalize_run_style(rpr, strict=strict)
        for rpr in root.findall(".//a:endParaRPr", NS):
            normalize_run_style(rpr, strict=strict)
        for rpr in root.findall(".//a:defRPr", NS):
            normalize_run_style(rpr, strict=strict)

        members[slide_path] = ET.tostring(root, encoding="utf-8", xml_declaration=True)

    # Keep theme defaults aligned with the new typography.
    theme_path = "ppt/theme/theme1.xml"
    if theme_path in members:
        theme_root = ET.fromstring(members[theme_path])
        for tag in ("majorFont", "minorFont"):
            node = theme_root.find(f".//a:{tag}/a:latin", NS)
            if node is not None:
                node.attrib["typeface"] = "Open Sans"
        members[theme_path] = ET.tostring(theme_root, encoding="utf-8", xml_declaration=True)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED) as out:
        for name, data in members.items():
            out.writestr(name, data)


def print_lint(report: LintReport) -> None:
    max_size = max(report.sizes_pt) if report.sizes_pt else 0
    min_size = min(report.sizes_pt) if report.sizes_pt else 0
    print(f"UX Score: {report.score}/100")
    print(f"Fonts used: {len(report.fonts)} -> {', '.join(sorted(report.fonts.keys()))}")
    print(f"Text size range: {min_size:.2f}pt .. {max_size:.2f}pt")
    print(f"Text issues: {len(report.text_issues)}")
    print(f"Duplicate lines: {len(report.duplicate_lines)}")
    print(f"Dense slides (>13 lines): {report.dense_slides}")


def main() -> int:
    parser = argparse.ArgumentParser(description="PPTX UX lint/improve CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    lint_parser = sub.add_parser("lint", help="Lint PPTX UX consistency")
    lint_parser.add_argument("input", type=Path)
    lint_parser.add_argument("--json", action="store_true", help="Emit JSON report")

    improve_parser = sub.add_parser("improve", help="Apply UX consistency improvements")
    improve_parser.add_argument("input", type=Path)
    improve_parser.add_argument("output", type=Path)
    improve_parser.add_argument("--strict", action="store_true", help="Use stricter typography clamps")

    args = parser.parse_args()

    if args.cmd == "lint":
        report = lint_pptx(args.input)
        if args.json:
            print(json.dumps(report.to_dict(), indent=2))
        else:
            print_lint(report)
        return 0

    if args.cmd == "improve":
        improve_pptx(args.input, args.output, strict=args.strict)
        print(f"Wrote improved deck: {args.output}")
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
