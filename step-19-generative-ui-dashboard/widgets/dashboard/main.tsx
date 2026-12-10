// The dashboard's entry point: it receives the show_dashboard result, and
// calls show_dashboard again (through the host) when a period button is pressed.
// When the period changes it tells the model what is on screen, because the
// model cannot see the widget (updateModelContext).
import { App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyHostContext } from "../shared/host";
import { contextText, viewFromResult, type PeriodKey, type View } from "./data";
import { Dashboard } from "./Dashboard";
import "../shared/base.css";
import "../shared/ui.css";
import "./styles.css";

function DashboardApp() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  // The panels of the call that opened this screen: a button keeps them.
  const panels = useRef<string[]>([]);
  const switching = useRef(false);

  const tellModel = useCallback((next: View) => {
    const app = appRef.current;
    if (!app || next.kind !== "ready") return;
    // Best effort: a host that doesn't take context just ignores it.
    app.updateModelContext({ content: [{ type: "text", text: contextText(next) }] }).catch(() => {});
  }, []);

  useEffect(() => {
    const app = new App({ name: "stockroom-dashboard", version: "0.19.0" });
    appRef.current = app;
    app.ontoolinput = (params) => {
      const given = params.arguments?.panels;
      panels.current = Array.isArray(given) ? given.filter((p): p is string => typeof p === "string") : [];
    };
    app.ontoolresult = (result) => {
      const next = viewFromResult(result);
      if (next.kind === "ready" && panels.current.length === 0) panels.current = next.panels;
      setView(next);
    };
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => applyHostContext(app.getHostContext()))
      .catch(() => setView({ kind: "no-host" }));
  }, []);

  const fetchPeriod = useCallback(async (period: PeriodKey): Promise<View> => {
    const app = appRef.current;
    if (!app) return { kind: "no-host" };
    try {
      return viewFromResult(await app.callServerTool({ name: "show_dashboard", arguments: { period, panels: panels.current } }));
    } catch (error) {
      return { kind: "error", message: error instanceof Error ? error.message : "The request failed." };
    }
  }, []);

  const switchTo = useCallback(
    async (period: PeriodKey) => {
      if (view.kind !== "ready" || switching.current) return;
      switching.current = true;
      const current = view;
      setView({ ...current, switchingTo: period, switchError: null });
      const next = await fetchPeriod(period);
      switching.current = false;
      if (next.kind === "ready") {
        setView(next);
        tellModel(next);
      } else {
        // A failed switch keeps the dashboard that is on screen and says why.
        setView({ ...current, switchingTo: null, switchError: next.kind === "error" ? next.message : "Could not switch." });
      }
    },
    [view, fetchPeriod, tellModel],
  );

  const retry = useCallback(async () => {
    setView({ kind: "loading" });
    setView(await fetchPeriod("last_quarter"));
  }, [fetchPeriod]);

  return <Dashboard view={view} onPeriod={switchTo} onRetry={retry} />;
}

createRoot(document.getElementById("root")!).render(<DashboardApp />);
