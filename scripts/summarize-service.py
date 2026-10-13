#!/usr/bin/env python3
"""Summarize sorted, successful-request samples; keep business rejections separate."""
import collections, json, math, sys
from pathlib import Path

def percentile(values, p):
    ordered = sorted(values)
    return round(ordered[max(0, math.ceil(len(ordered) * p) - 1)], 3) if ordered else None

folder = Path(sys.argv[1] if len(sys.argv) > 1 else 'docs/evidence/service-v1-2026-10-12/mixed')
result = {'percentileMethod': 'nearest rank on sorted samples; successful requests only', 'warmupExcluded': 0, 'runs': []}
for number in (1, 2, 3):
    source = json.loads((folder / f'run-{number}.json').read_text())
    samples = source['samples']
    grouped = []
    for concurrency in sorted({row['concurrency'] for row in samples}):
        for operation in sorted({row['operation'] for row in samples}):
            selected = [row for row in samples if row['concurrency'] == concurrency and row['operation'] == operation]
            good = [row['durationMs'] for row in selected if row['outcome'] == 'success']
            grouped.append({'concurrency': concurrency, 'operation': operation, 'attempts': len(selected), 'outcomes': dict(collections.Counter(row['outcome'] for row in selected)), 'successP50ms': percentile(good, .5), 'successP95ms': percentile(good, .95), 'successMaxMs': max(good) if good else None})
    result['runs'].append({'run': number, 'raw': f'run-{number}.json', 'countsBefore': source['countsBefore'], 'outcomes': dict(collections.Counter(row['outcome'] for row in samples)), 'stageDurations': source['stageDurations'], 'lockSampleCount': len(source['lockSamples']), 'maxObservedLockWaiters': max((s['lockWaiters'] for s in source['lockSamples']), default=0), 'operations': grouped})
(folder / 'summary.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({'runs': len(result['runs']), 'outcomes': [run['outcomes'] for run in result['runs']]}, ensure_ascii=False))
