import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, string, unknown?]> = [];
let failUpload = false;
vi.mock("@/api/client", () => ({
  apiClient: {
    get: (url: string) => {
      calls.push(["get", url]);
      if (url.startsWith("/api/asset/")) return Promise.resolve({ filename: "chart-a-1.png" });
      return Promise.resolve({ _parentId: "block-1", properties: { _graphic: { alt: "", src: "" }, other: "kept" } });
    },
    put: (url: string, body: unknown) => {
      calls.push(["put", url, body]);
      return Promise.resolve({});
    }
  }
}));
vi.mock("@/api/adaptAuthoring", () => ({
  uploadAsset: (_file: File, _title: string, options?: { description?: string }) => {
    calls.push(["upload", String(options?.description ?? "")]);
    return failUpload ? Promise.reject(new Error("nope")) : Promise.resolve("asset-9");
  },
  linkContentAsset: (...args: unknown[]) => {
    calls.push(["link", String(args[4]), args]);
    return Promise.resolve();
  }
}));

import { MAX_IMAGE_MB, MAX_SOURCE_IMAGES, attachSourceImages, findSourceImages, skippedImagesNote, type SourceImage } from "./sourceImages";
import { blocksToPlainText } from "./sourceMaterial";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const heading = (text: string) => ({ id: `h-${text}`, type: "heading", props: { level: 2 }, content: [{ type: "text", text }], children: [] });
const para = (text: string) => ({ id: `p-${text}`, type: "paragraph", content: [{ type: "text", text }], children: [] });
const picture = (link = PNG, alt = "") => ({ id: `i-${Math.random()}`, type: "sbComponent", props: { kind: "image", data: JSON.stringify({ image: { link, alt } }) }, content: [], children: [] });

describe("pictures in a source file", () => {
  beforeEach(() => { calls.length = 0; failUpload = false; });

  it("numbers pictures in reading order and marks them in the text", () => {
    const blocks = [heading("A. Results"), picture(), para("Some words about the chart."), picture()];
    const found = findSourceImages(blocks);
    expect(found.images.map((i) => i.ref)).toEqual([1, 2]);
    expect(blocksToPlainText(blocks, 0, found)).toBe("## A. Results\n[Image 1]\nSome words about the chart.\n[Image 2]");
  });

  it("uses a file-name paragraph just before a picture as its description, and keeps it out of the text", () => {
    const blocks = [para("Delta Cloud - Source Articles.Png"), picture(), para("Delta Cloud - Source Assets.Png"), picture()];
    const found = findSourceImages(blocks);
    expect(found.images.map((i) => i.alt)).toEqual(["Delta Cloud - Source Articles", "Delta Cloud - Source Assets"]);
    const text = blocksToPlainText(blocks, 0, found);
    expect(text).not.toMatch(/\.Png/);
    expect(text).toContain("[Image 2: Delta Cloud - Source Assets]");
  });

  it("does not treat ordinary text before a picture as its caption", () => {
    const found = findSourceImages([para("Hand hygiene matters."), picture()]);
    expect(found.images[0].alt).toBe("");
  });

  it("skips pictures that are too large, in an unusable format, or beyond the cap, and says which", () => {
    const big = `data:image/png;base64,${"A".repeat(Math.ceil(((MAX_IMAGE_MB * 1024 * 1024 + 10) * 4) / 3))}`;
    const blocks = [heading("B. Variance"), picture(big), picture("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), picture()];
    const found = findSourceImages(blocks);
    expect(found.images).toHaveLength(1);
    expect(found.skipped).toHaveLength(2);
    expect(found.skipped[0].reason).toMatch(/limit is 5 MB/);
    expect(found.skipped[1].reason).toMatch(/format/);
    expect(found.skipped[0].label).toContain("B. Variance");

    const many = findSourceImages(Array.from({ length: MAX_SOURCE_IMAGES + 2 }, () => picture()));
    expect(many.images).toHaveLength(MAX_SOURCE_IMAGES);
    expect(many.skipped).toHaveLength(2);
    expect(many.skipped[0].reason).toMatch(/first 20/);
  });

  it("words the skipped pictures for the review", () => {
    expect(skippedImagesNote([])).toBe("");
    expect(skippedImagesNote([{ label: 'Picture 2 under "B"', reason: "it is 6.0 MB and the limit is 5 MB per picture" }])).toMatch(/1 picture was not used and need to be added by hand/);
  });
});

describe("adding the placed pictures after approval", () => {
  beforeEach(() => { calls.length = 0; failUpload = false; });
  const image: SourceImage = { ref: 1, alt: "Chart A", dataUrl: PNG, mime: "image/png", bytes: 8 };

  it("uploads the file, fills the Graphic without losing other fields, and links the asset", async () => {
    const out = await attachSourceImages("course-1", [{ componentId: "comp-1", image }]);
    expect(out).toEqual({ added: 1, failed: [] });
    // The asset library rejects an upload without a description.
    expect(calls.find((c) => c[0] === "upload")![1]).toBe("Chart A");
    const put = calls.find((c) => c[0] === "put")!;
    expect(put[1]).toBe("/api/content/component/comp-1");
    const props = (put[2] as { properties: Record<string, any> }).properties;
    expect(props.other).toBe("kept");
    expect(props._graphic).toMatchObject({ src: "course/assets/chart-a-1.png", large: "course/assets/chart-a-1.png", alt: "Chart A" });
    expect(calls.some((c) => c[0] === "link" && c[1] === "chart-a-1.png")).toBe(true);
  });

  it("reports a picture that fails and still adds the others", async () => {
    failUpload = true;
    const out = await attachSourceImages("course-1", [{ componentId: "comp-1", image }]);
    expect(out.added).toBe(0);
    expect(out.failed).toEqual([{ label: '"Chart A"', reason: "it could not be uploaded" }]);
  });
});
