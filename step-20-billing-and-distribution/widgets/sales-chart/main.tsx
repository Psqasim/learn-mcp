// The sales chart widget's entry point: it receives the get_sales_summary
// result, and calls get_sales_summary again (through the host) when a button
// asks for another grouping.
import { App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyHostContext } from "../shared/host";
import { viewFromResult, type Grouping, type View } from "./data";
import { SalesChart } from "./SalesChart";
import "../shared/base.css";
import "./styles.css";

function SalesChartApp() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  // The date range and size of the call that opened this screen: a button keeps them.
  const filters = useRef<Record<string, unknown>>({});
  // One switch at a time, so an older answer can't replace a newer one.
  const switching = useRef(false);

  useEffect(() => {
    const app = new App({ name: "stockroom-sales-chart", version: "0.9.0" });
    appRef.current = app;
    // Handlers BEFORE connect(), so a result that arrives at once isn't missed.
    app.ontoolinput = (params) => {
      const { groupBy: _ignored, ...rest } = params.arguments ?? {};
      filters.current = rest;
    };
    app.ontoolresult = (result) => setView(viewFromResult(result));
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => applyHostContext(app.getHostContext()))
      .catch(() => setView({ kind: "no-host" }));
  }, []);

  const fetchGrouping = useCallback(async (groupBy: Grouping): Promise<View> => {
    const app = appRef.current;
    if (!app) return { kind: "no-host" };
    try {
      return viewFromResult(
        await app.callServerTool({ name: "get_sales_summary", arguments: { ...filters.current, groupBy } }),
      );
    } catch (error) {
      return { kind: "error", message: error instanceof Error ? error.message : "The request failed." };
    }
  }, []);

  const switchTo = useCallback(
    async (groupBy: Grouping) => {
      if (view.kind !== "ready" || switching.current) return;
      switching.current = true;
      const current = view;
      setView({ ...current, switchingTo: groupBy, switchError: null });
      const next = await fetchGrouping(groupBy);
      switching.current = false;
      // A failed switch keeps the chart that is on screen and says why.
      setView(
        next.kind === "ready"
          ? next
          : { ...current, switchingTo: null, switchError: next.kind === "error" ? next.message : "Could not switch." },
      );
    },
    [view, fetchGrouping],
  );

  const retry = useCallback(async () => {
    setView({ kind: "loading" });
    setView(await fetchGrouping("month"));
  }, [fetchGrouping]);

  return <SalesChart view={view} onGroupBy={switchTo} onRetry={retry} />;
}

createRoot(document.getElementById("root")!).render(<SalesChartApp />);
