// The plan screen's entry point: it shows the result of get_my_plan.
import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyHostContext } from "../shared/host";
import type { View } from "./data";
import { viewFromResult } from "./data";
import { PlanStatus } from "./PlanStatus";
import "../shared/base.css";
import "../shared/ui.css";

function PlanStatusApp() {
  const [view, setView] = useState<View>({ kind: "loading" });

  useEffect(() => {
    const app = new App({ name: "stockroom-plan-status", version: "0.20.0" });
    // Handlers BEFORE connect(), so a result that arrives at once isn't missed.
    app.ontoolresult = (result) => setView(viewFromResult(result));
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => applyHostContext(app.getHostContext()))
      .catch(() => setView({ kind: "no-host" }));
  }, []);

  return <PlanStatus view={view} />;
}

createRoot(document.getElementById("root")!).render(<PlanStatusApp />);
