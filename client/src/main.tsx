import { trpc } from "@/lib/trpc";
import { UNAUTHED_ERR_MSG, WORKSPACE_UNAVAILABLE_ERR_MSG } from "@shared/const";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, httpLink, splitLink, TRPCClientError } from "@trpc/client";
import { WORKSPACE_UNAVAILABLE_EVENT, getActiveWorkspaceId } from "@/lib/activeWorkspace";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { getLoginUrl } from "./const";
import { IP_NOT_ALLOWED_EVENT, MFA_REQUIRED_EVENT, isIpNotAllowedError, isMfaRequiredError, returnPathFor, shouldRedirectToLogin } from "./lib/authRedirect";
import { shouldRetryQuery } from "./lib/queryRetry";
import { answerOf } from "./lib/serverAnswer";
import { goesAlone } from "./lib/askAlone";
import { installClientErrorReporting } from "./lib/clientErrors";
import { carryDraftsOverReloads } from "./lib/keptDrafts";
import { showCutOffTitles } from "./lib/cutOffTitles";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: shouldRetryQuery } },
});

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;
  if (error.message !== UNAUTHED_ERR_MSG) return;
  // Carries the page being left, so signing back in returns to it (G33).
  const back = returnPathFor(window.location);
  const loginUrl = getLoginUrl(back === "/" ? undefined : back);
  // Never navigate to the page we are already on. getLoginUrl() is "/", which
  // IS the sign-in page — so without this, a protected query failing on the
  // sign-in page reloaded that page, which re-ran the query, which reloaded
  // again: the screen flickering several times a second. useAuth has always
  // had this guard; this half of the same job never did.
  if (!shouldRedirectToLogin(window.location.pathname, loginUrl)) return;
  window.location.href = loginUrl;
};

/**
 * Workspace `enforce2fa` refused this call. Deliberately does NOT navigate:
 * the member's session is valid and every page they could be sent to is
 * behind the same gate, so a redirect would land them on a screen of failed
 * queries. It raises an event instead and MfaRequiredGate, mounted inside the
 * authed shell, takes over the screen with the enrolment dialog.
 */
const flagMfaRequired = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;
  // The IP allowlist's refusal (2026-12-09) takes over the screen the same
  // way, with IpNotAllowedGate, and names the address it saw.
  if (isIpNotAllowedError(error.message)) {
    window.dispatchEvent(new CustomEvent(IP_NOT_ALLOWED_EVENT, { detail: error.message }));
    return;
  }
  if (!isMfaRequiredError(error.message)) return;
  window.dispatchEvent(new Event(MFA_REQUIRED_EVENT));
};

/**
 * The server refused this tab's workspace instead of answering from another
 * one (audit 2026-10-20, G11). WorkspaceProvider hears the event, reloads the
 * list and moves the tab to a workspace the person still belongs to.
 */
const flagWorkspaceUnavailable = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;
  if (error.message !== WORKSPACE_UNAVAILABLE_ERR_MSG) return;
  window.dispatchEvent(new Event(WORKSPACE_UNAVAILABLE_EVENT));
};

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    redirectToLoginIfUnauthorized(event.query.state.error);
    flagMfaRequired(event.query.state.error);
    flagWorkspaceUnavailable(event.query.state.error);
  }
});
queryClient.getMutationCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    redirectToLoginIfUnauthorized(event.mutation.state.error);
    flagMfaRequired(event.mutation.state.error);
    flagWorkspaceUnavailable(event.mutation.state.error);
  }
});

const server = {
  url: "/api/trpc",
  transformer: superjson,
  fetch(input: RequestInfo | URL | string, init?: RequestInit) {
    // This TAB's workspace, not the last one any tab switched to
    // (lib/activeWorkspace.ts, audit 2026-10-20).
    const wsId = getActiveWorkspaceId();
    const headers = new Headers(init?.headers);
    if (wsId) headers.set("x-workspace-id", wsId);
    return answerOf(() => globalThis.fetch(input, {
      ...(init ?? {}),
      headers,
      credentials: "include",
    }));
  },
};
const trpcClient = trpc.createClient({
  // Together in one request, but for a question known to take long (lib/askAlone.ts).
  links: [splitLink({ condition: goesAlone, true: httpLink(server), false: httpBatchLink(server) })],
});

// Uncaught errors and unhandled rejections reach the admin engine status page (F49).
installClientErrorReporting();
// Words cut off with an ellipsis show in full when pointed at, on every page.
showCutOffTitles();
// Unfinished text comes back after a reload, before anything is drawn.
carryDraftsOverReloads();

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>,
);
