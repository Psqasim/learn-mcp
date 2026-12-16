// Fit the widget to the host (Claude, ChatGPT): its light or dark theme, its
// colours and fonts, and the safe-area insets of a phone. Only the standard
// MCP Apps helpers are used, so it works the same in every host.
import { applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";

export function applyHostContext(context: Partial<McpUiHostContext> | undefined): void {
  if (!context) return;
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  const inset = context.safeAreaInsets;
  if (inset) {
    const root = document.documentElement.style;
    root.setProperty("--inset-top", `${inset.top}px`);
    root.setProperty("--inset-right", `${inset.right}px`);
    root.setProperty("--inset-bottom", `${inset.bottom}px`);
    root.setProperty("--inset-left", `${inset.left}px`);
  }
}
