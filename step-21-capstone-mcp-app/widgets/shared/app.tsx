// The screen's connection to its host, shared by the screens: it connects, shows
// the host's theme and hands over each tool result. A screen draws what the
// server sent and trusts nothing about its shape: parse() returns null for a
// result it can't use.
import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState } from "react";
import { applyHostContext } from "./host";

export type Loaded<T> = { kind: "loading" } | { kind: "no-host" } | { kind: "message"; message: string } | { kind: "data"; data: T };

export function useToolApp<T>(name: string, parse: (structured: unknown) => T | null) {
  const [view, setView] = useState<Loaded<T>>({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  const parseRef = useRef(parse);
  useEffect(() => {
    const app = new App({ name, version: "0.21.0" });
    appRef.current = app;
    // Handlers BEFORE connect(), so a result that arrives at once isn't missed.
    app.ontoolresult = (result) => {
      const data = result.isError ? null : parseRef.current(result.structuredContent);
      setView(data ? { kind: "data", data } : { kind: "message", message: "This could not be shown. Ask for it again in the chat." });
    };
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => applyHostContext(app.getHostContext()))
      .catch(() => setView({ kind: "no-host" }));
  }, [name]);
  return { view, app: appRef };
}

export function Status({ view }: { view: Loaded<unknown> }) {
  if (view.kind === "loading") return <p className="note">Loading…</p>;
  if (view.kind === "no-host") return <p className="note">This screen opens inside a chat. Ask for it there.</p>;
  if (view.kind === "message") return <p className="note">{view.message}</p>;
  return null;
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
export const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
export const num = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
