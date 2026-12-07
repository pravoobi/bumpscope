import { describe, expect, it } from "vitest";
import { diffApi, type ApiSurface } from "../src";

const surf = (info: Record<string, object>): ApiSurface => new Map([["pkg", new Map(Object.entries(info)) as never]]);

describe("diffApi on real-world shapes", () => {
  it("ignores a function that is recognised as a component on one side only", () => {
    const before = surf({ Provider: { kind: "function", signature: "(P) => JSX.Element", deprecated: false } });
    const after = surf({ Provider: { kind: "component", props: [], deprecated: false } });
    expect(diffApi("pkg", before, after)).toEqual([]);
    expect(diffApi("pkg", after, before)).toEqual([]);
  });

  it("clips very long overload signatures in the change detail", () => {
    const long = Array.from({ length: 40 }, (_, i) => `(a${i}: string) => void`).join(" & ");
    const out = diffApi("pkg", surf({ f: { kind: "function", signature: long, deprecated: false } }), surf({ f: { kind: "function", signature: "() => void", deprecated: false } }));
    expect(out).toHaveLength(1);
    expect(out[0]!.detail.length).toBeLessThan(520);
    expect(out[0]!.detail).toMatch(/… \(\+\d+ chars\)/);
  });
});
