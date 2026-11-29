import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { i18n } from "../../i18n/instance";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
    mutations: {
      retry: false,
    },
  },
});

/**
 * Many answers carry texts in the requester's language (X-SiteKeep-Language: role names, work
 * types, folder names, notifications): after a language switch every cached answer is asked again
 * (#289). The routed pages are remounted as well (Shell), for the ones that load without a query.
 */
i18n.on("languageChanged", () => void queryClient.invalidateQueries());

export function QueryProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
