// The report screen's entry point: it receives the tool result that started the
// report, then asks get_report_status (through the host) until the figures are
// ready.
import { App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyHostContext } from "../shared/host";
import { reportIdOf, stillWorking, viewFromResult, type View } from "./data";
import { TaskStatus } from "./TaskStatus";
import "../shared/base.css";
import "./styles.css";

const POLL_MS = 3000;
// About five minutes of asking; after that the Refresh button is enough.
const MAX_POLLS = 100;

function TaskStatusApp() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  const polls = useRef(0);

  useEffect(() => {
    const app = new App({ name: "stockroom-task-status", version: "0.15.0" });
    appRef.current = app;
    // Handlers BEFORE connect(), so a result that arrives at once isn't missed.
    app.ontoolresult = (result) => setView(viewFromResult(result));
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => applyHostContext(app.getHostContext()))
      .catch(() => setView({ kind: "no-host" }));
  }, []);

  const refresh = useCallback(async () => {
    const app = appRef.current;
    const reportId = reportIdOf(view);
    if (!app || !reportId) return;
    try {
      const next = viewFromResult(await app.callServerTool({ name: "get_report_status", arguments: { reportId } }));
      // A failed poll keeps what is on screen; the next one may work.
      if (next.kind === "report") setView(next);
    } catch {
      setView({ ...view });
    }
  }, [view]);

  useEffect(() => {
    if (!stillWorking(view) || polls.current >= MAX_POLLS) return;
    const timer = setTimeout(() => {
      polls.current += 1;
      void refresh();
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [view, refresh]);

  return <TaskStatus view={view} onRefresh={() => void refresh()} />;
}

createRoot(document.getElementById("root")!).render(<TaskStatusApp />);
