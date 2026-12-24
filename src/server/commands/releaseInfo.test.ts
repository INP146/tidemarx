import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { readReleaseInfo } from "./releaseInfo";
import { releaseAssetUrl } from "./update";

it("has no release info in a development checkout", () => {
  expect(readReleaseInfo(path.join(os.tmpdir(), "no-such-dir", "release.json"))).toBeUndefined();
});

it("reads release.json written by the release build", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-ri-"));
  try {
    const file = path.join(dir, "release.json");
    fs.writeFileSync(file, JSON.stringify({ version: "1.2.3", commit: "abc", repository: "someone/tidemarx" }));
    expect(readReleaseInfo(file)).toEqual({ version: "1.2.3", commit: "abc", repository: "someone/tidemarx" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("downloads update assets from the latest release or a given version", () => {
  expect(releaseAssetUrl("someone/tidemarx", "install.sh")).toBe("https://github.com/someone/tidemarx/releases/latest/download/install.sh");
  expect(releaseAssetUrl("someone/tidemarx", "SHA256SUMS", "1.2.3")).toBe("https://github.com/someone/tidemarx/releases/download/v1.2.3/SHA256SUMS");
});
