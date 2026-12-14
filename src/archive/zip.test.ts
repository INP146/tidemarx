import { BlobWriter, configure, TextReader, ZipWriter } from "@zip.js/zip.js";
import { expect, it } from "vitest";
import { readSnapshot } from "./snapshot";
import { fakeArchive } from "./testing/fakeArchive";
import { openZipArchive } from "./zip";

configure({ useWebWorkers: false });

async function zipOf(files: Map<string, string>, prefix = ""): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter("application/zip"));
  for (const [path, text] of files) await writer.add(prefix + path, new TextReader(text));
  await writer.add(`${prefix}data/tweets_media/huge.jpg`, new TextReader("not read"));
  return writer.close();
}

it("reads a snapshot from a zip", async () => {
  const zip = await openZipArchive(await zipOf(fakeArchive()));
  const snap = await readSnapshot(zip);
  await zip.close();
  expect(snap.followers).toHaveLength(3);
  expect(snap.following).toHaveLength(2);
});

it("finds the archive under an extra top-level folder", async () => {
  const zip = await openZipArchive(await zipOf(fakeArchive(), "twitter-2026-10-30-abc/"));
  expect((await readSnapshot(zip)).account.id).toBe("10000000");
  await zip.close();
});

it("reports missing files as undefined", async () => {
  const zip = await openZipArchive(await zipOf(new Map()));
  expect(await zip.readText("data/manifest.js")).toBeUndefined();
  await zip.close();
});
