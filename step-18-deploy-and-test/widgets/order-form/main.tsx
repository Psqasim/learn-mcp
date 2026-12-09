// The order form widget's entry point. It loads the form's choices with the
// app-only get_order_form_options tool, and on "Record order" calls the same
// create_order tool the model can call, through the host. The host does the
// signing in; the widget never sees a token, and the server decides the
// company, the price and whether the order is allowed.
import { App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyHostContext } from "../shared/host";
import { resultText } from "../shared/format";
import { confirmationTokenIn, confirmationTokenOf, initialState, parseCreated, parseOptions, validate, type FormState, type Prefill, type View } from "./form";
import { OrderForm } from "./OrderForm";
import "../shared/base.css";
import "./styles.css";

function readPrefill(args: Record<string, unknown> | undefined): Prefill {
  const items = Array.isArray(args?.items) ? args.items : [];
  return {
    customer: typeof args?.customer === "string" ? args.customer : null,
    items: items.flatMap((i) => {
      const r = (i ?? {}) as Record<string, unknown>;
      return typeof r.product === "string" && typeof r.quantity === "number" ? [{ product: r.product, quantity: r.quantity }] : [];
    }),
  };
}

function OrderFormApp() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  const prefill = useRef<Prefill | null>(null);
  // Set at once on submit: a second click can arrive before React has redrawn.
  const sent = useRef(false);

  const loadOptions = useCallback(async () => {
    const app = appRef.current;
    if (!app) return setView({ kind: "no-host" });
    setView({ kind: "loading" });
    try {
      const options = parseOptions(await app.callServerTool({ name: "get_order_form_options", arguments: {} }));
      if ("error" in options) return setView({ kind: "error", message: options.error });
      const { state, notes } = initialState(options, prefill.current);
      setView({ kind: "form", options, state, notes, submit: "idle", message: null });
    } catch (error) {
      setView({ kind: "error", message: error instanceof Error ? error.message : "The request failed." });
    }
  }, []);

  useEffect(() => {
    const app = new App({ name: "stockroom-order-form", version: "0.9.0" });
    appRef.current = app;
    // The prefill the model passed to show_order_form. It can arrive before or
    // after the choices have loaded, so it is applied either way.
    app.ontoolinput = (params) => {
      prefill.current = readPrefill(params.arguments);
      setView((current) => {
        if (current.kind !== "form" || current.submit !== "idle") return current;
        const { state, notes } = initialState(current.options, prefill.current);
        return { ...current, state, notes };
      });
    };
    app.onhostcontextchanged = (context) => applyHostContext(context);
    app
      .connect()
      .then(() => {
        applyHostContext(app.getHostContext());
        return loadOptions();
      })
      .catch(() => setView({ kind: "no-host" }));
  }, [loadOptions]);

  const change = useCallback((state: FormState) => {
    setView((current) => (current.kind === "form" && current.submit !== "saving" ? { ...current, state, message: null } : current));
  }, []);

  const submit = useCallback(async () => {
    const app = appRef.current;
    if (!app || view.kind !== "form" || view.submit !== "idle" || sent.current) return;
    const { args } = validate(view.state, view.options);
    if (!args) return;
    const current = view;
    sent.current = true;
    setView({ ...current, submit: "saving", message: null });
    try {
      const send = (extra: { confirmationToken?: string }) =>
        app.callServerTool({ name: "create_order", arguments: { ...args, ...extra } });
      let result: Awaited<ReturnType<typeof send>> | null = null;
      let confirmationToken: string | null;
      try {
        result = await send({});
        confirmationToken = confirmationTokenOf(result);
      } catch (error) {
        confirmationToken = confirmationTokenIn((error as { message?: unknown } | null)?.message);
        if (!confirmationToken) throw error;
      }
      // With no token, result is the first answer: it was not a question.
      if (confirmationToken || !result) result = await send({ confirmationToken: confirmationToken! });
      const created = parseCreated(result);
      if (created) return setView({ kind: "saved", created });
      // The server answered with an error: create_order saves everything or
      // nothing, so nothing was saved and the form can be corrected and sent again.
      sent.current = false;
      setView({ ...current, submit: "idle", message: resultText(result) || "The order was not saved." });
    } catch (error) {
      // No answer at all: the order may or may not be saved. create_order is not
      // idempotent, so this form stays locked and cannot send it a second time.
      setView({
        ...current,
        submit: "unsure",
        message:
          "No answer came back, so it isn't known whether the order was saved. Check the order list; if the order " +
          "isn't there, ask for the form again." +
          // The host's own words, which say why the call failed.
          ` (Host error: ${String((error as { message?: unknown } | null)?.message ?? error).slice(0, 200) || "none given"})`,
      });
    }
  }, [view]);

  return <OrderForm view={view} onChange={change} onSubmit={submit} onRetry={loadOptions} />;
}

createRoot(document.getElementById("root")!).render(<OrderFormApp />);
