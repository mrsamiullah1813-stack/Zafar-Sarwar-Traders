import crypto from "crypto";
import { synthesizeNeuralSpeech } from "./aiVoiceService.ts";
import { aiQuotaManager, AiServiceError } from "./aiQuotaAndSecurity.ts";
import { aiMonitor } from "./aiMonitoringService.ts";
import { aiKeyManager } from "./aiKeyManager.ts";

interface TtsCacheEntry {
  buffer: Buffer;
  mimeType: string;
  engine: "gemini-3.8-flash-lite-tts:Kore" | "edge-neural-fallback";
  voiceName: string;
}

const koreAudioCache = new Map<string, TtsCacheEntry>();
const MAX_KORE_CACHE = 220;

function setKoreCache(key: string, entry: TtsCacheEntry): void {
  if (koreAudioCache.size >= MAX_KORE_CACHE) {
    const oldest = koreAudioCache.keys().next().value;
    if (oldest) koreAudioCache.delete(oldest);
  }
  koreAudioCache.set(key, entry);
}

export function cleanTextForSpeech(rawText: string): string {
  return String(rawText || "")
    .replace(/---ZST_META---[\s\S]*$/g, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/```[\s\S]*?```/g, " Code snippet omitted. ")
    .replace(/[*_`#>~|]/g, " ")
    .replace(/\bPKR\s*([0-9,]+)/gi, "Rupees $1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}

function detectSpeechStyle(text: string, preferredLanguage?: string): {
  lang: "ur" | "roman" | "en";
  stylePrompt: string;
} {
  const hasUrduScript = /[\u0600-\u06FF]/.test(text);
  const hasRomanUrdu =
    /\b(kya|hai|hain|chahiye|dikhao|batao|kitne|ka|ki|ke|aap|kaise|kahan|shukriya|ji|assalam|waalaikum|khush amdeed|madad)\b/i.test(
      text
    );

  if (preferredLanguage === "ur" || hasUrduScript) {
    return {
      lang: "ur",
      stylePrompt:
        "Warm, courteous, natural Pakistani female customer support voice speaking clear conversational Urdu with gentle tone.",
    };
  }
  if (preferredLanguage === "roman" || hasRomanUrdu) {
    return {
      lang: "roman",
      stylePrompt:
        "Warm, polite Pakistani female customer assistant voice speaking natural conversational Roman Urdu and English seamlessly.",
    };
  }
  return {
    lang: "en",
    stylePrompt:
      "Warm, calm, articulate Pakistani female customer care specialist speaking clear natural English.",
  };
}

export async function synthesizeKoreSpeech(params: {
  text: string;
  language?: string;
  allowFallback?: boolean;
}): Promise<TtsCacheEntry> {
  const cleanText = cleanTextForSpeech(params.text);
  if (!cleanText) {
    throw new AiServiceError("Speech text is empty", "BAD_REQUEST", 400);
  }

  const { lang, stylePrompt } = detectSpeechStyle(cleanText, params.language);
  const cacheKey = crypto
    .createHash("sha256")
    .update(`kore:v1:${lang}:${cleanText}`)
    .digest("hex");

  const cached = koreAudioCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  return aiQuotaManager.deduplicateInflight(`tts:${cacheKey}`, async () => {
    const startedAt = Date.now();

    if (aiKeyManager.hasAnyConfiguredKey()) {
      try {
        const execResult = await aiKeyManager.executeVoiceWithKeyRotation<Buffer>({
          voiceModel: "gemini-3.8-flash-lite-tts",
          apiVersion: "v1beta",
          source: "kore_tts",
          timeoutMs: 18_000,
          operation: async ({ ai, signal }) => {
            const speechLangCode = lang === "ur" ? "ur-PK" : "en-US";
            const interaction = await (ai.interactions.create as any)(
              {
                model: "gemini-3.8-flash-lite-tts",
                input: [
                  {
                    type: "text",
                    text: cleanText,
                    annotations: [
                      {
                        type: "speech_metadata",
                        style: stylePrompt,
                      },
                    ],
                  },
                ],
                response_format: { type: "audio" },
                generation_config: {
                  speech_config: [
                    {
                      language: speechLangCode,
                      voice: "Kore",
                    },
                  ],
                },
                store: false,
              },
              { signal }
            );

            const base64Audio = interaction?.output_audio?.data;
            if (!base64Audio) {
              throw new Error("Gemini TTS response contained no output audio data");
            }
            const wav = Buffer.from(base64Audio, "base64");
            if (wav.length < 48) {
              throw new Error("Gemini TTS returned empty WAV audio buffer");
            }
            return wav;
          },
        });

        const entry: TtsCacheEntry = {
          buffer: execResult.data,
          mimeType: "audio/wav",
          engine: "gemini-3.8-flash-lite-tts:Kore",
          voiceName: "Kore",
        };
        setKoreCache(cacheKey, entry);
        aiMonitor.recordTtsOutcome({ ok: true, fallbackUsed: false });
        aiMonitor.recordRequestAttribution({
          channel: "tts",
          mode: "voice_tts",
          routeReason: "kore_tts_preserved",
          requestedModel: "gemini-3.8-flash-lite-tts",
          modelUsed: "gemini-3.8-flash-lite-tts",
          maskedKeyId: execResult.maskedKey,
          keyLabel: execResult.keyLabel,
          fallbackUsed: false,
          keyRotated: false,
          cached: false,
          latencyMs: Date.now() - startedAt,
          promptTokens: Math.ceil(cleanText.length / 4),
          outputTokens: 0,
          status: "ok",
        });
        return entry;
      } catch (err: any) {
        console.warn("[Kore TTS] Gemini TTS failed:", err?.message || err);
        if (params.allowFallback === false) {
          aiMonitor.recordTtsOutcome({ ok: false, error: err?.message || "Kore TTS failed" });
          throw err;
        }
      }
    }

    // Fallback to neural voice (Uzma for Urdu, Jenny for English) if Gemini TTS is unavailable or quota-limited
    try {
      const fallbackVoice = lang === "ur" ? "ur-PK-UzmaNeural" : "en-US-JennyNeural";
      const fallbackBuffer = await synthesizeNeuralSpeech({
        text: cleanText,
        voice: fallbackVoice,
        lang: lang === "ur" ? "ur" : "en",
      });

      const fallbackEntry: TtsCacheEntry = {
        buffer: fallbackBuffer,
        mimeType: "audio/mpeg",
        engine: "edge-neural-fallback",
        voiceName: fallbackVoice,
      };
      setKoreCache(cacheKey, fallbackEntry);
      aiMonitor.recordTtsOutcome({ ok: true, fallbackUsed: true });
      return fallbackEntry;
    } catch (fallbackErr: any) {
      aiMonitor.recordTtsOutcome({
        ok: false,
        fallbackUsed: true,
        error: fallbackErr?.message || "Both Kore TTS and fallback TTS failed",
      });
      throw fallbackErr;
    }
  });
}

export async function transcribeAudioClip(params: {
  base64Audio: string;
  mimeType: string;
  languageHint?: string;
}): Promise<string> {
  if (!aiKeyManager.hasAnyConfiguredKey()) {
    throw new AiServiceError(
      "Voice transcription service unavailable without a configured Gemini API key.",
      "UPSTREAM_ERROR",
      503
    );
  }

  const cleanedBase64 = String(params.base64Audio || "")
    .replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, "")
    .trim();

  if (!cleanedBase64 || cleanedBase64.length > 8_000_000) {
    throw new AiServiceError(
      "Audio recording is empty or too large (max ~6MB).",
      "BAD_REQUEST",
      400
    );
  }

  const startedAt = Date.now();
  try {
    const execResult = await aiKeyManager.executeVoiceWithKeyRotation<string>({
      voiceModel: "gemini-3.5-transcribe",
      apiVersion: "v1beta",
      source: "speech_recognition",
      timeoutMs: 20_000,
      operation: async ({ ai, signal }) => {
        const interaction = await (ai.interactions.create as any)(
          {
            model: "gemini-3.5-transcribe",
            input: [
              {
                type: "audio",
                data: cleanedBase64,
                mime_type: params.mimeType || "audio/webm",
              },
              {
                type: "text",
                text: params.languageHint
                  ? `Transcribe this voice query accurately (user may speak English, Urdu, or Roman Urdu). Language hint: ${params.languageHint}. Return only the transcribed words.`
                  : "Transcribe this voice query accurately (user may speak English, Urdu, or Roman Urdu). Return only the transcribed words.",
              },
            ],
            store: false,
          },
          { signal }
        );
        return String(interaction?.output_text || "").trim();
      },
    });
    aiMonitor.recordTranscribeOutcome({ ok: true });
    aiMonitor.recordRequestAttribution({
      channel: "transcribe",
      mode: "voice_stt",
      routeReason: "transcribe_preserved",
      requestedModel: "gemini-3.5-transcribe",
      modelUsed: "gemini-3.5-transcribe",
      maskedKeyId: execResult.maskedKey,
      keyLabel: execResult.keyLabel,
      fallbackUsed: false,
      keyRotated: false,
      cached: false,
      latencyMs: Date.now() - startedAt,
      promptTokens: 80,
      outputTokens: Math.ceil(execResult.data.length / 4),
      status: "ok",
    });
    return execResult.data;
  } catch (err: any) {
    aiMonitor.recordTranscribeOutcome({
      ok: false,
      error: err?.message || "Speech recognition error",
    });
    throw err;
  }
}
