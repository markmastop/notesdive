import { describe, expect, it } from "vitest";
import { CLOUD_ONLY, groupWarnings, warningCount } from "./ScanWarnings";

describe("scan warnings", () => {
  it("groups cloud-only notes per outer folder, counts nested links once and keeps missing folders", () => {
    const roots = ["/icloud/@Summa", "/icloud/@Summa/AIMM/Partner Netwerk", "/old/folder"];
    const groups = groupWarnings([
      `/icloud/@Summa: Taken.md: ${CLOUD_ONLY}`,
      `/icloud/@Summa: AIMM/Partner Netwerk/acties.md: ${CLOUD_ONLY}`,
      `/icloud/@Summa/AIMM/Partner Netwerk: acties.md: ${CLOUD_ONLY}`,
      "/old/folder: Your notes folder is no longer available. Reconnect it or choose another folder.",
      "/icloud/@Summa: odd.md: This note is not valid UTF-8 text.",
    ], roots);
    expect(groups).toEqual([
      { kind: "missing", root: "/old/folder", message: "Your notes folder is no longer available. Reconnect it or choose another folder." },
      { kind: "cloud", root: "/icloud/@Summa", paths: ["AIMM/Partner Netwerk/acties.md", "Taken.md"] },
      { kind: "other", root: "/icloud/@Summa", items: ["odd.md: This note is not valid UTF-8 text."] },
    ]);
    expect(warningCount(groups)).toBe(4);
  });
});
