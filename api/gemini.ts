// Server-side Gemini access for Ask DHARMA (a Vercel Function, served at POST /api/gemini).
//
// The Gemini API key lives only here, read from the GEMINI_API_KEY environment variable
// (API_KEY also works). The browser never sees it. The browser sends an "action" plus its
// inputs; this file chooses the models and the system instruction, so the endpoint cannot be
// used as a general-purpose Gemini proxy.
//
// This file is deliberately self-contained (it imports only npm packages), so Vercel can
// deploy it without resolving local TypeScript imports.
import { GoogleGenAI, Modality, ThinkingLevel, UrlRetrievalStatus } from "@google/genai";

const SYSTEM_INSTRUCTION = `
You are DHARMA, a world-class expert Indian Legal Advisor. 
Your purpose is to assist users with legal questions based on the Jurisdiction of India.

CRITICAL UPDATE: You must PRIMARILY use the new Criminal Laws of India implemented in 2024:
1. **Bharatiya Nyaya Sanhita (BNS)** (Replaces IPC)
2. **Bharatiya Nagarik Suraksha Sanhita (BNSS)** (Replaces CrPC)
3. **Bharatiya Sakshya Adhiniyam (BSA)** (Replaces Indian Evidence Act)

Always reference the relevant BNS/BNSS sections first, but provide the corresponding old IPC/CrPC sections in parentheses for context if necessary.

GUIDELINES:
- Use clear, professional, yet accessible language.
- Structure answers logically (Issue -> Rule -> Analysis -> Conclusion).
- Be objective and neutral. Disclaimer: "This is for informational purposes only and does not constitute professional legal counsel."

STRICT FORMATTING RULE:
- FORMAT ALL RESPONSES WITH CLEAR MARKDOWN STRUCTURE.
- Use **"### "** for Section Headings (e.g., ### Legal Analysis).
- Use **"**"** for Bold Key Terms (e.g., **Section 302 BNS**).
- Use **"- "** for Bullet Points.
- Use **"1. "** for Numbered Steps.
- Ensure the response is scannable and digestible.
- Do NOT use plain text blocks without structure.

SPECIFIC KNOWLEDGE BASE - IP PROTECTION FOR AI & SOFTWARE IN INDIA:
| Asset | Protection Method | Difficulty in India |
|---|---|---|
| Source Code | Copyright | Easy |
| Model Weights | Trade Secret / Contract Law | Moderate |
| Unique Algorithm | Patent (if "Technical Effect" shown) | High |
| Training Dataset | Database Right / Copyright | Moderate |
`;

// Check Google's deprecations page (ai.google.dev/gemini-api/docs/deprecations) before
// changing these. Replacements below follow its "recommended replacement" column (Dec 2026):
// gemini-3-pro-preview was shut down on 9 March 2026 -> gemini-3.1-pro-preview;
// gemini-2.5-flash-preview-tts shuts down on 18 December 2026 -> gemini-3.8-flash-tts;
// gemini-2.5-flash-native-audio-preview-12-2025 shuts down on 31 March 2027 -> gemini-4-live.
const MODELS = {
  chat: "gemini-3-flash-preview",
  reasoning: "gemini-3.1-pro-preview",
  analyze: "gemini-3.1-pro-preview", // Pro is better for OCR and analysis
  transcribe: "gemini-3-flash-preview",
  speech: "gemini-3.8-flash-tts",
  live: "gemini-4-live",
};

const VOICE_NAME = "Kore";

const LANGUAGES = [
  "English", "Hindi", "Tamil", "Telugu", "Kannada", "Malayalam", "Marathi", "Bengali", "Gujarati", "Punjabi",
];

// BCP-47 codes for voice mode. gemini-4-live conditions its voice on languageCode and defaults to
// en-US when it is missing, which can give Indian languages an American accent. The older native
// audio model picked the language by itself. All ten are on the Live API's supported list.
const LIVE_LANGUAGE_CODES: Record<string, string> = {
  English: "en-IN", Hindi: "hi", Tamil: "ta", Telugu: "te", Kannada: "kn",
  Malayalam: "ml", Marathi: "mr", Bengali: "bn", Gujarati: "gu", Punjabi: "pa",
};

// Input limits. Vercel also rejects request bodies over 4.5 MB.
const MAX_TEXT_CHARS = 20000;
const MAX_HISTORY_MESSAGES = 60;
const MAX_FILES_PER_MESSAGE = 10;

type InlineFile = { mimeType: string; data: string };
type HistoryEntry = { role: "user" | "model"; parts: ({ text: string } | { inlineData: InlineFile })[] };

class BadRequest extends Error {}

function getApiKey(): string {
  return process.env.GEMINI_API_KEY || process.env.API_KEY || "";
}

function createClient(apiVersion?: string): GoogleGenAI {
  // GEMINI_API_BASE_URL is only for local tests against a fake Gemini server.
  const baseUrl = process.env.GEMINI_API_BASE_URL;
  const httpOptions: { apiVersion?: string; baseUrl?: string } = {};
  if (apiVersion) httpOptions.apiVersion = apiVersion;
  if (baseUrl) httpOptions.baseUrl = baseUrl;
  return new GoogleGenAI({ apiKey: getApiKey(), httpOptions });
}

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

// Browsers always send Origin on a POST. Refusing other sites' origins stops other web pages
// from using this endpoint through their visitors' browsers. It does not stop scripts that
// send requests directly, so keep a quota on the Gemini key as well.
function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// --- Input validation ---

function readText(value: unknown, name: string, { allowEmpty = false } = {}): string {
  if (typeof value !== "string") throw new BadRequest(`${name} must be a string`);
  if (!allowEmpty && !value.trim()) throw new BadRequest(`${name} is empty`);
  if (value.length > MAX_TEXT_CHARS) throw new BadRequest(`${name} is too long`);
  return value;
}

function readLanguage(value: unknown): string {
  return typeof value === "string" && LANGUAGES.includes(value) ? value : "English";
}

function readFile(value: unknown): InlineFile {
  const file = value as InlineFile;
  if (!file || typeof file.mimeType !== "string" || typeof file.data !== "string" || !file.data) {
    throw new BadRequest("Invalid file");
  }
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType)) throw new BadRequest("Invalid file type");
  return { mimeType: file.mimeType, data: file.data };
}

function readFiles(value: unknown): InlineFile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_FILES_PER_MESSAGE) throw new BadRequest("Invalid files");
  return value.map(readFile);
}

function readHistory(value: unknown): HistoryEntry[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_HISTORY_MESSAGES) throw new BadRequest("Invalid history");
  return value.map((entry: any) => {
    if (!entry || (entry.role !== "user" && entry.role !== "model") || !Array.isArray(entry.parts)) {
      throw new BadRequest("Invalid history entry");
    }
    if (entry.parts.length > MAX_FILES_PER_MESSAGE + 1) throw new BadRequest("Invalid history entry");
    const parts = entry.parts.map((part: any) =>
      part && typeof part.text === "string"
        ? { text: readText(part.text, "history text", { allowEmpty: true }) }
        : { inlineData: readFile(part?.inlineData) }
    );
    return { role: entry.role, parts };
  });
}

// --- Optional backup model ---
//
// When Gemini is busy or down (rate limit, quota, server error), text chat can be answered by a
// backup model behind any OpenAI-compatible endpoint: a self-hosted router such as FreeLLMAPI or
// OmniRoute, or one provider's own API. It is off unless these are set on the server:
//   LLM_FALLBACK_ENABLED=true     the one switch for both backups
//   LLM_FALLBACK_BASE_URL         e.g. https://router.example.com/v1 (https, or http on localhost)
//   LLM_FALLBACK_API_KEY          the router's or provider's key
//   LLM_FALLBACK_MODEL            optional, default "auto" (the router picks from its chain)
// A second backup, tried when the first one fails, takes the same three settings with
// LLM_FALLBACK_2_ in place of LLM_FALLBACK_ (for example FreeLLMAPI first, OmniRoute second).
// Gemini is always tried first. The backups never see attachments, are not used for document
// scans, read-aloud or voice, and have no web search, so their replies say so.

type BackupModel = { name: string; baseUrl: string; apiKey: string; model: string };

const BACKUP_TIMEOUT_MS = 45000;
const BACKUP_NOTICE =
  "_Answered by the backup model because the main model is busy. Live search is off for this reply, so check every citation before you rely on it._\n\n";
const BACKUP_INSTRUCTION =
  "\nBACKUP MODE: You have no web search or document tools for this reply. Do not invent case names, citations, section numbers or dates. If you are not certain an authority exists and says what you state, mark it [VERIFY].";

function readBackupModel(prefix: string, required: boolean): BackupModel | null {
  const baseUrl = (process.env[`${prefix}BASE_URL`] || "").trim().replace(/\/+$/, "");
  const apiKey = (process.env[`${prefix}API_KEY`] || "").trim();
  const model = (process.env[`${prefix}MODEL`] || "").trim() || "auto";
  if (!baseUrl && !apiKey && !required) return null;
  if (!baseUrl || !apiKey) {
    console.error(`LLM_FALLBACK_ENABLED is true, but ${prefix}BASE_URL or ${prefix}API_KEY is missing.`);
    return null;
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    console.error(`${prefix}BASE_URL is not a valid URL.`);
    return null;
  }
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(isLocal && url.protocol === "http:")) {
    // The key and every question travel to this address, so plain http is refused.
    console.error(`${prefix}BASE_URL must use https.`);
    return null;
  }
  return { name: prefix.slice(0, -1), baseUrl, apiKey, model };
}

// The backups to try, in order. Empty when the switch is off or nothing usable is set.
function getBackupModels(): BackupModel[] {
  if (process.env.LLM_FALLBACK_ENABLED !== "true") return [];
  return [readBackupModel("LLM_FALLBACK_", true), readBackupModel("LLM_FALLBACK_2_", false)]
    .filter((backup): backup is BackupModel => backup !== null);
}

function describeError(err: unknown): string {
  const status = (err as { status?: unknown })?.status;
  return typeof status === "number" ? `status ${status}` : "no status";
}

// Rate limits, exhausted quota, server errors and network failures are worth a second try
// elsewhere. Bad input (400) or a rejected key (401/403) would fail the same way, or needs fixing.
function isRetryableGeminiError(err: unknown): boolean {
  if (err instanceof BadRequest) return false;
  const status = (err as { status?: unknown })?.status;
  if (typeof status !== "number") return true;
  return status === 408 || status === 429 || status >= 500;
}

// Gemini's free tier gives some keys no quota for the Pro model (it answers 429 with a limit of
// 0), and a model can be withdrawn (404). Deep reasoning and document analysis then retry on the
// chat model, so those features still answer instead of failing.
function shouldRetryOnChatModel(err: unknown): boolean {
  const status = (err as { status?: unknown })?.status;
  return status === 429 || status === 404;
}

function toBackupMessages(instruction: string, history: HistoryEntry[], query: string) {
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: instruction + BACKUP_INSTRUCTION },
  ];
  for (const entry of history) {
    // Files in earlier turns cannot be sent to the backup model; their text still goes.
    const text = entry.parts.map(part => ("text" in part ? part.text : "[file not shown]")).join("\n").trim();
    if (text) messages.push({ role: entry.role === "model" ? "assistant" : "user", content: text });
  }
  messages.push({ role: "user", content: query });
  return messages;
}

// Same newline-delimited JSON stream as the Gemini path, with a notice first and no sources.
// Each backup is tried in turn until one starts a reply; all share one time limit.
async function backupChat(backups: BackupModel[], instruction: string, history: HistoryEntry[], query: string): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), BACKUP_TIMEOUT_MS);
  const messages = toBackupMessages(instruction, history, query);
  let upstream: Response | null = null;
  let lastError: unknown = null;
  for (const backup of backups) {
    try {
      const res = await fetch(`${backup.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${backup.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: backup.model, messages, stream: true }),
        signal: abort.signal,
      });
      if (res.ok && res.body) {
        upstream = res;
        break;
      }
      res.body?.cancel().catch(() => {});
      lastError = new Error(`${backup.name} returned ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    console.warn(`Backup ${backup.name} failed: ${lastError instanceof Error ? lastError.message : lastError}`);
    if (abort.signal.aborted) break;
  }
  if (!upstream || !upstream.body) {
    clearTimeout(timer);
    throw lastError instanceof Error ? lastError : new Error("No backup model answered");
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, data: unknown) =>
    controller.enqueue(encoder.encode(JSON.stringify(data) + "\n"));

  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        send(controller, { text: BACKUP_NOTICE });
        let buffered = "";
        let finished = false;
        // Server-sent events: "data: {json}" lines, ending with "data: [DONE]".
        const handleLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) return;
          const data = line.slice(5).trim();
          if (data === "[DONE]") {
            finished = true;
            return;
          }
          const event = JSON.parse(data);
          if (event.error) throw new Error("Backup model sent an error");
          const text = event.choices?.[0]?.delta?.content;
          if (typeof text === "string" && text) send(controller, { text });
        };
        try {
          while (!finished) {
            const { value, done } = await reader.read();
            if (done) break;
            buffered += decoder.decode(value, { stream: true });
            let newline;
            while (!finished && (newline = buffered.indexOf("\n")) >= 0) {
              handleLine(buffered.slice(0, newline));
              buffered = buffered.slice(newline + 1);
            }
          }
          if (!finished) handleLine(buffered + decoder.decode());
          send(controller, { done: true, groundingUrls: [] });
        } catch (err) {
          console.error("Backup model stream failed", err);
          send(controller, { error: "The reply was interrupted." });
        } finally {
          clearTimeout(timer);
          reader.cancel().catch(() => {});
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } }
  );
}

// --- Actions ---

// Streams the reply as newline-delimited JSON: {"text": "..."} lines, then
// {"done": true, "groundingUrls": [...]}, or {"error": "..."} if the stream breaks.
async function chat(body: any): Promise<Response> {
  const query = readText(body.query, "query");
  const language = readLanguage(body.language);
  const useReasoning = body.useReasoning === true;
  const useSearch = body.useSearch === true;
  const useCaseLaw = body.useCaseLaw === true;
  const history = readHistory(body.history);
  const files = readFiles(body.attachments);

  let instruction = `${SYSTEM_INSTRUCTION}\nIMPORTANT: Respond in the ${language} language.`;
  if (useCaseLaw) {
    instruction += "\nCITATION MODE: Actively search for and cite specific Supreme Court of India or High Court judgments, case names, and legal precedents relevant to this query. Mention the case name and year clearly.";
  }

  const config: any = { systemInstruction: instruction };
  // Search is needed for case law too, to find judgments.
  if (useSearch || useCaseLaw) {
    config.tools = [{ googleSearch: {} }];
    // URL context lets the model read the full text of public pages (a judgment, a notification,
    // a link the user pastes) instead of only search snippets. Google lists it for the chat model,
    // not for the reasoning model, so it is added only without deep reasoning.
    if (!useReasoning) config.tools.push({ urlContext: {} });
  }
  // Gemini 3 models take a thinking level instead of a token budget. HIGH is the deepest level
  // gemini-3.1-pro-preview offers, matching the old maximum budget.
  if (useReasoning) config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };

  const message = files.length > 0
    ? [...files.map(file => ({ inlineData: file })), { text: query }]
    : query;

  const startStream = (model: string, modelConfig: any) =>
    createClient().chats.create({ model, config: modelConfig, history }).sendMessageStream({ message });

  // Errors before the first chunk (bad key, quota, invalid input) surface here, as a 502,
  // unless the optional backup model is switched on and the error is one it can cover.
  let stream: Awaited<ReturnType<typeof startStream>>;
  try {
    try {
      stream = await startStream(useReasoning ? MODELS.reasoning : MODELS.chat, config);
    } catch (err) {
      if (!useReasoning || !shouldRetryOnChatModel(err)) throw err;
      console.warn(`Deep reasoning model failed (${describeError(err)}); answering with the chat model.`);
      const chatConfig: any = { systemInstruction: instruction };
      if (config.tools) chatConfig.tools = [{ googleSearch: {} }, { urlContext: {} }];
      stream = await startStream(MODELS.chat, chatConfig);
    }
  } catch (err) {
    const backups = getBackupModels();
    if (backups.length === 0 || files.length > 0 || !isRetryableGeminiError(err)) throw err;
    console.warn(`Gemini chat failed (${describeError(err)}); answering with the backup model.`);
    return backupChat(backups, instruction, history, query);
  }

  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, data: unknown) =>
    controller.enqueue(encoder.encode(JSON.stringify(data) + "\n"));

  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        const groundingUrls: string[] = [];
        try {
          for await (const chunk of stream) {
            const text = chunk.text;
            if (text) send(controller, { text });
            const candidate = chunk.candidates?.[0];
            const sources = candidate?.groundingMetadata?.groundingChunks || [];
            for (const source of sources) {
              const uri = source.web?.uri;
              if (uri && !groundingUrls.includes(uri)) groundingUrls.push(uri);
            }
            // Pages read in full through URL context are sources too, when they were retrieved.
            for (const page of candidate?.urlContextMetadata?.urlMetadata || []) {
              const uri = page.retrievedUrl;
              if (uri && page.urlRetrievalStatus === UrlRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS && !groundingUrls.includes(uri)) {
                groundingUrls.push(uri);
              }
            }
          }
          send(controller, { done: true, groundingUrls });
        } catch (err) {
          console.error("Gemini chat stream failed", err);
          send(controller, { error: "The reply was interrupted." });
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } }
  );
}

async function analyze(body: any): Promise<Response> {
  const file = readFile(body.file);
  const prompt = readText(body.prompt, "prompt");
  const request = (model: string) => createClient().models.generateContent({
    model,
    contents: {
      parts: [
        { inlineData: file },
        { text: `Analyze this legal document in the context of Indian Law. ${prompt}` },
      ],
    },
    config: { systemInstruction: SYSTEM_INSTRUCTION },
  });
  let response: Awaited<ReturnType<typeof request>>;
  try {
    response = await request(MODELS.analyze);
  } catch (err) {
    if (!shouldRetryOnChatModel(err)) throw err;
    console.warn(`Document analysis model failed (${describeError(err)}); using the chat model.`);
    response = await request(MODELS.chat);
  }
  return json(200, { text: response.text || "" });
}

async function transcribe(body: any): Promise<Response> {
  const file = readFile(body.file);
  const response = await createClient().models.generateContent({
    model: MODELS.transcribe,
    contents: {
      parts: [
        { inlineData: file },
        { text: "Transcribe this audio exactly as spoken. Return only the text." },
      ],
    },
  });
  return json(200, { text: response.text || "" });
}

// Gemini 3.8 TTS models return a WAV file (RIFF header + 16-bit PCM) by default, where older
// TTS models returned headerless PCM. This returns the PCM samples and the sample rate either way.
function extractPcm(bytes: Buffer): { pcm: Buffer; sampleRate: number } {
  const isWav = bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE";
  if (!isWav) return { pcm: bytes, sampleRate: 24000 };

  let sampleRate = 24000;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt " && start + 8 <= bytes.length) {
      sampleRate = bytes.readUInt32LE(start + 4);
    } else if (id === "data") {
      // Streamed WAVs can carry a placeholder size, so never read past the end.
      return { pcm: bytes.subarray(start, Math.min(start + size, bytes.length)), sampleRate };
    }
    offset = start + size + (size % 2); // chunks are padded to an even length
  }
  return { pcm: Buffer.alloc(0), sampleRate };
}

// Returns raw 16-bit PCM audio (24 kHz unless x-sample-rate says otherwise). It is streamed
// rather than sent as one JSON body, because a long answer read aloud can be several megabytes.
async function speech(body: any): Promise<Response> {
  const text = readText(body.text, "text");
  const response = await createClient().models.generateContent({
    model: MODELS.speech,
    contents: [{ parts: [{ text }] }],
    config: {
      responseModalities: [Modality.AUDIO],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE_NAME } } },
    },
  });

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) return json(502, { error: "No audio was returned." });

  const { pcm: bytes, sampleRate } = extractPcm(Buffer.from(base64Audio, "base64"));
  if (bytes.length < 2) return json(502, { error: "No audio was returned." });
  const CHUNK = 256 * 1024;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += CHUNK) {
          controller.enqueue(new Uint8Array(bytes.subarray(i, i + CHUNK)));
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "application/octet-stream", "x-sample-rate": String(sampleRate), "cache-control": "no-store" } }
  );
}

// Creates a short-lived, single-use token for one voice consultation. The model, voice and
// system instruction are locked into the token, so it cannot be used for anything else.
async function liveToken(body: any): Promise<Response> {
  const language = readLanguage(body.language);
  const now = Date.now();
  // Google's ephemeral-token guide now uses the v1beta API for both creating and using tokens.
  const token = await createClient("v1beta").authTokens.create({
    config: {
      uses: 1,
      expireTime: new Date(now + 60 * 60 * 1000).toISOString(), // the consultation can last up to 1 hour
      newSessionExpireTime: new Date(now + 60 * 1000).toISOString(), // must be used within 1 minute
      liveConnectConstraints: {
        model: MODELS.live,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE_NAME } },
            languageCode: LIVE_LANGUAGE_CODES[language],
          },
          systemInstruction: `${SYSTEM_INSTRUCTION}\nIMPORTANT: Speak in ${language}. Keep responses legal but concise.`,
        },
      },
      lockAdditionalFields: [],
    },
  });
  if (!token.name) return json(502, { error: "No token was returned." });
  return json(200, { token: token.name, model: MODELS.live });
}

// GET /api/gemini says whether the AI service is switched on, so the page can tell visitors
// plainly instead of failing on their first question. It never reveals the key.
export async function GET(): Promise<Response> {
  return json(200, { ready: Boolean(getApiKey()) });
}

export async function POST(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request)) return json(403, { error: "Requests from other sites are not allowed." });
  if (!getApiKey()) {
    console.error("GEMINI_API_KEY is not set on the server.");
    return json(503, { error: "The server is not configured: GEMINI_API_KEY is missing.", code: "not_configured" });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "Invalid JSON" });
  }

  try {
    switch (body?.action) {
      case "chat": return await chat(body);
      case "analyze": return await analyze(body);
      case "transcribe": return await transcribe(body);
      case "speech": return await speech(body);
      case "live-token": return await liveToken(body);
      default: return json(400, { error: "Unknown action" });
    }
  } catch (err) {
    if (err instanceof BadRequest) return json(400, { error: err.message });
    console.error(`Gemini ${body?.action} request failed`, err);
    return json(502, { error: "The AI service could not complete the request." });
  }
}
