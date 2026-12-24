import { describe, expect, test } from "vitest";
import { resolveAttachmentContentUrl, resolveAttachmentPath } from "../src/attachment-routes";

test.each([
  ["document_attachments", "P/S/Doc A", "/projects/P/spaces/S/documents/Doc%20A"],
  ["page_attachments", "P/S/A#B", "/projects/P/spaces/S/pages/A%23B"],
  ["workitem_attachments", "P/W", "/projects/P/workitems/W"],
  ["testrun_attachments", "P/R", "/projects/P/testruns/R"],
  ["testrecord_attachments", "P/R/Q/T/0", "/projects/P/testruns/R/testrecords/Q/T/0"],
  [
    "teststepresult_attachments",
    "P/R/Q/T/0/1",
    "/projects/P/testruns/R/testrecords/Q/T/0/teststepresults/1",
  ],
] as const)("builds matching create, replace and read paths for %s", (type, parent, path) => {
  const id = parent + "/1-file name";
  const collection = path + "/attachments";
  const attachment = collection + "/1-file%20name";
  const content = attachment + "/content";
  expect(resolveAttachmentPath(type, parent, "collection")).toMatchObject({
    url: { pathname: collection },
  });
  expect(resolveAttachmentPath(type, id, "attachment")).toMatchObject({
    url: { pathname: attachment },
  });
  expect(resolveAttachmentPath(type, id, "content")).toMatchObject({ url: { pathname: content } });
  expect(resolveAttachmentContentUrl({ contentUrl: content })).toMatchObject({
    url: { pathname: content },
  });
});

describe("resolveAttachmentContentUrl", () => {
  test("accepts a Polarion-relative content URL", () => {
    const resolved = resolveAttachmentContentUrl({
      contentUrl: "/projects/PRJ/workitems/WI-1/attachments/A-1/content?revision=42",
    });
    expect("url" in resolved).toBe(true);
    if ("url" in resolved) {
      expect(resolved.url.toString()).toBe(
        "https://example.invalid/projects/PRJ/workitems/WI-1/attachments/A-1/content?revision=42",
      );
    }
  });

  test("builds a content URL from a resource id", () => {
    const resolved = resolveAttachmentContentUrl({
      resourceType: "workitem_attachments",
      resourceId: "PRJ/WI-1/A-1",
      revision: "7",
    });
    expect("url" in resolved).toBe(true);
    if ("url" in resolved) {
      expect(resolved.url.toString()).toBe(
        "https://example.invalid/projects/PRJ/workitems/WI-1/attachments/A-1/content?revision=7",
      );
    }
  });

  test("rejects dot and empty resource id segments", () => {
    for (const resourceId of ["PRJ/WI-1/..", "PRJ/../A-1", "PRJ/./A-1", "PRJ/WI-1/"]) {
      const resolved = resolveAttachmentContentUrl({
        resourceType: "workitem_attachments",
        resourceId,
      });
      expect(resolved, resourceId).toHaveProperty("error");
    }
  });

  test("rejects a content URL that normalizes off an attachment route", () => {
    const resolved = resolveAttachmentContentUrl({
      contentUrl: "/projects/PRJ/workitems/WI-1/attachments/../A-1/content",
    });
    expect(resolved).toHaveProperty("error");
    if ("error" in resolved) {
      expect(resolved.error.message).toBe("Rejected attachment URL");
    }
  });

  test("rejects a cross-origin content URL", () => {
    const resolved = resolveAttachmentContentUrl({
      contentUrl: "https://attacker.invalid/projects/PRJ/workitems/WI-1/attachments/A-1/content",
    });
    expect("error" in resolved).toBe(true);
    if ("error" in resolved) {
      expect(resolved.error.message).toBe("Rejected attachment URL");
    }
  });
});
