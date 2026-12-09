import { describe, expect, it } from "vitest";
import type { BoardItem } from "@/lib/types";
import { FORMATIONS, arrangeFormation, formationFits, hitFlat, shiftSteps, stepPositions } from "./geometry";
import { PITCH_H } from "./pitch";

type Player = Extract<BoardItem, { kind: "player" }>;
const players = (items: BoardItem[], team: string) => items.filter((i): i is Player => i.kind === "player" && i.team === team);

describe("arrangeFormation", () => {
  it("lines up 11 players with the right number per line", () => {
    for (const [name, lines] of Object.entries(FORMATIONS)) {
      const team = players(arrangeFormation([], name, "home", "full"), "home");
      expect(team).toHaveLength(11);
      // one keeper column plus one column per line, counted by distinct x
      const perColumn = new Map<number, number>();
      for (const p of team) perColumn.set(p.x, (perColumn.get(p.x) ?? 0) + 1);
      expect([...perColumn.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n)).toEqual([1, ...lines]);
    }
  });

  it("keeps ids and custom labels, and puts the keeper in goal", () => {
    const start = arrangeFormation([], "4-4-2", "home", "full").map((p) => (p.kind === "player" && p.label === "1" ? { ...p, label: "GK" } : p));
    const ids = start.map((p) => p.id).sort();
    const next = players(arrangeFormation(start, "3-5-2", "home", "full"), "home");
    expect(next.map((p) => p.id).sort()).toEqual(ids);
    const gk = next.find((p) => p.label === "GK")!;
    expect(gk.x).toBe(Math.min(...next.map((p) => p.x))); // deepest player = keeper
  });

  it("adds missing players with unused numbers and leaves the other team alone", () => {
    const away: BoardItem = { id: "a1", kind: "player", team: "away", label: "9", x: 900, y: 300 };
    const few: BoardItem[] = [{ id: "h1", kind: "player", team: "home", label: "2", x: 10, y: 10 }, away];
    const out = arrangeFormation(few, "4-3-3", "home", "full");
    const labels = players(out, "home").map((p) => p.label);
    expect(new Set(labels).size).toBe(11);
    expect(out).toContainEqual(away);
  });

  it("rotates the layout on portrait pitches", () => {
    const land = players(arrangeFormation([], "4-4-2", "home", "full"), "home");
    const port = players(arrangeFormation([], "4-4-2", "home", "fullPortrait"), "home");
    port.forEach((p, i) => expect([p.x, p.y]).toEqual([PITCH_H - land[i].y, land[i].x]));
    expect(formationFits("half")).toBe(false);
    expect(formationFits("whitePortrait")).toBe(true);
  });
});

describe("simulation steps", () => {
  const ball: BoardItem = { id: "b", kind: "ball", x: 100, y: 100 };
  const p9: BoardItem = { id: "p", kind: "player", team: "home", label: "9", x: 200, y: 200 };

  it("carries positions forward and ignores unknown ids", () => {
    const pos = stepPositions([ball, p9], [{ id: "s1", pos: { b: [300, 100], ghost: [1, 1] } }, { id: "s2", pos: { p: [400, 250] } }]);
    expect(pos).toHaveLength(3);
    expect(pos[1]).toEqual({ b: [300, 100], p: [200, 200] });
    expect(pos[2]).toEqual({ b: [300, 100], p: [400, 250] });
  });

  it("shifts recorded moves with a player whose start moved", () => {
    const steps = [{ id: "s1", pos: { p: [260, 210] as [number, number], b: [120, 100] as [number, number] } }];
    const moved = [ball, { ...p9, x: 250, y: 180 }];
    expect(shiftSteps([ball, p9], moved, steps)[0].pos).toEqual({ p: [310, 190], b: [120, 100] });
    expect(shiftSteps([ball, p9], [ball, p9], steps)).toBe(steps); // nothing moved: same array
  });
});

describe("hitFlat", () => {
  const items: BoardItem[] = [
    { id: "z", kind: "zone", x: 100, y: 100, w: 200, h: 100 },
    { id: "a", kind: "arrow", style: "pass", points: [[0, 0], [100, 0]] },
    { id: "t", kind: "text", x: 500, y: 500, text: "press" },
  ];
  it("finds lines near the segment, zones and labels", () => {
    expect(hitFlat(items, [50, 10])?.id).toBe("a");
    expect(hitFlat(items, [50, 30])).toBeUndefined();
    expect(hitFlat(items, [150, 150])?.id).toBe("z");
    expect(hitFlat(items, [520, 490])?.id).toBe("t");
  });
});
