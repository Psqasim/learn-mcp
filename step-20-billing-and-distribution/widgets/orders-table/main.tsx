// The orders table widget's entry point: it connects to the host, receives the
// list_orders result, and calls list_orders again (through the host) for the
// next page. The host adds its own sign-in: the widget never sees a token and
// can only call tools the host lets it call.
import { App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyHostContext } from "../shared/host";
import { appendPage, viewFromResult, type View } from "./data";
import { OrdersTable } from "./OrdersTable";
import "./styles.css";

function OrdersTableApp() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  // The filters of the call that opened this screen, so "Load more" asks for
  // the same orders. The cursor is added on top, never stored here.
  const filters = useRef<Record<string, unknown>>({});

  useEffect(() => {
    const app = new App({ name: "stockroom-orders-table", version: "0.9.0" });
    appRef.current = app;
    // Set the handlers BEFORE connect(), so a result that arrives at once isn't missed.
    app.ontoolinput = (params) => {
      const { cursor: _ignored, ...rest } = params.arguments ?? {};
      filters.current = rest;
    };
    app.ontoolresult = (result) => setView(viewFromResult(result));
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => applyHostContext(app.getHostContext()))
      .catch(() => setView({ kind: "no-host" }));
  }, []);

  const fetchPage = useCallback(async (cursor: string | null): Promise<View> => {
    const app = appRef.current;
    if (!app) return { kind: "no-host" };
    try {
      const result = await app.callServerTool({
        name: "list_orders",
        arguments: { ...filters.current, ...(cursor ? { cursor } : {}) },
      });
      return viewFromResult(result);
    } catch (error) {
      return { kind: "error", message: error instanceof Error ? error.message : "The request failed." };
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (view.kind !== "ready" || view.nextCursor === null) return;
    const current = view;
    setView({ ...current, loadingMore: true, moreError: null });
    const next = await fetchPage(current.nextCursor);
    setView(appendPage(current, next));
  }, [view, fetchPage]);

  const retry = useCallback(async () => {
    setView({ kind: "loading" });
    setView(await fetchPage(null));
  }, [fetchPage]);

  return <OrdersTable view={view} onLoadMore={loadMore} onRetry={retry} />;
}

createRoot(document.getElementById("root")!).render(<OrdersTableApp />);
