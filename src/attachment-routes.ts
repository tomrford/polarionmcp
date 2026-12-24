import { polarionConfig } from "./config";
import { type ErrorResponse, makeError } from "./errors";

const COLLECTION_PATHS = {
  document_attachments:
    "/projects/{projectId}/spaces/{spaceId}/documents/{documentName}/attachments",
  page_attachments: "/projects/{projectId}/spaces/{spaceId}/pages/{pageName}/attachments",
  workitem_attachments: "/projects/{projectId}/workitems/{workItemId}/attachments",
  testrun_attachments: "/projects/{projectId}/testruns/{testRunId}/attachments",
  testrecord_attachments:
    "/projects/{projectId}/testruns/{testRunId}/testrecords/{testCaseProjectId}/{testCaseId}/{iteration}/attachments",
  teststepresult_attachments:
    "/projects/{projectId}/testruns/{testRunId}/testrecords/{testCaseProjectId}/{testCaseId}/{iteration}/teststepresults/{testStepIndex}/attachments",
};
type AttachmentResourceType = keyof typeof COLLECTION_PATHS;
export const ATTACHMENT_RESOURCE_TYPES = Object.keys(COLLECTION_PATHS) as AttachmentResourceType[];

// Polarion IDs list the path parameters in order. Use the same templates for links.content.
const PARAMETER = /\{\w+\}/g;
const CONTENT_PATHS = Object.values(COLLECTION_PATHS).map(
  (path) => new RegExp("^" + path.replace(PARAMETER, "[^/]+") + "/[^/]+/content$"),
);

export type AttachmentReferenceArgs = {
  contentUrl?: string;
  resourceType?: AttachmentResourceType;
  resourceId?: string;
  revision?: string;
};

type RouteError = { error: ErrorResponse };

function basePath(base: URL) {
  if (base.pathname === "/") return "";
  return base.pathname.endsWith("/") ? base.pathname.slice(0, -1) : base.pathname;
}

function urlForAttachmentPath(path: string, revision: string | undefined) {
  const base = new URL(polarionConfig().baseUrl);
  const url = new URL(base.toString());
  url.pathname = `${basePath(base)}${path}`;
  url.search = "";
  url.hash = "";
  if (revision) url.searchParams.set("revision", revision);
  return url;
}

function urlForRestRelative(rawPathAndQuery: string) {
  const base = new URL(polarionConfig().baseUrl);
  const relative = rawPathAndQuery.startsWith("/") ? rawPathAndQuery : `/${rawPathAndQuery}`;
  return new URL(`${basePath(base)}${relative}`, base);
}

function pathWithinBase(url: URL, base: URL): string | undefined {
  const prefix = basePath(base);
  if (!prefix) return url.pathname;
  if (url.pathname === prefix) return "/";
  return url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : undefined;
}

function resolveContentUrl(
  rawUrl: string,
  revision: string | undefined,
): { url: URL } | RouteError {
  const base = new URL(polarionConfig().baseUrl);
  let url: URL;

  try {
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith("/projects/") || trimmed.startsWith("projects/")) {
      url = urlForRestRelative(trimmed);
    } else {
      url = new URL(trimmed, base);
    }
  } catch {
    return { error: makeError(400, "Invalid attachment content URL", rawUrl) };
  }

  if (revision) url.searchParams.set("revision", revision);

  if (url.username || url.password || url.origin !== base.origin) {
    return {
      error: makeError(403, "Rejected attachment URL", `URL must stay within ${base.origin}.`),
    };
  }

  if (url.hash) {
    return { error: makeError(400, "Rejected attachment URL", "Fragments are not supported.") };
  }

  const relativePath = pathWithinBase(url, base);
  if (!relativePath || !CONTENT_PATHS.some((pattern) => pattern.test(relativePath))) {
    return {
      error: makeError(
        403,
        "Rejected attachment URL",
        "URL is not a known Polarion attachment content route.",
      ),
    };
  }

  for (const key of new Set(url.searchParams.keys())) {
    if (key !== "revision") {
      return {
        error: makeError(400, "Rejected attachment URL", `Unsupported query parameter: ${key}`),
      };
    }
  }

  return { url };
}

export function resolveAttachmentPath(
  resourceType: AttachmentResourceType,
  id: string,
  target: "collection" | "attachment" | "content",
  revision?: string,
): { url: URL } | RouteError {
  const collection = COLLECTION_PATHS[resourceType];
  const template = target === "collection" ? collection : collection + "/{attachmentId}";
  const parts = id.split("/");
  const count = template.match(PARAMETER)!.length;

  if (
    parts.length !== count ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    return {
      error: makeError(
        400,
        target === "collection" ? "Invalid attachment parentId" : "Invalid attachment resourceId",
        `${resourceType} IDs must have ${count} slash-separated parts, none empty, "." or "..".`,
      ),
    };
  }

  let index = 0;
  let path = template.replace(PARAMETER, () => encodeURIComponent(parts[index++]));
  if (target === "content") path += "/content";
  return { url: urlForAttachmentPath(path, revision) };
}

export function resolveAttachmentContentUrl(
  args: AttachmentReferenceArgs,
): { url: URL } | RouteError {
  if (args.contentUrl && (args.resourceType || args.resourceId)) {
    return {
      error: makeError(
        400,
        "Ambiguous attachment reference",
        "Use contentUrl or resourceType/resourceId.",
      ),
    };
  }

  if (args.contentUrl) return resolveContentUrl(args.contentUrl, args.revision);
  if (args.resourceType && args.resourceId) {
    return resolveAttachmentPath(args.resourceType, args.resourceId, "content", args.revision);
  }

  return {
    error: makeError(
      400,
      "Missing attachment reference",
      "Provide contentUrl from attachment links.content, or resourceType and resourceId from attachment metadata.",
    ),
  };
}
