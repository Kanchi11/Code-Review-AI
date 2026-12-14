/**
 * Structured JSON logger (one JSON object per line, to stderr) so logs can be shipped to any
 * log system and queried by field. Child loggers carry context such as the request id.
 * LOG_LEVEL=debug|info|warn|error|silent; LOG_FORMAT=pretty for human-readable local output.
 */
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level | "silent", number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export function createLogger(base: Record<string, unknown> = {}, out: (line: string) => void = (l) => process.stderr.write(l + "\n")): Logger {
  const min = ORDER[(process.env.LOG_LEVEL as Level) ?? "info"] ?? ORDER.info;
  const pretty = process.env.LOG_FORMAT === "pretty";
  const write = (level: Level, msg: string, fields?: Record<string, unknown>) => {
    if (ORDER[level] < min) return;
    const rec = { time: new Date().toISOString(), level, msg, ...base, ...fields };
    if (pretty) {
      const extra = Object.entries({ ...base, ...fields }).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ");
      out(`${rec.time.slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${msg}${extra ? "  " + extra : ""}`);
    } else {
      out(JSON.stringify(rec, (_k, v) => (v instanceof Error ? { message: v.message, name: v.name } : v)));
    }
  };
  return {
    debug: (m, f) => write("debug", m, f),
    info: (m, f) => write("info", m, f),
    warn: (m, f) => write("warn", m, f),
    error: (m, f) => write("error", m, f),
    child: (fields) => createLogger({ ...base, ...fields }, out),
  };
}

export const log = createLogger({ service: "codereview-ai" });
