import { Image } from "react-native";
import { isWeb } from "@/constants/platform";
import { useMemo, useEffect, useId } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useShallow } from "zustand/shallow";
import { useFetchQueries } from "@/data/query";
import { createAssistantImageFileAcquisition } from "@/assistant-image/file-acquisition";
import {
  persistAttachmentFromBytes,
  resolveAttachmentPreviewUrl,
  releaseAttachmentPreviewUrl,
} from "@/attachments/service";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { resolveAssistantImageSource } from "@/utils/assistant-image-source";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";
import { resolveMarkdownPreviewImageSource } from "./image-source";
import { prepareMarkdownSource, type MarkdownDestinations, type MarkdownImage } from "./source";
import { decodeMarkdownImage, getMarkdownImageStatus } from "./image-decoding";

interface AcquiredImage {
  uri: string;
  attachment: AttachmentMetadata;
}
const NO_IMAGES: readonly never[] = [];
const NO_IMAGE_SOURCES: Record<string, string> = {};
const NO_RESOLVED_IMAGES: ReadonlyMap<string, string> = new Map();
const immutableImage = () => true;

// Query results are tracked wrappers. Combine just the fields read by this hook
// so TanStack Query can keep the combined result stable across text updates.
function combineImages<T>(results: UseQueryResult<T>[]) {
  return results.length === 0 ? NO_IMAGES : results.map(({ data, isError }) => ({ data, isError }));
}

function collectSources(images: readonly MarkdownImage[]): readonly string[] {
  return images.length ? [...new Set(images.map(({ source }) => source))] : NO_IMAGES;
}

const urls = createAssistantImageAcquisitionCache<AcquiredImage>({
  capacity: 500,
  onRetain: ({ uri, attachment }) => {
    const release = retainAttachmentForGarbageCollection(attachment.id);
    return () => {
      release();
      void releaseAttachmentPreviewUrl({ attachment, url: uri });
    };
  },
});

export interface MarkdownImageContext {
  client?: Pick<DaemonClient, "readFile"> | null;
  workspaceRoot?: string;
  serverId?: string;
  filePath?: string;
}

export function useMarkdownSource(
  text: string,
  context: MarkdownImageContext,
  links: {
    commandNames?: ReadonlySet<string>;
    forgeReferencePattern?: string;
    destinations?: MarkdownDestinations;
  } = {},
  /** Identity of this occurrence's image acquisitions. Defaults to one per call site. */
  occurrence?: string,
) {
  const ownOccurrence = useId();
  const occurrenceKey = occurrence ?? ownOccurrence;
  const { commandNames, forgeReferencePattern, destinations = "host" } = links;
  const httpsOnly = destinations === "https";
  const { client, filePath, serverId } = context;
  const workspaceRoot = httpsOnly ? undefined : context.workspaceRoot;
  const prepared = useMemo(
    () =>
      prepareMarkdownSource(text, workspaceRoot, {
        supportsSvg: isWeb,
        commandNames,
        forgeReferencePattern,
        destinations,
      }),
    [text, workspaceRoot, commandNames, forgeReferencePattern, destinations],
  );
  const selectSources = useShallow(collectSources);
  const sources = selectSources(prepared.images);
  const acquisitions = useMemo(() => {
    if (httpsOnly || sources.length === 0) return NO_IMAGES;
    const port = client
      ? {
          readFile: (cwd: string, path: string) => client.readFile(cwd, path),
          persist: persistAttachmentFromBytes,
        }
      : null;
    return sources.map((source) => {
      const resolved = resolveMarkdownPreviewImageSource({
        source,
        markdownPath: filePath ?? "",
        workspaceRoot,
      });
      return createAssistantImageFileAcquisition({
        port,
        resolution: resolved
          ? resolveAssistantImageSource({ source: resolved, workspaceRoot })
          : null,
        serverId,
        occurrenceKey,
        unavailableMessage: "Image unavailable",
      });
    });
  }, [sources, client, filePath, workspaceRoot, serverId, occurrenceKey, httpsOnly]);
  const acquisitionQueries = useMemo(
    () =>
      acquisitions.length === 0
        ? NO_IMAGES
        : acquisitions.map((acquisition, index) => ({
            queryKey: ["markdownImage", acquisition?.key ?? sources[index]],
            // Wait for a host client without marking its still-pending image unavailable.
            enabled: acquisition !== null && (client != null || !serverId),
            immutableWhen: immutableImage,
            dataShape: "value" as const,
            gcTime: 0,
            queryFn: async () => {
              if (!acquisition) throw new Error("No image acquisition");
              return urls.acquire(acquisition.key, async () => {
                const attachment = await acquisition.locate();
                const uri = await resolveAttachmentPreviewUrl(attachment);
                return { attachment, uri };
              });
            },
          })),
    [acquisitions, sources, client, serverId],
  );
  const acquired = useFetchQueries(acquisitionQueries, combineImages<AcquiredImage>);
  useEffect(() => {
    if (acquired.length === 0) return;
    const releases = acquired.flatMap(({ data }, index) => {
      const acquisition = acquisitions[index];
      if (!data || !acquisition) return [];
      return [urls.acquireRetained(acquisition.key, async () => data).release];
    });
    return () => releases.forEach((release) => release());
  }, [acquired, acquisitions]);

  const resolved = useMemo(() => {
    if (acquired.length === 0) return NO_RESOLVED_IMAGES;
    const entries = new Map<string, string>();
    acquired.forEach(({ data }, index) => {
      if (data) entries.set(sources[index]!, data.uri);
    });
    return entries.size ? entries : NO_RESOLVED_IMAGES;
  }, [acquired, sources]);
  const imageSources = useMemo(() => {
    if (resolved.size === 0) return NO_IMAGE_SOURCES;
    const entries: Array<[string, string]> = [];
    for (const [source, url] of resolved) entries.push([url, source]);
    return Object.fromEntries(entries);
  }, [resolved]);
  const displayUrls = useMemo(
    () =>
      sources.length === 0
        ? NO_IMAGES
        : sources.map(
            (source) =>
              resolved.get(source) ?? (/^(https?:|data:|blob:)/i.test(source) ? source : undefined),
          ),
    [resolved, sources],
  );
  const decodeQueries = useMemo(
    () =>
      displayUrls.length === 0
        ? NO_IMAGES
        : displayUrls.map((uri, index) => ({
            queryKey: ["markdownImageDecode", occurrenceKey, uri ?? sources[index]],
            refetchOnReconnect: true,
            enabled: uri !== undefined,
            immutableWhen: immutableImage,
            dataShape: "value" as const,
            gcTime: 0,
            queryFn: () => {
              if (!uri) throw new Error("No image URL to decode");
              return decodeMarkdownImage(uri, Image.getSize);
            },
          })),
    [displayUrls, occurrenceKey, sources],
  );
  const decoded = useFetchQueries(decodeQueries, combineImages<boolean>);
  const imageStatus = useMemo(() => {
    if (sources.length === 0) return null;
    const unavailable = new Set<string>();
    const pending = new Set<string>();
    sources.forEach((source, index) => {
      const status = getMarkdownImageStatus({
        canAcquire: acquisitions[index] !== null,
        url: displayUrls[index],
        acquisitionFailed: acquired[index].isError,
        decodeFailed: decoded[index].isError,
        decoded: decoded[index].data === true,
      });
      if (status === "unavailable") unavailable.add(source);
      if (status === "pending") pending.add(source);
    });
    return { unavailable, pending };
  }, [sources, acquisitions, displayUrls, acquired, decoded]);

  return useMemo(
    () => ({
      markdown: prepared.render(resolved, imageStatus?.unavailable, imageStatus?.pending),
      linkRecognition: prepared.linkRecognition,
      linkSource: prepared.linkSource,
      imageSources,
    }),
    [prepared, resolved, imageStatus, imageSources],
  );
}
