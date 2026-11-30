export const chatAttachmentLimit = 5;
export const chatFileInputAccept = ".pdf,.png,.jpeg,.jpg,.webp,.docx,.xlsx";
export const chatVoiceMime = "audio/wav";
export const chatVoiceRate = 16_000;
export const chatVoiceMaxSeconds = 60;

export type ChatDocument = { id: string; name: string; mime?: string };
export type ChatSharedDocument = ChatDocument & { message: string; createdAt: string };
export type ChatSharedLink = { url: string; host: string; message: string; createdAt: string };
export type ChatSharedContentPage = {
  documents: ChatSharedDocument[];
  links: ChatSharedLink[];
  next: string | null;
};

export function messageLinks(body:string) {
  const links = new Map<string,{url:string;host:string}>();
  for (const candidate of body.matchAll(/https:\/\/[^\s<>"'`(){}\[\]]+/giu)) {
    try {
      const url = new URL(candidate[0].replace(/[.,;!?]+$/u,""));
      if (url.protocol!=="https:" || url.username || url.password || !url.hostname || url.href.length>2048) continue;
      links.set(url.href,{url:url.href,host:url.hostname});
      if (links.size===12) break;
    } catch { /* Invalid links are plain message text. */ }
  }
  return [...links.values()];
}
