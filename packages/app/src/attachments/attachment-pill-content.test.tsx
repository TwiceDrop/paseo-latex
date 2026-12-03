import { describe, expect, it } from "vitest";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { getAgentAttachmentPillContent, getMessageAttachmentKeys } from "./attachment-pill-content";

describe("message attachment keys", () => {
  const file = {
    type: "uploaded_file",
    mimeType: "text/plain",
    id: "upload-id",
    path: "/uploads/example",
    fileName: "example.txt",
    size: 1,
  } satisfies AgentAttachment;
  const issue = {
    type: "github_issue",
    mimeType: "application/github-issue",
    number: 7,
    title: "Issue",
    url: "https://github.com/paseo/paseo/issues/7",
  } satisfies AgentAttachment;
  const text = {
    type: "text",
    mimeType: "text/plain",
    text: "message content",
  } satisfies AgentAttachment;

  it("uses stable uploaded IDs and issue URLs across content updates and reorder", () => {
    const [fileKey, issueKey] = getMessageAttachmentKeys([file, issue]);
    expect(
      getMessageAttachmentKeys([
        { ...issue, body: "Update" },
        { ...file, fileName: "New" },
      ]),
    ).toEqual([issueKey, fileKey]);
  });

  it("disambiguates duplicate identities and falls back to the position for plain text", () => {
    const input = [file, file, issue, issue, text, text];
    const keys = getMessageAttachmentKeys(input);
    expect(new Set(keys).size).toBe(input.length);
    expect(getMessageAttachmentKeys(structuredClone(input))).toEqual(keys);
    expect(getMessageAttachmentKeys([text])).toEqual(
      getMessageAttachmentKeys([{ ...text, text: "Updated" }]),
    );
  });
});

describe("agent attachment pill content", () => {
  it("presents external resources with their provider identity", () => {
    const content = getAgentAttachmentPillContent(
      {
        type: "text",
        mimeType: "text/plain",
        title: "ENG-123 Plugin attachments",
        text: "Linear issue ENG-123: Plugin attachments",
        externalResource: {
          provider: "linear",
          providerLabel: "Linear issue",
          resourceType: "issue",
          id: "issue-uuid",
          identifier: "ENG-123",
          title: "Plugin attachments",
          url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
        },
      },
      i18n.t,
    );

    expect(content.title).toBe("Plugin attachments");
    expect(content.subtitle).toBe("Linear issue ENG-123");
  });
});
