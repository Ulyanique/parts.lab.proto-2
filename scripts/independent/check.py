#!/usr/bin/env python3
"""
Независимая проверка тел деталей: trimesh + python-fcl, без Three.js и без нашего ядра.

Метод proto-1 (docs/exchange/parts-proto-1-*.md), дополненный двумя проверками, которых там
не было: глубина проникновения (касание ≠ врезание) и вложенность тела в тело (поверхностный
FCL-тест её не видит — ограничение, явно отмеченное proto-1).

  python3 -m venv /tmp/labs-venv
  /tmp/labs-venv/bin/pip install numpy==1.26.4 scipy==1.15.3 trimesh==4.12.2 python-fcl==0.7.0.11 rtree==1.4.1
  npx tsx scripts/independent/dump-meshes.mts          # → .scratch/independent/*.json
  /tmp/labs-venv/bin/python scripts/independent/check.py [.scratch/independent]

Код выхода 1 — контроль не сработал, тело не замкнуто или тела врезаются глубже допуска.
Не production-зависимость: окружение временное (/tmp), в package.json не входит.
"""
from __future__ import annotations

import itertools
import json
import re
import sys
from pathlib import Path

import fcl
import numpy as np
import trimesh

# Касание тел качения с дорожкой в модели номинальное (нулевой зазор), а сетки — вписанные
# многогранники: вогнутая дорожка выступает внутрь на хордовую погрешность R·(1 − cos(Δθ/2)).
# Для шарика 6205 это 3,97·(1 − cos 2,5°) ≈ 3,8 мкм — ровно столько и измерено. Допуск —
# 0,5 % размера меньшего тела пары (не меньше 1 мкм): шум тесселяции 72 сегментов проходит,
# ошибка моделирования (карман сепаратора меньше шарика — 3 % Dw) — нет.
PENETRATION_REL_TOL = 5e-3
PENETRATION_MIN_MM = 1e-3
SAMPLE = 256  # вершин на тело для вложенности и глубины


def body_mesh(pos: list[float], idx: list[int]) -> trimesh.Trimesh:
    v = np.asarray(pos, dtype=np.float64).reshape(-1, 3)
    f = np.asarray(idx, dtype=np.int64).reshape(-1, 3)
    # process=True объединяет вершины с одинаковыми координатами (швы нормалей), без ремонта
    return trimesh.Trimesh(vertices=v, faces=f, process=True, validate=False)


def fcl_obj(m: trimesh.Trimesh) -> fcl.CollisionObject:
    bvh = fcl.BVHModel()
    bvh.beginModel(len(m.vertices), len(m.faces))
    bvh.addSubModel(m.vertices, m.faces)
    bvh.endModel()
    return fcl.CollisionObject(bvh, fcl.Transform())


def body_report(m: trimesh.Trimesh) -> dict:
    areas = m.area_faces
    return {
        "faces": int(len(m.faces)),
        "watertight": bool(m.is_watertight),
        "winding": bool(m.is_winding_consistent),
        "is_volume": bool(m.is_volume),
        "volume": float(m.volume),
        "shells": int(m.body_count),
        "degenerate": int((areas < 1e-12).sum()),
    }


def sample(m: trimesh.Trimesh, rng: np.random.Generator) -> np.ndarray:
    v = m.vertices
    return v if len(v) <= SAMPLE else v[rng.choice(len(v), SAMPLE, replace=False)]


def pair_report(a: trimesh.Trimesh, b: trimesh.Trimesh, oa, ob, rng) -> dict:
    req = fcl.CollisionRequest(num_max_contacts=1, enable_contact=False)
    hit = fcl.collide(oa, ob, req, fcl.CollisionResult()) > 0
    dres = fcl.DistanceResult()
    dist = 0.0 if hit else float(fcl.distance(oa, ob, fcl.DistanceRequest(), dres))
    # глубина: насколько вершины одного тела уходят внутрь другого (signed_distance > 0 — внутри).
    # Оценка снизу по выборке вершин; для касания шарика с дорожкой ≈ 0.
    depth = 0.0
    nested = False
    if hit or dist < 1e-6:
        for x, y in ((a, b), (b, a)):
            pts = sample(x, rng)
            # знак signed_distance у trimesh ненадёжен у острых кромок (точка снаружи под фаской
            # получает «+3 мм»): глубину берём только у точек, которые лучевой тест считает внутренними
            inside = y.contains(pts)
            if inside.any():
                depth = max(depth, float(np.abs(trimesh.proximity.signed_distance(y, pts[inside])).max()))
    else:
        # вложенность без пересечения поверхностей: все вершины одного тела внутри другого
        for x, y in ((a, b), (b, a)):
            if y.is_volume and bool(y.contains(sample(x, rng)[:16]).all()):
                nested = True
    tol = max(PENETRATION_MIN_MM, PENETRATION_REL_TOL * min(a.extents.max(), b.extents.max()))
    return {"surface_hit": bool(hit), "distance": dist, "depth": depth, "tol": tol, "nested": nested}


def controls() -> list[str]:
    """Контрольные случаи: проверка обязана их различать, иначе её выводам нельзя верить."""
    rng = np.random.default_rng(1)
    box = lambda c, s: trimesh.creation.box(extents=[s] * 3).apply_translation(c)  # noqa: E731
    cases = {
        "overlap": (box([0, 0, 0], 2), box([1.5, 0.5, 0.5], 2)),
        "apart": (box([0, 0, 0], 2), box([3, 0, 0], 2)),
        "touch": (box([0, 0, 0], 2), box([2, 0, 0], 2)),
        "nested": (box([0, 0, 0], 4), box([0, 0, 0], 1)),
    }
    r = {k: pair_report(a, b, fcl_obj(a), fcl_obj(b), rng) for k, (a, b) in cases.items()}
    fail = []
    if not (r["overlap"]["surface_hit"] and r["overlap"]["depth"] > 0.4):
        fail.append(f"overlap не найден: {r['overlap']}")
    if r["apart"]["surface_hit"] or abs(r["apart"]["distance"] - 1) > 1e-6:
        fail.append(f"apart: ожидалось расстояние 1: {r['apart']}")
    if r["touch"]["depth"] > 1e-6 or r["touch"]["distance"] > 1e-9:
        fail.append(f"touch: ожидалось касание без глубины: {r['touch']}")
    if not r["nested"]["nested"]:
        fail.append(f"nested не найден: {r['nested']}")
    inv = trimesh.creation.box(extents=[1, 1, 1])
    inv.invert()
    if body_report(inv)["volume"] >= 0:
        fail.append("вывернутая коробка дала положительный объём")
    return fail


def declared(name: str) -> int:
    """Тело «Защитные шайбы (2 шт.)» — намеренно две оболочки; то же соглашение, что в tests/catalog.test.ts."""
    m = re.search(r"\((\d+) шт\.\)", name)
    return int(m.group(1)) if m else 1


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else ".scratch/independent")
    print(f"trimesh {trimesh.__version__} · python-fcl · numpy {np.__version__}")
    fail = controls()
    print("контроль: " + ("ok (overlap, apart, touch, nested, inverted)" if not fail else "; ".join(fail)))
    rng = np.random.default_rng(0x51A7C0DE)
    report = []
    for item in json.loads((root / "index.json").read_text()):
        data = json.loads((root / item["file"]).read_text())
        meshes = [body_mesh(b["pos"], b["idx"]) for b in data["bodies"]]
        names = [b["name"] for b in data["bodies"]]
        bodies = [body_report(m) for m in meshes]
        objs = [fcl_obj(m) for m in meshes]
        pairs = []
        for i, j in itertools.combinations(range(len(meshes)), 2):
            p = pair_report(meshes[i], meshes[j], objs[i], objs[j], rng)
            pairs.append({"a": names[i], "b": names[j], **p})
        bad_bodies = [
            f"{n}: {b}" for n, b in zip(names, bodies)
            if not (b["watertight"] and b["winding"] and b["is_volume"] and b["volume"] > 0 and b["shells"] == declared(n))
        ]
        deep = [p for p in pairs if p["depth"] > p["tol"] or p["nested"]]
        touch = [p for p in pairs if (p["surface_hit"] or p["distance"] < 1e-6) and p["depth"] <= p["tol"]]
        worst = max((p["depth"] / p["tol"] for p in touch), default=0.0)
        gaps = [p["distance"] for p in pairs if not p["surface_hit"] and p["distance"] >= 1e-6]
        vol = sum(b["volume"] for b in bodies)
        print(
            f"{item['spec']:44} тел {len(meshes):2} · замкнуты {len(meshes) - len(bad_bodies):2}/{len(meshes)}"
            f" · объём Σ {vol:10.2f} (ядро {data['volume']:10.2f}) · касаний {len(touch):2}"
            f" (глубина ≤ {worst:.0%} допуска) · врезаний {len(deep)}"
            f" · мин. зазор {min(gaps) if gaps else float('nan'):.4f} мм"
        )
        for b in bad_bodies:
            print(f"    тело: {b}")
            fail.append(f"{item['spec']} {b}")
        for p in deep:
            print(f"    врезание: {p['a']} × {p['b']}: глубина {p['depth']:.4f} мм (допуск {p['tol']:.4f}), вложено={p['nested']}")
            fail.append(f"{item['spec']} {p['a']} × {p['b']}")
        if abs(vol - data["volume"]) > 1e-3 * max(1.0, data["volume"]):
            fail.append(f"{item['spec']}: объём {vol} ≠ ядро {data['volume']}")
        report.append({"spec": item["spec"], "bodies": dict(zip(names, bodies)), "pairs": pairs})
    (root / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    print("ИТОГ:", "PASS" if not fail else f"FAIL ({len(fail)})")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
