// Builds the Claude requests, sends them and turns failures into codes the app can act on.
// The SDK is not imported here: the app loads it only when it is needed, so the app opens offline.
import { readingPrompt, receiptSchema, RECHECK_NOTE, COMMENT_PROMPT, answerPrompt, expenseTool, QUERY_TOOL } from "./prompt.js";

export const MODELS = { sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5", opus: "claude-opus-5-6" };

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const MAX_TOOL_ROUNDS = 6;

export class AppError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

// These pass by themselves: the receipt waits and is sent again.
const TEMPORARY = new Set(["network", "rate_limit", "overloaded", "rate_unavailable"]);
export const isTemporary = (err) => TEMPORARY.has(err?.code);

export function toAppError(err) {
  if (err instanceof AppError) return err;
  const status = err?.status;
  if (status === 401 || status === 403) return new AppError("auth");
  if (status === 400 && /credit balance/i.test(err?.message ?? "")) return new AppError("no_credit");
  if (status === 404) return new AppError("model_unavailable");
  if (status === 413) return new AppError("too_large");
  if (status === 429) return new AppError("rate_limit");
  if (status >= 500) return new AppError("overloaded");
  const name = err?.constructor?.name ?? "";
  if (status === undefined && (name.includes("Connection") || err instanceof TypeError)) return new AppError("network");
  return new AppError("unknown", err?.message ?? String(err));
}

function baseParams(model, effort, maxTokens) {
  const params = { model: MODELS[model] ?? MODELS.sonnet, max_tokens: maxTokens, output_config: { effort } };
  // A request declined by a safety filter is answered by another model. Haiku has no such option.
  if (params.model !== MODELS.haiku) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = "default";
  }
  return params;
}

function partBlocks(parts) {
  return parts.flatMap((part, i) => [
    { type: "text", text: `${part.label ?? `File ${i + 1}`}:` },
    part.kind === "pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: part.base64 } }
      : { type: "image", source: { type: "base64", media_type: "image/jpeg", data: part.base64 } },
  ]);
}

export function buildReading({ model, parts, categories, today, subscriptions = [], note = "", recheck = false }) {
  const params = baseParams(model, "medium", 16000);
  params.system = readingPrompt(categories);
  params.output_config.format = { type: "json_schema", schema: receiptSchema(categories) };
  const text = [
    "Read the receipts in these files.",
    today ? `Today is ${today}.` : "",
    subscriptions.length ? `Known subscriptions: ${JSON.stringify(subscriptions)}` : "",
    recheck ? RECHECK_NOTE : "",
    note ? `The person added this note about the purchase: ${note}` : "",
  ].filter(Boolean).join("\n");
  params.messages = [{ role: "user", content: [...partBlocks(parts), { type: "text", text }] }];
  return params;
}

export function buildComment({ model, data }) {
  const params = baseParams(model, "low", 4000);
  params.system = COMMENT_PROMPT;
  params.messages = [{ role: "user", content: `<data>\n${JSON.stringify(data)}\n</data>` }];
  return params;
}

export function buildAnswer({ model, question, history, context, categories }) {
  const params = baseParams(model, "low", 16000);
  params.system = answerPrompt(categories);
  params.tools = [QUERY_TOOL, expenseTool(categories)];
  params.messages = [
    ...history.flatMap((h) => [{ role: "user", content: h.question }, { role: "assistant", content: h.answer }]),
    { role: "user", content: `<context>\n${JSON.stringify(context)}\n</context>\n\n${question}` },
  ];
  return params;
}

// onUsage gets the token counts of every answer, also a refused or unreadable one: it is billed.
async function request(client, params, onUsage) {
  let response;
  try {
    response = await client.beta.messages.create(params);
  } catch (err) {
    throw toAppError(err);
  }
  try {
    onUsage?.(response.usage, response.model ?? params.model);
  } catch {
    // The counter must never break the work.
  }
  if (response.stop_reason === "refusal") throw new AppError("refusal");
  if (response.stop_reason === "max_tokens") throw new AppError("cut_off");
  if (response.stop_reason === "schema_enforcement_failed") throw new AppError("bad_json");
  return response;
}

const textOf = (response) => response.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();

export async function readReceipts(client, params, { onUsage } = {}) {
  const response = await request(client, params, onUsage);
  try {
    return JSON.parse(textOf(response));
  } catch {
    throw new AppError("bad_json");
  }
}

export async function comment(client, params, { onUsage } = {}) {
  return textOf(await request(client, params, onUsage));
}

// Returns the text of the answer, or "" when the message was a purchase and add() has taken it.
export async function answer(client, params, { onUsage, query, add }) {
  const messages = [...params.messages];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const response = await request(client, { ...params, messages }, onUsage);
    if (response.stop_reason !== "tool_use") return textOf(response);
    let added = false;
    const results = response.content.filter((b) => b.type === "tool_use").map((call) => {
      try {
        if (call.name === "add_expenses") {
          add(call.input);
          added = true;
          return null;
        }
        return { type: "tool_result", tool_use_id: call.id, content: JSON.stringify(query(call.input)) };
      } catch (err) {
        return { type: "tool_result", tool_use_id: call.id, content: String(err?.message ?? err), is_error: true };
      }
    });
    // The cards show what was saved, so a second paid answer is not needed.
    if (added) return "";
    messages.push({ role: "assistant", content: response.content }, { role: "user", content: results });
  }
  throw new AppError("too_many_steps");
}
