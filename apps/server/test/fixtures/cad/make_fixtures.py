"""Generates the small CAD fixtures of the DWG converter comparison (issue #216).

    python -m venv .venv && .venv/bin/pip install ezdxf==1.4.5
    .venv/bin/python make_fixtures.py OUTDIR

Writes rebar-sheet-like DXF drawings (ASCII, R2018) with the entity types the DWG viewer used to
lose: LEADER, MULTILEADER, WIPEOUT, IMAGE, HELIX, ARC_DIMENSION and a paper-space layout with a
VIEWPORT, plus expected.json (entities per type, model/paper space, as written). The DWG copies
are made from these with a DWG writer (see README.md next to this file). Nothing here comes from
a customer drawing.
"""
import json
import math
import sys
from collections import Counter
from pathlib import Path

import ezdxf
from ezdxf.math import Vec2


def rebar_sheet(path: Path) -> dict:
    doc = ezdxf.new("R2018", setup=True)
    doc.header["$INSUNITS"] = 4  # mm
    for name, color in [("S-CONC", 7), ("S-REBAR", 1), ("S-REBAR-STIRRUP", 3), ("S-ANNO-TEXT", 2), ("POZ", 4), ("TM-TARIF", 6), ("A-ÇZGI", 8), ("LOGO", 7)]:
        doc.layers.add(name, color=color)
    msp = doc.modelspace()
    # Pile section: concrete circle, longitudinal bars, a hatch masked by a wipeout.
    msp.add_circle((0, 0), 400, dxfattribs={"layer": "S-CONC"})
    for i in range(12):
        a = 2 * math.pi * i / 12
        msp.add_circle((330 * math.cos(a), 330 * math.sin(a)), 13, dxfattribs={"layer": "S-REBAR"})
    hatch = msp.add_hatch(color=8, dxfattribs={"layer": "S-CONC"})
    hatch.set_pattern_fill("ANSI31", scale=20)
    hatch.paths.add_polyline_path([(-400, -400), (400, -400), (400, 400), (-400, 400)])
    msp.add_wipeout([(-150, -60), (150, -60), (150, 60), (-150, 60)], dxfattribs={"layer": "S-ANNO-TEXT"})
    msp.add_text("Ø1000 KAZIK", height=50, dxfattribs={"layer": "S-ANNO-TEXT"}).set_placement((0, 0), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
    msp.add_wipeout([(500, -300), (900, -300), (900, -100), (500, -100)], dxfattribs={"layer": "S-CONC"})
    # Spiral stirrup of the pile (HELIX, as on the K-401 sheets).
    msp.add_helix(radius=350, pitch=150, turns=6, dxfattribs={"layer": "S-REBAR-STIRRUP"}).translate(0, 1500, 0)
    # Position leaders: LEADER (old style) and MULTILEADER (mtext).
    msp.add_leader([(330, 0), (600, 250), (800, 250)], dxfattribs={"layer": "TM-TARIF"})
    msp.add_mtext("12Ø26 L=1250", dxfattribs={"layer": "TM-TARIF", "char_height": 40}).set_location((820, 270))
    for i, (x, y) in enumerate([(0, 330), (-330, 0), (0, -330)]):
        ml = msp.add_multileader_mtext("Standard", dxfattribs={"layer": "POZ"})
        ml.set_content(f"POZ {i + 1}\\P12Ø26", char_height=40)
        ml.add_leader_line(ezdxf.render.mleader.ConnectionSide.left, [Vec2(x, y)])
        ml.build(insert=Vec2(1000 + 200 * i, 600 + 150 * i))
    # Arc length dimension of a bent bar.
    arc = msp.add_arc((2500, 0), 500, 0, 120, dxfattribs={"layer": "S-REBAR"})
    msp.add_arc_dim_arc(arc.construction_tool(), distance=100, dxfattribs={"layer": "S-ANNO-TEXT"}).render()
    # Logo picture (IMAGE; the raster file itself is not shipped).
    img_def = doc.add_image_def(filename="logo.png", size_in_pixel=(200, 100))
    msp.add_image(img_def, insert=(-900, -900), size_in_units=(200, 100), dxfattribs={"layer": "LOGO"})
    msp.add_line((-1000, -1000), (3500, -1000), dxfattribs={"layer": "A-ÇZGI"})
    # Position bubble block: a wipeout behind the circle and the attribute (masks the section hatch).
    bubble = doc.blocks.new("POZ_BUBBLE")
    bubble.add_wipeout([(-60, -60), (60, -60), (60, 60), (-60, 60)])
    bubble.add_circle((0, 0), 60)
    bubble.add_attdef("POZ", (0, 0), dxfattribs={"height": 50}).set_placement((0, 0), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
    msp.add_blockref("POZ_BUBBLE", (-200, 200), dxfattribs={"layer": "POZ"}).add_auto_attribs({"POZ": "7"})
    # Multileader with block content (the bubble) as used for bar positions.
    mlb = msp.add_multileader_block("Standard", dxfattribs={"layer": "POZ"})
    mlb.set_content("POZ_BUBBLE", scale=1.0, alignment=ezdxf.render.mleader.BlockAlignment.center_extents)
    mlb.set_attribute("POZ", "8")
    mlb.add_leader_line(ezdxf.render.mleader.ConnectionSide.left, [Vec2(330, 0)])
    mlb.build(insert=Vec2(1400, -400))

    # Sheet layout: title block, notes, bending table text, one viewport on the pile section.
    psp = doc.layout("Layout1")
    psp.page_setup(size=(420, 297), margins=(0, 0, 0, 0), units="mm")
    psp.add_lwpolyline([(10, 10), (410, 10), (410, 287), (10, 287)], close=True, dxfattribs={"layer": "A-ÇZGI"})
    psp.add_lwpolyline([(300, 10), (410, 10), (410, 50), (300, 50)], close=True, dxfattribs={"layer": "A-ÇZGI"})
    psp.add_text("K-401 KAZIK DONATI", height=5, dxfattribs={"layer": "S-ANNO-TEXT"}).set_placement((305, 40))
    psp.add_mtext("NOTLAR:\\P1. Beton C30/37\\P2. Donatı B420C", dxfattribs={"layer": "S-ANNO-TEXT", "char_height": 3.5}).set_location((20, 280))
    psp.add_viewport(center=(150, 150), size=(250, 200), view_center_point=(1000, 300), view_height=4000, dxfattribs={"layer": "VIEWPORTS"})
    psp.add_image(img_def, insert=(305, 15), size_in_units=(30, 15), dxfattribs={"layer": "LOGO"})
    # Second sheet (its entities live in a *Paper_Space block): a rotated viewport on the helix.
    psp2 = doc.layouts.new("Layout2")
    psp2.page_setup(size=(297, 210), margins=(0, 0, 0, 0), units="mm")
    psp2.add_lwpolyline([(5, 5), (292, 5), (292, 205), (5, 205)], close=True, dxfattribs={"layer": "A-ÇZGI"})
    psp2.add_text("K-402 ETRIYE", height=5, dxfattribs={"layer": "S-ANNO-TEXT"}).set_placement((200, 12))
    psp2.add_viewport(center=(100, 110), size=(150, 150), view_center_point=(0, 1500), view_height=1500, dxfattribs={"layer": "VIEWPORTS"})
    doc.saveas(path)
    return counts(path)


def counts(path: Path) -> dict:
    doc = ezdxf.readfile(path)
    model = Counter(e.dxftype() for e in doc.modelspace())
    paper = Counter()
    for layout in doc.layouts:
        if layout.name != "Model":
            paper.update(e.dxftype() for e in layout)
    return {"model": dict(sorted(model.items())), "paper": dict(sorted(paper.items()))}


if __name__ == "__main__":
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
    out.mkdir(parents=True, exist_ok=True)
    expected = {"rebar-sheet.dxf": rebar_sheet(out / "rebar-sheet.dxf")}
    (out / "expected.json").write_text(json.dumps(expected, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(expected, indent=2, ensure_ascii=False))
