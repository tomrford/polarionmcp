import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ATTACHMENT_RESOURCE_TYPES, resolveAttachmentPath } from "./attachment-routes";
import { httpError, isRedirect, makeError, networkError, redirectError } from "./errors";
import { authHeaders, errorResult, ok } from "./helpers";
import { withToolLogging } from "./logging";
import { getPolarionAccessToken } from "./request-context";

const inputSchema = z.object({
  resourceType: z.enum(ATTACHMENT_RESOURCE_TYPES),
  parentId: z.string().min(1).optional().describe("Owner ID for creation, e.g. PRJ/WI-1"),
  resourceId: z.string().min(1).optional().describe("Full JSON:API attachment ID for replacement"),
  fileName: z.string().min(1).describe("Use the existing fileName when replacing content"),
  title: z.string().optional(),
  content: z.string().describe("UTF-8 text or base64. The entire MCP request must fit in 4 MiB."),
  encoding: z.enum(["utf8", "base64"]).default("utf8"),
  contentType: z.string().default("application/octet-stream"),
});
type Upload = z.infer<typeof inputSchema>;

async function createdAttachment(response: Response) {
  const payload = await response
    .json<{ data?: { id: string; links?: unknown }[] }>()
    .catch(() => null);
  const item = Array.isArray(payload?.data) ? payload.data[0] : undefined;
  if (typeof item?.id === "string" && item.id.trim()) {
    return { id: item.id, links: item.links };
  }
  return {
    warning:
      "Polarion accepted the upload without returning an ID. Check the attachment list before retrying.",
  };
}

async function writeAttachment(args: Upload) {
  if (!getPolarionAccessToken())
    return errorResult(makeError(401, "No Polarion access token available"));
  const { resourceType: type, parentId, resourceId, fileName, title, contentType, encoding } = args;
  const id = parentId ?? resourceId;
  if (!id || (parentId && resourceId)) {
    return errorResult(makeError(400, "Pass exactly one of parentId or resourceId"));
  }
  const create = parentId !== undefined;
  const target = resolveAttachmentPath(type, id, create ? "collection" : "attachment");
  if ("error" in target) return errorResult(target.error);
  if (!fileName.trim() || /[\p{Cc}/\\"]/u.test(fileName)) {
    return errorResult(makeError(400, "Invalid fileName"));
  }
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(contentType)) {
    return errorResult(makeError(400, "Invalid contentType"));
  }

  let bytes: Uint8Array;
  if (encoding === "base64") {
    try {
      const raw = atob(args.content);
      bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    } catch {
      return errorResult(makeError(400, "Invalid base64 attachment content"));
    }
  } else {
    bytes = new TextEncoder().encode(args.content);
  }

  const data = create
    ? [{ type, attributes: { fileName, title } }]
    : { type, id: resourceId, attributes: title === undefined ? undefined : { title } };
  // Polarion expects a JSON field without a filename. FormData assigns one to Blob parts.
  const boundary = crypto.randomUUID();
  const body = new Blob([
    `--${boundary}\r\nContent-Disposition: form-data; name="resource"\r\n`,
    "Content-Type: application/json\r\n\r\n",
    JSON.stringify({ data }),
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="${create ? "files" : "content"}"; filename="${fileName}"\r\n`,
    `Content-Type: ${contentType}\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--\r\n`,
  ]);

  try {
    const response = await fetch(target.url, {
      method: create ? "POST" : "PATCH",
      redirect: "manual",
      headers: {
        ...authHeaders(),
        Accept: "application/json",
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
    });
    if (isRedirect(response)) return errorResult(redirectError(response));
    if (!response.ok) return errorResult(httpError(response.status, await response.text()));

    if (response.status !== (create ? 201 : 204)) {
      return errorResult(
        makeError(502, "Unexpected upload response", "Check the attachment before retrying."),
      );
    }
    const result = {
      kind: "attachment_write",
      action: create ? "created" : "replaced",
      byteLength: bytes.byteLength,
      ...(create ? await createdAttachment(response) : { id }),
    };
    return { ...ok(result), structuredContent: result };
  } catch (error) {
    return errorResult(networkError(error));
  }
}

export function registerAttachmentWriteTool(server: McpServer) {
  server.registerTool(
    "write_attachment",
    {
      description:
        "Upload one Polarion attachment. Supply parentId to create or resourceId to replace existing content.",
      inputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    withToolLogging("write_attachment", writeAttachment, (args) => ({
      operation_id: "write_attachment",
      method: args.parentId !== undefined ? "POST" : "PATCH",
      target_id: args.parentId ?? args.resourceId,
    })),
  );
}
