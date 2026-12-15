import Anthropic from "@anthropic-ai/sdk";
import type { ModelsConfig } from "@/config/types.ts";
import type { Fetch } from "@/github/client.ts";
import { digest } from "@/presence/auth.ts";
import { keyedCache } from "@/web/cache.ts";

/** ModelChoice is one model the picker offers. */
export interface ModelChoice {
  id: string;
  name: string;
}

/** ModelList is what the picker shows: the allowed models and the one picked by default. */
export interface ModelList {
  models: ModelChoice[];
  default?: string;
}

/** listModels returns the models an Anthropic API key can use, newest first. It throws when the key is refused. */
export async function listModels(apiKey: string, fetcher?: Fetch): Promise<ModelChoice[]> {
  const options = fetcher ? { fetch: fetcher as unknown as typeof fetch } : {};
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 10_000, ...options });
  const models: ModelChoice[] = [];
  for await (const model of client.models.list()) models.push({ id: model.id, name: model.display_name });
  return models;
}

/** allowedModels narrows a key's models to the org's allowlist and picks the default. */
export function allowedModels(models: ModelChoice[], config: ModelsConfig | undefined): ModelList {
  const allow = config?.allow ?? [];
  const kept = allow.length === 0 ? models : models.filter((model) => allow.includes(model.id));
  const wanted = config?.default;
  return { models: kept, default: kept.some((model) => model.id === wanted) ? wanted : kept[0]?.id };
}

// What a key can use depends only on the key, so lists are shared by key, under a hash of it, across people and orgs.
const lists = keyedCache<ModelChoice[]>(5 * 60_000);

/** modelsFor lists the models a key can use, cached for five minutes under a hash of the key. */
export const modelsFor = async (apiKey: string, fetcher?: Fetch): Promise<ModelChoice[]> =>
  lists(await digest(apiKey), () => listModels(apiKey, fetcher));
