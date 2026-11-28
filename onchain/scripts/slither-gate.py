#!/usr/bin/env python3
"""Fails when Slither reports a High finding that docs/STATIC_ANALYSIS.md has not triaged.

Reads the JSON reports onchain/scripts/slither.sh wrote (default onchain/slither/) and the triage
in onchain/slither-triage.json, where each accepted High is named by its detector, file and
function. A High at any other place fails, so a new finding of an accepted detector still fails.
Medium and lower findings are printed, not gated: each is triaged by hand in docs/STATIC_ANALYSIS.md.

Usage: python3 onchain/scripts/slither-gate.py [report-dir] [triage-file]
"""
import glob
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
reports = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "onchain", "slither")
triage_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "onchain", "slither-triage.json")


def place(item):
    """(file, function) of a finding: its first function element, or the function of its first node."""
    for element in item.get("elements", []):
        mapping = element.get("source_mapping", {})
        if element.get("type") == "function":
            return mapping.get("filename_relative"), element.get("name")
        parent = element.get("type_specific_fields", {}).get("parent", {})
        if element.get("type") == "node" and parent.get("type") == "function":
            return mapping.get("filename_relative"), parent.get("name")
    first = (item.get("elements") or [{}])[0]
    return first.get("source_mapping", {}).get("filename_relative"), first.get("name")


triage = json.load(open(triage_path))
accepted = {(entry["check"], entry["file"], entry["function"]): entry for entry in triage["high"]}
paths = sorted(glob.glob(os.path.join(reports, "*.json")))
if not paths:
    sys.exit(f"No Slither reports in {reports}: run onchain/scripts/slither.sh first.")

findings = {}
for path in paths:
    report = json.load(open(path))
    if not report.get("success"):
        sys.exit(f"{path}: Slither failed: {report.get('error')}")
    for item in report["results"].get("detectors", []):
        findings[item["id"]] = item

open_highs, matched = [], set()
for item in findings.values():
    if item["impact"] != "High":
        continue
    key = (item["check"], *place(item))
    if key in accepted:
        matched.add(key)
    else:
        open_highs.append((key, item["description"].strip().splitlines()[0]))

highs = sum(1 for item in findings.values() if item["impact"] == "High")
print(f"{len(findings)} findings, {highs} High: {highs - len(open_highs)} triaged, {len(open_highs)} open")
for key in sorted(set(accepted) - matched):
    print(f"  note: triage entry no longer reported: {' '.join(key)}")
for key, description in open_highs:
    print(f"::error file={key[1]}::Untriaged High finding {key[0]} in {key[2]}: {description}")
sys.exit(1 if open_highs else 0)
