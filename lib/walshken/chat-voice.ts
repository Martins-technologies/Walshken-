import { createHash } from "node:crypto";
import { chatVoiceMime, chatVoiceRate, chatVoiceMaxSeconds } from "./chat-file-settings";
import { fail } from "./server";

export function inspectChatVoice(bytes:Buffer) {
  const audioBytes=bytes.length-44;
  const validHeader=audioBytes>=chatVoiceRate*2/5 && audioBytes<=chatVoiceRate*2*chatVoiceMaxSeconds && audioBytes%2===0 &&
    bytes.toString("ascii",0,4)==="RIFF" && bytes.readUInt32LE(4)===bytes.length-8 &&
    bytes.toString("ascii",8,16)==="WAVEfmt " && bytes.readUInt32LE(16)===16 &&
    bytes.readUInt16LE(20)===1 && bytes.readUInt16LE(22)===1 &&
    bytes.readUInt32LE(24)===chatVoiceRate && bytes.readUInt32LE(28)===2*chatVoiceRate &&
    bytes.readUInt16LE(32)===2 && bytes.readUInt16LE(34)===16 &&
    bytes.toString("ascii",36,40)==="data" && bytes.readUInt32LE(40)===audioBytes;
  if(!validHeader)return fail(400,"Choose a valid Walshken voice note up to one minute.");
  return {filename:"Voice note.wav",mime:chatVoiceMime,pages:1,sha256:createHash("sha256").update(bytes).digest("hex")};
}
