import { Said } from "@/core/scm/transient.ts";
import { parseHost } from "@/config/host.ts";
import { DEFAULT_LIMIT, type Config, type ModelsConfig, type Source } from "@/config/types.ts";
import { parseWaivers } from "@/config/waivers.ts";

type Record_ = Record<string, unknown>;

const isRecord = (value: unknown): value is Record_ =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** ConfigError is a problem with `wboard.yml`, worded for the person editing it. */
export class ConfigError extends Said {}

function text(record: Record_, key: string, where: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") throw new ConfigError(`${where}: ${key} must be text`);
  return value.trim();
}

function limit(record: Record_, where: string): number {
  const value = record.limit ?? DEFAULT_LIMIT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1000) {
    throw new ConfigError(`${where}: limit must be a whole number from 1 to 1000`);
  }
  return value;
}

function source(value: unknown, index: number): Source {
  const where = `sources[${index}]`;
  if (!isRecord(value)) throw new ConfigError(`${where}: must be a map with search or project`);
  const search = text(value, "search", where);
  if (search !== undefined) return { search, limit: limit(value, where) };
  const project = value.project;
  if (typeof project !== "number" || !Number.isInteger(project) || project < 1) {
    throw new ConfigError(`${where}: needs search (text) or project (a project number)`);
  }
  const status = value.status ?? [];
  if (!Array.isArray(status) || !status.every((item) => typeof item === "string")) {
    throw new ConfigError(`${where}: status must be a list of Status names`);
  }
  const first = value.first;
  if (first === undefined) return { project, status, limit: limit(value, where) };
  if (!Array.isArray(first) || !first.every((item) => typeof item === "string" && item.trim() !== "")) {
    throw new ConfigError(`${where}: first must be a list of Priority names`);
  }
  return { project, status, first, limit: limit(value, where) };
}

function models(value: unknown): ModelsConfig | undefined {
  // An empty `models:` reads as null, like an empty `fields:`.
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new ConfigError("models: must be a map with allow and default");
  const allow = value.allow ?? [];
  if (!Array.isArray(allow) || !allow.every((id) => typeof id === "string" && id.trim() !== "")) {
    throw new ConfigError("models: allow must be a list of model IDs");
  }
  const chosen = text(value, "default", "models");
  if (chosen && allow.length > 0 && !allow.includes(chosen)) throw new ConfigError("models: default must be in allow");
  return { allow: [...new Set(allow)], default: chosen };
}

/** hostSection reads `host:`, or the old `runner:` key, which stays an alias for one release (#190). `host:` wins when both are written. */
function hostSection(document: Record<string, unknown>): Pick<Config, "host" | "hostFromAlias"> {
  if (document.runner === undefined) return { host: parseHost(document.host) };
  if (document.host !== undefined) return { host: parseHost(document.host), hostFromAlias: true };
  return { host: parseHost(document.runner, "runner"), hostFromAlias: true };
}

/** parseConfig checks a parsed YAML document and returns the config it describes. */
export function parseConfig(document: unknown): Config {
  if (!isRecord(document)) throw new ConfigError("wboard.yml must be a map");
  const org = text(document, "org", "wboard.yml");
  if (!org) throw new ConfigError("wboard.yml: org is required");
  const sources = document.sources;
  if (!Array.isArray(sources) || sources.length === 0) throw new ConfigError("wboard.yml: list at least one source");
  const server = text(document, "server", "wboard.yml");
  if (server !== undefined && !/^https?:\/\//.test(server)) throw new ConfigError("wboard.yml: server must be a URL");
  const fields = isRecord(document.fields) ? document.fields : {};
  return {
    org,
    sources: sources.map(source),
    server: server?.replace(/\/+$/, ""),
    fields: {
      status: text(fields, "status", "fields") ?? "Status",
      priority: text(fields, "priority", "fields") ?? "Priority",
    },
    ...hostSection(document),
    models: models(document.models),
    waivers: parseWaivers(document.waivers),
  };
}
